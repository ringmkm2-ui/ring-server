// routes/callAssist.js
// -----------------------------------------------------------------------
// Call Assist機能: 通話中のリアルタイム翻訳・通話メモ・通話後の要約。
// 翻訳/要約はAnthropic APIを使う(追加の外部サービス契約が不要なため)。
// 音声認識(文字起こし)はDeepgramをWS経由で行う(ws/callAssistProxy.js参照)。
// -----------------------------------------------------------------------
const express = require('express');
const rateLimit = require('express-rate-limit');
const { v4: uuidv4 } = require('uuid');
const db = require('../db/db');
const { verifyToken } = require('../utils/authMiddleware');
const { asyncHandler } = require('../utils/asyncHandler');
const { sendServerError } = require('../utils/errorResponse');

const router = express.Router();

// 翻訳・要約はサーバーのAnthropic APIキーで課金される。ログインさえすれば誰でも叩けるので、
// ユーザー単位で回数を制限して、課金の悪用(使い込み)を防ぐ。
function userLimiter(windowMs, max, message) {
  return rateLimit({
    windowMs, max,
    keyGenerator: (req) => 'u:' + (req.userId || (req.user && req.user.userId) || req.ip),
    standardHeaders: true, legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    message: { error: message },
  });
}
const translateLimiter = userLimiter(60 * 1000, 40, '翻訳の回数が多すぎます。少し待ってください');
const summarizeLimiter = userLimiter(60 * 60 * 1000, 10, '要約の回数が多すぎます。しばらくしてからお試しください');

// 1日の上限(DBに記録するので再起動で消えない)。上の1分・1時間の制限だけだと、1アカウントで
// 1日に数千万トークン分(Anthropicの請求で1日数万円規模)を使えた。ゲストは使い捨てで何人でも作れるので使えない。
// 字幕(Deepgram)は元からゲスト不可・1日の上限ありで、翻訳と要約だけ抜けていた
const { consume } = require('../utils/attemptLimit');
const { isGuestUser } = require('../utils/guest');
const DAY_MS = 24 * 3600 * 1000;
const DAILY = { translate: 600, summarize: 20 };
function dailyQuota(kind) {
  return asyncHandler(async (req, res, next) => {
    const uid = req.user && req.user.userId;
    if (!uid || (await isGuestUser(uid))) return res.status(403).json({ error: 'ゲストのままでは使えません' });
    if (!(await consume(`ca:${kind}:${uid}`, DAILY[kind], DAY_MS))) {
      return res.status(429).json({ error: '今日使える回数を超えました。明日またお試しください' });
    }
    next();
  });
}

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
// 要約は質重視、リアルタイム翻訳は速さ重視(通話中の字幕なので遅いと使い物にならない)
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';
const ANTHROPIC_TRANSLATE_MODEL = process.env.ANTHROPIC_TRANSLATE_MODEL || 'claude-haiku-4-5';
function isConfigured() { return !!ANTHROPIC_API_KEY; }

// 1リクエストあたりの文字数上限(通話メモ・字幕ログの異常な巨大化を防ぐ)
const MAX_TEXT_LENGTH = 20000;

async function callAnthropic(systemPrompt, userText, { model = ANTHROPIC_MODEL, maxTokens = 1024 } = {}) {
  if (!ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY が未設定です');
  }
  const post = (m) => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: m,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: 'user', content: userText }],
    }),
    signal: AbortSignal.timeout(20000),
  });
  let res = await post(model);
  // 速いモデル名が通らない(未提供/名前違い)場合は標準モデルで一度だけやり直す
  if ((res.status === 404 || res.status === 400) && model !== ANTHROPIC_MODEL) {
    res = await post(ANTHROPIC_MODEL);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic APIエラー (status=${res.status}): ${errText.slice(0, 300)}`);
  }
  const data = await res.json();
  const textBlock = (data.content || []).find((b) => b.type === 'text');
  return textBlock ? textBlock.text : '';
}

// --- リアルタイム翻訳 ---
// body: { text, targetLanguage }  targetLanguage例: '英語','日本語','中国語'
router.post('/translate', verifyToken, translateLimiter, dailyQuota('translate'), asyncHandler(async (req, res) => {
  const { text, targetLanguage } = req.body;
  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: 'textが必要です' });
  }
  if (text.length > 1000) {
    return res.status(413).json({ error: '翻訳対象のテキストが長すぎます' });
  }
  const lang = (targetLanguage || '英語').slice(0, 30);

  try {
    const translated = await callAnthropic(
      `あなたは通話字幕のリアルタイム翻訳者です。与えられた発言を${lang}に翻訳してください。` +
      `翻訳結果の文章だけを出力し、説明や前置きは一切付けないでください。` +
      `すでに${lang}の文章ならそのまま出力してください。`,
      text,
      { model: ANTHROPIC_TRANSLATE_MODEL, maxTokens: 400 }
    );
    res.json({ translated: translated.trim() });
  } catch (e) {
    sendServerError(res, e, 'callAssist.translate');
  }
}));

// --- 通話メモの保存 ---
// 通話の相手として保存してよいIDか(知り合いだけ)。
// 以前はどんなIDでも保存でき、一覧で知らない人の名前と写真を引き出せた
async function safeOtherId(me, otherId) {
  if (typeof otherId !== 'string' || !otherId || otherId.length > 64) return null;
  const { isAcquainted } = require('../utils/relations');
  return (await isAcquainted(me, otherId)) ? otherId : null;
}

// body: { callId, otherId, content }
router.post('/notes', verifyToken, asyncHandler(async (req, res) => {
  const { callId, otherId, content } = req.body;
  if (typeof callId !== 'string' || !callId || callId.length > 100 || typeof content !== 'string') {
    return res.status(400).json({ error: 'callIdとcontentが必要です' });
  }
  if (content.length > MAX_TEXT_LENGTH) {
    return res.status(413).json({ error: 'メモが長すぎます' });
  }

  const existing = await db.get(
    'SELECT id FROM call_notes WHERE call_id = ? AND owner_id = ?',
    [callId, req.user.userId]
  );
  if (existing) {
    await db.run(
      'UPDATE call_notes SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [content, existing.id]
    );
  } else {
    await db.run(
      'INSERT INTO call_notes (id, call_id, owner_id, other_id, content) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), callId, req.user.userId, await safeOtherId(req.user.userId, otherId), content]
    );
  }
  res.json({ ok: true });
}));

// --- 通話メモの取得 ---
router.get('/notes/:callId', verifyToken, asyncHandler(async (req, res) => {
  const note = await db.get(
    'SELECT content, updated_at FROM call_notes WHERE call_id = ? AND owner_id = ?',
    [req.params.callId, req.user.userId]
  );
  res.json({ content: note ? note.content : '', updatedAt: note ? note.updated_at : null });
}));

// --- 自分の通話メモ一覧(最新順) ---
router.get('/notes', verifyToken, asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);
  const notes = await db.all(
    `SELECT cn.call_id, cn.content, cn.updated_at, cn.other_id,
            u.display_name AS other_name, u.profile_pic AS other_pic
     FROM call_notes cn
     LEFT JOIN users u ON u.id = cn.other_id
     WHERE cn.owner_id = ?
     ORDER BY cn.updated_at DESC LIMIT ?`,
    [req.user.userId, limit]
  );
  res.json(notes);
}));

// --- 通話終了後の要約生成 ---
// body: { callId, otherId, transcriptLog }  transcriptLog: 字幕ログの配列 [{speaker, text}]
router.post('/summarize', verifyToken, summarizeLimiter, dailyQuota('summarize'), asyncHandler(async (req, res) => {
  const { callId, otherId, transcriptLog } = req.body;
  if (typeof callId !== 'string' || !callId || callId.length > 100 || !Array.isArray(transcriptLog) || transcriptLog.length === 0) {
    return res.status(400).json({ error: 'callIdとtranscriptLogが必要です' });
  }

  if (transcriptLog.length > 2000) {
    return res.status(413).json({ error: '字幕ログが長すぎます' });
  }
  const logText = transcriptLog
    .map((entry) => `${String((entry && entry.speaker) || '不明').slice(0, 40)}: ${String((entry && entry.text) || '').slice(0, 2000)}`)
    .join('\n')
    .slice(0, MAX_TEXT_LENGTH);

  try {
    const summary = await callAnthropic(
      'あなたは通話の字幕ログから要約を作るアシスタントです。' +
      '以下の会話ログを読み、要点を3〜6個の箇条書きで日本語にまとめてください。' +
      '雑談的な相槌は除き、決定事項・依頼事項・重要な情報を優先してください。',
      logText
    );

    // 要約はメモと同じテーブルに「要約」として保存しておく(履歴として残す)
    const existing = await db.get(
      'SELECT id FROM call_summaries WHERE call_id = ? AND owner_id = ?',
      [callId, req.user.userId]
    );
    if (existing) {
      await db.run('UPDATE call_summaries SET summary = ? WHERE id = ?', [summary, existing.id]);
    } else {
      await db.run(
        'INSERT INTO call_summaries (id, call_id, owner_id, other_id, summary) VALUES (?, ?, ?, ?, ?)',
        [uuidv4(), callId, req.user.userId, await safeOtherId(req.user.userId, otherId), summary]
      );
    }

    res.json({ summary: summary.trim() });
  } catch (e) {
    sendServerError(res, e, 'callAssist.summarize');
  }
}));

// --- 通話要約一覧の取得 ---
router.get('/summaries', verifyToken, asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);
  const summaries = await db.all(
    `SELECT cs.call_id, cs.summary, cs.created_at, cs.other_id,
            u.display_name AS other_name, u.profile_pic AS other_pic
     FROM call_summaries cs
     LEFT JOIN users u ON u.id = cs.other_id
     WHERE cs.owner_id = ?
     ORDER BY cs.created_at DESC LIMIT ?`,
    [req.user.userId, limit]
  );
  res.json(summaries);
}));

module.exports = router;
module.exports.isConfigured = isConfigured;
