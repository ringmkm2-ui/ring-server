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

// peer: プロキシを信じた上での直前の相手(Express の req.ip と同じもの)
function resolve(peer, headers) {
  const p = normalize(peer);
  if (isCloudflare(p)) {
    const cf = normalize(headers && headers['cf-connecting-ip']);
    if (net.isIP(cf)) return cf;
  }
  return p;
}

// Express用: 以降の req.ip を利用者のIPにする(express-rate-limit・accountGuard などはそのまま req.ip を読む)
function middleware(req, res, next) {
  const peer = req.ip; // trust proxy 1 で求めた値(Expressの元の getter)
  const ip = resolve(peer, req.headers);
  if (ip && ip !== peer) Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
  next();
}

module.exports = { resolve, isCloudflare, middleware };
