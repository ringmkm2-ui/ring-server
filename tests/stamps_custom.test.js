// 自作スタンプ(public/js/stamps.js)の中身の読み書きを、DOMなしで確かめる。
// - 作った中身がそのまま戻る / 壊れた・決まりから外れたIDは描かない
// - 利用者の文字はSVGに入る前にエスケープされる
// - IDの文字に f と p が無いので、禁止語フィルタ(サーバー・端末の両方)に偶然引っかからない
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load({ profanity = false } = {}) {
  const store = {};
  const win = {};
  const ctx = {
    window: win, console, TextEncoder, TextDecoder, requestAnimationFrame: () => 0,
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
  };
  ctx.window.localStorage = ctx.localStorage;
  vm.createContext(ctx);
  if (profanity) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/profanity.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/stamps.js'), 'utf8'), ctx);
  return { S: win.BroStamps, store, win };
}

const plain = o => JSON.parse(JSON.stringify(o));
const spec = (over = {}) => Object.assign({ shape: 'heart', eyes: 'wink', mouth: 'tongue', extras: ['blush', 'crown'], body: '#ffc2d4', ink: '#1e88ff', pos: 1, text: 'やったー!', strokes: [{ c: '#e8352e', w: 6, p: [10, 20, 30, 40, 50, 60] }] }, over);

test('いつものスタンプは今まで通り', () => {
  const { S } = load();
  assert.strictEqual(S.parse('[[stamp:ok]]'), 'ok');
  assert.strictEqual(S.encode('ok'), '[[stamp:ok]]');
  assert.strictEqual(S.label('ok'), 'OK');
  assert.strictEqual(S.parse('[[stamp:constructor]]'), null);
  assert.strictEqual(S.parse('[[stamp:__proto__]]'), null);
  assert.strictEqual(S.parse('[[stamp:nope]]'), null);
  assert.strictEqual(S.isCustom('ok'), false);
});

test('作った中身がそのまま戻り、本文・一覧の表示にも使える', () => {
  const { S } = load();
  const id = S._encodeSpec(spec());
  assert.match(id, /^c1\.[0-9a-z]+$/);
  assert.ok(S.isCustom(id));
  assert.deepStrictEqual(plain(S._decodeSpec(id)), plain(spec({ extras: ['blush', 'crown'] })));
  const body = S.encode(id);
  assert.strictEqual(body, '[[stamp:' + id + ']]');
  assert.strictEqual(S.parse(body), id);
  assert.strictEqual(S.parse('  ' + body + '\n'), id);
  assert.strictEqual(S.label(id), 'やったー!');
  assert.strictEqual(S.previewText(body), 'スタンプ: やったー!');
  // 文字なしは「オリジナル」
  const id2 = S._encodeSpec(spec({ text: '' }));
  assert.strictEqual(S.label(id2), 'オリジナル');
  // 顔なし・形なしでも描いた線だけで成り立つ
  const id3 = S._encodeSpec(spec({ shape: 'none', eyes: '', mouth: '', extras: [], text: '' }));
  const d3 = S._decodeSpec(id3);
  assert.strictEqual(d3.shape, 'none'); assert.strictEqual(d3.eyes, ''); assert.strictEqual(d3.mouth, '');
  assert.match(S.svgMarkup(id3, 96), /<path d="M5\.0 10\.0/);
});

test('文字はエスケープされ、見えない文字・制御文字は落ち、16文字で切れる', () => {
  const { S } = load();
  const id = S._encodeSpec(spec({ text: '<img src=x onerror=alert(1)>' }));
  const svg = S.svgMarkup(id, 96);
  assert.ok(!svg.includes('<img'), svg);
  assert.ok(svg.includes('&lt;img src=x onerr'), svg);
  const id2 = S._encodeSpec(spec({ text: 'a\u202eb\u0000c\u200bd' }));
  assert.strictEqual(S._decodeSpec(id2).text, 'abcd');
  const id3 = S._encodeSpec(spec({ text: 'あいうえおかきくけこさしすせそたちつてと' }));
  assert.strictEqual(Array.from(S._decodeSpec(id3).text).length, 16);
  const id4 = S._encodeSpec(spec({ text: '"\'&' }));
  assert.ok(S.svgMarkup(id4, 96).includes('aria-label="&quot;&#39;&amp;"'));
});

test('決まりから外れた・壊れたIDは描かない(null)', () => {
  const { S } = load();
  const good = S._encodeSpec(spec());
  assert.strictEqual(S.parse('[[stamp:c1.' + good.slice(3, -3) + ']]'), null, '途中で切れた');
  assert.strictEqual(S.parse('[[stamp:c1.ffff' + good.slice(3) + ']]'), null, '使わない文字(f)');
  assert.strictEqual(S.parse('[[stamp:c2.' + good.slice(3) + ']]'), null, '知らない版');
  assert.strictEqual(S.parse('[[stamp:c1.' + good.slice(3).toUpperCase() + ']]'), null);
  assert.strictEqual(S.parse('[[stamp:c1.00000000]]'), null);
  // 中身を直接いじる: 形の番号が範囲外
  const { _decodeSpec } = S;
  const enc = bytes => {
    const A = '0123456789abcdeghijkmnqrstuvwxyz'; let o = '', buf = 0, bits = 0;
    for (const x of bytes) { buf = (buf << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; o += A[(buf >> bits) & 31]; } buf &= (1 << bits) - 1; }
    if (bits) o += A[(buf << (5 - bits)) & 31];
    return 'c1.' + o;
  };
  const head = [0, 1, 1, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0];
  assert.ok(_decodeSpec(enc(head)), '最小の正しい中身');
  assert.strictEqual(_decodeSpec(enc([99].concat(head.slice(1)))), null, '形の番号');
  assert.strictEqual(_decodeSpec(enc([0, 99].concat(head.slice(2)))), null, '目の番号');
  assert.strictEqual(_decodeSpec(enc([0, 1, 1, 255, 255].concat(head.slice(5)))), null, '飾りの番号');
  assert.strictEqual(_decodeSpec(enc(head.slice(0, 11).concat([2, 0]))), null, '文字の場所');
  assert.strictEqual(_decodeSpec(enc(head.slice(0, 12).concat([3, 0xff, 0xfe, 0x41]))), null, '壊れたUTF-8');
  assert.strictEqual(_decodeSpec(enc(head.concat([0, 0, 0, 4, 1, 241, 0]))), null, '線の座標が範囲外');
  assert.strictEqual(_decodeSpec(enc(head.concat([0, 0, 0, 0, 1, 1, 1]))), null, '線の太さ0');
  assert.strictEqual(_decodeSpec(enc(head.concat([0, 0, 0, 4, 2, 1, 1]))), null, '線の点が足りない');
  // 色はどんな値でも #rrggbb にしかならない(SVGの属性を壊せない)
  const d = _decodeSpec(enc(head));
  assert.match(d.body, /^#[0-9a-f]{6}$/); assert.match(d.ink, /^#[0-9a-f]{6}$/);
});

test('線は上限まで。上限いっぱいでも本文は長すぎない', () => {
  const { S } = load();
  const strokes = [];
  for (let k = 0; k < 120; k++) { const p = []; for (let i = 0; i < 20; i++) p.push(240, 240); strokes.push({ c: '#ffffff', w: 16, p }); }
  const id = S._encodeSpec(spec({ text: 'ああああああああああああああああ', strokes }));
  const d = S._decodeSpec(id);
  assert.ok(d);
  assert.ok(d.strokes.length <= 80);
  assert.ok(d.strokes.reduce((n, s) => n + s.p.length / 2, 0) <= 700);
  assert.ok(S.encode(id).length < 3200, String(S.encode(id).length));
});

test('自作スタンプの本文は禁止語フィルタ(サーバー・端末)に引っかからない', () => {
  const { S, win } = load({ profanity: true });
  const mod = require('../utils/moderation');
  let seed = 12345;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const EY = ['', 'dot', 'wide', 'happy', 'star', 'shades'];
  for (let k = 0; k < 400; k++) {
    const strokes = [];
    const ns = rnd(6);
    for (let j = 0; j < ns; j++) { const p = []; const np = 1 + rnd(60); for (let i = 0; i < np * 2; i++) p.push(rnd(241)); strokes.push({ c: '#' + rnd(0xffffff).toString(16).padStart(6, '0'), w: 1 + rnd(16), p }); }
    const id = S._encodeSpec({ shape: 'blob', eyes: EY[rnd(EY.length)], mouth: 'smile', extras: [], body: '#' + rnd(0xffffff).toString(16).padStart(6, '0'), ink: '#2b2118', pos: rnd(2), text: '', strokes });
    const body = S.encode(id);
    assert.ok(body, 'valid');
    assert.strictEqual(mod.containsBannedWord(body), false, body);
    assert.strictEqual(win.BCProfanity.containsBannedWord(body), false, body);
  }
});

test('禁止語の文字は表示の時に伏せる(改造した端末から来ても)', () => {
  const { S } = load({ profanity: true });
  const id = S._encodeSpec(spec({ text: 'fuck you' }));
  assert.ok(!/fuck/i.test(S.label(id)), S.label(id));
  assert.ok(!/fuck/i.test(S.svgMarkup(id, 96)));
});

test('マイスタンプ: 保存・置き換え・削除。壊れた物は一覧に出ない', () => {
  const { S, store, win } = load();
  win.myUserId = 'u1';
  const a = S._encodeSpec(spec({ text: 'A' })), b = S._encodeSpec(spec({ text: 'B' })), b2 = S._encodeSpec(spec({ text: 'B2' }));
  assert.deepStrictEqual(plain(S.myList()), []);
  assert.ok(S.saveMine(a)); assert.ok(S.saveMine(b));
  assert.deepStrictEqual(plain(S.myList()), [b, a]);
  assert.ok(S.saveMine(b2, b));
  assert.deepStrictEqual(plain(S.myList()), [b2, a], '直した物は同じ場所');
  assert.ok(S.removeMine(b2));
  assert.deepStrictEqual(plain(S.myList()), [a]);
  assert.strictEqual(S.saveMine('ok'), false, 'いつものは入れない');
  store.bro_my_stamps_v1_u1 = JSON.stringify([a, 'c1.zzzz', 42, '[[x]]']);
  assert.deepStrictEqual(plain(S.myList()), [a]);
  // アカウントごとに分かれる
  win.myUserId = 'u2';
  assert.deepStrictEqual(plain(S.myList()), []);
});
