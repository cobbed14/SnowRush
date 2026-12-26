// 竞速输入抽象层：键盘和手机手柄最终都归一化为同一份车辆输入。
// steer / airbrake: -1（左）.. +1（右）；throttle / brake / drift: 0..1。
import { CONFIG } from '../config.js';

const EMPTY_INPUT = Object.freeze({ steer: 0, throttle: 0, brake: 0, airbrake: 0, drift: 0 });

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < lo ? lo : n > hi ? hi : n;
}

export class InputManager {
  constructor() {
    this._keyboard = { ...EMPTY_INPUT };
    this._mobile = { ...EMPTY_INPUT };
    this._mobileLastActiveAt = 0;
    this._down = new Set();
    this.events = { pauseToggle: false, restart: false, itemUse: false };
    this.wsConnected = false;
    this.wsLast = null;
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onBlur = this._onBlur.bind(this);
  }

  attach() {
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
  }

  detach() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    this._onBlur();
  }

  _onKeyDown(e) {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    const racingKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];
    if (racingKeys.includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this._down.add(e.code);
    if (e.code === 'Escape' || e.code === 'KeyP') this.events.pauseToggle = true;
    if (e.code === 'KeyR') this.events.restart = true;
    if (e.code === 'KeyF') this.events.itemUse = true;
    this._syncKeyboard();
  }

  _onKeyUp(e) {
    this._down.delete(e.code);
    this._syncKeyboard();
  }

  _onBlur() {
    this._down.clear();
    this._syncKeyboard();
  }

  _syncKeyboard() {
    const down = this._down;
    const left = down.has('KeyA') || down.has('ArrowLeft');
    const right = down.has('KeyD') || down.has('ArrowRight');
    const airLeft = down.has('KeyQ');
    const airRight = down.has('KeyE');
    this._keyboard = {
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      throttle: down.has('KeyW') || down.has('ArrowUp') ? 1 : 0,
      brake: down.has('KeyS') || down.has('ArrowDown') ? 1 : 0,
      airbrake: (airRight ? 1 : 0) - (airLeft ? 1 : 0),
      drift: down.has('Space') ? 1 : 0,
    };
  }

  /** 返回本帧应送入 HexGL 的输入。手机 600ms 内有数据时以手机为准，否则回退键盘。 */
  getState(now = performance.now()) {
    return this.isMobileActive(now) ? { ...this._mobile } : { ...this._keyboard };
  }

  /** 只有手机确实在给出非中立操控时才占用控制权；松手后键盘立即可用。 */
  isMobileActive(now = performance.now()) {
    return this.wsConnected && this._mobileLastActiveAt > 0
      && now - this._mobileLastActiveAt <= CONFIG.net.mobileInputTimeoutMs;
  }

  setMobileConnected(connected) {
    this.wsConnected = !!connected;
    if (!connected) this._mobile = { ...EMPTY_INPUT };
    if (!connected) this._mobileLastActiveAt = 0;
  }

  /** 手机 30Hz 输入帧；后端已做范围校验，这里再做一次防御性归一化。 */
  applyMobileInput(msg) {
    if (!msg || msg.type !== 'input') return;
    this.wsConnected = true;
    const next = {
      steer: clamp(msg.steer, -1, 1),
      throttle: clamp(msg.throttle, 0, 1),
      brake: clamp(msg.brake, 0, 1),
      airbrake: clamp(msg.airbrake, -1, 1),
      drift: clamp(msg.drift == null ? 0 : msg.drift, 0, 1),
    };
    const active = Math.abs(next.steer) > 0.02 || next.throttle > 0.02 || next.brake > 0.02 || Math.abs(next.airbrake) > 0.02 || next.drift > 0.02;
    this._mobileLastActiveAt = active ? performance.now() : 0;
    this._mobile = next;
    this.wsLast = { ...next };
  }

  /** 手柄事件：toggle-pause / restart。 */
  applyMobileEvent(msg) {
    if (!msg || msg.type !== 'event') return;
    if (msg.event === 'toggle-pause' || msg.event === 'pause') this.events.pauseToggle = true;
    if (msg.event === 'restart') this.events.restart = true;
    if (msg.event === 'use-item') this.events.itemUse = true;
  }

  endFrame() {
    this.events.pauseToggle = false;
    this.events.restart = false;
    this.events.itemUse = false;
  }
}
