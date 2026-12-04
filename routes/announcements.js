// routes/announcements.js
// アプリ側: 運営からの最新のお知らせを読む(トーク一覧でポップアップに出す。public/js/announce.js)。
// 作る・取り消すのは管理API(routes/admin.js)だけ。
const express = require('express');
const { verifyToken } = require('../utils/authMiddleware');
const { asyncHandler } = require('../utils/asyncHandler');
const announcements = require('../utils/announcements');

const router = express.Router();

// 最後に送ったお知らせ(取り消し・まだ送っていない分は出さない)。無ければ announcement: null
router.get('/latest', verifyToken, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const a = await announcements.latestSent();
  res.json({
    announcement: a ? { id: a.id, title: a.title, body: a.body, version: a.version || null, sentAt: announcements.iso(a.sent_at) } : null,
  });
}));

module.exports = router;
