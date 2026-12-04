// js/announce.js
// 運営からのお知らせ(アップデートの中身など)を、トーク一覧を開いた時に1回だけポップアップで出す。
// 中身は GET /api/announcements/latest(作るのは管理APIだけ)。見たかどうかは端末ごとに
// localStorage['bro_seen_announce_' + id] で覚える。サーバーの文は textContent でだけ入れる(HTMLとして読まない)
(function () {
  'use strict';
  if (window.BroAnnounce) return;
  const SEEN_PREFIX = 'bro_seen_announce_';
  const ROOT_ID = 'bro-announce';
  const STAMP_ANN_ID = 'bro-stamp-ann'; // stamps.js のお知らせ。同時に出さない

  function token() { try { return localStorage.getItem('ring_token'); } catch (e) { return null; } }
  function validId(id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id); }
  function seen(id) { try { return !!localStorage.getItem(SEEN_PREFIX + id); } catch (e) { return true; } }
  function markSeen(id) { try { localStorage.setItem(SEEN_PREFIX + id, '1'); } catch (e) {} }

  function css() {
    if (document.getElementById('bro-announce-css')) return;
    const st = document.createElement('style');
    st.id = 'bro-announce-css';
    st.textContent =
      '.bran{--bg:#fff;--fg:#0f172a;--sub:rgba(15,23,42,.55);position:fixed;inset:0;z-index:20700;display:flex;align-items:center;justify-content:center;padding:24px;font-family:inherit;-webkit-tap-highlight-color:transparent}' +
      'html.dark-mode .bran{--bg:#1e293b;--fg:#e2e8f0;--sub:rgba(226,232,240,.6)}' +
      '.bran-bd{position:absolute;inset:0;background:rgba(0,0,0,.45);opacity:0;transition:opacity .25s ease}' +
      '.bran-c{position:relative;display:flex;flex-direction:column;width:100%;max-width:360px;max-height:min(80vh,560px);background:var(--bg);color:var(--fg);border-radius:22px;padding:22px 20px 18px;box-shadow:0 20px 60px rgba(0,0,0,.3);opacity:0;transform:scale(.92);transition:opacity .25s ease,transform .45s cubic-bezier(.2,1.05,.3,1)}' +
      '.bran.on .bran-bd{opacity:1}.bran.on .bran-c{opacity:1;transform:none}' +
      '.bran-t{font-size:20px;font-weight:800;line-height:1.35;text-align:center;word-break:break-word}' +
      '.bran-v{margin-top:2px;font-size:12px;font-weight:600;color:var(--sub);text-align:center}' +
      '.bran-b{margin-top:12px;font-size:15px;line-height:1.6;white-space:pre-wrap;word-break:break-word;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;min-height:0}' +
      '.bran-ok{flex:none;display:block;width:100%;min-height:46px;margin-top:16px;border:0;border-radius:12px;background:#007aff;color:#fff;font:inherit;font-size:16px;font-weight:700;cursor:pointer}' +
      '.bran-ok:focus-visible{outline:3px solid rgba(0,122,255,.45);outline-offset:2px}' +
      'html.reduce-motion .bran .bran-c,html.reduce-motion .bran .bran-bd{transition:none!important}' +
      '@media (prefers-reduced-motion:reduce){.bran .bran-c,.bran .bran-bd{transition:none!important}}';
    document.head.appendChild(st);
  }

  function show(a) {
    if (!a || !validId(a.id) || document.getElementById(ROOT_ID)) return;
    css();
    const root = document.createElement('div'); root.className = 'bran'; root.id = ROOT_ID;
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'bro-announce-t'); root.setAttribute('aria-describedby', 'bro-announce-b');
    const bd = document.createElement('div'); bd.className = 'bran-bd';
    const c = document.createElement('div'); c.className = 'bran-c';
    const t = document.createElement('div'); t.className = 'bran-t'; t.id = 'bro-announce-t';
    t.textContent = String(a.title || 'お知らせ');
    c.appendChild(t);
    if (a.version) {
      const v = document.createElement('div'); v.className = 'bran-v';
      v.textContent = 'v' + String(a.version).replace(/^v/i, '');
      c.appendChild(v);
    }
    const b = document.createElement('div'); b.className = 'bran-b'; b.id = 'bro-announce-b';
    b.textContent = String(a.body || ''); // 改行は white-space:pre-wrap でそのまま出る
    const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'bran-ok'; ok.textContent = 'OK';
    c.appendChild(b); c.appendChild(ok);
    root.appendChild(bd); root.appendChild(c);
    document.body.appendChild(root);
    // 出した時点で「見た」にする(閉じずにアプリを切っても毎回出ないように)
    markSeen(a.id);
    let done = false;
    function close() {
      if (done) return; done = true;
      document.removeEventListener('keydown', onKey, true);
      root.classList.remove('on');
      setTimeout(() => root.remove(), 280);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Tab') { e.preventDefault(); ok.focus(); } // ボタンは1つだけなので外へ出さない
    }
    ok.addEventListener('click', close);
    bd.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      root.classList.add('on');
      try { ok.focus({ preventScroll: true }); } catch (e) {}
    }));
  }

  // スタンプのお知らせが出ている間は待つ(重ねて出さない)
  function whenFree(fn) {
    let n = 0;
    (function wait() {
      if (document.getElementById(STAMP_ANN_ID) && n++ < 600) return setTimeout(wait, 500);
      fn();
    })();
  }

  let checking = false;
  async function check() {
    const tk = token();
    if (!tk || checking || document.getElementById(ROOT_ID)) return;
    checking = true;
    try {
      const r = await fetch('/api/announcements/latest', { headers: { Authorization: 'Bearer ' + tk }, cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      const a = j && j.announcement;
      if (!a || !validId(a.id) || seen(a.id)) return;
      whenFree(() => { if (!seen(a.id)) show(a); });
    } catch (e) {
      // 通信できない時は次に開いた時に出す
    } finally {
      checking = false;
    }
  }

  function start() {
    try { if (window.top !== window) return; } catch (e) { return; } // 埋め込まれた画面では出さない
    // 読み込みが落ち着いてから確かめる
    setTimeout(check, 3000);
    // お知らせの通知をタップして戻ってきた時(sw.js が SHOW_ANNOUNCEMENT を送る)
    try {
      if (navigator.serviceWorker) {
        navigator.serviceWorker.addEventListener('message', e => {
          if (e.data && e.data.type === 'SHOW_ANNOUNCEMENT') check();
        });
      }
    } catch (e) {}
  }

  window.BroAnnounce = { check, show };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
})();
