// テスト用の小道具: サーバーを別プロセスで立ち上げて、APIを叩く。
// - TEST_DATABASE_URL があれば PostgreSQL(本番と同じ)、無ければ一時ファイルの SQLite で動かす
// - 登録の回数制限(1時間に5回/IP)に引っかからないよう、ユーザーごとに別の IP(X-Forwarded-For)を名乗る
//   (10.x などの内部のアドレスは Render の中継として読み飛ばされるので、外のアドレスの 11.x を使う)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');

const net = require('net');

const ROOT = path.join(__dirname, '..');

// 空いているポートをOSに選ばせる。決め打ちの番号だと、別のテストファイルの残ったサーバーとぶつかることがあった
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// opts.dbFile: 前のサーバーと同じSQLiteファイルを使う(環境変数を変えて再起動するテスト用)
async function startServer(extraEnv = {}, opts = {}) {
  const port = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brochat-test-'));
  const dbFile = opts.dbFile || path.join(tmp, 'test.sqlite');
  const env = {
    ...process.env,
    PORT: String(port),
    JWT_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    NODE_ENV: 'test',
    // 既存のテストは招待コード無しで利用者を作る。招待コード必須の動きは signup_invite.test.js で確かめる
    SIGNUP_REQUIRES_INVITE: '0',
    // 同じく、既存のテストは承認なしですぐ使える利用者を作る。承認制の動きは approval.test.js で確かめる
    SIGNUP_REQUIRES_APPROVAL: '0',
    ...extraEnv,
  };
  delete env.DATABASE_URL;
  if (process.env.TEST_DATABASE_URL) env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  else env.SQLITE_FILE = dbFile;
  // 本番用の秘密は子プロセスに渡さない
  for (const k of ['ADMIN_API_KEY', 'CLAUDE_FEED_KEY', 'FIREBASE_SERVICE_ACCOUNT', 'VAPID_PRIVATE_KEY', 'SMTP_PASS', 'RESEND_API_KEY']) {
    if (!(k in extraEnv)) delete env[k];
  }

  const proc = spawn(process.execPath, ['index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });

  const base = `http://127.0.0.1:${port}`;
  // CIの混んだ時は起動が遅れることがあるので長めに待つ。1回の確認は2秒で切り上げる
  const deadline = Date.now() + 45000;
  let lastHealth = '';
  for (;;) {
    if (proc.exitCode !== null) throw new Error('server exited:\n' + log);
    try {
      const r = await fetch(base + '/health', { signal: AbortSignal.timeout(2000) });
      if (r.ok) break;
      lastHealth = 'status ' + r.status;
    } catch (e) { lastHealth = String((e && e.cause && e.cause.code) || (e && e.name) || e); }
    if (Date.now() > deadline) { proc.kill(); throw new Error(`server did not start (port ${port}, last /health: ${lastHealth}):\n` + log); }
    await new Promise(r => setTimeout(r, 200));
  }

  let ipSeq = 1;
  const nextIp = () => `11.${Math.floor(Math.random() * 200)}.${(ipSeq >> 8) & 255}.${ipSeq++ & 255}`;

  // 待ちが長いテストの後、サーバーが閉じた keep-alive の接続を使い回して落ちることがある。その時だけ1回やり直す
  async function req(method, p, opts = {}) {
    try { return await req0(method, p, opts); } catch (e) {
      if (e && e.cause && e.cause.code === 'UND_ERR_SOCKET') return req0(method, p, opts);
      throw e;
    }
  }
  async function req0(method, p, { token, body, ip } = {}) {
    const res = await fetch(base + p, {

      method,
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip || nextIp(),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
  }

  const rnd = () => Math.random().toString(36).slice(2, 8);
  async function user(displayName = 'User') {
    const ip = nextIp();
    const username = `t_${rnd()}${rnd()}@example.com`;
    const password = 'Vq8!mZ' + rnd() + 'xL2';
    const r = await req('POST', '/api/auth/register', { ip, body: { username, password, displayName, realName: '山田 太郎' } });
    if (r.status !== 200 || !r.data || !r.data.token) throw new Error('register failed: ' + JSON.stringify(r));
    const u = { ...r.data, username, password, ip };
    u.call = (method, p, body) => req(method, p, { token: u.token, body, ip });
    return u;
  }

  async function befriend(a, b) {
    const r1 = await a.call('POST', '/api/friends/request', { targetUserIdCode: b.userIdCode });
    if (r1.status !== 200) throw new Error('request failed ' + JSON.stringify(r1));
    const pend = await b.call('GET', '/api/friends/pending');
    const f = pend.data.find(p => p.userId === a.userId);
    const r2 = await b.call('POST', '/api/friends/accept', { friendshipId: f.friendshipId });
    if (r2.status !== 200) throw new Error('accept failed ' + JSON.stringify(r2));
  }

  // WebSocket で接続して認証まで済ませる。受け取ったメッセージは msgs に溜まる
  function connect(u) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'x-forwarded-for': u.ip } });
      const msgs = [];
      ws.on('message', raw => {
        let d; try { d = JSON.parse(raw.toString()); } catch (_) { return; }
        msgs.push(d);
        if (d.type === 'auth_ok') resolve({ ws, msgs, send: o => ws.send(JSON.stringify(o)), close: () => ws.close() });
        if (d.type === 'auth_error') reject(new Error('ws auth failed'));
      });
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: u.token })));
      ws.on('error', reject);
      setTimeout(() => reject(new Error('ws timeout')), 8000);
    });
  }

  // keepDb: SQLiteファイルを消さずに止める(同じDBで再起動するため)
  function stop(keepDb) {
    return new Promise(resolve => {
      proc.once('exit', () => {
        if (!keepDb && !opts.dbFile) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} }
        resolve();
      });
      proc.kill();
      setTimeout(resolve, 3000);
    });
  }

  return { base, req, user, befriend, connect, stop, dbFile, log: () => log };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = { startServer, sleep };
