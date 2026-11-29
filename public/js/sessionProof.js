// public/js/sessionProof.js
// ログインし直したこの端末が、有効な端末の鍵の秘密鍵を持っていることをサーバーに見せる(routes/devices.js の session-proof)。
// 見せるまでは、このログインからメッセージを送れない。パスワードを盗んだだけの人は秘密鍵を持っていないので送れない。
// ログイン(セッション)ごとに1回だけ。承認待ちの端末では挑戦を受けられないので、許可された後の読み込みで済ませる
(function () {
  if (window.BcSessionProof) return;
  const sidOf = () => {
    try {
      const t = localStorage.getItem('ring_token') || '';
      const p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return typeof p.sid === 'string' ? p.sid : '';
    } catch (e) { return ''; }
  };
  const flag = sid => 'bc_session_proven_' + sid;
  function keys() {
    try {
      const uid = localStorage.getItem('ring_userId') || '';
      const out = [];
      const one = JSON.parse(localStorage.getItem('e2e_keypair_' + uid) || 'null');
      if (one) out.push(one);
      for (const k of JSON.parse(localStorage.getItem('e2e_keyring_' + uid) || '[]')) out.push(k);
      return out.filter(k => k && k.publicKey && k.secretKey);
    } catch (e) { return []; }
  }
  async function post(path, body) {
    const r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('ring_token') },
      body: JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  }
  let running = null;
  async function runOnce() {
    const sid = sidOf();
    if (!sid || !window.nacl || !nacl.util || !nacl.box) return false;
    try { if (localStorage.getItem(flag(sid))) return true; } catch (e) {}
    const u = nacl.util, seen = new Set();
    for (const k of keys()) {
      const pk = Uint8Array.from(k.publicKey), sk = Uint8Array.from(k.secretKey);
      const b64 = u.encodeBase64(pk);
      if (seen.has(b64)) continue; seen.add(b64);
      const c = await post('/api/devices/challenge', { publicKey: b64 });
      if (c.status !== 200 || !c.data.id) continue; // この鍵は有効でない(承認待ちなど)
      const ans = nacl.box.open(u.decodeBase64(c.data.box), u.decodeBase64(c.data.nonce), u.decodeBase64(c.data.serverPublicKey), sk);
      if (!ans) continue;
      const r = await post('/api/devices/session-proof', { challengeId: c.data.id, answer: u.encodeBase64(ans) });
      if (r.status === 200 && r.data.ok) {
        try { localStorage.setItem(flag(sid), '1'); } catch (e) {}
        return true;
      }
    }
    return false;
  }
  function run() {
    if (!running) running = runOnce().catch(() => false).finally(() => { running = null; });
    return running;
  }
  window.BcSessionProof = { run };
  // 鍵の登録(e2eKeys.js)が済むのを待つことがあるので、少し間をおいてもう一度試す
  const start = () => run().then(ok => { if (!ok) setTimeout(() => run().then(ok2 => { if (!ok2) setTimeout(run, 20000); }), 4000); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
