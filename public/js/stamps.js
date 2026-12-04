// stamps.js
// スタンプ。画像ファイルは使わず、全部この中のSVGで描く(絵文字も使わない)。
//
// 送り方: スタンプは「本文が [[stamp:ID]] だけのテキストメッセージ」。
//   新しいメッセージ種別を作らないので、1:1もグループも今のE2E暗号のまま通る(サーバーは中身を知らなくていい)。
//   古いバージョンの端末だと [[stamp:ok]] という文字がそのまま見えるだけで、壊れはしない。
//
// 自作スタンプ: ID が "c1.<データ>"(部品・文字・手描き)か "c2.<データ>"(写真入り)のもの。
//   形・色・目・口・飾り・文字・手描きの線・写真(小さなJPEGと切り抜きの輪郭)を、
//   全部メッセージ本文の中に入れて送る(画像のアップロードもサーバーの保存もいらない。E2Eのまま)。
//   受け取った側は同じ部品で描き直すだけ。中身は読む時に全部検査し、決まった値以外は描かない。
//   <データ> は c1 が 0-9 と a-z の一部(32文字)、c2 が英数字の一部と -_.~!,(64文字)。どちらも f F p P を使わない。
//   禁止語フィルタ(public/js/profanity.js / utils/moderation.js)は英字を詰めて f…ck / ph…ck を探すので、
//   f と p が無ければ、でたらめな並びが偶然引っかかって誤BAN・伏せ字で壊れることが起きない。
//
//   BroStamps.encode(id)            -> '[[stamp:ok]]'   (自作の "c1.…" もそのまま渡せる)
//   BroStamps.parse(text)           -> 'ok' | 'c1.…' | null   (本文がスタンプ1個だけの時だけ。知らない・壊れたIDはnull)
//   BroStamps.label(id)             -> 'OK'          (一覧・返信引用に出す名前。自作は書いた文字)
//   BroStamps.previewText(text)     -> 'スタンプ: OK' | null   (トーク一覧用。スタンプでなければnull)
//   BroStamps.el(id, px, { tap })   -> <span> (SVG入り。吹き出しなしで置く。tap なら押すと大きく出して「マイスタンプに追加」)
//   BroStamps.openPicker({ onPick(id) })   下から出る選択シート(「最近」「いつもの」「マイスタンプ」。LINEのように1回目で見本、もう1回で送る)
//   BroStamps.openEditor({ id, photo, onSaved(id), onSend(id) })   自作スタンプを作る・直すシート(photo: すぐ写真を選ぶ)
//   BroStamps.openInfo(id)          もらったスタンプを大きく出す
//   BroStamps.isCustom(id) / myList() / recentList() / saveMine(id, replaceId) / removeMine(id)
(function () {
  if (window.BroStamps) return;

  const NS = 'http://www.w3.org/2000/svg';
  const tr = (k, fb) => { try { return (window.i18n && window.i18n.t) ? window.i18n.t(k, fb) : fb; } catch (e) { return fb; } };

  // ---- 部品(目・口・飾り)。全部 viewBox 0 0 120 120 の中で、顔の中心が (60,50) ----
  const INK = '#2b2118';
  const eyes = {
    dot: () => '<circle cx="46" cy="48" r="5" fill="' + INK + '"/><circle cx="74" cy="48" r="5" fill="' + INK + '"/>',
    wide: () => '<circle cx="46" cy="47" r="8" fill="#fff" stroke="' + INK + '" stroke-width="3"/><circle cx="74" cy="47" r="8" fill="#fff" stroke="' + INK + '" stroke-width="3"/><circle cx="46" cy="48" r="3" fill="' + INK + '"/><circle cx="74" cy="48" r="3" fill="' + INK + '"/>',
    happy: () => '<path d="M38 52q8-12 16 0M66 52q8-12 16 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    closed: () => '<path d="M38 49q8 8 16 0M66 49q8 8 16 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    flat: () => '<path d="M39 48h14M67 48h14" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    angry: () => '<circle cx="46" cy="50" r="4.5" fill="' + INK + '"/><circle cx="74" cy="50" r="4.5" fill="' + INK + '"/><path d="M36 38l18 6M84 38l-18 6" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    tear: () => '<path d="M38 46q8 10 16 0M66 46q8 10 16 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/><path d="M46 56q-5 8 0 12q5-4 0-12zM74 56q-5 8 0 12q5-4 0-12z" fill="#7cc4ff"/>',
    star: () => '<path d="M46 38l3.2 6.6 7.2 1-5.2 5 1.3 7.2L46 54.4l-6.5 3.4 1.3-7.2-5.2-5 7.2-1zM74 38l3.2 6.6 7.2 1-5.2 5 1.3 7.2L74 54.4l-6.5 3.4 1.3-7.2-5.2-5 7.2-1z" fill="#fff" stroke="' + INK + '" stroke-width="2.4" stroke-linejoin="round"/>',
    heart: () => '<path d="M46 58c-9-6-12-10-12-14a6 6 0 0 1 12-1 6 6 0 0 1 12 1c0 4-3 8-12 14zM74 58c-9-6-12-10-12-14a6 6 0 0 1 12-1 6 6 0 0 1 12 1c0 4-3 8-12 14z" fill="#ff5a7a" stroke="' + INK + '" stroke-width="2.4" stroke-linejoin="round"/>',
    wink: () => '<circle cx="46" cy="48" r="5" fill="' + INK + '"/><path d="M66 50q8-9 16 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    dizzy: () => '<path d="M40 42l12 12M52 42l-12 12M68 42l12 12M80 42l-12 12" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    shades: () => '<path d="M32 42h56" stroke="' + INK + '" stroke-width="4" stroke-linecap="round"/><path d="M34 42h22q0 14-11 14t-11-14zM64 42h22q0 14-11 14t-11-14z" fill="' + INK + '"/><path d="M39 45l5-1M69 45l5-1" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".7"/>',
  };
  const mouths = {
    smile: () => '<path d="M50 66q10 9 20 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    grin: () => '<path d="M46 62h28q0 14-14 14t-14-14z" fill="#8a2b2b" stroke="' + INK + '" stroke-width="3.5" stroke-linejoin="round"/><path d="M52 71q8 5 16 0q-8-3-16 0z" fill="#ff8f9f"/>',
    flat: () => '<path d="M52 69h16" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    frown: () => '<path d="M50 72q10-9 20 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/>',
    o: () => '<ellipse cx="60" cy="69" rx="6" ry="8" fill="#8a2b2b" stroke="' + INK + '" stroke-width="3.5"/>',
    wavy: () => '<path d="M46 69q4-5 8 0t8 0t8 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>',
    wail: () => '<path d="M48 64h24q0 14-12 14t-12-14z" fill="#8a2b2b" stroke="' + INK + '" stroke-width="3.5" stroke-linejoin="round"/>',
    tongue: () => '<path d="M50 65q10 8 20 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round"/><path d="M57 68v5a5 5 0 0 0 10 0v-6" fill="#ff7a8a" stroke="' + INK + '" stroke-width="3" stroke-linejoin="round"/>',
    cat: () => '<path d="M48 66q6 6 12 0q6 6 12 0" fill="none" stroke="' + INK + '" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>',
    teeth: () => '<rect x="46" y="62" width="28" height="12" rx="4" fill="#fff" stroke="' + INK + '" stroke-width="3.5"/><path d="M53 62v12M60 62v12M67 62v12" stroke="' + INK + '" stroke-width="2"/>',
  };
  const extras = {
    blush: () => '<ellipse cx="35" cy="62" rx="7" ry="4.5" fill="#ff6b81" opacity=".45"/><ellipse cx="85" cy="62" rx="7" ry="4.5" fill="#ff6b81" opacity=".45"/>',
    sweat: () => '<path d="M92 28q-6 10 0 14q6-4 0-14z" fill="#7cc4ff" stroke="#3d8fd1" stroke-width="2"/>',
    zzz: () => '<g fill="' + INK + '" font-family="Arial,sans-serif" font-weight="800"><text x="88" y="26" font-size="16">Z</text><text x="99" y="16" font-size="11">z</text></g>',
    vein: () => '<path d="M84 22l6 4M90 22l-6 4M87 18v12M81 26h12" fill="none" stroke="#e8352e" stroke-width="3.4" stroke-linecap="round"/>',
    question: () => '<text x="92" y="30" font-size="26" font-weight="800" font-family="Arial,sans-serif" fill="' + INK + '">?</text>',
    sun: () => '<g stroke="#ffb800" stroke-width="4" stroke-linecap="round"><path d="M96 12v8M96 38v8M83 29h8M101 29h8M87 20l5 5M105 20l-5 5M87 38l5-5M105 38l-5-5"/></g><circle cx="96" cy="29" r="7" fill="#ffd54a"/>',
    spark: () => '<path d="M96 14v14M89 21h14" stroke="#ffb800" stroke-width="4" stroke-linecap="round"/><path d="M22 20v10M17 25h10" stroke="#ffb800" stroke-width="3.4" stroke-linecap="round"/>',
    hands: () => '<path d="M30 78q-8-2-8 6t10 6M90 78q8-2 8 6t-10 6" fill="none" stroke="' + INK + '" stroke-width="3.4" stroke-linecap="round"/>',
    exclaim: () => '<path d="M98 10l-2 18" stroke="#e8352e" stroke-width="5" stroke-linecap="round"/><circle cx="95.4" cy="35" r="3" fill="#e8352e"/>',
    music: () => '<path d="M92 34V14l14-4v20" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linejoin="round"/><ellipse cx="89" cy="34" rx="4.5" ry="3.5" fill="' + INK + '"/><ellipse cx="103" cy="30" rx="4.5" ry="3.5" fill="' + INK + '"/>',
    hearts: () => '<path d="M98 30c-6-4-8-7-8-9.5a4 4 0 0 1 8-.7 4 4 0 0 1 8 .7c0 2.5-2 5.5-8 9.5zM20 26c-4.5-3-6-5-6-7a3 3 0 0 1 6-.5 3 3 0 0 1 6 .5c0 2-1.5 4-6 7z" fill="#ff5a7a"/>',
    ears: () => '<path d="M26 34l2-24 18 12M94 34l-2-24-18 12" fill="BODY" stroke="' + INK + '" stroke-width="3.6" stroke-linejoin="round"/>',
    crown: () => '<path d="M42 16l6 10 12-14 12 14 6-10 2 18H40z" fill="#ffd54a" stroke="' + INK + '" stroke-width="3" stroke-linejoin="round"/>',
    tears: () => '<path d="M40 56q-4 14 2 26M80 56q4 14-2 26" fill="none" stroke="#7cc4ff" stroke-width="6" stroke-linecap="round" opacity=".9"/>',
  };

  // [id, 表示名, 体の色, 目, 口, 飾り(配列)]
  const DEFS = [
    ['ok', 'OK', '#ffd45e', 'happy', 'grin', ['spark']],
    ['ryokai', '了解', '#9bd8ff', 'dot', 'smile', []],
    ['thanks', 'ありがとう', '#ffc2a8', 'happy', 'smile', ['blush']],
    ['sorry', 'ごめん', '#c8d0ff', 'tear', 'frown', ['sweat']],
    ['wakaran', 'わからん', '#d9d2c5', 'dot', 'wavy', ['question']],
    ['majika', 'まじか', '#ffd45e', 'wide', 'o', []],
    ['yabai', 'やばい', '#ffb4b4', 'wide', 'wavy', ['sweat']],
    ['warai', '笑', '#ffe27a', 'happy', 'grin', []],
    ['nemui', 'ねむい', '#c9b8f5', 'flat', 'flat', ['zzz']],
    ['otsukare', 'おつかれ', '#b8e6c1', 'closed', 'smile', ['sweat']],
    ['iine', 'いいね', '#ffe27a', 'star', 'grin', ['spark']],
    ['ha', 'は？', '#ff9f80', 'angry', 'flat', ['vein']],
    ['fuzake', 'ふざけんな', '#ff8a8a', 'angry', 'frown', ['vein']],
    ['naku', 'うえーん', '#a8d8ff', 'tear', 'wail', []],
    ['suki', 'すき', '#ffc2d4', 'heart', 'smile', ['blush']],
    ['oyasumi', 'おやすみ', '#b6c4ff', 'closed', 'smile', ['zzz']],
    ['ohayo', 'おはよう', '#fff0a0', 'dot', 'smile', ['sun']],
    ['matte', 'まって', '#e2e2e2', 'dot', 'flat', ['sweat', 'hands']],
  ];
  // 素のオブジェクトだと [[stamp:constructor]] や __proto__ で Object.prototype の中身が引けてしまい、
  // そのメッセージがあるトークを開くたびに描画が例外で止まった。継承の無い入れ物にする
  const BY_ID = Object.create(null);
  DEFS.forEach(d => { BY_ID[d[0]] = d; });

  // ---- 体の形(自作用)。顔の部品が乗る範囲はどれも同じ ----
  const SHAPES = {
    blob: c => '<path d="M60 12c26 0 46 14 46 38 0 22-18 38-46 38S14 72 14 50C14 26 34 12 60 12z" fill="' + c + '" stroke="' + INK + '" stroke-width="3.6" stroke-linejoin="round"/>',
    circle: c => '<circle cx="60" cy="50" r="41" fill="' + c + '" stroke="' + INK + '" stroke-width="3.6"/>',
    square: c => '<rect x="15" y="9" width="90" height="82" rx="20" fill="' + c + '" stroke="' + INK + '" stroke-width="3.6"/>',
    heart: c => '<path d="M60 94C28 74 12 58 12 38 12 22 24 10 39 10c9 0 16 5 21 12 5-7 12-12 21-12 15 0 27 12 27 28 0 20-16 36-48 56z" fill="' + c + '" stroke="' + INK + '" stroke-width="3.6" stroke-linejoin="round"/>',
    bubble: c => '<path d="M24 10h72a14 14 0 0 1 14 14v50a14 14 0 0 1-14 14H58l-16 12 3-12H24a14 14 0 0 1-14-14V24a14 14 0 0 1 14-14z" fill="' + c + '" stroke="' + INK + '" stroke-width="3.6" stroke-linejoin="round"/>',
    burst: c => '<path d="M60 4l10 16 18-8 0 19 19 4-11 15 11 15-19 4 0 19-18-8-10 16-10-16-18 8 0-19-19-4 11-15-11-15 19-4 0-19 18 8z" fill="' + c + '" stroke="' + INK + '" stroke-width="3.4" stroke-linejoin="round"/>',
    none: () => '',
  };
  const SHINE = { blob: 1, circle: 1, square: 1 };
  const SHAPE_NAMES = { blob: 'ぷにぷに', circle: 'まる', square: 'しかく', heart: 'ハート', bubble: 'ふきだし', burst: 'ギザギザ', none: 'なし' };

  // データの中では名前ではなく番号で持つ。番号は送った後も意味が変わってはいけないので、
  // 並びは変えず、増やす時は末尾に足すこと(目・口・飾りの 0 は「なし」)
  const SHAPE_KEYS = ['blob', 'circle', 'square', 'heart', 'bubble', 'burst', 'none'];
  const EYE_KEYS = ['dot', 'wide', 'happy', 'closed', 'flat', 'angry', 'tear', 'star', 'heart', 'wink', 'dizzy', 'shades'];
  const MOUTH_KEYS = ['smile', 'grin', 'flat', 'frown', 'o', 'wavy', 'wail', 'tongue', 'cat', 'teeth'];
  const EXTRA_KEYS = ['blush', 'sweat', 'zzz', 'vein', 'question', 'sun', 'spark', 'hands', 'exclaim', 'music', 'hearts', 'ears', 'crown', 'tears'];

  const MAX_TEXT = 16;        // 文字(コードポイント数)
  const MAX_TEXT_BYTES = 64;  // UTF-8
  const MAX_STROKES = 80;
  const MAX_POINTS = 700;     // 全部の線の点の合計
  const MAX_STROKE_POINTS = 255;
  const MAX_WIDTH = 16;
  // 写真スタンプ(c2)。個人チャットは端末ごとに暗号化して並べるので(端末数×本文)、
  // 本文の上限 64KB に、端末が多い人(相手6台+自分の他の端末5台=11台)でも収まるようにする。
  // 中身は全部で 2.8KB 以下 → 本文 約3700文字 → 1台分の暗号文 約5KB × 11台 ≒ 56KB
  const IMG_MAX = 1900;          // JPEGのバイト数
  const CLIP_MAX = 120;          // 切り抜きの輪郭の点の数
  const PHOTO_MAX_STROKES = 20;
  const PHOTO_MAX_POINTS = 200;
  const FRAMES = ['square', 'round', 'circle', 'lasso'];
  const IMG_X = 6, IMG_W = 108;  // 写真を置く場所(viewBox 120 の中。周りは白いふち)

  // ---- 符号(f と p を使わない。上の説明を参照) ----
  // c1 = 32文字(5ビット)、c2 = 64文字(6ビット。写真が入って長いので詰める)。
  // どちらも f F p P を含まない。'[' ']' と空白も使わない([[stamp:…]] の枠を壊さない)
  const ALPHA = '0123456789abcdeghijkmnqrstuvwxyz';
  const ALPHA64 = '0123456789ABCDEGHIJKLMNOQRSTUVWXYZabcdeghijklmnoqrstuvwxyz-_.~!,';
  const idxOf = a => { const m = Object.create(null); for (let i = 0; i < a.length; i++) m[a[i]] = i; return m; };
  const ALPHA_IDX = idxOf(ALPHA), ALPHA64_IDX = idxOf(ALPHA64);
  function benc(bytes, alpha, bits) {
    const mask = (1 << bits) - 1;
    let out = '', buf = 0, n = 0;
    for (let i = 0; i < bytes.length; i++) {
      buf = (buf << 8) | bytes[i]; n += 8;
      while (n >= bits) { n -= bits; out += alpha[(buf >> n) & mask]; }
      buf &= (1 << n) - 1;
    }
    if (n > 0) out += alpha[(buf << (bits - n)) & mask];
    return out;
  }
  function bdec(s, idx, bits) {
    const out = [];
    let buf = 0, n = 0;
    for (let i = 0; i < s.length; i++) {
      const v = idx[s[i]];
      if (v === undefined) return null;
      buf = (buf << bits) | v; n += bits;
      if (n >= 8) { n -= 8; out.push((buf >> n) & 255); }
      buf &= (1 << n) - 1;
    }
    return out;
  }
  const b32enc = b => benc(b, ALPHA, 5), b32dec = s => bdec(s, ALPHA_IDX, 5);
  const b64enc = b => benc(b, ALPHA64, 6), b64dec = s => bdec(s, ALPHA64_IDX, 6);
  function stdBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode.apply(null, bytes.slice(i, i + 4096));
    return btoa(s);
  }

  const utf8enc = s => Array.from(new TextEncoder().encode(s));
  function utf8dec(arr) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(arr)); } catch (e) { return null; }
  }

  const HEX_RE = /^#[0-9a-f]{6}$/;
  const hexToRgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const rgbToHex = (r, g, b) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');

  // 文字: 制御文字・見えない文字・向きを変える文字は落とし、16文字まで
  function cleanText(s) {
    if (typeof s !== 'string') return '';
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, '');
    let cps = Array.from(s);
    if (cps.length > MAX_TEXT) cps = cps.slice(0, MAX_TEXT);
    // UTF-8で64バイトを超える分も落とす(絵文字・外字だらけの時)
    while (cps.length && utf8enc(cps.join('')).length > MAX_TEXT_BYTES) cps.pop();
    return cps.join('').trim();
  }

  // ---- 自作スタンプの中身 <-> ID ----
  // spec: { shape, eyes, mouth, extras[], body:'#rrggbb', ink:'#rrggbb', pos:0(下)|1(真ん中), text,
  //         strokes:[{ c:'#rrggbb', w, p:[x,y,x,y…] }], photo: null | { img:[JPEGのバイト], frame, clip:[x,y,…] } }
  //   線・切り抜きの座標は 0〜240 の整数(画面の 0〜120 を半分刻み)
  // 並び(バイト): 形, 目, 口, 飾り(2), 体の色(3), 文字の色(3), 文字の場所, 文字の長さ, 文字…,
  //   [c2だけ] 写真の長さ(2), JPEG…, ふちの形, 切り抜きの点の数, 点…,
  //   線ごとに: 色(3), 太さ, 点の数, 点…
  function defaultSpec() {
    return { shape: 'blob', eyes: 'dot', mouth: 'smile', extras: [], body: '#ffd45e', ink: INK, pos: 0, text: '', strokes: [], photo: null };
  }
  const isJpeg = a => a.length >= 4 && a[0] === 0xff && a[1] === 0xd8 && a[a.length - 2] === 0xff && a[a.length - 1] === 0xd9;
  const clampPt = v => Math.max(0, Math.min(240, Math.round(v) || 0));

  function encodeSpec(spec) {
    const photo = spec.photo && spec.photo.img && spec.photo.img.length ? spec.photo : null;
    const b = [];
    const si = SHAPE_KEYS.indexOf(spec.shape);
    b.push(si < 0 ? 0 : si);
    b.push(spec.eyes ? EYE_KEYS.indexOf(spec.eyes) + 1 : 0);
    b.push(spec.mouth ? MOUTH_KEYS.indexOf(spec.mouth) + 1 : 0);
    let mask = 0;
    (spec.extras || []).forEach(x => { const i = EXTRA_KEYS.indexOf(x); if (i >= 0) mask |= (1 << i); });
    b.push((mask >> 8) & 255, mask & 255);
    b.push(...hexToRgb(HEX_RE.test(spec.body) ? spec.body : '#ffd45e'));
    b.push(...hexToRgb(HEX_RE.test(spec.ink) ? spec.ink : INK));
    b.push(spec.pos ? 1 : 0);
    const tb = utf8enc(cleanText(spec.text || ''));
    b.push(tb.length, ...tb);
    if (photo) {
      const img = Array.from(photo.img);
      b.push((img.length >> 8) & 255, img.length & 255, ...img);
      const fi = Math.max(0, FRAMES.indexOf(photo.frame));
      const clip = fi === 3 ? (photo.clip || []).slice(0, CLIP_MAX * 2) : [];
      b.push(fi, clip.length >> 1);
      for (let i = 0; i < (clip.length >> 1) * 2; i++) b.push(clampPt(clip[i]));
    }
    const maxS = photo ? PHOTO_MAX_STROKES : MAX_STROKES, maxP = photo ? PHOTO_MAX_POINTS : MAX_POINTS;
    let total = 0;
    for (const st of (spec.strokes || []).slice(0, maxS)) {
      const pts = st.p || [];
      const n = Math.min(Math.floor(pts.length / 2), MAX_STROKE_POINTS, maxP - total);
      if (n < 1) continue;
      total += n;
      b.push(...hexToRgb(HEX_RE.test(st.c) ? st.c : INK));
      b.push(Math.max(1, Math.min(MAX_WIDTH, Math.round(st.w) || 4)));
      b.push(n);
      for (let i = 0; i < n * 2; i++) b.push(clampPt(pts[i]));
    }
    return photo ? 'c2.' + b64enc(b) : 'c1.' + b32enc(b);
  }

  // 読めない・決まりから外れたものは全部 null(描かない)
  function decodeSpec(id) {
    if (typeof id !== 'string') return null;
    const ver = id.slice(0, 3);
    const b = ver === 'c1.' ? b32dec(id.slice(3)) : ver === 'c2.' ? b64dec(id.slice(3)) : null;
    if (!b || b.length < 13) return null;
    let i = 0;
    const shape = SHAPE_KEYS[b[i++]];
    const ei = b[i++], mi = b[i++];
    if (!shape || ei > EYE_KEYS.length || mi > MOUTH_KEYS.length) return null;
    const mask = (b[i++] << 8) | b[i++];
    if (mask >> EXTRA_KEYS.length) return null;
    const body = rgbToHex(b[i++], b[i++], b[i++]);
    const ink = rgbToHex(b[i++], b[i++], b[i++]);
    const pos = b[i++];
    if (pos > 1) return null;
    const tl = b[i++];
    if (tl > MAX_TEXT_BYTES || i + tl > b.length) return null;
    const text = tl ? utf8dec(b.slice(i, i + tl)) : '';
    if (text === null || text !== cleanText(text)) return null;
    i += tl;
    let photo = null;
    if (ver === 'c2.') {
      if (i + 2 > b.length) return null;
      const il = (b[i++] << 8) | b[i++];
      if (il < 4 || il > IMG_MAX || i + il + 2 > b.length) return null;
      const img = b.slice(i, i + il);
      if (!isJpeg(img)) return null;
      i += il;
      const frame = FRAMES[b[i++]];
      const cn = b[i++];
      if (!frame || cn > CLIP_MAX || (frame === 'lasso' ? cn < 3 : cn !== 0) || i + cn * 2 > b.length) return null;
      const clip = b.slice(i, i + cn * 2);
      if (clip.some(v => v > 240)) return null;
      i += cn * 2;
      photo = { img, frame, clip };
    }
    const maxS = photo ? PHOTO_MAX_STROKES : MAX_STROKES, maxP = photo ? PHOTO_MAX_POINTS : MAX_POINTS;
    const strokes = [];
    let total = 0;
    while (i < b.length) {
      if (i + 5 > b.length || strokes.length >= maxS) return null;
      const c = rgbToHex(b[i++], b[i++], b[i++]);
      const w = b[i++], n = b[i++];
      if (w < 1 || w > MAX_WIDTH || n < 1) return null;
      total += n;
      if (total > maxP || i + n * 2 > b.length) return null;
      const p = b.slice(i, i + n * 2);
      if (p.some(v => v > 240)) return null;
      i += n * 2;
      strokes.push({ c, w, p });
    }
    const spec = {
      shape, eyes: ei ? EYE_KEYS[ei - 1] : '', mouth: mi ? MOUTH_KEYS[mi - 1] : '',
      extras: EXTRA_KEYS.filter((_, k) => mask & (1 << k)),
      body, ink, pos, text, strokes, photo,
    };
    // 同じスタンプは1通りの書き方だけ(余りのビット違い等で別のIDにならない。マイスタンプの重なり判定が効くように)
    return encodeSpec(spec) === id ? spec : null;
  }

  const CACHE = new Map();
  function specOf(id) {
    if (CACHE.has(id)) return CACHE.get(id);
    const s = decodeSpec(id);
    if (CACHE.size > 300) CACHE.clear();
    CACHE.set(id, s);
    return s;
  }
  function isCustom(id) { return typeof id === 'string' && (id.slice(0, 3) === 'c1.' || id.slice(0, 3) === 'c2.') && !!specOf(id); }
  function known(id) { return typeof id === 'string' && (!!BY_ID[id] || isCustom(id)); }

  const RE = /^\[\[stamp:([a-z0-9_]{1,24}|c1\.[0-9a-z]{8,3100}|c2\.[0-9A-Za-z_.~!,-]{8,4000})\]\]$/;
  function parse(text) {
    if (typeof text !== 'string') return null;
    const m = RE.exec(text.trim());
    return m && known(m[1]) ? m[1] : null;
  }
  function encode(id) { return known(id) ? '[[stamp:' + id + ']]' : ''; }
  // 自作スタンプの文字は相手が書いたもの。禁止語はここでも伏せる(改造した端末から来ても出さない)
  function customText(s) {
    let t = s.text || '';
    try { if (t && window.BCProfanity && window.BCProfanity.containsBannedWord(t)) t = window.BCProfanity.censor(t); } catch (e) {}
    return t;
  }
  function label(id) {
    const d = BY_ID[id];
    if (d) return tr('stamp_' + id, d[1]);
    const s = isCustom(id) ? specOf(id) : null;
    if (!s) return '';
    return customText(s) || tr('stamp_custom', 'オリジナル');
  }
  function previewText(text) {
    const id = parse(text);
    return id ? tr('stamp_preview', 'スタンプ') + ': ' + label(id) : null;
  }

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FONT = 'system-ui,-apple-system,\'Hiragino Sans\',\'Noto Sans JP\',sans-serif';

  // 文字の大きさ: 幅に収まるように(全角1、半角0.62で数える)
  function fitSize(text, width, max) {
    let w = 0;
    for (const ch of text) w += ch.codePointAt(0) > 0x2e7f ? 1 : 0.62;
    return Math.max(8, Math.min(max, Math.floor(width / Math.max(w, 1))));
  }

  function strokePath(p) {
    const n = p.length / 2;
    const X = k => (p[k * 2] / 2).toFixed(1), Y = k => (p[k * 2 + 1] / 2).toFixed(1);
    if (n === 1) return 'M' + X(0) + ' ' + Y(0) + 'h.01';
    let d = 'M' + X(0) + ' ' + Y(0);
    if (n === 2) return d + 'L' + X(1) + ' ' + Y(1);
    // 点と点の中間を通る2次曲線でなめらかにする
    for (let k = 1; k < n - 1; k++) {
      const mx = ((p[k * 2] + p[k * 2 + 2]) / 4).toFixed(1), my = ((p[k * 2 + 1] + p[k * 2 + 3]) / 4).toFixed(1);
      d += 'Q' + X(k) + ' ' + Y(k) + ' ' + mx + ' ' + my;
    }
    return d + 'L' + X(n - 1) + ' ' + Y(n - 1);
  }

  // 閉じた輪郭(切り抜き)をなめらかに。pts は [x,y,…]、sc を掛けた値が座標
  function closedPath(pts, sc) {
    const n = pts.length >> 1;
    const P = k => [pts[(k % n) * 2] * sc, pts[(k % n) * 2 + 1] * sc];
    const f = v => v.toFixed(1);
    const mid = k => { const a = P(k), b = P(k + 1); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
    const m0 = mid(n - 1);
    let d = 'M' + f(m0[0]) + ' ' + f(m0[1]);
    for (let k = 0; k < n; k++) { const a = P(k), m = mid(k); d += 'Q' + f(a[0]) + ' ' + f(a[1]) + ' ' + f(m[0]) + ' ' + f(m[1]); }
    return d + 'Z';
  }
  function rrect(x, y, w, h, r) {
    const f = v => (+v.toFixed(1));
    return 'M' + f(x + r) + ' ' + f(y) + 'H' + f(x + w - r) + 'A' + f(r) + ' ' + f(r) + ' 0 0 1 ' + f(x + w) + ' ' + f(y + r) +
      'V' + f(y + h - r) + 'A' + f(r) + ' ' + f(r) + ' 0 0 1 ' + f(x + w - r) + ' ' + f(y + h) +
      'H' + f(x + r) + 'A' + f(r) + ' ' + f(r) + ' 0 0 1 ' + f(x) + ' ' + f(y + h - r) +
      'V' + f(y + r) + 'A' + f(r) + ' ' + f(r) + ' 0 0 1 ' + f(x + r) + ' ' + f(y) + 'Z';
  }
  // 写真のふちの形。(x,y)から1辺sizeの正方形の中。lasso の点は sc を掛けた値が座標
  function framePathD(frame, x, y, size, pts, sc) {
    if (frame === 'lasso' && pts && pts.length >= 6) return closedPath(pts, sc);
    if (frame === 'circle') { const r = size / 2; return 'M' + x + ' ' + (y + r) + 'a' + r + ' ' + r + ' 0 1 0 ' + size + ' 0a' + r + ' ' + r + ' 0 1 0 ' + (-size) + ' 0Z'; }
    return rrect(x, y, size, size, size * (frame === 'round' ? 0.2 : 0.06));
  }
  const URI_CACHE = new WeakMap();
  let clipSeq = 0;
  // 写真(LINEのスタンプのように白いふち付き)。JPEGはBase64にして data: で置くだけ(外へ取りに行かない)
  function photoLayer(ph) {
    let uri = URI_CACHE.get(ph);
    if (!uri) { uri = 'data:image/jpeg;base64,' + stdBase64(ph.img); URI_CACHE.set(ph, uri); }
    const d = framePathD(ph.frame, IMG_X, IMG_X, IMG_W, ph.clip, 0.5);
    const cid = 'bstc' + (++clipSeq) + '_' + Math.floor(Math.random() * 1e6);
    return '<path d="' + d + '" fill="#fff" stroke="rgba(0,0,0,.16)" stroke-width="9" stroke-linejoin="round"/>' +
      '<path d="' + d + '" fill="#fff" stroke="#fff" stroke-width="6.5" stroke-linejoin="round"/>' +
      '<clipPath id="' + cid + '"><path d="' + d + '"/></clipPath>' +
      '<image href="' + uri + '" x="' + IMG_X + '" y="' + IMG_X + '" width="' + IMG_W + '" height="' + IMG_W + '" preserveAspectRatio="none" clip-path="url(#' + cid + ')"/>';
  }

  // 自作スタンプのSVGの中身。入る値は decodeSpec で決まった物だけにしてあり、文字は esc を通す
  function customInner(s, liveStroke) {
    let out = '';
    if (s.photo) out += photoLayer(s.photo);
    else {
      // 耳は体の後ろ(頭から生えて見えるように)
      if (s.extras.includes('ears')) out += extras.ears().replace('fill="BODY"', 'fill="' + s.body + '"');
      out += SHAPES[s.shape](s.body);
      if (SHINE[s.shape]) out += '<path d="M32 28q8-9 20-11" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".55"/>';
    }
    if (s.eyes && eyes[s.eyes]) out += eyes[s.eyes]();
    if (s.mouth && mouths[s.mouth]) out += mouths[s.mouth]();
    s.extras.forEach(x => { if (x !== 'ears' && extras[x]) out += extras[x](); });
    const all = liveStroke ? s.strokes.concat([liveStroke]) : s.strokes;
    all.forEach(st => {
      out += '<path d="' + strokePath(st.p) + '" fill="none" stroke="' + st.c + '" stroke-width="' + st.w + '" stroke-linecap="round" stroke-linejoin="round"/>';
    });
    const t = customText(s);
    if (t) {
      const mid = s.pos === 1;
      const fs = fitSize(t, mid ? 108 : 112, mid ? 40 : 18);
      const y = mid ? Math.round(60 + fs * 0.36) : 110;
      out += '<text x="60" y="' + y + '" text-anchor="middle" font-size="' + fs + '" font-weight="800" font-family="' + FONT + '" ' +
        'fill="' + s.ink + '" stroke="' + (s.ink === '#ffffff' ? INK : '#fff') + '" stroke-width="' + (mid ? 6 : 4.5) + '" stroke-linejoin="round" paint-order="stroke">' + esc(t) + '</text>';
    }
    return out;
  }

  // SVG文字列。いつものスタンプはDEFSの固定の値だけ。自作は上の customInner(全部検査済み・文字はエスケープ済み)
  function svgMarkup(id, px) {
    const d = BY_ID[id];
    if (!d) {
      const s = isCustom(id) ? specOf(id) : null;
      if (!s) return '';
      return '<svg xmlns="' + NS + '" viewBox="0 0 120 120" width="' + px + '" height="' + px + '" role="img" aria-label="' + esc(label(id)) + '">' + customInner(s) + '</svg>';
    }
    const body = d[2];
    const cap = label(id).replace(/[<>&"]/g, '');
    const fs = cap.length > 5 ? 13 : cap.length > 3 ? 15 : 18;
    return '<svg xmlns="' + NS + '" viewBox="0 0 120 120" width="' + px + '" height="' + px + '" role="img" aria-label="' + cap + '">' +
      '<path d="M60 12c26 0 46 14 46 38 0 22-18 38-46 38S14 72 14 50C14 26 34 12 60 12z" fill="' + body + '" stroke="' + INK + '" stroke-width="3.6" stroke-linejoin="round"/>' +
      '<path d="M32 28q8-9 20-11" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".55"/>' +
      eyes[d[3]]() + mouths[d[4]]() + d[5].map(x => extras[x]()).join('') +
      '<text x="60" y="110" text-anchor="middle" font-size="' + fs + '" font-weight="800" font-family="' + FONT + '" ' +
      'fill="' + INK + '" stroke="#fff" stroke-width="4.5" stroke-linejoin="round" paint-order="stroke">' + cap + '</text>' +
      '</svg>';
  }
  // opts.tap = true: 押すと大きく出して「マイスタンプに追加」できる(トークの吹き出し用)。
  // 長押し(メニュー)の後の click では開かない
  function el(id, px, opts) {
    const s = document.createElement('span');
    s.className = 'bro-stamp';
    s.dataset.stamp = id;
    s.style.cssText = 'display:inline-block;line-height:0;width:' + (px || 120) + 'px;height:' + (px || 120) + 'px';
    s.innerHTML = svgMarkup(id, px || 120);
    if (opts && opts.tap) {
      s.style.cursor = 'pointer';
      // 吹き出しの長押しメニュー(400ms)・スワイプで返信と重ならないように、短く押して動かさなかった時だけ
      let downAt = 0, dx = 0, dy = 0, moved = false;
      s.addEventListener('pointerdown', e => { downAt = Date.now(); dx = e.clientX; dy = e.clientY; moved = false; });
      s.addEventListener('pointermove', e => { if (downAt && Math.hypot(e.clientX - dx, e.clientY - dy) > 8) moved = true; });
      s.addEventListener('click', e => {
        if (moved || (downAt && Date.now() - downAt > 350)) return;
        e.stopPropagation();
        openInfo(id);
      });
    }
    return s;
  }

  // ---- マイスタンプ・最近(この端末に保存。アカウントごとに分ける) ----
  const MAX_MINE = 100;
  const MAX_RECENT = 24;
  function uidSuffix() {
    let uid = '';
    try { uid = String(window.myUserId || localStorage.getItem('ring_userId') || ''); } catch (e) {}
    return uid ? '_' + uid : '';
  }
  function myKey() { return 'bro_my_stamps_v1' + uidSuffix(); }
  function recentKey() { return 'bro_recent_stamps_v1' + uidSuffix(); }
  function readList(key, max) {
    try {
      const a = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(a) ? a.filter(known).slice(0, max) : [];
    } catch (e) { return []; }
  }
  function myList() { return readList(myKey(), MAX_MINE).filter(isCustom); }
  function recentList() { return readList(recentKey(), MAX_RECENT); }
  function writeMine(list) {
    try { localStorage.setItem(myKey(), JSON.stringify(list.slice(0, MAX_MINE))); return true; } catch (e) { return false; }
  }
  function pushRecent(id) {
    if (!known(id)) return;
    const list = [id].concat(recentList().filter(x => x !== id)).slice(0, MAX_RECENT);
    try { localStorage.setItem(recentKey(), JSON.stringify(list)); } catch (e) {
      // 写真スタンプが続いて入りきらない時は、古い方を落として入れ直す
      try { localStorage.setItem(recentKey(), JSON.stringify(list.slice(0, 8))); } catch (e2) {}
    }
  }
  function saveMine(id, replaceId) {
    if (!isCustom(id)) return false;
    const list = myList();
    const at = replaceId ? list.indexOf(replaceId) : -1;
    const rest = list.filter(x => x !== id && x !== replaceId);
    if (at >= 0) rest.splice(Math.min(at, rest.length), 0, id); else rest.unshift(id);
    return writeMine(rest);
  }
  function removeMine(id) { return writeMine(myList().filter(x => x !== id)); }

  // ---- 選択シート ----
  function css() {
    if (document.getElementById('bro-stamp-css')) return;
    const s = document.createElement('style');
    s.id = 'bro-stamp-css';
    s.textContent =
      '.bstp{--bg:#fff;--fg:#0f172a;--sub:#64748b;--line:rgba(15,23,42,.1);--fld:#eef1f5;--acc:#007aff;position:fixed;inset:0;z-index:20600;display:flex;align-items:flex-end;justify-content:center;font-family:inherit;-webkit-tap-highlight-color:transparent}' +
      'html.dark-mode .bstp{--bg:#1e293b;--fg:#e2e8f0;--sub:#94a3b8;--line:rgba(255,255,255,.1);--fld:#334155;--acc:#3b9bff}' +
      '.bstp-bd{position:absolute;inset:0;background:rgba(0,0,0,.45);opacity:0}' +
      '.bstp-sh{position:relative;width:100%;max-width:520px;height:min(54vh,470px);display:flex;flex-direction:column;background:var(--bg);color:var(--fg);border-radius:18px 18px 0 0;padding:8px 0 calc(10px + env(safe-area-inset-bottom,0px));transform:translate3d(0,100%,0);will-change:transform}' +
      '.bstp.on .bstp-bd{opacity:1;transition:opacity .25s ease}' +
      '.bstp.on .bstp-sh{transform:none;transition:transform .45s cubic-bezier(.2,1.05,.3,1)}' +
      '.bstp.out .bstp-bd{opacity:0;transition:opacity .2s ease}' +
      '.bstp.out .bstp-sh{transform:translate3d(0,100%,0);transition:transform .22s ease-in}' +
      'html.reduce-motion .bstp .bstp-sh,html.reduce-motion .bstp .bstp-bd,html.reduce-motion .bstp-pvc{transition:none!important;animation:none!important}' +
      '@media (prefers-reduced-motion:reduce){.bstp .bstp-sh,.bstp .bstp-bd,.bstp-pvc{transition:none!important;animation:none!important}}' +
      '.bstp-grip{width:36px;height:4px;border-radius:2px;background:var(--line);margin:0 auto 8px;flex:none}' +
      '.bstp-tabs{display:flex;gap:6px;padding:0 14px 8px;flex:none}' +
      '.bstp-mt{flex:1;text-align:center;font-size:16px;font-weight:700;padding:2px 0 4px}' +
      '.bstp-tab{flex:1;min-width:0;min-height:38px;border:0;border-radius:10px;background:var(--fld);color:var(--sub);font:inherit;font-size:13px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:4px;padding:0 6px;white-space:nowrap}' +
      '.bstp-tab span{overflow:hidden;text-overflow:ellipsis}' +
      '.bstp-tab svg{width:16px;height:16px;flex:none}' +
      '.bstp-tab[aria-selected="true"]{background:var(--acc);color:#fff}' +
      '.bstp-g{flex:1;display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:max-content;align-content:start;gap:6px;padding:4px 14px 8px;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}' +
      '.bstp-c{position:relative;min-width:0}' +
      '.bstp-b{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:1;border:0;border-radius:14px;background:transparent;padding:4px;cursor:pointer;color:inherit}' +
      '.bstp-b:active,.bstp-b.sel{background:var(--fld)}' +
      '.bstp-b svg{width:100%;height:100%;display:block;pointer-events:none}' +
      '.bstp-new{flex-direction:column;gap:4px;border:2px dashed var(--line);font:inherit;font-size:13px;font-weight:700;color:var(--sub)}' +
      '.bstp-new svg{width:34%;height:auto}' +
      '.bstp-ed{position:absolute;top:2px;right:2px;width:30px;height:30px;border:0;border-radius:15px;background:var(--bg);color:var(--sub);box-shadow:0 1px 4px rgba(0,0,0,.18);display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}' +
      '.bstp-ed svg{width:15px;height:15px;pointer-events:none}' +
      '.bstp-empty{grid-column:1/-1;align-self:center;text-align:center;font-size:13px;line-height:1.6;color:var(--sub);padding:28px 10px}' +
      '.bstp-c .bstp-empty{padding:0}' +
      // タップした時の見本(LINEのように、もう一度押すと送る)
      '.bstp-pv{position:absolute;left:0;right:0;display:flex;justify-content:center;pointer-events:none}' +
      '.bstp-pv.up{bottom:100%;padding-bottom:12px}' +
      '.bstp-pv.in{padding-top:8px}' +
      '.bstp-pvc{pointer-events:auto;position:relative;background:var(--bg);border-radius:20px;padding:8px 8px 10px;box-shadow:0 10px 36px rgba(0,0,0,.28);display:flex;flex-direction:column;align-items:center;gap:6px;animation:bstpPv .28s cubic-bezier(.2,1.2,.3,1)}' +
      '@keyframes bstpPv{from{opacity:0;transform:scale(.7)}to{opacity:1;transform:none}}' +
      '.bstp-pvs{border:0;background:none;padding:0;cursor:pointer;line-height:0}' +
      '.bstp-pvs svg{width:150px;height:150px;display:block}' +
      '.bstp-send{min-width:150px;min-height:38px;border:0;border-radius:11px;background:var(--acc);color:#fff;font:inherit;font-size:15px;font-weight:700;cursor:pointer}' +
      '.bstp-pvx{position:absolute;top:-8px;right:-8px;width:30px;height:30px;border-radius:15px;border:0;background:var(--fld);color:var(--sub);font-size:18px;line-height:1;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.2)}' +
      '@media (min-width:420px){.bstp-g{grid-template-columns:repeat(4,1fr)}}';
    document.head.appendChild(s);
  }

  const PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
  const PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  const CAMERA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.6"/></svg>';
  const ICON_RECENT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  const ICON_STD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5q3.5 3 7 0"/><path d="M9 10h.01M15 10h.01" stroke-width="3"/></svg>';
  const ICON_MINE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
  const TAB_KEY = 'bro_stamp_tab';

  let cur = null;
  let editorOpen = 0;
  let cropOpen = 0;
  function openPicker(o) {
    o = o || {};
    if (cur) cur.close(true);
    css();
    const prevFocus = document.activeElement;
    const root = document.createElement('div'); root.className = 'bstp';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', tr('stamp_title', 'スタンプ'));
    const bd = document.createElement('div'); bd.className = 'bstp-bd';
    const sh = document.createElement('div'); sh.className = 'bstp-sh';
    const grip = document.createElement('div'); grip.className = 'bstp-grip';
    const tabs = document.createElement('div'); tabs.className = 'bstp-tabs'; tabs.setAttribute('role', 'tablist');
    const g = document.createElement('div'); g.className = 'bstp-g';

    // manage: ホーム画面から開いた時。送らずに、マイスタンプを作る・直すだけ
    const manage = !!o.manage;
    let tab = 'std';
    try { const t = localStorage.getItem(TAB_KEY); if (t === 'mine' || t === 'recent') tab = t; } catch (e) {}
    if (manage) tab = 'mine';
    const tabBtns = {};
    if (manage) {
      const hd = document.createElement('div'); hd.className = 'bstp-mt'; hd.textContent = tr('stamp_tab_mine', 'マイスタンプ');
      tabs.appendChild(hd);
    } else [['recent', ICON_RECENT, tr('stamp_tab_recent', '最近')], ['std', ICON_STD, tr('stamp_tab_std', 'いつもの')], ['mine', ICON_MINE, tr('stamp_tab_mine', 'マイスタンプ')]].forEach(([k, ic, t]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bstp-tab';
      b.innerHTML = ic + '<span>' + esc(t) + '</span>';
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => { tab = k; try { localStorage.setItem(TAB_KEY, k); } catch (e) {} hidePreview(); render(); g.scrollTop = 0; });
      tabBtns[k] = b; tabs.appendChild(b);
    });

    // 見本: 1回目のタップで大きく出し、見本か「送信」を押すと送る(同じスタンプをもう一度押しても送る)
    let pv = null, pvId = null, pvBtn = null;
    function hidePreview() {
      if (pv) { pv.remove(); pv = null; }
      if (pvBtn) pvBtn.classList.remove('sel');
      pvId = null; pvBtn = null;
    }
    function showPreview(id, fromBtn) {
      hidePreview();
      pvId = id; pvBtn = fromBtn; if (fromBtn) fromBtn.classList.add('sel');
      pv = document.createElement('div'); pv.className = 'bstp-pv';
      const c = document.createElement('div'); c.className = 'bstp-pvc';
      const big = document.createElement('button'); big.type = 'button'; big.className = 'bstp-pvs';
      big.innerHTML = svgMarkup(id, 150); big.setAttribute('aria-label', tr('stamp_send', '送信') + ' ' + label(id));
      big.addEventListener('click', () => pick(id));
      const send = document.createElement('button'); send.type = 'button'; send.className = 'bstp-send';
      send.textContent = tr('stamp_send', '送信');
      send.addEventListener('click', () => pick(id));
      const x = document.createElement('button'); x.type = 'button'; x.className = 'bstp-pvx'; x.textContent = '×';
      x.setAttribute('aria-label', tr('close', '閉じる'));
      x.addEventListener('click', hidePreview);
      c.appendChild(big); c.appendChild(send); c.appendChild(x);
      pv.appendChild(c);
      // LINEのようにシートの上(トークの上)に出す。上に場所が無い小さい画面では一覧の上に重ねる
      pv.className = 'bstp-pv up';
      requestAnimationFrame(() => {
        if (!pv) return;
        if (sh.getBoundingClientRect().top < c.offsetHeight + 20) { pv.className = 'bstp-pv in'; pv.style.top = g.offsetTop + 'px'; }
      });
      sh.appendChild(pv);
      try { send.focus({ preventScroll: true }); } catch (e) {}
    }
    function pick(id) {
      pushRecent(id);
      close();
      try { if (o.onPick) o.onPick(id); } catch (e) { console.error(e); }
    }
    function stampBtn(id) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'bstp-b';
      b.setAttribute('aria-label', label(id));
      b.innerHTML = svgMarkup(id, 96);
      if (manage) b.addEventListener('click', () => edit(id));
      else b.addEventListener('click', () => { if (pvId === id) pick(id); else showPreview(id, b); });
      return b;
    }
    function edit(id, photo) {
      hidePreview();
      openEditor({
        id, photo,
        onSaved: () => { render(); try { if (o.onChange) o.onChange(); } catch (e) {} },
        onSend: o.onPick ? nid => pick(nid) : null,
      });
    }
    function empty(t) { const em = document.createElement('div'); em.className = 'bstp-empty'; em.textContent = t; return em; }
    function render() {
      Object.keys(tabBtns).forEach(k => tabBtns[k].setAttribute('aria-selected', String(k === tab)));
      g.textContent = '';
      if (tab === 'std') { DEFS.forEach(d => g.appendChild(stampBtn(d[0]))); return; }
      if (tab === 'recent') {
        const list = recentList();
        if (!list.length) g.appendChild(empty(tr('stamp_recent_empty', '送ったスタンプがここに並びます')));
        list.forEach(id => g.appendChild(stampBtn(id)));
        return;
      }
      [[PLUS, tr('stamp_create', '作る'), tr('stamp_create_title', 'スタンプを作る'), false],
        [CAMERA, tr('stamp_create_photo', '写真で作る'), tr('stamp_create_photo', '写真で作る'), true]].forEach(([ic, t, al, photo]) => {
        const nb = document.createElement('button'); nb.type = 'button'; nb.className = 'bstp-b bstp-new';
        nb.innerHTML = ic + '<span>' + esc(t) + '</span>';
        nb.setAttribute('aria-label', al);
        nb.addEventListener('click', () => edit(null, photo));
        const c0 = document.createElement('div'); c0.className = 'bstp-c'; c0.appendChild(nb); g.appendChild(c0);
      });
      const mine = myList();
      if (!mine.length) {
        const c = document.createElement('div'); c.className = 'bstp-c'; c.style.alignSelf = 'center';
        c.appendChild(empty(tr('stamp_mine_empty', '形・顔・文字を選んだり、指で描いたり、写真を切り抜いたりして作れます')));
        g.appendChild(c);
      }
      mine.forEach(id => {
        const c = document.createElement('div'); c.className = 'bstp-c';
        c.appendChild(stampBtn(id));
        if (manage) { g.appendChild(c); return; } // 押すとそのまま直せるので鉛筆は出さない
        const e = document.createElement('button'); e.type = 'button'; e.className = 'bstp-ed';
        e.innerHTML = PENCIL; e.setAttribute('aria-label', tr('stamp_edit', '編集'));
        e.addEventListener('click', ev => { ev.stopPropagation(); edit(id); });
        c.appendChild(e);
        g.appendChild(c);
      });
    }
    render();
    g.addEventListener('scroll', () => { if (pv) hidePreview(); }, { passive: true });

    sh.appendChild(grip); sh.appendChild(tabs); sh.appendChild(g);
    root.appendChild(bd); root.appendChild(sh);
    document.body.appendChild(root);

    let closed = false;
    function close(now) {
      if (closed) return; closed = true;
      document.removeEventListener('keydown', onKey, true);
      cur = null;
      if (now) { root.remove(); return; }
      root.classList.add('out');
      setTimeout(() => root.remove(), 260);
      try { if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    function onKey(e) {
      if (editorOpen || e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation();
      if (pv) hidePreview(); else close();
    }
    document.addEventListener('keydown', onKey, true);
    bd.addEventListener('click', () => { if (pv) hidePreview(); else close(); });
    cur = { close };
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('on')));
  }

  // ---- もらったスタンプを押した時: 大きく出して「マイスタンプに追加」 ----
  function openInfo(id) {
    if (!known(id) || document.getElementById('bro-stamp-info')) return;
    css(); annCss();
    const custom = isCustom(id);
    const prevFocus = document.activeElement;
    const root = document.createElement('div'); root.className = 'bsta'; root.id = 'bro-stamp-info';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', label(id));
    const bd = document.createElement('div'); bd.className = 'bsta-bd';
    const c = document.createElement('div'); c.className = 'bsta-c';
    const row = document.createElement('div'); row.className = 'bsta-r'; row.appendChild(el(id, 168));
    const t = document.createElement('div'); t.className = 'bsta-s'; t.textContent = label(id);
    const sub = document.createElement('div'); sub.style.cssText = 'margin-top:2px;font-size:13px;opacity:.65';
    sub.textContent = custom ? (id.slice(0, 3) === 'c2.' ? tr('stamp_kind_photo', '写真スタンプ') : tr('stamp_kind_custom', '手作りスタンプ')) : tr('stamp_kind_std', 'いつものスタンプ');
    c.appendChild(row); c.appendChild(t); c.appendChild(sub);
    let close;
    if (custom) {
      const has = () => myList().includes(id);
      const add = document.createElement('button'); add.type = 'button'; add.className = 'bsta-b';
      const sync = () => { add.textContent = has() ? tr('stamp_added', 'マイスタンプに追加済み') : tr('stamp_add', 'マイスタンプに追加'); add.disabled = has(); add.style.opacity = has() ? '.55' : ''; };
      sync();
      add.addEventListener('click', () => {
        if (!saveMine(id)) { add.textContent = tr('stamp_save_fail', 'この端末に保存できませんでした(空き容量)'); return; }
        sync();
        try { if (window.LiquidGlass) window.LiquidGlass.haptic('light'); } catch (e) {}
      });
      c.appendChild(add);
    }
    const x = document.createElement('button'); x.type = 'button'; x.className = 'bsta-b bsta-b2'; x.textContent = tr('close', '閉じる');
    c.appendChild(x);
    root.appendChild(bd); root.appendChild(c);
    document.body.appendChild(root);
    let done = false;
    close = () => {
      if (done) return; done = true;
      document.removeEventListener('keydown', onKey, true);
      root.removeAttribute('id'); // 閉じている途中でも、すぐ次を開けるように
      root.classList.remove('on');
      setTimeout(() => root.remove(), 280);
      try { if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); } catch (e) {}
    };
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }
    document.addEventListener('keydown', onKey, true);
    x.addEventListener('click', close); bd.addEventListener('click', close);
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('on')));
  }

  // ---- 作る・直すシート ----
  const BODY_COLORS = ['#ffd45e', '#ffe27a', '#fff0a0', '#ffc2a8', '#ff9f80', '#ff8a8a', '#ffb4b4', '#ffc2d4', '#c9b8f5', '#c8d0ff', '#b6c4ff', '#9bd8ff', '#a8d8ff', '#b8e6c1', '#8fd19e', '#d9d2c5', '#e2e2e2', '#ffffff'];
  const INK_COLORS = [INK, '#ffffff', '#e8352e', '#ff8a00', '#ffc400', '#2fb24c', '#1e88ff', '#8a4dff', '#ff5a7a', '#8a5a3c'];
  const PEN_WIDTHS = [[3, '細'], [6, '中'], [11, '太']];

  function editorCss() {
    if (document.getElementById('bro-stamp-ed-css')) return;
    const s = document.createElement('style');
    s.id = 'bro-stamp-ed-css';
    s.textContent =
      '.bste{--bg:#fff;--fg:#0f172a;--sub:#64748b;--line:rgba(15,23,42,.12);--fld:#eef1f5;--acc:#007aff;--dang:#e5484d;position:fixed;inset:0;z-index:20650;display:flex;align-items:flex-end;justify-content:center;font-family:inherit;-webkit-tap-highlight-color:transparent}' +
      'html.dark-mode .bste{--bg:#1e293b;--fg:#e2e8f0;--sub:#94a3b8;--line:rgba(255,255,255,.12);--fld:#334155;--acc:#3b9bff;--dang:#ff6b6f}' +
      '.bste-bd{position:absolute;inset:0;background:rgba(0,0,0,.45);opacity:0;transition:opacity .25s ease}' +
      '.bste-sh{position:relative;width:100%;max-width:520px;height:min(92vh,860px);height:min(92dvh,860px);display:flex;flex-direction:column;background:var(--bg);color:var(--fg);border-radius:18px 18px 0 0;transform:translate3d(0,100%,0);transition:transform .4s cubic-bezier(.2,1.05,.3,1)}' +
      '.bste.on .bste-bd{opacity:1}.bste.on .bste-sh{transform:none}' +
      '.bste.out .bste-bd{opacity:0}.bste.out .bste-sh{transform:translate3d(0,100%,0);transition:transform .22s ease-in}' +
      'html.reduce-motion .bste .bste-sh,html.reduce-motion .bste .bste-bd{transition:none!important}' +
      '@media (prefers-reduced-motion:reduce){.bste .bste-sh,.bste .bste-bd{transition:none!important}}' +
      '.bste-top{display:flex;align-items:center;gap:8px;padding:12px 12px 6px;flex:none}' +
      '.bste-tt{flex:1;font-size:16px;font-weight:700;text-align:center}' +
      '.bste-x{min-width:64px;min-height:36px;border:0;background:none;color:var(--acc);font:inherit;font-size:15px;cursor:pointer;padding:0 6px}' +
      '.bste-x.r{font-weight:700;text-align:right}' +
      '.bste-pvw{flex:none;display:flex;justify-content:center;padding:2px 0 4px}' +
      '.bste-pv{position:relative;width:min(200px,30vh);aspect-ratio:1;border-radius:16px;touch-action:none;cursor:crosshair;' +
      'background-color:var(--fld);background-image:linear-gradient(45deg,rgba(127,127,127,.12) 25%,transparent 25%,transparent 75%,rgba(127,127,127,.12) 75%),linear-gradient(45deg,rgba(127,127,127,.12) 25%,transparent 25%,transparent 75%,rgba(127,127,127,.12) 75%);background-size:20px 20px;background-position:0 0,10px 10px}' +
      '.bste-pv svg{width:100%;height:100%;display:block;pointer-events:none}' +
      '.bste-hint{flex:none;text-align:center;font-size:12px;color:var(--sub);min-height:16px;padding:0 12px 4px}' +
      '.bste-hint.warn{color:var(--dang);font-weight:700}' +
      '.bste-pen{flex:none;display:flex;flex-direction:column;gap:6px;padding:2px 12px 8px;border-bottom:1px solid var(--line)}' +
      '.bste-pr{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px}' +
      '.bste-sc{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:4px 0 8px}' +
      '.bste-sec{padding:8px 14px 4px}' +
      '.bste-lb{font-size:12px;font-weight:700;color:var(--sub);margin-bottom:6px}' +
      '.bste-row{display:flex;flex-wrap:wrap;gap:6px}' +
      '.bste-o{width:52px;height:52px;border:2px solid transparent;border-radius:12px;background:var(--fld);padding:3px;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--sub);font:inherit;font-size:11px;font-weight:700}' +
      '.bste-o[aria-pressed="true"]{border-color:var(--acc);background:transparent}' +
      '.bste-o svg{width:100%;height:100%;display:block;pointer-events:none}' +
      '.bste-sw{width:30px;height:30px;flex:none;border-radius:50%;border:2px solid var(--line);cursor:pointer;padding:0}' +
      '.bste-sw[aria-pressed="true"]{box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--acc)}' +
      '.bste-cc{position:relative;width:30px;height:30px;flex:none;border-radius:50%;overflow:hidden;border:2px solid var(--line);background:conic-gradient(red,#ff0,lime,cyan,blue,#f0f,red)}' +
      '.bste-cc input{position:absolute;inset:-8px;width:calc(100% + 16px);height:calc(100% + 16px);opacity:0;cursor:pointer;border:0;padding:0}' +
      '.bste-tb{min-height:32px;flex:none;border:0;border-radius:9px;background:var(--fld);color:var(--fg);font:inherit;font-size:13px;font-weight:700;padding:0 10px;cursor:pointer}' +
      '.bste-tb[aria-pressed="true"]{background:var(--acc);color:#fff}' +
      '.bste-tb:disabled{opacity:.4;cursor:default}' +
      '.bste-ic{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 14px}' +
      '.bste-ic svg{width:18px;height:18px}' +
      '.bste-sep{width:1px;height:22px;background:var(--line);flex:none;margin:0 2px}' +
      '.bste-in{width:100%;box-sizing:border-box;min-height:42px;border:1px solid var(--line);border-radius:10px;background:var(--fld);color:var(--fg);font:inherit;font-size:16px;padding:8px 12px;outline:none}' +
      '.bste-in:focus{border-color:var(--acc)}' +
      '.bste-ft{flex:none;display:flex;gap:8px;padding:10px 14px calc(10px + env(safe-area-inset-bottom,0px));border-top:1px solid var(--line)}' +
      '.bste-bt{flex:1;min-height:46px;border:0;border-radius:12px;background:var(--fld);color:var(--fg);font:inherit;font-size:15px;font-weight:700;cursor:pointer}' +
      '.bste-bt.pri{background:var(--acc);color:#fff}' +
      '.bste-bt.del{flex:none;padding:0 14px;color:var(--dang)}';
    document.head.appendChild(s);
  }

  function openEditor(o) {
    o = o || {};
    css(); editorCss();
    const editingId = o.id && isCustom(o.id) ? o.id : null;
    const base = editingId ? specOf(editingId) : defaultSpec();
    // 中身は複製してから触る(キャッシュの物を書き換えない)
    const s = {
      shape: base.shape, eyes: base.eyes, mouth: base.mouth, extras: base.extras.slice(), body: base.body, ink: base.ink,
      pos: base.pos, text: base.text, strokes: base.strokes.map(x => ({ c: x.c, w: x.w, p: x.p.slice() })),
      photo: base.photo ? { img: base.photo.img.slice(), frame: base.photo.frame, clip: base.photo.clip.slice() } : null,
    };
    let penColor = INK, penWidth = 6;
    // 写真スタンプは本文が長くなるので、描ける量を少なくする
    const maxStrokes = () => s.photo ? PHOTO_MAX_STROKES : MAX_STROKES;
    const maxPoints = () => s.photo ? PHOTO_MAX_POINTS : MAX_POINTS;

    const prevFocus = document.activeElement;
    editorOpen++;
    const root = document.createElement('div'); root.className = 'bste';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    const ttl = editingId ? tr('stamp_edit_title', 'スタンプを直す') : tr('stamp_create_title', 'スタンプを作る');
    root.setAttribute('aria-label', ttl);
    const bd = document.createElement('div'); bd.className = 'bste-bd';
    const sh = document.createElement('div'); sh.className = 'bste-sh';
    const mk = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
    const btn = (cls, txt, fn) => { const b = mk('button', cls, txt); b.type = 'button'; b.addEventListener('click', fn); return b; };

    // 上: 閉じる / 題 / 保存
    const top = mk('div', 'bste-top');
    top.appendChild(btn('bste-x', tr('cancel', 'キャンセル'), () => close()));
    top.appendChild(mk('div', 'bste-tt', ttl));
    top.appendChild(btn('bste-x r', tr('save', '保存'), () => finish(false)));

    // 見本(ここを指でなぞると描ける)
    const pvw = mk('div', 'bste-pvw');
    const pv = mk('div', 'bste-pv');
    pv.setAttribute('role', 'img');
    pvw.appendChild(pv);
    const hint = mk('div', 'bste-hint');
    function setHint(t, warn) { hint.textContent = t; hint.classList.toggle('warn', !!warn); }
    setHint(tr('stamp_draw_hint', '上の絵を指でなぞると描けます'));
    let live = null;
    function totalPts() { return s.strokes.reduce((n, x) => n + x.p.length / 2, 0) + (live ? live.p.length / 2 : 0); }
    function paint() {
      pv.innerHTML = '<svg xmlns="' + NS + '" viewBox="0 0 120 120">' + customInner(s, live) + '</svg>';
      pv.setAttribute('aria-label', cleanText(s.text) || tr('stamp_custom', 'オリジナル'));
      undoB.disabled = !s.strokes.length; clearB.disabled = !s.strokes.length;
    }

    // 描く
    let raf = 0, livePid = null;
    function ptOf(e) {
      const r = pv.getBoundingClientRect();
      const x = Math.round((e.clientX - r.left) / r.width * 240), y = Math.round((e.clientY - r.top) / r.height * 240);
      return [Math.max(0, Math.min(240, x)), Math.max(0, Math.min(240, y))];
    }
    function full() { setHint(tr('stamp_draw_full', 'これ以上は描けません(戻すで減らせます)'), true); }
    pv.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      e.preventDefault();
      if (s.strokes.length >= maxStrokes() || totalPts() >= maxPoints()) { full(); return; }
      // 描くのは1本の指だけ(2本目の指は無視。線が2本の指の間を行き来しないように)
      if (live) return;
      try { pv.setPointerCapture(e.pointerId); } catch (er) {}
      livePid = e.pointerId;
      live = { c: penColor, w: penWidth, p: ptOf(e) };
      paint();
    });
    pv.addEventListener('pointermove', e => {
      if (!live || e.pointerId !== livePid) return;
      const [x, y] = ptOf(e);
      const n = live.p.length;
      const dx = x - live.p[n - 2], dy = y - live.p[n - 1];
      if (dx * dx + dy * dy < 9) return;
      if (totalPts() >= maxPoints()) { full(); return; }
      if (live.p.length / 2 >= MAX_STROKE_POINTS) {
        // 1本の線の点数の上限。続きは前の点からつなげて新しい線にする
        if (s.strokes.length + 1 >= maxStrokes()) { full(); return; }
        s.strokes.push(live);
        live = { c: live.c, w: live.w, p: [live.p[n - 2], live.p[n - 1]] };
      }
      live.p.push(x, y);
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); });
    });
    function endStroke() {
      if (!live) return;
      s.strokes.push(live); live = null; livePid = null;
      paint();
    }
    const endIfMine = e => { if (e.pointerId === livePid) endStroke(); };
    pv.addEventListener('pointerup', endIfMine);
    pv.addEventListener('pointercancel', endIfMine);
    pv.addEventListener('lostpointercapture', endIfMine);

    // ペン: 色・太さ・戻す・全部消す
    const pen = mk('div', 'bste-pen');
    const penC = mk('div', 'bste-pr'), penT = mk('div', 'bste-pr');
    pen.appendChild(penC); pen.appendChild(penT);
    const penSw = [];
    INK_COLORS.forEach(c => {
      const b = btn('bste-sw', null, () => { penColor = c; penSw.forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
      b.style.background = c; b.setAttribute('aria-label', tr('stamp_pen_color', 'ペンの色') + ' ' + c);
      b.setAttribute('aria-pressed', String(c === penColor));
      penSw.push(b); penC.appendChild(b);
    });
    const wBtns = [];
    PEN_WIDTHS.forEach(([w, t]) => {
      const b = btn('bste-tb', t, () => { penWidth = w; wBtns.forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
      b.setAttribute('aria-label', tr('stamp_pen_width', 'ペンの太さ') + ' ' + t);
      b.setAttribute('aria-pressed', String(w === penWidth));
      wBtns.push(b); penT.appendChild(b);
    });
    penT.appendChild(mk('span', 'bste-sep'));
    const undoB = btn('bste-tb', tr('stamp_undo', '戻す'), () => { s.strokes.pop(); setHint(tr('stamp_draw_hint', '上の絵を指でなぞると描けます')); paint(); });
    const clearB = btn('bste-tb', tr('stamp_clear', '線を全部消す'), () => { s.strokes = []; setHint(tr('stamp_draw_hint', '上の絵を指でなぞると描けます')); paint(); });
    penT.appendChild(undoB); penT.appendChild(clearB);

    // 下の選ぶ所
    const sc = mk('div', 'bste-sc');
    function section(t, body) { const w = mk('div', 'bste-sec'); w.appendChild(mk('div', 'bste-lb', t)); w.appendChild(body); sc.appendChild(w); return w; }
    // 1つだけ選ぶ並び。opts: [[値, 中身のHTML, 名前]]
    function choice(t, opts, get, set) {
      const row = mk('div', 'bste-row');
      const bs = [];
      function sync() { bs.forEach(b => b.setAttribute('aria-pressed', String(b._v === get()))); }
      opts.forEach(([v, html, name]) => {
        const b = btn('bste-o', null, () => { set(v); sync(); paint(); refreshMinis(); });
        b._v = v; b.innerHTML = html; b.setAttribute('aria-label', name);
        bs.push(b); row.appendChild(b);
      });
      sync();
      const sec = section(t, row);
      choiceSyncs.push(sync);
      return { sync, bs, sec };
    }
    function swatches(colors, get, set, name) {
      const row = mk('div', 'bste-row');
      const bs = [];
      function sync() { bs.forEach(b => b.setAttribute('aria-pressed', String(b._v === get()))); }
      colors.forEach(c => {
        const b = btn('bste-sw', null, () => { set(c); sync(); paint(); refreshMinis(); });
        b._v = c; b.style.background = c; b.setAttribute('aria-label', name + ' ' + c);
        bs.push(b); row.appendChild(b);
      });
      // 好きな色
      const cc = mk('label', 'bste-cc');
      const ci = document.createElement('input'); ci.type = 'color'; ci.value = get();
      ci.setAttribute('aria-label', tr('stamp_any_color', '好きな色'));
      ci.addEventListener('input', () => { const v = String(ci.value).toLowerCase(); if (HEX_RE.test(v)) { set(v); sync(); paint(); refreshMinis(); } });
      cc.appendChild(ci); row.appendChild(cc);
      sync();
      return row;
    }
    const choiceSyncs = [];
    const syncAll = () => choiceSyncs.forEach(f => f());
    const svg = (vb, inner) => '<svg xmlns="' + NS + '" viewBox="' + vb + '">' + inner + '</svg>';
    const NONE = '<span>' + esc(tr('stamp_none', 'なし')) + '</span>';

    // 写真(LINEのスタンプメーカーのように、写真を切り抜いてスタンプにする)
    const phRow = mk('div', 'bste-row');
    const phSec = section(tr('stamp_photo', '写真'), phRow);
    const fileIn = document.createElement('input'); fileIn.type = 'file'; fileIn.accept = 'image/*'; fileIn.style.display = 'none';
    root.appendChild(fileIn);
    fileIn.addEventListener('change', () => {
      const f = fileIn.files && fileIn.files[0];
      fileIn.value = '';
      if (!f) return;
      openPhotoCrop(f, ph => {
        const first = !s.photo;
        s.photo = ph;
        // 写真の上に顔の部品はたいてい要らないので、最初に写真を入れた時は外しておく(後から足せる)
        if (first) { s.eyes = ''; s.mouth = ''; syncAll(); }
        trimStrokes();
        paint(); updatePhotoUi();
      }, msg => setHint(msg, true));
    });
    const pickPhoto = () => { try { fileIn.click(); } catch (e) {} };
    function trimStrokes() {
      // 写真を入れると描ける量が減る。はみ出した分は後ろから落とす
      let total = 0;
      s.strokes = s.strokes.slice(0, maxStrokes()).filter(st => { const n = st.p.length / 2; if (total + n > maxPoints()) return false; total += n; return true; });
    }
    function updatePhotoUi() {
      phRow.textContent = '';
      if (!s.photo) {
        const b = btn('bste-tb', null, pickPhoto); b.innerHTML = CAMERA + '<span>' + esc(tr('stamp_photo_pick', '写真を選んで切り抜く')) + '</span>';
        b.classList.add('bste-ic'); phRow.appendChild(b);
      } else {
        phRow.appendChild(btn('bste-tb', tr('stamp_photo_change', '写真を変える'), pickPhoto));
        phRow.appendChild(btn('bste-tb', tr('stamp_photo_remove', '写真を外す'), () => { s.photo = null; paint(); updatePhotoUi(); }));
      }
      // 写真がある時は「形」「色」は使わない(写真が体になる)
      shapeSec.style.display = colorSec.style.display = s.photo ? 'none' : '';
    }

    // 文字
    const textWrap = mk('div');
    const ti = document.createElement('input'); ti.className = 'bste-in'; ti.type = 'text'; ti.value = s.text;
    ti.placeholder = tr('stamp_text_ph', '文字(16文字まで)'); ti.setAttribute('maxlength', '40'); ti.setAttribute('enterkeyhint', 'done');
    ti.setAttribute('aria-label', tr('stamp_text', '文字'));
    ti.addEventListener('input', () => { s.text = cleanText(ti.value); paint(); });
    ti.addEventListener('blur', () => { if (ti.value !== s.text) ti.value = s.text; });
    ti.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ti.blur(); } });
    textWrap.appendChild(ti);
    section(tr('stamp_text', '文字'), textWrap);
    choice(tr('stamp_text_pos', '文字の場所'), [[0, '<span>' + esc(tr('stamp_pos_bottom', '下')) + '</span>', tr('stamp_pos_bottom', '下')], [1, '<span>' + esc(tr('stamp_pos_mid', '真ん中')) + '</span>', tr('stamp_pos_mid', '真ん中')]],
      () => s.pos, v => { s.pos = v; });
    section(tr('stamp_text_color', '文字の色'), swatches(INK_COLORS, () => s.ink, v => { s.ink = v; }, tr('stamp_text_color', '文字の色')));

    // 形・色
    const shapeC = choice(tr('stamp_shape', '形'), SHAPE_KEYS.map(k => [k, '', tr('stamp_shape_' + k, SHAPE_NAMES[k])]), () => s.shape, v => { s.shape = v; });
    const shapeSec = shapeC.sec;
    const colorSec = section(tr('stamp_body_color', '色'), swatches(BODY_COLORS, () => s.body, v => { s.body = v; }, tr('stamp_body_color', '色')));
    // 目・口・飾り
    choice(tr('stamp_eyes', '目'), [['', NONE, tr('stamp_none', 'なし')]].concat(EYE_KEYS.map(k => [k, svg('28 30 64 34', eyes[k]()), k])), () => s.eyes, v => { s.eyes = v; });
    choice(tr('stamp_mouth', '口'), [['', NONE, tr('stamp_none', 'なし')]].concat(MOUTH_KEYS.map(k => [k, svg('38 54 44 30', mouths[k]()), k])), () => s.mouth, v => { s.mouth = v; });
    const exRow = mk('div', 'bste-row');
    const exBtns = [];
    EXTRA_KEYS.forEach(k => {
      const b = btn('bste-o', null, () => {
        const i = s.extras.indexOf(k);
        if (i >= 0) s.extras.splice(i, 1); else s.extras.push(k);
        b.setAttribute('aria-pressed', String(i < 0)); paint();
      });
      b._k = k; b.setAttribute('aria-label', k); b.setAttribute('aria-pressed', String(s.extras.includes(k)));
      exBtns.push(b); exRow.appendChild(b);
    });
    section(tr('stamp_extras', '飾り(いくつでも)'), exRow);
    // 色で見た目が変わる見本(形・耳)は選び直すたびに描き直す
    function refreshMinis() {
      shapeC.bs.forEach(b => {
        b.innerHTML = b._v === 'none'
          ? svg('0 0 120 120', '<circle cx="60" cy="50" r="40" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="8 8"/>')
          : svg('0 0 120 120', SHAPES[b._v](s.body));
      });
      exBtns.forEach(b => {
        b.innerHTML = svg('0 0 120 120', '<circle cx="60" cy="50" r="38" fill="none" stroke="currentColor" stroke-width="2" opacity=".35"/>' + extras[b._k]().replace('fill="BODY"', 'fill="' + s.body + '"'));
      });
    }
    refreshMinis();

    // 下のボタン
    const ft = mk('div', 'bste-ft');
    if (editingId) {
      ft.appendChild(btn('bste-bt del', tr('delete', '削除'), () => {
        let ok = true;
        try { ok = window.confirm(tr('stamp_delete_q', 'このスタンプを削除しますか?')); } catch (e) {}
        if (!ok) return;
        removeMine(editingId);
        close();
        try { if (o.onSaved) o.onSaved(null); } catch (e) { console.error(e); }
      }));
    }
    ft.appendChild(btn('bste-bt' + (o.onSend ? '' : ' pri'), tr('save', '保存'), () => finish(false)));
    if (o.onSend) ft.appendChild(btn('bste-bt pri', tr('stamp_save_send', '保存して送る'), () => finish(true)));

    function finish(send) {
      endStroke();
      // 禁止語は伏せ字にしてから保存する(送った先でも伏せるが、元から入れない)
      let t = cleanText(s.text);
      try { if (t && window.BCProfanity && window.BCProfanity.containsBannedWord(t)) t = cleanText(window.BCProfanity.censor(t)); } catch (e) {}
      s.text = t;
      if (!s.photo && s.shape === 'none' && !s.eyes && !s.mouth && !s.extras.length && !s.text && !s.strokes.length) {
        setHint(tr('stamp_empty', '何もありません。形を選ぶか、描いてください'), true);
        return;
      }
      const id = encodeSpec(s);
      if (!isCustom(id)) { setHint(tr('stamp_bad', '保存できませんでした'), true); return; }
      if (!saveMine(id, editingId)) { setHint(tr('stamp_save_fail', 'この端末に保存できませんでした(空き容量)'), true); return; }
      close();
      try { if (o.onSaved) o.onSaved(id); } catch (e) { console.error(e); }
      if (send && o.onSend) { try { o.onSend(id); } catch (e) { console.error(e); } }
    }

    updatePhotoUi();
    sh.appendChild(top); sh.appendChild(pvw); sh.appendChild(hint); sh.appendChild(pen); sh.appendChild(sc); sh.appendChild(ft);
    root.appendChild(bd); root.appendChild(sh);
    document.body.appendChild(root);
    paint();

    let closed = false;
    function close() {
      if (closed) return; closed = true;
      editorOpen = Math.max(0, editorOpen - 1);
      document.removeEventListener('keydown', onKey, true);
      if (raf) cancelAnimationFrame(raf);
      root.classList.add('out');
      setTimeout(() => root.remove(), 260);
      try { if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    function onKey(e) { if (cropOpen) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }
    document.addEventListener('keydown', onKey, true);
    bd.addEventListener('click', () => close());
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('on')));
    // 「写真で作る」から来た時は、すぐ写真を選ぶ(押した操作の流れのまま開く)
    if (o.photo && !editingId) pickPhoto();
    return { close };
  }

  // ---- 写真を切り抜く画面 ----
  // 指で動かす・2本指(またはつまみ/ホイール)で大きさを変え、ふちの形を選ぶ。
  // 「なぞって切り抜く」は指で輪郭をなぞると、その中だけが残る(LINEのスタンプメーカーと同じ考え方)。
  // 出来上がりは小さなJPEG(外側は白で塗る=小さくなる)と、切り抜きの輪郭の点。撮影情報は描き直すので残らない
  function cropCss() {
    if (document.getElementById('bro-stamp-crop-css')) return;
    const s = document.createElement('style');
    s.id = 'bro-stamp-crop-css';
    s.textContent =
      '.bstc{--acc:#3b9bff;position:fixed;inset:0;z-index:20680;background:#0b0f17;color:#e2e8f0;display:flex;flex-direction:column;font-family:inherit;-webkit-tap-highlight-color:transparent;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}' +
      '.bstc-top{display:flex;align-items:center;gap:8px;padding:10px 12px;flex:none}' +
      '.bstc-tt{flex:1;text-align:center;font-size:16px;font-weight:700}' +
      '.bstc-x{min-width:72px;min-height:38px;border:0;background:none;color:var(--acc);font:inherit;font-size:15px;cursor:pointer}' +
      '.bstc-x.r{font-weight:700;text-align:right}' +
      '.bstc-mid{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:8px}' +
      '.bstc-vp{position:relative;width:min(340px,86vw,52vh);aspect-ratio:1;touch-action:none;border-radius:6px;overflow:hidden;background:#222;cursor:grab}' +
      '.bstc-vp.trace{cursor:crosshair}' +
      '.bstc-vp canvas,.bstc-vp svg{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}' +
      '.bstc-hint{text-align:center;font-size:13px;color:#94a3b8;min-height:18px;padding:0 16px 6px;flex:none}' +
      '.bstc-hint.warn{color:#ff6b6f;font-weight:700}' +
      '.bstc-zoom{display:flex;align-items:center;gap:10px;padding:0 24px 8px;flex:none}' +
      '.bstc-zoom input{flex:1;accent-color:var(--acc)}' +
      '.bstc-row{display:flex;justify-content:center;flex-wrap:wrap;gap:6px;padding:0 12px 10px;flex:none}' +
      '.bstc-b{min-height:38px;border:0;border-radius:10px;background:#1e293b;color:#e2e8f0;font:inherit;font-size:14px;font-weight:700;padding:0 12px;cursor:pointer}' +
      '.bstc-b[aria-pressed="true"]{background:var(--acc);color:#fff}' +
      '.bstc-b:disabled{opacity:.4}';
    document.head.appendChild(s);
  }

  async function loadImage(file) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) {}
    try { return await createImageBitmap(file); } catch (e) {}
    return new Promise((res, rej) => {
      const u = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 1000); };
      im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('image')); };
      im.src = u;
    });
  }

  // 1辺 out px のJPEGにして、IMG_MAX バイトに収まるまで画質・大きさを下げる
  function encodeJpeg(drawTo) {
    for (const out of [200, 176, 152, 128, 104]) {
      const cv = document.createElement('canvas'); cv.width = cv.height = out;
      const ctx = cv.getContext('2d');
      drawTo(ctx, out);
      for (const q of [0.86, 0.76, 0.66, 0.56, 0.46, 0.38, 0.3]) {
        let url;
        try { url = cv.toDataURL('image/jpeg', q); } catch (e) { return null; }
        const i = url.indexOf(',');
        if (url.slice(0, i).indexOf('image/jpeg') < 0) return null;
        const bin = atob(url.slice(i + 1));
        if (bin.length <= IMG_MAX) {
          const a = new Array(bin.length);
          for (let k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k);
          return a;
        }
      }
    }
    return null;
  }

  function openPhotoCrop(file, done, onErr) {
    cropCss();
    const err = m => { try { if (onErr) onErr(m); } catch (e) {} };
    if (!file || !/^image\//.test(file.type || 'image/')) { err(tr('stamp_photo_bad', 'この写真は読み込めませんでした')); return; }
    editorOpen++; cropOpen++;
    const root = document.createElement('div'); root.className = 'bstc';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    const ttl = tr('stamp_crop_title', '写真を切り抜く');
    root.setAttribute('aria-label', ttl);
    const mk = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
    const btn = (cls, txt, fn) => { const b = mk('button', cls, txt); b.type = 'button'; b.addEventListener('click', fn); return b; };

    const top = mk('div', 'bstc-top');
    top.appendChild(btn('bstc-x', tr('cancel', 'キャンセル'), () => close()));
    top.appendChild(mk('div', 'bstc-tt', ttl));
    const okB = btn('bstc-x r', tr('stamp_crop_done', '決定'), () => finish());
    top.appendChild(okB);
    const mid = mk('div', 'bstc-mid');
    const vp = mk('div', 'bstc-vp');
    const cv = document.createElement('canvas');
    const ov = document.createElementNS(NS, 'svg');
    vp.appendChild(cv); vp.appendChild(ov); mid.appendChild(vp);
    const hint = mk('div', 'bstc-hint', tr('stamp_crop_loading', '読み込み中…'));
    const setHint = (t, warn) => { hint.textContent = t; hint.classList.toggle('warn', !!warn); };
    const zoomRow = mk('div', 'bstc-zoom');
    const zr = document.createElement('input'); zr.type = 'range'; zr.min = '0'; zr.max = '1000'; zr.value = '0';
    zr.setAttribute('aria-label', tr('stamp_crop_zoom', '大きさ'));
    zoomRow.appendChild(mk('span', null, '−')); zoomRow.appendChild(zr); zoomRow.appendChild(mk('span', null, '+'));
    const frameRow = mk('div', 'bstc-row');
    const modeRow = mk('div', 'bstc-row');
    root.appendChild(top); root.appendChild(mid); root.appendChild(hint); root.appendChild(zoomRow); root.appendChild(frameRow); root.appendChild(modeRow);
    document.body.appendChild(root);

    let img = null, iw = 0, ih = 0, V = 300, dpr = 1;
    let scale = 1, ox = 0, oy = 0, minS = 0.1, maxS = 10;
    let frame = 'round', mode = 'move';
    let lasso = [];        // なぞった輪郭(ビューポートのpx)
    let tracing = false;

    const FR = [['square', tr('stamp_fr_square', 'しかく')], ['round', tr('stamp_fr_round', 'かどまる')], ['circle', tr('stamp_fr_circle', 'まる')], ['lasso', tr('stamp_fr_lasso', 'なぞって切り抜く')]];
    const frBtns = FR.map(([k, t]) => {
      const b = btn('bstc-b', t, () => { frame = k; if (k === 'lasso') { mode = lasso.length >= 6 ? 'move' : 'trace'; } else mode = 'move'; sync(); draw(); });
      b._k = k; frameRow.appendChild(b); return b;
    });
    const moveB = btn('bstc-b', tr('stamp_crop_move', '動かす'), () => { mode = 'move'; sync(); });
    const traceB = btn('bstc-b', tr('stamp_crop_trace', 'なぞる'), () => { mode = 'trace'; sync(); });
    const redoB = btn('bstc-b', tr('stamp_crop_redo', 'なぞり直す'), () => { lasso = []; mode = 'trace'; sync(); draw(); });
    modeRow.appendChild(moveB); modeRow.appendChild(traceB); modeRow.appendChild(redoB);
    function sync() {
      frBtns.forEach(b => b.setAttribute('aria-pressed', String(b._k === frame)));
      modeRow.style.display = frame === 'lasso' ? '' : 'none';
      moveB.setAttribute('aria-pressed', String(mode === 'move'));
      traceB.setAttribute('aria-pressed', String(mode === 'trace'));
      redoB.disabled = !lasso.length;
      vp.classList.toggle('trace', frame === 'lasso' && mode === 'trace');
      if (!img) return;
      if (frame === 'lasso' && mode === 'trace') setHint(lasso.length >= 6 ? tr('stamp_crop_traced', '切り抜けました。「決定」で使います') : tr('stamp_crop_trace_hint', '残したい所のまわりを指でぐるっとなぞってください'));
      else setHint(tr('stamp_crop_move_hint', '指で動かす・2本指で大きさを変える'));
    }

    const sToZ = v => Math.round(Math.log(v / minS) / Math.log(maxS / minS) * 1000);
    const zToS = z => minS * Math.pow(maxS / minS, z / 1000);
    function clampPos() {
      // 写真が枠の外に出すぎないように(少なくとも1/4は枠の中)
      const w = iw * scale, h = ih * scale;
      ox = Math.min(V * 0.75, Math.max(V * 0.25 - w, ox));
      oy = Math.min(V * 0.75, Math.max(V * 0.25 - h, oy));
    }
    function zoomAt(ns, cx, cy) {
      ns = Math.max(minS, Math.min(maxS, ns));
      ox = cx - (cx - ox) * (ns / scale); oy = cy - (cy - oy) * (ns / scale);
      scale = ns; clampPos(); zr.value = String(sToZ(scale)); draw();
    }
    const lassoD = () => {
      if (lasso.length < 4) return '';
      let d = 'M' + lasso[0].toFixed(1) + ' ' + lasso[1].toFixed(1);
      for (let i = 2; i < lasso.length; i += 2) d += 'L' + lasso[i].toFixed(1) + ' ' + lasso[i + 1].toFixed(1);
      return d;
    };
    function frameD() { return framePathD(frame, 0, 0, V, lasso, 1); }
    function draw() {
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, V, V);
      if (img) ctx.drawImage(img, ox, oy, iw * scale, ih * scale);
      // 枠の外を暗く、枠の線を点線で
      ov.setAttribute('viewBox', '0 0 ' + V + ' ' + V);
      let h = '';
      const showFrame = frame !== 'lasso' || (lasso.length >= 6 && !tracing);
      if (showFrame) {
        const d = frameD();
        h += '<path d="M0 0H' + V + 'V' + V + 'H0Z' + d + '" fill="rgba(0,0,0,.55)" fill-rule="evenodd"/>';
        h += '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="6 5"/>';
      } else if (lasso.length >= 4) {
        h += '<path d="' + lassoD() + '" fill="rgba(59,155,255,.18)" stroke="#fff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>';
        h += '<path d="' + lassoD() + '" fill="none" stroke="#3b9bff" stroke-width="1.5" stroke-dasharray="5 4"/>';
      }
      ov.innerHTML = h;
    }
    function layout() {
      V = vp.clientWidth || 300;
      dpr = Math.min(3, window.devicePixelRatio || 1);
      cv.width = Math.round(V * dpr); cv.height = Math.round(V * dpr);
    }

    // 指の操作
    const ptrs = new Map();
    let pinch = null;
    const P = e => { const r = vp.getBoundingClientRect(); return [(e.clientX - r.left) * V / r.width, (e.clientY - r.top) * V / r.height]; };
    vp.addEventListener('pointerdown', e => {
      if (!img || e.button > 0) return;
      e.preventDefault();
      try { vp.setPointerCapture(e.pointerId); } catch (er) {}
      const p = P(e);
      ptrs.set(e.pointerId, p);
      if (ptrs.size === 2) {
        // 2本指: なぞっている途中なら、その輪郭は捨てて大きさ変えに切り替える
        if (tracing) { tracing = false; lasso = []; draw(); }
        const [a, b] = [...ptrs.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, s: scale, cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2 };
      } else if (ptrs.size === 1 && frame === 'lasso' && mode === 'trace') {
        tracing = true; lasso = [p[0], p[1]]; draw();
      }
    });
    vp.addEventListener('pointermove', e => {
      if (!ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId), p = P(e);
      ptrs.set(e.pointerId, p);
      if (ptrs.size >= 2 && pinch) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
        const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
        ox += cx - pinch.cx; oy += cy - pinch.cy; pinch.cx = cx; pinch.cy = cy;
        zoomAt(pinch.s * d / pinch.d, cx, cy);
      } else if (tracing) {
        const n = lasso.length;
        if (Math.hypot(p[0] - lasso[n - 2], p[1] - lasso[n - 1]) >= 3) { lasso.push(Math.max(0, Math.min(V, p[0])), Math.max(0, Math.min(V, p[1]))); draw(); }
      } else if (ptrs.size === 1) {
        ox += p[0] - prev[0]; oy += p[1] - prev[1]; clampPos(); draw();
      }
    });
    function up(e) {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (tracing && !ptrs.size) {
        tracing = false;
        if (lasso.length < 12) { lasso = []; setHint(tr('stamp_crop_trace_short', 'もう少し大きくぐるっとなぞってください'), true); }
        else mode = 'move';
        sync(); draw();
      }
    }
    vp.addEventListener('pointerup', up);
    vp.addEventListener('pointercancel', up);
    vp.addEventListener('lostpointercapture', e => { if (ptrs.has(e.pointerId)) up(e); });
    vp.addEventListener('wheel', e => { if (!img) return; e.preventDefault(); const p = P(e); zoomAt(scale * Math.exp(-e.deltaY * 0.0015), p[0], p[1]); }, { passive: false });
    zr.addEventListener('input', () => { if (img) zoomAt(zToS(+zr.value), V / 2, V / 2); });

    function finish() {
      if (!img) return;
      if (frame === 'lasso' && lasso.length < 6) { mode = 'trace'; sync(); setHint(tr('stamp_crop_trace_need', '先に、残したい所のまわりをなぞってください'), true); return; }
      // 輪郭: ビューポートpx -> スタンプの座標(0〜240)。近すぎる点を落とし、多すぎれば間引く
      let clip = [];
      if (frame === 'lasso') {
        const g = v => (IMG_X + v / V * IMG_W) * 2;
        for (let i = 0; i < lasso.length; i += 2) {
          const x = clampPt(g(lasso[i])), y = clampPt(g(lasso[i + 1]));
          const n = clip.length;
          if (n && Math.hypot(x - clip[n - 2], y - clip[n - 1]) < 3) continue;
          clip.push(x, y);
        }
        const np = clip.length / 2;
        if (np > CLIP_MAX) { const k = np / CLIP_MAX; const c2 = []; for (let j = 0; j < CLIP_MAX; j++) { const i = Math.floor(j * k); c2.push(clip[i * 2], clip[i * 2 + 1]); } clip = c2; }
        if (clip.length < 6) { lasso = []; mode = 'trace'; sync(); draw(); setHint(tr('stamp_crop_trace_short', 'もう少し大きくぐるっとなぞってください'), true); return; }
      }
      const bytes = encodeJpeg((ctx, out) => {
        const k = out / V;
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out, out);
        ctx.save();
        try {
          // 枠の外は白で塗っておく(JPEGが小さくなる。表示の時はどうせ枠で切る)
          const d = frame === 'lasso' ? closedPath(clip.map(v => (v / 2 - IMG_X) / IMG_W * out), 1) : framePathD(frame, 0, 0, out, null, 1);
          ctx.clip(new Path2D(d));
        } catch (e) {}
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, ox * k, oy * k, iw * scale * k, ih * scale * k);
        ctx.restore();
      });
      if (!bytes || !isJpeg(bytes)) { setHint(tr('stamp_photo_bad', 'この写真は読み込めませんでした'), true); return; }
      close();
      try { done({ img: bytes, frame, clip: frame === 'lasso' ? clip : [] }); } catch (e) { console.error(e); }
    }

    let closed = false;
    function close() {
      if (closed) return; closed = true;
      editorOpen = Math.max(0, editorOpen - 1); cropOpen = Math.max(0, cropOpen - 1);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      root.remove();
      try { if (img && img.close) img.close(); } catch (e) {}
    }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }
    function onResize() {
      const oldV = V; layout();
      if (oldV && V !== oldV) { const k = V / oldV; ox *= k; oy *= k; scale *= k; minS *= k; maxS *= k; lasso = lasso.map(v => v * k); }
      draw();
    }
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    layout(); sync(); draw();

    loadImage(file).then(im => {
      if (closed) { try { if (im.close) im.close(); } catch (e) {} return; }
      // 大きすぎる写真はこの画面で扱いやすい大きさに縮める(1600px)
      let w = im.width || im.naturalWidth, h = im.height || im.naturalHeight;
      if (!w || !h) throw new Error('size');
      const lim = 1600;
      if (Math.max(w, h) > lim) {
        const k = lim / Math.max(w, h);
        const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        try { if (im.close) im.close(); } catch (e) {}
        im = c; w = c.width; h = c.height;
      }
      img = im; iw = w; ih = h;
      const cover = Math.max(V / iw, V / ih);
      minS = Math.min(V / iw, V / ih) * 0.5; maxS = cover * 8;
      scale = cover; ox = (V - iw * scale) / 2; oy = (V - ih * scale) / 2;
      zr.value = String(sToZ(scale));
      sync(); draw();
    }).catch(() => {
      close();
      err(tr('stamp_photo_bad', 'この写真は読み込めませんでした'));
    });
  }

  // ---- お知らせ(この端末で1回だけ)。全画面ではなく、中央のカードで出す ----
  // v1 = スタンプ追加、v2 = 自由に作れるようになった。v2 を出したら v1 も見たことにする
  const SEEN_KEY_V1 = 'bro_seen_stamp_announce_v1';
  const SEEN_KEY = 'bro_seen_stamp_announce_v2';
  // お知らせに並べる見本の自作スタンプ
  const SAMPLE_SPECS = [
    { shape: 'burst', eyes: 'shades', mouth: 'grin', extras: ['spark'], body: '#ffe27a', ink: '#e8352e', pos: 0, text: '最高', strokes: [] },
    { shape: 'heart', eyes: 'wink', mouth: 'tongue', extras: ['hearts'], body: '#ffc2d4', ink: INK, pos: 0, text: '好き', strokes: [] },
    { shape: 'bubble', eyes: '', mouth: '', extras: [], body: '#9bd8ff', ink: '#1e3a8a', pos: 1, text: '自由!', strokes: [{ c: '#ffffff', w: 4, p: [40, 150, 80, 170, 120, 150, 160, 170, 200, 150] }] },
  ];
  function annCss() {
    if (document.getElementById('bro-stamp-ann-css')) return;
    {
      const st = document.createElement('style');
      st.id = 'bro-stamp-ann-css';
      st.textContent =
        '.bsta{--bg:#fff;--fg:#0f172a;position:fixed;inset:0;z-index:20700;display:flex;align-items:center;justify-content:center;padding:24px;font-family:inherit;-webkit-tap-highlight-color:transparent}' +
        'html.dark-mode .bsta{--bg:#1e293b;--fg:#e2e8f0}' +
        '.bsta-bd{position:absolute;inset:0;background:rgba(0,0,0,.45);opacity:0;transition:opacity .25s ease}' +
        '.bsta-c{position:relative;width:100%;max-width:320px;background:var(--bg);color:var(--fg);border-radius:22px;padding:22px 20px 18px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.3);opacity:0;transform:scale(.92);transition:opacity .25s ease,transform .45s cubic-bezier(.2,1.05,.3,1)}' +
        '.bsta.on .bsta-bd{opacity:1}.bsta.on .bsta-c{opacity:1;transform:none}' +
        '.bsta-r{display:flex;justify-content:center;gap:2px;margin-bottom:6px}' +
        '.bsta-t{font-size:22px;font-weight:800;line-height:1.3;word-break:break-all}' +
        '.bsta-s{text-wrap:balance;margin-top:6px;font-size:16px;font-weight:700;line-height:1.5;word-break:break-all}' +
        '.bsta-b{display:block;width:100%;min-height:46px;margin-top:16px;border:0;border-radius:12px;background:#007aff;color:#fff;font:inherit;font-size:16px;font-weight:700;cursor:pointer}' +
        '.bsta-b+.bsta-b{margin-top:8px}' +
        '.bsta-b2{background:rgba(127,127,127,.16);color:inherit}' +
        'html.reduce-motion .bsta .bsta-c,html.reduce-motion .bsta .bsta-bd{transition:none!important}' +
        '@media (prefers-reduced-motion:reduce){.bsta .bsta-c,.bsta .bsta-bd{transition:none!important}}';
      document.head.appendChild(st);
    }
  }
  function announceOnce() {
    try { if (localStorage.getItem(SEEN_KEY)) return; } catch (e) {}
    if (document.getElementById('bro-stamp-ann')) return;
    css();
    annCss();
    const root = document.createElement('div'); root.className = 'bsta'; root.id = 'bro-stamp-ann';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
    const bd = document.createElement('div'); bd.className = 'bsta-bd';
    const c = document.createElement('div'); c.className = 'bsta-c';
    const row = document.createElement('div'); row.className = 'bsta-r';
    SAMPLE_SPECS.forEach(sp => { const id = encodeSpec(sp); if (isCustom(id)) row.appendChild(el(id, 84)); });
    const t = document.createElement('div'); t.className = 'bsta-t'; t.textContent = 'アップデート!!!!!!!';
    const sub = document.createElement('div'); sub.className = 'bsta-s'; sub.textContent = 'スタンプが自由に作れるようになりましたぁぁぁぁぁ';
    const hint = document.createElement('div'); hint.style.cssText = 'margin-top:6px;font-size:13px;opacity:.7;line-height:1.5';
    hint.textContent = '写真を切り抜いて作るのもOK(スタンプ → マイスタンプ)';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'bsta-b'; b.textContent = 'OK';
    c.appendChild(row); c.appendChild(t); c.appendChild(sub); c.appendChild(hint); c.appendChild(b);
    root.setAttribute('aria-label', t.textContent + sub.textContent);
    root.appendChild(bd); root.appendChild(c);
    document.body.appendChild(root);
    let done = false;
    function close() {
      if (done) return; done = true;
      root.classList.remove('on');
      setTimeout(() => root.remove(), 280);
    }
    // 出した時点で「見た」にする(閉じ忘れて毎回出るのを防ぐ)
    try { localStorage.setItem(SEEN_KEY, '1'); localStorage.setItem(SEEN_KEY_V1, '1'); } catch (e) {}
    b.addEventListener('click', close);
    bd.addEventListener('click', close);
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('on')));
  }

  window.BroStamps = {
    announceOnce, list: () => DEFS.map(d => d[0]), encode, parse, label, previewText, el, svgMarkup, openPicker,
    openEditor, openInfo, isCustom, myList, recentList, saveMine, removeMine,
    // テスト・他の画面から中身を組み立てる用
    _encodeSpec: encodeSpec, _decodeSpec: decodeSpec,
  };
})();
