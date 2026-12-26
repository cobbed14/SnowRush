/**
 * Owns the same-origin HexGL iframe for the mobile arena edition: boots with
 * the lightweight DOM HUD disabled, forwards validated controls, starts a
 * shared-clock race and distributes rival snapshots / sector events.
 */
import { NEUTRAL_INPUT } from './controls.js';

const TRACK_IDS = Object.freeze(['aurora', 'magma', 'neon', 'cryo', 'solar']);

export function normalizeTrackId(value) {
  const id = String(value || '').trim().toLowerCase();
  return TRACK_IDS.includes(id) ? id : 'aurora';
}

export class EngineHost {
  constructor(iframe, { onReady, onTelemetry, onFinish, onSector, onError, onLoading, onItemAction, quality = 1, trackId = 'aurora' } = {}) {
    this.iframe = iframe;
    this.quality = quality;
    this.trackId = normalizeTrackId(trackId);
    this.onReady = onReady || (() => {});
    this.onTelemetry = onTelemetry || (() => {});
    this.onFinish = onFinish || (() => {});
    this.onSector = onSector || (() => {});
    this.onError = onError || (() => {});
    this.onLoading = onLoading || (() => {});
    this.onItemAction = onItemAction || (() => {});
    this.loaded = false;
    this.ready = false;
    this.booted = false;
    this._listener = (event) => this._onMessage(event);
    window.addEventListener('message', this._listener);
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    // Race in landscape. Using a guaranteed-landscape drawing buffer also
    // keeps preload valid inside the hidden lobby iframe (innerWidth would
    // otherwise be zero and WebGL would allocate a 0×0 canvas).
    this.viewportWidth = Math.max(window.innerWidth || 844, window.innerHeight || 390);
    this.viewportHeight = Math.min(window.innerWidth || 844, window.innerHeight || 390);
    this._loadHandler = () => {
      this._post({
        type: 'boot', quality: this.quality, hud: false, trackId: this.trackId,
        width: this.viewportWidth, height: this.viewportHeight,
      });
      this.booted = true;
    };
    this.iframe.addEventListener('load', this._loadHandler, { once: true });
    // The track pack is chosen at iframe script-load time (?track=aurora|magma|neon|cryo|solar).
    this.iframe.src = `../hexgl/race.html?v=7&arena=1&track=${encodeURIComponent(this.trackId)}&q=${this.quality}`;
  }

  _post(message) {
    if (!this.iframe.contentWindow) return;
    this.iframe.contentWindow.postMessage({ source: 'hexrush-host', ...message }, '*');
  }

  _onMessage(event) {
    if (!this.iframe.contentWindow || event.source !== this.iframe.contentWindow) return;
    const msg = event.data;
    if (!msg || msg.source !== 'hexgl-frame') return;
    switch (msg.type) {
      case 'loading': this.onLoading(Math.max(0, Math.min(100, Number(msg.data?.percent) || 0))); break;
      case 'ready':
        this.ready = true;
        this.onReady();
        break;
      case 'telemetry': this.onTelemetry(msg.data || {}); break;
      case 'finish': this.onFinish(msg.data || {}); break;
      case 'sector': this.onSector(msg.data || {}); break;
      case 'item-action': this.onItemAction(msg.data || {}); break;
      case 'error': this.onError(msg.data?.message || '赛道引擎无法启动'); break;
      default: break;
    }
  }

  /**
   * Start a race. With sync=true the server's GO timestamp (epoch ms) replaces
   * the local countdown; clockOffsetMs converts local Date.now() to server time.
   */
  start({ laps = 1, difficulty = 0, sync = false, goAt = 0, clockOffsetMs = 0, gridSlot = 0, shipId = 'feisar' } = {}) {
    this._post({ type: 'start', config: { laps, difficulty, sync, goAt, clockOffsetMs, gridSlot, shipId } });
  }

  input(state = NEUTRAL_INPUT) {
    this._post({
      type: 'input',
      steer: state.steer, throttle: state.throttle, brake: state.brake,
      airbrake: state.airbrake || 0, drift: state.drift,
    });
  }

  rivals(list = [], meta = {}) {
    this._post({ type: 'rivals', rivals: list, localRank: meta.rank, racerCount: meta.total });
  }

  useItem() { this._post({ type: 'use-item' }); }
  itemEvent(event = {}) { this._post({ type: 'item-event', event }); }
  pause(paused) { this._post({ type: 'pause', paused: !!paused }); }
  abort() { this._post({ type: 'abort' }); }
  destroy() {
    window.removeEventListener('message', this._listener);
    if (this._loadHandler) this.iframe.removeEventListener('load', this._loadHandler);
    this.loaded = false;
    this.ready = false;
    this.booted = false;
  }
}
