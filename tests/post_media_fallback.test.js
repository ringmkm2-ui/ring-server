// 投稿の写真・動画: Cloudinaryが受け付けない時(APIキー無効など)はGoogleドライブに置く。
// public/talklist.html の uploadPostMedia を取り出して確かめる。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'talklist.html'), 'utf8');
const src = /async function uploadPostMedia\([\s\S]*?\n}\n/.exec(html)[0];

function make({ cld, driveOn }) {
  const calls = [];
  const up = { driveEnabled: async () => driveOn };
  const fn = new Function('POST_CLD_MAX', 'uploadPostToDrive', 'uploadToCloudinaryChunked', 'window', 'cloudinaryE2EUploader', 'console', src + '; return uploadPostMedia;')(
    100, async (f, p, k) => { calls.push('drive:' + k); return 'drive-url'; },
    async () => { calls.push('cld'); return cld(); },
    { cloudinaryE2EUploader: up }, up, { warn() {} });
  return { fn, calls };
}
const bad = () => { throw new Error('401 - Invalid api_key'); };

test('Cloudinaryが通ればそのまま使う', async () => {
  const { fn, calls } = make({ cld: () => 'cld-url', driveOn: true });
  assert.equal(await fn({ size: 10 }, 'image'), 'cld-url');
  assert.deepEqual(calls, ['cld']);
});
test('Cloudinaryが401ならドライブに置く', async () => {
  const { fn, calls } = make({ cld: bad, driveOn: true });
  assert.equal(await fn({ size: 10 }, 'image'), 'drive-url');
  assert.deepEqual(calls, ['cld', 'drive:image']);
});
test('ドライブも無い時はCloudinaryのエラーを出す', async () => {
  const { fn } = make({ cld: bad, driveOn: false });
  await assert.rejects(fn({ size: 10 }, 'video'), /401/);
});
test('100MB超は最初からドライブ', async () => {
  const { fn, calls } = make({ cld: bad, driveOn: true });
  await fn({ size: 101 }, 'video');
  assert.deepEqual(calls, ['drive:video']);
});
test('ドライブの画像は、どのホストで投稿しても見る人のホストから読めるURLで返る', async () => {
  const { startServer } = require('./helpers');
  const S = await startServer();
  try {
    const u = await S.user('A');
    const cld = 'https://res.cloudinary.com/a6rxinoz/image/upload/v1/brochat/posts/abc.png';
    for (const h of ['brochat.org', 'ring-server-50sy.onrender.com']) {
      const r = await u.call('POST', '/api/posts', { mediaUrl: `https://${h}/m/p/abcdefghij123`, mediaType: 'image' });
      assert.equal(r.status, 200);
      assert.equal(r.data.post.mediaUrl, '/m/p/abcdefghij123');
    }
    await u.call('POST', '/api/posts', { mediaUrl: cld, mediaType: 'image' });
    // PostgreSQL のテストは同じDBを他のテストと共有するので、自分の投稿だけを見る
    const urls = (await u.call('GET', '/api/posts')).data.filter(p => p.authorId === u.userId).map(p => p.mediaUrl).sort();
    assert.deepEqual(urls, ['/m/p/abcdefghij123', '/m/p/abcdefghij123', cld]);
  } finally { S.stop(); }
});
