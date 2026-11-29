// 取り消したメッセージ・消した投稿のファイルが、置き場所(Cloudinary)からも消えること
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const { startServer, sleep } = require('./helpers');

const SECRET = 'cloud-secret';
let fake, calls = [], S;

before(async () => {
  // 偽の Cloudinary。raw には無く、image にあることにする
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const m = /^\/v1_1\/testcloud\/(raw|image|video)\/destroy$/.exec(req.url);
      const p = Object.fromEntries(new URLSearchParams(body));
      calls.push({ type: m && m[1], p });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ result: m && m[1] === 'image' ? 'ok' : 'not found' }));
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  S = await startServer({
    CLOUDINARY_CLOUD_NAME: 'testcloud', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: SECRET,
    CLOUDINARY_API_BASE: 'http://127.0.0.1:' + fake.address().port,
  });
});
after(async () => { if (S) await S.stop(); if (fake) fake.close(); });

const waitCalls = async n => { for (let i = 0; i < 50 && calls.length < n; i++) await sleep(100); };
const okSig = p => {
  const { api_key, signature, signature_algorithm, ...rest } = p;
  const s = Object.keys(rest).sort().map(k => `${k}=${rest[k]}`).join('&');
  return signature === crypto.createHash('sha256').update(s + SECRET).digest('hex');
};

test('取り消したDMの画像は Cloudinary から消える(正しい署名で、種類を順に試す)', async () => {
  calls = [];
  const a = await S.user('McA'); const b = await S.user('McB');
  await S.befriend(a, b);
  const pid = `brochat/dm/${a.userId}_${b.userId}/f1`;
  const sent = await a.call('POST', '/api/messages/send', { recipientId: b.userId, content: JSON.stringify({ text: '', mediaType: 'image', mediaUrl: `https://res.cloudinary.com/testcloud/image/upload/${pid}.png`, mediaPublicId: pid }) });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const id = sent.data.message ? sent.data.message.id : sent.data.id;
  assert.equal((await a.call('POST', '/api/messages/delete', { messageId: id })).status, 200);
  await waitCalls(2);
  assert.deepEqual(calls.map(c => c.type), ['raw', 'image']);
  assert.equal(calls[1].p.public_id, pid);
  assert.ok(calls.every(c => okSig(c.p)), '署名が合っていない');
});

test('別の会話のファイルを本文に書いて取り消しても、消さない', async () => {
  calls = [];
  const a = await S.user('McC'); const b = await S.user('McD'); const c = await S.user('McE');
  await S.befriend(a, b);
  const others = `brochat/dm/${b.userId}_${c.userId}/secret`;
  const sent = await a.call('POST', '/api/messages/send', { recipientId: b.userId, content: JSON.stringify({ text: '', mediaType: 'image', mediaUrl: `https://res.cloudinary.com/testcloud/image/upload/${others}.png`, mediaPublicId: others }) });
  assert.equal(sent.status, 200);
  const id = sent.data.message ? sent.data.message.id : sent.data.id;
  assert.equal((await a.call('POST', '/api/messages/delete', { messageId: id })).status, 200);
  await sleep(800);
  assert.equal(calls.length, 0);
});

test('同じファイルを使う別のメッセージが残っていれば消さない', async () => {
  calls = [];
  const a = await S.user('McF'); const b = await S.user('McG');
  await S.befriend(a, b);
  const pid = `brochat/dm/${a.userId}_${b.userId}/shared`;
  const content = JSON.stringify({ text: '', mediaType: 'image', mediaUrl: `https://res.cloudinary.com/testcloud/image/upload/${pid}.png`, mediaPublicId: pid });
  const m1 = await a.call('POST', '/api/messages/send', { recipientId: b.userId, content });
  await a.call('POST', '/api/messages/send', { recipientId: b.userId, content });
  const id = m1.data.message ? m1.data.message.id : m1.data.id;
  assert.equal((await a.call('POST', '/api/messages/delete', { messageId: id })).status, 200);
  await sleep(800);
  assert.equal(calls.length, 0);
});

test('自分の投稿を消すと、投稿の画像も消える', async () => {
  calls = [];
  const a = await S.user('McP');
  const url = `https://res.cloudinary.com/testcloud/image/upload/v1/brochat/posts/${a.userId}/p1.jpg`;
  const p = await a.call('POST', '/api/posts', { text: 'x', mediaUrl: url, mediaType: 'image' });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal((await a.call('DELETE', '/api/posts/' + p.data.post.id)).status, 200);
  await waitCalls(2);
  assert.equal(calls.find(c => c.type === 'image').p.public_id, `brochat/posts/${a.userId}/p1`);
});
