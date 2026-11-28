// utils/mailQuota.js
// メールを送ってよいかの判定。登録と再送は「他人のアドレスを入れるだけ」で相手にメールが届くので、
// 第三者へのメール爆撃と、送信枠(Resend)の使い切りの両方に使えた。
// 宛先ごとの上限と、サーバー全体の上限を置く。超えた時の扱いは呼び出し側で決める。
const { consume, refund, sha } = require('./attemptLimit');

const DAY_MS = 24 * 3600 * 1000;
const PER_ADDRESS = 5;
const globalMax = () => Number(process.env.MAIL_DAILY_MAX) || 300;
// 登録・再送は未登録のアドレスにも送れるので、ここで全体の枠を使い切らせない。
// 残りの2割はパスワード再設定とゲストの設定のために取っておく(こちらは登録済みの人にしか届かないか、ログインが要る)
const SIGNUP_SHARE = 0.8;

// 頼んだ側のIPごとの1日の上限。これが無いと、1人が別々のアドレスを入れ続けるだけで全体の枠を使い切り、
// 全員のパスワード再設定メールを止められた。IPv6 はアドレスを変えて回避できないよう /56 単位で数える
// 登録は学校など1つの回線から大勢が作ることがあるので多めにし、再設定は少なめにする。
// ゲストのメール設定(guest)はログインが要り、ゲストごとの上限もあるうえ、教室で1クラス全員が同じ回線から
// 設定することがあるので、さらに多めにする
const PER_IP = { signup: 30, guest: 60, account: 10 };
const perIpMax = kind => Number(process.env.MAIL_PER_IP_MAX) || PER_IP[kind] || PER_IP.account;

// kind: 'signup'(登録・認証コードの再送) / 'guest'(ゲストのメール設定) / 'account'(再設定など)。ip: 頼んだ側のIP(分かる時)。送ってよければ true
async function takeMailQuota(to, kind = 'account', ip = null) {
  const max = globalMax();
  const limit = kind === 'signup' ? Math.max(1, Math.floor(max * SIGNUP_SHARE)) : max;
  const ipKey = ip ? `mailip:${kind === 'signup' ? 's' : kind === 'guest' ? 'g' : 'a'}:` + require('express-rate-limit').ipKeyGenerator(String(ip)) : null;
  if (ipKey && !(await consume(ipKey, perIpMax(kind), DAY_MS))) return false;
  if (!(await consume('mailall', limit, DAY_MS))) {
    if (ipKey) await refund(ipKey);
    return false;
  }
  if (await consume('mailto:' + sha(String(to).toLowerCase()), PER_ADDRESS, DAY_MS)) return true;
  // 宛先の上限で送らなかった分は、全体とIPの枠に戻す
  await refund('mailall');
  if (ipKey) await refund(ipKey);
  return false;
}

module.exports = { takeMailQuota };
