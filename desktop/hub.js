// HexRush v0.4.0 · 统一启动大厅逻辑（无构建、无外部资源）
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const api = window.hexrushDesktop && window.hexrushDesktop.lanLauncher;
  const els = {
    version: $('appVersion'),
    solo: $('btnSolo'),
    host: $('btnHost'),
    hostList: $('hostList'),
    count: $('lobbyCount'),
    message: $('message'),
    status: document.querySelector('.status'),
    statusText: $('statusText'),
    overlay: $('overlay'),
    overlayTitle: $('overlayTitle'),
    overlayText: $('overlayText'),
  };

  let busy = false;
  let lastHostsSignature = '';
  let latestHosts = [];

  function showOverlay(title, text) {
    els.overlayTitle.textContent = title;
    els.overlayText.textContent = text;
    els.overlay.hidden = false;
  }

  function hideOverlay() { els.overlay.hidden = true; }

  function setBusy(next) {
    busy = next;
    els.solo.disabled = next;
    els.host.disabled = next;
    for (const node of els.hostList.querySelectorAll('.host-item')) node.disabled = next;
  }

  function showMessage(text, type = 'error') {
    els.message.hidden = !text;
    els.message.className = `message${type === 'ok' ? ' ok' : ''}`;
    els.message.textContent = text || '';
  }

  function setStatus(text, state = '') {
    els.status.className = `status${state ? ` ${state}` : ''}`;
    els.statusText.textContent = text;
  }

  function emptyStateHtml() {
    return [
      '<div class="host-empty">',
      '<span class="radar" aria-hidden="true"><i></i><b></b></span>',
      '<div><b>正在搜索同一局域网里的主机…</b><small>让朋友先点上面的「创建局域网房间」，这里会自动出现。</small></div>',
      '</div>',
    ].join('');
  }

  function makeHostRow(host) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'host-item';
    item.dataset.hostId = host.hostId;
    item.title = `加入 ${host.name} 的局域网房间`;
    item.disabled = busy;

    const avatar = document.createElement('span');
    avatar.className = 'host-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.innerHTML = '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 20h8M12 16v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    item.appendChild(avatar);

    const main = document.createElement('span');
    main.className = 'host-main';
    const name = document.createElement('b');
    name.textContent = host.name;
    const meta = document.createElement('small');
    meta.textContent = `${host.ip} · HexRush${host.appVersion ? ` ${host.appVersion}` : ''}`;
    main.append(name, meta);
    item.appendChild(main);

    const room = document.createElement('span');
    room.className = `host-room${host.room ? '' : ' wait'}`;
    const roomMain = document.createElement('b');
    roomMain.textContent = host.room || '候场中';
    const roomHint = document.createElement('small');
    roomHint.textContent = host.room ? '点击加入房间' : '已连接大厅 · 候场中';
    room.append(roomMain, roomHint);
    item.appendChild(room);

    const enter = document.createElement('span');
    enter.className = 'host-enter';
    enter.setAttribute('aria-hidden', 'true');
    enter.textContent = '→';
    item.appendChild(enter);
    return item;
  }

  function renderHosts(hosts, discoveryError) {
    latestHosts = hosts;
    const signature = JSON.stringify(hosts.map((h) => [h.hostId, h.name, h.ip, h.room, h.appVersion])) + `|${discoveryError || ''}`;
    if (signature !== lastHostsSignature) {
      lastHostsSignature = signature;
      els.hostList.replaceChildren();
      if (!hosts.length) {
        els.hostList.innerHTML = emptyStateHtml();
      } else {
        for (const host of hosts) els.hostList.appendChild(makeHostRow(host));
      }
    }
    if (discoveryError) {
      els.count.textContent = '发现服务不可用';
      setStatus(`局域网搜索不可用：${discoveryError}`, 'error');
    } else if (hosts.length) {
      els.count.textContent = `发现 ${hosts.length} 台主机`;
      setStatus(`局域网内发现 ${hosts.length} 台主机 · 点击即可加入`, '');
    } else {
      els.count.textContent = '正在搜索…';
      setStatus('本机服务就绪 · 正在搜索局域网主机…', 'searching');
    }
  }

  async function refresh() {
    if (!api) return;
    try {
      const state = await api.state();
      if (!state) return;
      if (state.appVersion) els.version.textContent = state.appVersion;
      renderHosts(Array.isArray(state.hosts) ? state.hosts : [], state.discoveryError || null);
    } catch (e) {
      setStatus('无法读取本机服务状态，请从菜单「游戏 → 返回游戏主菜单」重试', 'error');
    }
  }

  async function runAction(title, text, action) {
    if (busy || !api) return;
    setBusy(true);
    showMessage('');
    showOverlay(title, text);
    let result;
    try {
      result = await action();
    } catch (e) {
      result = { ok: false, message: (e && e.message) || '操作失败' };
    }
    if (!result || !result.ok) {
      setBusy(false);
      hideOverlay();
      showMessage(`${(result && result.message) || '操作失败'}${result && result.detail ? `\n${result.detail}` : ''}`, 'error');
      refresh();
    }
  }

  els.solo.addEventListener('click', () => {
    runAction('正在进入维修区…', '正在加载离线档案、五条赛道与单人手机体感手柄服务…', () => api.playSolo());
  });

  els.host.addEventListener('click', () => {
    runAction('正在启动局域网主机…', '正在本机启动内嵌联机服务并广播房间。\n首次启动约需 5 秒，请稍候…', () => api.hostLan());
  });

  els.hostList.addEventListener('click', (event) => {
    const item = event.target.closest('.host-item');
    if (!item || busy || !api) return;
    const host = latestHosts.find((h) => h.hostId === item.dataset.hostId);
    if (!host) return;
    runAction(`正在加入 ${host.name}…`, '正在核验房主证书并进入联机大厅，请稍候…', () => api.joinLan(host.hostId));
  });

  if (!api) {
    setStatus('请从 HexRush 桌面客户端启动本页面', 'error');
    els.solo.disabled = true;
    els.host.disabled = true;
  } else {
    refresh();
    setInterval(refresh, 750);
    try { els.solo.focus({ preventScroll: true }); } catch (e) { /* noop */ }
  }

  // ---------------- 轻量星空背景（纯 Canvas 2D，无外部资源） ----------------
  const canvas = $('stars');
  const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stars = [];
  let raf = 0;

  function seedStars() {
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.max(70, Math.floor((w * h) / 15000));
    const palette = ['190,235,255', '128,214,255', '255,170,214', '180,180,255'];
    stars = Array.from({ length: count }, (_, i) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: Math.random() * 1.25 + 0.25,
      speed: Math.random() * 0.07 + 0.012,
      phase: Math.random() * Math.PI * 2,
      color: palette[i % palette.length],
      depth: Math.random() * 0.7 + 0.3,
    }));
  }

  function paintStars(time = 0) {
    if (!ctx) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      if (!reduceMotion) {
        s.y -= s.speed * s.depth;
        if (s.y < -2) { s.y = h + 2; s.x = Math.random() * w; }
      }
      const twinkle = reduceMotion ? 0.78 : 0.58 + 0.32 * Math.sin(time / 950 + s.phase);
      ctx.beginPath();
      ctx.fillStyle = `rgba(${s.color},${Math.max(0.08, twinkle * s.depth)})`;
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      if (s.r > 1.15) {
        ctx.fillStyle = `rgba(${s.color},${0.08 * s.depth})`;
        ctx.fillRect(s.x - 3.2, s.y - 0.35, 6.4, 0.7);
        ctx.fillRect(s.x - 0.35, s.y - 3.2, 0.7, 6.4);
      }
    }
    if (!reduceMotion) raf = requestAnimationFrame(paintStars);
  }

  if (canvas && ctx) {
    seedStars();
    paintStars();
    window.addEventListener('resize', () => { seedStars(); if (reduceMotion) paintStars(); });
  }
  window.addEventListener('beforeunload', () => { if (raf) cancelAnimationFrame(raf); });
})();
