// js/cloudinarySign.js
// Cloudinaryへ置く前に、サーバーから「この場所に置いてよい」署名をもらう(routes/media.js の /api/media/sign)。
// 以前は署名なしプリセット(brochat_upload)だけで送っていて、公開ソースを見た誰でも勝手にファイルを置けた。
// サーバーが署名を出せない時(未設定・通信失敗)だけ、今まで通り署名なしで送る(プリセットを止めるまでの移行用)。
(function () {
  // 署名はアップロード1回ごとにもらう(サーバーがファイル名 public_id を決めて署名に入れるので、使い回せない)。
  // 以前は置き場所ごとに40分キャッシュして何回も使っていた。
  async function get(folder) {
    let r;
    try {
      r = await fetch('/api/media/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.getItem('ring_token') || '') },
        body: JSON.stringify({ folder }),
      });
    } catch (e) { return null; }
    if (r.status === 403) { const e = new Error('この場所にはアップロードできません'); e.code = 'FORBIDDEN'; throw e; }
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    if (!d || !d.signature) return null;
    return d;
  }

  // 署名の項目を FormData に入れる(チャンクアップロードでは各チャンクに同じものを入れる)
  function appendAuth(fd, d) {
    fd.append('api_key', d.apiKey);
    fd.append('timestamp', String(d.timestamp));
    if (d.publicId) fd.append('public_id', d.publicId);
    fd.append('signature', d.signature);
  }

  // FormData に署名(または移行用の署名なしプリセット)を入れる。folder は呼び出し側で fd に入れる値と同じにする
  async function apply(fd, folder, opts) {
    const d = (opts && opts.unsigned) ? null : await get(folder);
    if (d) { appendAuth(fd, d); return true; }
    fd.append('upload_preset', 'brochat_upload');
    return false;
  }

  window.bcCloudinarySign = { get, apply, appendAuth, forget: () => {} };
})();
