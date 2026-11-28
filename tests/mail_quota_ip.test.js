// 1つのIPから別々のアドレスへメールを送らせ続けて、全体の枠を使い切れないこと
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, sleep } = require('./helpers');
const { startSmtpSink } = require('./smtp_sink');

const PW = () => 'Vq8!mZ' + Math.random().toString(36).slice(2, 8) + 'xL2';
const rndName = p => `${p}_${Math.random().toString(36).slice(2, 10)}@example.com`;

test('再設定メールは、頼んだIPごとに1日の上限がある。別のIPからは届く', async () => {
  // PostgreSQL では全テストが同じDBを使うので、ほかのテストが使った全体の枠を先に空にしておく
  if (process.env.TEST_DATABASE_URL) {
    const { Client } = require('pg'); const c = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await c.connect(); await c.query(`DELETE FROM auth_misses WHERE key = 'mailall' OR key LIKE 'mailip:%'`).catch(() => {}); await c.end();
  }
  const smtp = await startSmtpSink();
  const S = await startServer({ ...smtp.env, EMAIL_CODE_COOLDOWN_MS: '1', MAIL_PER_IP_MAX: '3' });
  try {
    // 別々のIPで4人を登録する(登録の確認メールはそれぞれのIPで数える)
    const names = [];
    for (let i = 0; i < 4; i++) {
      const u = rndName('mq' + i);
      const r = await S.req('POST', '/api/auth/register', { body: { username: u, password: PW(), displayName: 'M', realName: '山田 太郎' } });
      assert.equal(r.status, 200);
      names.push(u);
    }
    await sleep(400);
    const before = smtp.mails.length;
    // 1つのIPから4人分の再設定を頼む。応答はどれも同じ
    for (const u of names) {
      const r = await S.req('POST', '/api/auth/forgot-password', { ip: '198.51.100.20', body: { username: u } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.data, { ok: true });
    }
    await sleep(600);
    assert.equal(smtp.mails.length - before, 3, '1つのIPから上限を超えて送れた');
    // 別のIPからなら、残りの人にも届く
    await S.req('POST', '/api/auth/forgot-password', { ip: '198.51.100.21', body: { username: names[3] } });
    await sleep(600);
    assert.equal(smtp.mails.length - before, 4);
  } finally { await S.stop(); await smtp.close(); }
});
