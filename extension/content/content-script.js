/**
 * Subtitle overlay. It lives in a closed shadow root inside a fixed host so
 * page CSS cannot break it and the page DOM stays clean. It draws no network
 * calls and holds no keys.
 */
(() => {
  if (window.__shmLiveDubInjected) return;
  window.__shmLiveDubInjected = true;

  const HOST_ID = 'shm-livdub-overlay';
  let host = null;
  let root = null;
  let box = null;
  let sourceEl = null;
  let targetEl = null;
  let hideTimer = null;
  let layout = {
    enabled: true,
    mode: 'both',
    fontSize: 18,
    color: '#ffffff',
    translatedColor: '#9fc0ff',
    background: 'rgba(9, 11, 15, 0.74)',
    position: 'bottom',
    offset: 8,
    maxLines: 2,
  };

  function ensure() {
    if (host && document.documentElement.contains(host)) return;
    host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      host.setAttribute('aria-live', 'polite');
      host.style.cssText = [
        'position:fixed',
        'left:0',
        'right:0',
        'bottom:0',
        'z-index:2147483647',
        'display:flex',
        'justify-content:center',
        'pointer-events:none',
        'direction:ltr',
      ].join(';');
      (document.body || document.documentElement).appendChild(host);
    }
    root = host.shadowRoot || host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .wrap {
          box-sizing: border-box;
          width: min(94vw, 1100px);
          margin: 0 auto;
          display: flex;
          justify-content: center;
          pointer-events: none;
        }
        .box {
          box-sizing: border-box;
          max-width: 100%;
          padding: 8px 14px;
          border-radius: 12px;
          background: var(--shm-bg);
          backdrop-filter: blur(6px);
          font-family: "Vazirmatn", "Segoe UI", system-ui, -apple-system, sans-serif;
          text-align: center;
          transition: opacity 160ms ease;
          opacity: 0;
        }
        .box.visible { opacity: 1; }
        .line {
          margin: 2px 0;
          line-height: 1.5;
          display: -webkit-box;
          -webkit-box-orient: vertical;
          overflow: hidden;
          text-shadow: 0 1px 3px rgba(0,0,0,0.65);
          word-break: break-word;
        }
        .source { color: var(--shm-color); font-size: calc(var(--shm-size) * 0.72); opacity: 0.85; }
        .target { color: var(--shm-target); font-size: var(--shm-size); font-weight: 600; }
        .interim { opacity: 0.62; }
        .empty { display: none; }
      </style>
      <div class="wrap"><div class="box" role="status">
        <div class="line source empty"></div>
        <div class="line target empty"></div>
      </div></div>
    `;
    box = root.querySelector('.box');
    sourceEl = root.querySelector('.source');
    targetEl = root.querySelector('.target');
    applyLayout();
    attachToFullscreen();
  }

  function attachToFullscreen() {
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen || document.body || document.documentElement;
    if (host && parent && host.parentNode !== parent) parent.appendChild(host);
  }

  function applyLayout() {
    if (!host || !box) return;
    host.style.top = layout.position === 'top' ? `${layout.offset}px` : 'auto';
    host.style.bottom = layout.position === 'bottom' ? `${layout.offset}px` : 'auto';
    host.style.display = layout.enabled ? 'flex' : 'none';
    box.style.setProperty('--shm-size', `${layout.fontSize}px`);
    box.style.setProperty('--shm-color', layout.color);
    box.style.setProperty('--shm-target', layout.translatedColor);
    box.style.setProperty('--shm-bg', layout.background);
    for (const el of [sourceEl, targetEl]) {
      if (!el) continue;
      el.style.webkitLineClamp = String(layout.maxLines);
    }
  }

  function setLine(el, text, interim) {
    if (!el) return;
    const value = String(text || '').trim();
    if (!value) {
      el.classList.add('empty');
      el.textContent = '';
      return;
    }
    el.classList.remove('empty');
    el.textContent = value;
    el.classList.toggle('interim', Boolean(interim));
    el.setAttribute('dir', 'auto');
  }

  function show(subtitle) {
    ensure();
    if (!subtitle) return hide();
    if (subtitle.layout) {
      layout = { ...layout, ...subtitle.layout };
      applyLayout();
    }
    if (!layout.enabled) return hide();

    const source = layout.mode === 'target' ? '' : subtitle.source;
    const target = layout.mode === 'source' ? '' : subtitle.target;
    setLine(sourceEl, source, !subtitle.final);
    setLine(targetEl, target, !subtitle.final);
    const hasText = Boolean((source && source.trim()) || (target && target.trim()));
    box.classList.toggle('visible', hasText);
    if (hideTimer) clearTimeout(hideTimer);
    if (hasText && subtitle.final) {
      hideTimer = setTimeout(() => hide(true), 7000);
    }
  }

  function hide(soft = false) {
    if (!box) return;
    box.classList.remove('visible');
    if (!soft) {
      setLine(sourceEl, '', false);
      setLine(targetEl, '', false);
    }
  }

  function destroy() {
    if (hideTimer) clearTimeout(hideTimer);
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    root = null;
    box = null;
    sourceEl = null;
    targetEl = null;
  }

  document.addEventListener('fullscreenchange', attachToFullscreen);
  window.addEventListener('beforeunload', destroy);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.type !== 'subtitle:event') return false;
    const payload = message.payload || {};
    if (payload.clear) {
      hide();
      destroy();
    } else if (payload.subtitle) {
      show(payload.subtitle);
    }
    sendResponse({ ok: true });
    return false;
  });

  chrome.runtime.sendMessage({ type: 'content:ping' }).catch(() => {});
})();
