// utils/clientIp.js
// 利用者の本当のIPを1か所で決める(回数制限・ログイン失敗のロック・WebSocketの接続数に使う)。
//
// brochat.org は Cloudflare を通って Render に届く。この時 Express の req.ip(trust proxy 1)は
// 利用者ではなく Cloudflare の中継サーバーのIPになり、たくさんの利用者が同じIPとして数えられていた。
// そのせいで、IPごとの上限(ログイン15分100回など)を誰か1人が使い切ると、同じ中継を通る全員が
// ログインできなくなり、狙った人のアカウントを「同じIPからの失敗」としてロックすることもできた。
//
// 直前の相手が Cloudflare のIP帯の時だけ、Cloudflare が付ける CF-Connecting-IP を使う。
// それ以外(onrender.com に直接来た等)では、このヘッダーは誰でも書けるので信じない。
// Cloudflare のIP帯: https://www.cloudflare.com/ips/ (変わることはまれ。変わったらここを足す)
const net = require('net');

const CF_V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
const CF_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32'];

const cloudflare = new net.BlockList();
for (const c of CF_V4) { const [a, p] = c.split('/'); cloudflare.addSubnet(a, Number(p), 'ipv4'); }
for (const c of CF_V6) { const [a, p] = c.split('/'); cloudflare.addSubnet(a, Number(p), 'ipv6'); }

function normalize(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:') && net.isIPv4(s.slice(7))) s = s.slice(7);
  return s;
}

function isCloudflare(ip) {
  const s = normalize(ip);
  const fam = net.isIP(s);
  if (!fam) return false;
  try { return cloudflare.check(s, fam === 4 ? 'ipv4' : 'ipv6'); } catch (e) { return false; }
}

// Render の中の通り道(内部のアドレス)。ネットの外からは来られない番号なので、ここに来た値は利用者ではない。
// Render は 利用者 → Render入口(Cloudflare) → Render内部の中継(10.x) → アプリ の順で渡し、
// X-Forwarded-For の末尾に内部の中継の 10.x を足す。以前は trust proxy 1 で「末尾の1つ」を利用者としていたので、
// 全員が同じ 10.x になり、セッションの接続元もIPごとの回数制限も役に立っていなかった。
const internal = new net.BlockList();
internal.addSubnet('10.0.0.0', 8, 'ipv4');
internal.addSubnet('172.16.0.0', 12, 'ipv4');
internal.addSubnet('192.168.0.0', 16, 'ipv4');
internal.addSubnet('100.64.0.0', 10, 'ipv4'); // キャリアの共有アドレス帯(Render内部でも使われうる)
internal.addSubnet('127.0.0.0', 8, 'ipv4');
internal.addSubnet('169.254.0.0', 16, 'ipv4');
internal.addSubnet('fc00::', 7, 'ipv6');
internal.addSubnet('fe80::', 10, 'ipv6');
internal.addAddress('::1', 'ipv6');

function isInternal(ip) {
  const s = normalize(ip);
  const fam = net.isIP(s);
  if (!fam) return false;
  try { return internal.check(s, fam === 4 ? 'ipv4' : 'ipv6'); } catch (e) { return false; }
}

// peer: プロキシを信じた上での直前の相手(Express の req.ip と同じもの)
function resolve(peer, headers) {
  const p = normalize(peer);
  if (isCloudflare(p)) {
    const cf = normalize(headers && headers['cf-connecting-ip']);
    if (net.isIP(cf)) return cf;
  }
  return p;
}

// 接続の相手(socket)と X-Forwarded-For から、利用者のIPを決める。
// 右(アプリに近い側)から見て、内部のアドレスは飛ばし、最初に出てきた外のアドレスを「入口が見た相手」とする。
// 左側は利用者が好きに書けるので、外のアドレスが1つ見つかったらそれより左は見ない。
// 入口が Cloudflare なら、Cloudflare が必ず上書きする CF-Connecting-IP を使う(resolve)。
// 外のアドレスが1つも無い時(X-Forwarded-For が付かない内部からの接続)は、
// 接続の相手が内部なら CF-Connecting-IP を、それも無ければ接続の相手をそのまま使う。
function fromParts(socketAddr, xffHeader, headers) {
  const sock = normalize(socketAddr);
  const hops = String(xffHeader || '').split(',').map(v => normalize(v)).filter(Boolean);
  hops.push(sock);
  for (let i = hops.length - 1; i >= 0; i--) {
    const h = hops[i];
    if (!net.isIP(h)) return resolve(sock, headers); // 壊れた値の時は、それより左を信じない
    if (!isInternal(h)) return resolve(h, headers);
  }
  if (isInternal(sock)) {
    const cf = normalize(headers && headers['cf-connecting-ip']);
    if (net.isIP(cf) && !isInternal(cf)) return cf;
  }
  return sock;
}

// 起動後の最初の数件だけ、X-Forwarded-For の形(IPそのものは出さない)をログに残す。
// 本番で「どの位置に利用者のIPがあるか」が変わった時に、ログから確かめられるように
let shapeLogs = 0;
function logShape(socketAddr, xffHeader, headers, resolved) {
  if (shapeLogs >= 3 || process.env.NODE_ENV === 'test') return;
  shapeLogs++;
  const kind = (ip) => { const s = normalize(ip); if (!net.isIP(s)) return 'bad'; if (isInternal(s)) return 'int'; if (isCloudflare(s)) return 'cf'; return 'pub'; };
  const hops = String(xffHeader || '').split(',').map(v => v.trim()).filter(Boolean).map(kind);
  console.log(`[clientIp] xff=${hops.join(',') || '-'} socket=${kind(socketAddr)} cfHeader=${headers && headers['cf-connecting-ip'] ? 'yes' : 'no'} resolved=${kind(resolved)}`);
}

function fromHeaders(socketAddr, headers) {
  const xff = headers && headers['x-forwarded-for'];
  const ip = fromParts(socketAddr, Array.isArray(xff) ? xff.join(',') : xff, headers);
  logShape(socketAddr, Array.isArray(xff) ? xff.join(',') : xff, headers, ip);
  return ip;
}

// Express用: 以降の req.ip を利用者のIPにする(express-rate-limit・accountGuard などはそのまま req.ip を読む)
function middleware(req, res, next) {
  const ip = fromHeaders(req.socket && req.socket.remoteAddress, req.headers) || req.ip;
  if (ip && ip !== req.ip) Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
  next();
}

module.exports = { resolve, fromParts, fromHeaders, isCloudflare, isInternal, middleware };
