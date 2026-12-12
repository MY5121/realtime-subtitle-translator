// Live Translate Subtitles — content script (floating subtitle overlay ONLY).
// Injected programmatically per tab. Renders a draggable floating subtitle
// panel inside a Shadow DOM (style-isolated). All recognition + translation
// happen in the offscreen document / service worker; this script only renders
// the { original, translation } lines pushed to it via LTS_SUBTITLE.

(() => {
  if (window.__LTS_OVERLAY_LOADED__) return;
  window.__LTS_OVERLAY_LOADED__ = true;

  const Z = '2147483000';

  let settings = null;
  let host = null;
  let shadow = null;
  let segments = [];   // final: { id, original, translation }
  let interimText = '';
  let seq = 0;

  const providerLabel = () => settings?.sttProvider === 'whisper' ? 'Whisper' : 'Deepgram';

  // ---------------------------------------------------------------------------
  // Build overlay UI
  // ---------------------------------------------------------------------------
  function buildUI() {
    host = document.createElement('div');
    host.id = 'lts-overlay-host';
    host.style.cssText = `position:fixed;inset:0;z-index:${Z};pointer-events:none;`;
    shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    shadow.appendChild(style);

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = `
      <div class="header" part="header">
        <span class="dot"></span>
        <span class="title">实时双语字幕</span>
        <span class="status">连接中…</span>
        <span class="spacer"></span>
        <button class="btn min" title="最小化 / 展开">–</button>
        <button class="btn stop" title="停止字幕">■</button>
      </div>
      <div class="body">
        <div class="lines"></div>
        <div class="interim"></div>
        <div class="notice"></div>
      </div>`;
    shadow.appendChild(panel);

    document.documentElement.appendChild(host);
    if (document.fullscreenElement) document.fullscreenElement.appendChild(host);

    shadow.querySelector('.stop').addEventListener('click', () => {
      try { chrome.runtime.sendMessage({ type: 'LTS_REQUEST_STOP' }); } catch {}
      teardownUI();
    });
    shadow.querySelector('.min').addEventListener('click', (e) => {
      panel.classList.toggle('collapsed');
      e.target.textContent = panel.classList.contains('collapsed') ? '❐' : '–';
    });

    makeDraggable(panel);
    restoreGeom(panel);
    observeFullscreen();
    applySettingsToUI();
  }

  function applySettingsToUI() {
    if (!shadow) return;
    const panel = shadow.querySelector('.panel');
    panel.style.setProperty('--lts-font', (settings?.fontSize || 22) + 'px');
    panel.style.setProperty('--lts-opacity', String(settings?.opacity ?? 0.85));
    render();
  }

  const geomKey = 'lts_overlay_geom';

  async function restoreGeom(panel) {
    try {
      const { lts_overlay_geom: g } = await chrome.storage.local.get(geomKey);
      if (!g) return;
      if (g.w) panel.style.width = g.w + 'px';
      if (g.h) panel.style.height = g.h + 'px';
      if (g.x != null && g.y != null) {
        panel.classList.add('positioned');
        panel.style.left = g.x + 'px';
        panel.style.top = g.y + 'px';
        panel.style.bottom = 'auto';
        panel.style.transform = 'none';
      }
    } catch {}
  }

  let saveGeomTimer = null;
  function saveGeom(panel) {
    clearTimeout(saveGeomTimer);
    saveGeomTimer = setTimeout(async () => {
      try {
        const r = panel.getBoundingClientRect();
        await chrome.storage.local.set({ [geomKey]: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } });
      } catch {}
    }, 300);
  }

  function makeDraggable(panel) {
    const header = panel.querySelector('.header');
    let dragging = false, startX = 0, startY = 0, origX = 0, origY = 0;

    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.btn')) return;
      dragging = true;
      const r = panel.getBoundingClientRect();
      startX = e.clientX; startY = e.clientY; origX = r.left; origY = r.top;
      panel.classList.add('positioned');
      panel.style.left = r.left + 'px';
      panel.style.top = r.top + 'px';
      panel.style.bottom = 'auto';
      panel.style.transform = 'none';
      try { header.setPointerCapture(e.pointerId); } catch {}
      e.preventDefault();
    });
    header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const nx = Math.max(0, Math.min(window.innerWidth - 80, origX + (e.clientX - startX)));
      const ny = Math.max(0, Math.min(window.innerHeight - 40, origY + (e.clientY - startY)));
      panel.style.left = nx + 'px';
      panel.style.top = ny + 'px';
    });
    header.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      try { header.releasePointerCapture(e.pointerId); } catch {}
      saveGeom(panel);
    });

    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => saveGeom(panel));
      ro.observe(panel);
    }
  }

  function observeFullscreen() {
    document.addEventListener('fullscreenchange', () => {
      if (!host) return;
      if (document.fullscreenElement) document.fullscreenElement.appendChild(host);
      else if (host.parentElement !== document.documentElement) document.documentElement.appendChild(host);
    });
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function setStatus(text, cls) {
    if (!shadow) return;
    const el = shadow.querySelector('.status');
    el.textContent = text;
    el.className = 'status' + (cls ? ' ' + cls : '');
    const dot = shadow.querySelector('.dot');
    dot.className = 'dot' + (cls === 'live' ? ' live' : cls === 'err' ? ' err' : cls === 'on' ? ' on' : '');
  }

  function render() {
    if (!shadow) return;
    const linesEl = shadow.querySelector('.lines');
    const max = Math.max(1, settings?.maxLines || 3);
    const shown = segments.slice(-max);

    linesEl.innerHTML = '';
    for (const seg of shown) {
      const row = document.createElement('div');
      row.className = 'seg';
      if (settings?.bilingual !== false) {
        if (seg.original) {
          const o = document.createElement('div');
          o.className = 'orig';
          o.textContent = seg.original;
          row.appendChild(o);
        }
        const t = document.createElement('div');
        t.className = 'trans';
        t.textContent = seg.translation ? seg.translation : '…';
        if (!seg.translation) t.classList.add('pending');
        row.appendChild(t);
      } else {
        const t = document.createElement('div');
        t.className = 'trans';
        t.textContent = seg.translation || seg.original || '';
        row.appendChild(t);
      }
      linesEl.appendChild(row);
    }
    linesEl.scrollTop = linesEl.scrollHeight;

    const interimEl = shadow.querySelector('.interim');
    interimEl.textContent = interimText;
    interimEl.style.display = interimText ? 'block' : 'none';
  }

  function setInterim(text) {
    interimText = text || '';
    render();
  }

  function addFinalSegment(original, translation) {
    original = (original || '').trim();
    if (!original) return;
    const last = segments[segments.length - 1];
    if (last && last.original === original && !last.translation) return;
    segments.push({ id: ++seq, original, translation: translation || '' });
    if (segments.length > 60) segments = segments.slice(-60);
    interimText = '';
    render();
  }

  function showNotice(text, level = 'info') {
    if (!shadow) return;
    const el = shadow.querySelector('.notice');
    el.textContent = text;
    el.className = 'notice ' + level;
    el.style.display = 'block';
    clearTimeout(showNotice._t);
    showNotice._t = setTimeout(() => { el.style.display = 'none'; }, 7000);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  function teardownUI() {
    if (host && host.parentElement) host.parentElement.removeChild(host);
    host = null; shadow = null;
    segments = []; interimText = '';
    // Keep the flag + onMessage listener alive so re-injection reuses this instance.
  }

  function onInit(msg) {
    settings = msg.settings || settings;
    segments = []; interimText = ''; seq = 0;
    if (!host) buildUI();
    applySettingsToUI();
    setStatus('识别中 · ' + providerLabel(), 'live');
    showNotice('已启动（' + providerLabel() + '）。字幕会显示在下方悬浮窗，可拖动/缩放。');
  }

  function onSubtitle(msg) {
    if (!host) return;
    if (msg.isFinal) addFinalSegment(msg.original, msg.translation);
    else setInterim(msg.original || '');
  }

  function onStop() { teardownUI(); }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg?.type) {
      case 'LTS_INIT': onInit(msg); sendResponse({ ok: true }); break;
      case 'LTS_SUBTITLE': onSubtitle(msg); sendResponse({ ok: true }); break;
      case 'LTS_STOP': onStop(); sendResponse({ ok: true }); break;
      case 'LTS_NOTICE': showNotice(msg.text, msg.level || 'info'); sendResponse({ ok: true }); break;
      case 'LTS_SETTINGS_UPDATED':
        if (msg.settings) { settings = { ...settings, ...msg.settings }; applySettingsToUI(); }
        sendResponse({ ok: true }); break;
      default: return false;
    }
    return false;
  });

  const CSS_TEXT = `
    :host { all: initial; }
    .panel {
      --lts-font: 22px;
      --lts-opacity: 0.85;
      position: fixed;
      left: 50%; bottom: 6%;
      transform: translateX(-50%);
      width: min(920px, 92vw);
      max-height: 42vh;
      display: flex;
      flex-direction: column;
      pointer-events: auto;
      background: rgba(10, 14, 24, var(--lts-opacity));
      backdrop-filter: blur(10px) saturate(1.2);
      -webkit-backdrop-filter: blur(10px) saturate(1.2);
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 14px;
      box-shadow: 0 10px 40px rgba(0,0,0,0.5);
      color: #fff;
      font-family: -apple-system, "Segoe UI", "Microsoft YaHei", "Hiragino Sans", system-ui, sans-serif;
      overflow: hidden;
      resize: both;
      min-width: 320px;
      min-height: 90px;
      z-index: ${Z};
    }
    .panel.positioned { transform: none; }
    .header {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 12px;
      cursor: move; user-select: none;
      background: rgba(255,255,255,0.06);
      border-bottom: 1px solid rgba(255,255,255,0.08);
      flex: 0 0 auto;
    }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #6b7280; flex: 0 0 auto; }
    .dot.on { background: #34d399; box-shadow: 0 0 8px #34d399; }
    .dot.live { background: #ef4444; box-shadow: 0 0 8px #ef4444; animation: pulse 1.4s infinite; }
    .dot.err { background: #f59e0b; }
    @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.35} }
    .title { font-size: 12px; font-weight: 600; letter-spacing: .3px; color: #e5e7eb; }
    .status { font-size: 11px; color: #93c5fd; }
    .spacer { flex: 1 1 auto; }
    .btn {
      pointer-events: auto; cursor: pointer;
      border: none; border-radius: 6px;
      background: rgba(255,255,255,0.1); color: #e5e7eb;
      width: 24px; height: 24px; line-height: 1; font-size: 13px;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .btn:hover { background: rgba(255,255,255,0.22); }
    .btn.stop:hover { background: #ef4444; color: #fff; }
    .body { padding: 10px 16px 14px; overflow-y: auto; flex: 1 1 auto; scrollbar-width: thin; }
    .panel.collapsed .body { display: none; }
    .lines { display: flex; flex-direction: column; gap: 6px; }
    .seg { display: flex; flex-direction: column; gap: 2px; padding: 2px 0; }
    .seg .orig { font-size: calc(var(--lts-font) * 0.82); color: rgba(229,231,235,0.72); line-height: 1.35; }
    .seg .trans { font-size: var(--lts-font); font-weight: 600; color: #ffffff; line-height: 1.4; text-shadow: 0 1px 2px rgba(0,0,0,0.6); }
    .seg .trans.pending { color: rgba(147,197,253,0.75); font-weight: 400; }
    .interim { margin-top: 6px; font-size: calc(var(--lts-font) * 0.82); color: rgba(148,163,184,0.85); font-style: italic; line-height: 1.35; }
    .notice { display: none; margin-top: 8px; padding: 6px 10px; border-radius: 8px; font-size: 12px; line-height: 1.4; background: rgba(37,99,235,0.18); border: 1px solid rgba(96,165,250,0.35); color: #bfdbfe; }
    .notice.error { background: rgba(239,68,68,0.16); border-color: rgba(239,68,68,0.4); color: #fecaca; }
  `;
})();
