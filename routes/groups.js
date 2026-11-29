// routes/groups.js
// グループ作成・招待・削除 + キー・ラチェット(鍵更新)のトリガー
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db/db');
const { verifyToken } = require('../utils/authMiddleware');
const { broadcastToUser } = require('../ws/wsServer');
const { asyncHandler } = require('../utils/asyncHandler');
const { validateMessageInput } = require('../utils/messageContent');
const { rejectIfProfane, censorBodyAndBanAfter } = require('../utils/moderation');
const { messageSendLimiter } = require('../utils/rateLimits');
const { isValidIconUrl } = require('../utils/iconStore');
const { areFriends, isBlockedEither } = require('../utils/relations');
const disappearing = require('../utils/disappearing');
const chatPrefs = require('../utils/chatPrefs');

// 暗号化済みグループ鍵1件の上限(X3DHで包んだ32バイト鍵なら数百文字。巨大な値でDBを埋めさせない)
const MAX_ENC_KEY_LENGTH = 8192;
const isEncKeyEntry = (e) => !!e && typeof e.userId === 'string' && typeof e.encryptedGroupKey === 'string'
  && e.encryptedGroupKey.length > 0 && e.encryptedGroupKey.length <= MAX_ENC_KEY_LENGTH;


const router = express.Router();
const deviceKeys = require('../utils/deviceKeys');

// 配った鍵が、その人の今の端末全部に届く形になっているか。
// 端末ごとの鍵(e3)で包んでいない古い形、または配った後に端末が増えた場合は「配り直しが要る」
// 判定は「今その人が使っている端末の鍵が、全部あて先に入っているか」(時刻の比較はしない。時計のずれで配り直しが止まらなくなるため)
async function distributionStale(row) {
  const keys = await deviceKeys.activeKeys(row.user_id);
  if (!keys.length) return false; // 端末の鍵がまだ無い人には、今まで通りの形でしか配れない
  const payload = String(row.encrypted_group_key || '');
  if (!payload.includes('"e3"')) return true;
  return keys.some(k => !payload.includes(k + '.'));
}

// 指定ユーザーがそのグループの現メンバーかどうかを確認する共通ヘルパー。
// これが無いと、groupIdとmsgIdさえ知っていれば部外者でも
// メッセージの閲覧・送信・既読・ピン留めができてしまう重大な権限バグになる。
async function isGroupMember(groupId, userId) {
  const row = await db.get(
    'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL',
    [groupId, userId]
  );
  return !!row;
}

// --- 自分が所属するグループ一覧を取得 ---
router.get('/list', verifyToken, asyncHandler(async (req, res) => {
  const rows = await db.all(
    `SELECT g.id, g.name, g.owner_id, g.key_version, g.created_at, g.avatar_url, gm.joined_at, gm.last_read_at
     FROM groups g
     JOIN group_members gm ON gm.group_id = g.id
     WHERE gm.user_id = ? AND gm.left_at IS NULL
     ORDER BY g.created_at DESC`,
    [req.user.userId]
  );
  // グループが増えても問い合わせの数が増えすぎないよう、メンバー・最新メッセージ・未読数はまとめて取る
  // (以前はグループごとに3回ずつ引いていて、トーク一覧の読み込みが遅くなる原因の一つだった)
  const me = req.user.userId;
  const ids = rows.map(g => g.id);
  const membersBy = new Map();
  const lastBy = new Map();
  const unreadBy = new Map();
  // チャットごとの設定(ピン留め・ミュート・非表示・トーク削除)は1回でまとめて読む
  const prefs = await chatPrefs.loadPrefs(me);
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    const mrows = await db.all(
      `SELECT gm.group_id, u.id as user_id, u.display_name, u.profile_pic
       FROM group_members gm JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id IN (${ph}) AND gm.left_at IS NULL`,
      ids
    );
    for (const m of mrows) {
      if (!membersBy.has(m.group_id)) membersBy.set(m.group_id, []);
      membersBy.get(m.group_id).push(m);
    }
    // 参加前のメッセージは一覧にも出さない(履歴と同じ)
    const lrows = await db.all(
      `SELECT x.group_id, x.content, x.created_at, x.encrypted, x.key_version, x.msg_type
         FROM group_messages x
         JOIN group_members gm ON gm.group_id = x.group_id AND gm.user_id = ? AND gm.left_at IS NULL
        WHERE x.group_id IN (${ph}) AND x.deleted_at IS NULL AND (gm.joined_at IS NULL OR x.created_at >= gm.joined_at)
          AND ${disappearing.notExpiredSql('x')}
          AND x.id = (
            SELECT y.id FROM group_messages y
             WHERE y.group_id = x.group_id AND y.deleted_at IS NULL AND (gm.joined_at IS NULL OR y.created_at >= gm.joined_at)
               AND ${disappearing.notExpiredSql('y')}
             ORDER BY y.created_at DESC, y.id DESC LIMIT 1)`,
      [me, ...ids, disappearing.nowParam(), disappearing.nowParam()]
    );
    for (const l of lrows) lastBy.set(l.group_id, l);
    // 未読数: 最後に開いた時(まだ開いていなければ参加した時)より後に、他の人が送った分
    const urows = await db.all(
      `SELECT x.group_id, COUNT(*) AS c
         FROM group_messages x
         JOIN group_members gm ON gm.group_id = x.group_id AND gm.user_id = ? AND gm.left_at IS NULL
        WHERE x.group_id IN (${ph}) AND x.sender_id != ? AND x.deleted_at IS NULL
          AND COALESCE(gm.last_read_at, gm.joined_at) IS NOT NULL
          AND x.created_at > COALESCE(gm.last_read_at, gm.joined_at)
          AND ${disappearing.notExpiredSql('x')}
        GROUP BY x.group_id`,
      [me, ...ids, me, disappearing.nowParam()]
    );
    for (const u of urows) unreadBy.set(u.group_id, Number(u.c) || 0);
    // 「トークを削除」(自分だけ)したグループは、削除した時刻より後の分だけで数え直す(その分だけ追加で1回引く)
    const clearedIds = ids.filter(id => chatPrefs.prefOf(prefs, 'group', id).clearedAt > 0);
    if (clearedIds.length) {
      const cph = clearedIds.map(() => '?').join(',');
      const crows = await db.all(
        `SELECT x.group_id, x.created_at
           FROM group_messages x
           JOIN group_members gm ON gm.group_id = x.group_id AND gm.user_id = ? AND gm.left_at IS NULL
          WHERE x.group_id IN (${cph}) AND x.sender_id != ? AND x.deleted_at IS NULL
            AND COALESCE(gm.last_read_at, gm.joined_at) IS NOT NULL
            AND x.created_at > COALESCE(gm.last_read_at, gm.joined_at)
            AND ${disappearing.notExpiredSql('x')}`,
        [me, ...clearedIds, me, disappearing.nowParam()]
      );
      for (const id of clearedIds) unreadBy.set(id, 0);
      for (const r of crows) {
        if (chatPrefs.toMs(r.created_at) > chatPrefs.prefOf(prefs, 'group', r.group_id).clearedAt) {
          unreadBy.set(r.group_id, (unreadBy.get(r.group_id) || 0) + 1);
        }
      }
    }
  }
  const groups = [];
  for (const g of rows) {
    const members = membersBy.get(g.id) || [];
    const pref = chatPrefs.prefOf(prefs, 'group', g.id);
    let lastMsg = lastBy.get(g.id) || null;
    // 「トークを削除」した時刻より前が最新なら、まだ何も話していない扱いにする
    if (lastMsg && chatPrefs.toMs(lastMsg.created_at) <= pref.clearedAt) lastMsg = null;
    const unreadCount = unreadBy.get(g.id) || 0;
    groups.push({
      groupId: g.id,
      name: g.name,
      ownerId: g.owner_id,
      isOwner: g.owner_id === me,
      keyVersion: g.key_version,
      avatarUrl: g.avatar_url || null,
      members: members.map(m => ({ userId: m.user_id, displayName: m.display_name, profilePic: m.profile_pic })),
      lastMessage: lastMsg ? { content: lastMsg.content, createdAt: lastMsg.created_at, encrypted: !!lastMsg.encrypted, keyVersion: lastMsg.key_version, msgType: lastMsg.msg_type || 'text' } : null,
      unreadCount,
      ...chatPrefs.listFields(pref, lastMsg ? chatPrefs.toMs(lastMsg.created_at) : 0),
    });
  }
  // 新しいメッセージがあったグループを上に(LINEと同じ。以前は作った順のままだった)
  const t = g => new Date((g.lastMessage && g.lastMessage.createdAt) || 0).getTime();
  groups.sort((a, b) => t(b) - t(a));
  res.json({ groups });
}));

// --- グループ作成 ---
// body: { name, memberIds: [userId, ...] } (memberIdsは作成者以外の初期メンバー)
router.post('/create', verifyToken, asyncHandler(async (req, res) => {
  const { name, memberIds, encryptedKeysForMembers } = req.body;
  if (await rejectIfProfane(req, res, name)) return;
  if (!name || typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'グループ名が必要です' });
  if (/[<>]/.test(name)) return res.status(400).json({ error: '使えない文字が含まれています' });
  if (memberIds != null && (!Array.isArray(memberIds) || memberIds.length > 200)) {
    return res.status(400).json({ error: 'メンバーの指定が正しくありません' });
  }
  // 表示崩壊・DB肥大化防止のため上限を設ける(display_nameと同基準)
  if (name.length > 50) return res.status(400).json({ error: 'グループ名は50文字以内にしてください' });

  const groupId = uuidv4();
  await db.run('INSERT INTO groups (id, name, owner_id, key_version) VALUES (?, ?, ?, 1)', [groupId, name.replace(/\s+/g, ' ').trim(), req.user.userId]);
  await db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', [groupId, req.user.userId]);

  const addedMembers = [req.user.userId];
  if (Array.isArray(memberIds)) {
    for (const uid of memberIds) {
      if (typeof uid !== 'string' || uid === req.user.userId) continue; // 作成者は既に追加済み
      // 本人の同意なしに知らない人をグループへ入れられないよう、友だちだけ追加できる
      if (!(await areFriends(req.user.userId, uid))) continue;
      // ブロックしている/されている相手は入れない(ブロックされた人がグループを作って相手に連絡できてしまう)
      if (await isBlockedEither(req.user.userId, uid)) continue;
      const already = await db.get('SELECT * FROM group_members WHERE group_id=? AND user_id=?', [groupId, uid]);
      if (already) continue;
      await db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', [groupId, uid]);
      addedMembers.push(uid);
      broadcastToUser(uid, { type: 'added_to_group', groupId, name });
    }
  }

  // クライアントが生成した初期グループ鍵(全メンバー分、X3DHで個別暗号化済み)を保存
  if (Array.isArray(encryptedKeysForMembers)) {
    for (const entry of encryptedKeysForMembers) {
      if (!isEncKeyEntry(entry) || !addedMembers.includes(entry.userId)) continue; // メンバー以外宛の鍵は保存しない
      await db.run(
        'INSERT INTO group_key_distributions (id, group_id, user_id, key_version, encrypted_group_key) VALUES (?, ?, ?, 1, ?)',
        [uuidv4(), groupId, entry.userId, entry.encryptedGroupKey]
      );
    }
  }

  res.json({ groupId, name, keyVersion: 1, members: addedMembers });
}));

// --- メンバー招待 ---
// クライアント側が新グループ鍵を生成し、暗号化した鍵を全メンバー分アップロードする想定。
// body: { groupId, targetUserId | targetUsername(=ユーザーIDコード), encryptedKeysForMembers: [{userId, encryptedGroupKey}] }
router.post('/invite', verifyToken, asyncHandler(async (req, res) => {
  const { groupId, targetUserId, targetUsername, encryptedKeysForMembers } = req.body || {};
  if (typeof groupId !== 'string') return res.status(400).json({ error: 'グループが見つかりません' });

  const group = await db.get('SELECT * FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });

  // 呼び出し元がこのグループの現メンバーかどうかのチェック。
  // これが無いと、groupIdさえ知っていれば部外者でも勝手に他人をグループへ
  // 追加でき、しかも鍵ローテーション(key_version更新)まで引き起こせてしまう
  // 重大な権限バグになる。
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }

  // 招待できるのは自分の友だちだけ(同意の無い追加を防ぐ)。
  // 以前はメールアドレス(username)で引いていたため、「そのユーザーは見つかりません」の出し分けで
  // 好きなメールアドレスが登録済みかどうかを調べられた。しかも画面はユーザーIDコードを送っており、
  // メールで引く仕様と食い違って招待自体が通らなかった。
  // 存在しない・友だちでない、はどちらも同じ応答にする。
  let targetUser = null;
  if (typeof targetUserId === 'string' && targetUserId) {
    targetUser = await db.get('SELECT id FROM users WHERE id = ?', [targetUserId]);
  } else if (typeof targetUsername === 'string' && targetUsername) {
    targetUser = await db.get('SELECT id FROM users WHERE user_id = ?', [targetUsername.trim()]);
  }
  if (!targetUser || !(await areFriends(req.user.userId, targetUser.id)) || await isBlockedEither(req.user.userId, targetUser.id)) {
    return res.status(404).json({ error: '招待できるのは友だちだけです' });
  }

  const already = await db.get('SELECT * FROM group_members WHERE group_id=? AND user_id=? AND left_at IS NULL', [groupId, targetUser.id]);
  if (already) return res.status(409).json({ error: 'すでにメンバーです' });

  // 鍵ラチェット: バージョンを上げる (前方秘匿性 - 新メンバーは過去メッセージを読めない)
  const newVersion = group.key_version + 1;
  const bump = await db.run('UPDATE groups SET key_version = ? WHERE id = ? AND key_version = ?', [newVersion, groupId, group.key_version]);
  if (!bump || !bump.changes) return res.status(409).json({ error: '同時にほかの変更がありました。もう一度試してください', keyVersion: group.key_version });
  // 前に抜けた(外された)人を招待し直す時は、行が残っているので INSERT すると主キーが重複して失敗していた
  const formerRow = await db.get('SELECT 1 AS ok FROM group_members WHERE group_id=? AND user_id=?', [groupId, targetUser.id]);
  if (formerRow) {
    await db.run('UPDATE group_members SET left_at = NULL, joined_at = CURRENT_TIMESTAMP, last_read_at = NULL WHERE group_id = ? AND user_id = ?', [groupId, targetUser.id]); // 前の既読位置が残ると、抜けていた間の分まで未読に数えていた
  } else {
    await db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', [groupId, targetUser.id]);
  }

  // クライアントが生成した「メンバーごとに暗号化した新グループ鍵」を保存・配布
  if (Array.isArray(encryptedKeysForMembers)) {
    for (const entry of encryptedKeysForMembers) {
      // メンバー以外宛の鍵を保存したり、無関係な人へ通知を飛ばしたりさせない
      if (!isEncKeyEntry(entry)) continue;
      if (!(await isGroupMember(groupId, entry.userId))) continue;
      await db.run(
        'INSERT INTO group_key_distributions (id, group_id, user_id, key_version, encrypted_group_key) VALUES (?, ?, ?, ?, ?)',
        [uuidv4(), groupId, entry.userId, newVersion, entry.encryptedGroupKey]
      );
      broadcastToUser(entry.userId, {
        type: 'group_key_rotated',
        groupId,
        keyVersion: newVersion,
        reason: 'member_joined',
      });
    }
  }

  res.json({ ok: true, groupId, keyVersion: newVersion, invitedUserId: targetUser.id });
}));

// --- メンバー削除・脱退 ---
// 脱退が確定した瞬間に鍵を更新 (後方秘匿性 - 抜けた人は以後のメッセージを読めない)
// body: { groupId, removeUserId, encryptedKeysForRemainingMembers: [{userId, encryptedGroupKey}] }
router.post('/remove-member', verifyToken, asyncHandler(async (req, res) => {
  const { groupId, removeUserId, encryptedKeysForRemainingMembers } = req.body;

  const group = await db.get('SELECT * FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });

  // 権限チェック: オーナー本人による削除、または本人による自主脱退のみ許可する。
  // (このチェックが無いと、メンバーであれば誰でも他人を削除できてしまう
  //  重大な権限バグになるため必須)
  if (!removeUserId || typeof removeUserId !== 'string') {
    return res.status(400).json({ error: 'removeUserId が必要です' });
  }
  // 対象が現役メンバーでない場合は何もしない。以前は素通りして鍵の版だけが上がり、
  // 新しい版の鍵が誰にも配られず、以降のメッセージが全員復号できなくなっていた。
  const target = await db.get(
    'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL',
    [groupId, removeUserId]
  );
  if (!target) return res.status(404).json({ error: '対象のメンバーが見つかりません' });

  const isOwner = group.owner_id === req.user.userId;
  const isSelfLeaving = removeUserId === req.user.userId;
  if (!isOwner && !isSelfLeaving) {
    return res.status(403).json({ error: 'メンバーを削除する権限がありません' });
  }
  // オーナーが抜ける時は、いちばん前から入っている人にオーナーを引き継ぐ(LINEと同じく誰でも抜けられる)
  let newOwnerId = null;
  if (isSelfLeaving && group.owner_id === removeUserId) {
    const next = await db.get(
      'SELECT user_id FROM group_members WHERE group_id = ? AND user_id <> ? AND left_at IS NULL ORDER BY joined_at ASC LIMIT 1',
      [groupId, removeUserId]
    );
    newOwnerId = next ? next.user_id : null;
  }

  // 先に版を上げる(取れなかったら何も変えずに戻す。外したのに版が上がらない、を防ぐ)
  const newVersion = group.key_version + 1;
  const bump = await db.run('UPDATE groups SET key_version = ? WHERE id = ? AND key_version = ?', [newVersion, groupId, group.key_version]);
  if (!bump || !bump.changes) return res.status(409).json({ error: '同時にほかの変更がありました。もう一度試してください', keyVersion: group.key_version });
  await db.run(
    'UPDATE group_members SET left_at = CURRENT_TIMESTAMP WHERE group_id = ? AND user_id = ?',
    [groupId, removeUserId]
  );
  // 抜けた人のこのグループの設定(ピン留め・ミュートなど)は要らないので消す(ピン留めの数を食い続けないように)
  await db.run("DELETE FROM chat_prefs WHERE user_id = ? AND kind = 'group' AND peer_id = ?", [removeUserId, groupId]);
  if (newOwnerId) await db.run('UPDATE groups SET owner_id = ? WHERE id = ?', [newOwnerId, groupId]);
  const remaining = await db.get('SELECT COUNT(*) AS n FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  if (!remaining || Number(remaining.n) === 0) {
    // 最後の1人が抜けた。誰も読めない暗号文と鍵を残しておく意味は無いので消す(グループ自体は誰の一覧にも出なくなる)
    await db.run('DELETE FROM group_messages WHERE group_id = ?', [groupId]);
    await db.run('DELETE FROM group_key_distributions WHERE group_id = ?', [groupId]);
    await db.run('DELETE FROM conversation_ttl WHERE conv_key = ?', [disappearing.groupKey(groupId)]);
  } else {
    // 「〇〇が退出しました」(外された時は「〇〇を退出させました」)をトークに出す
    try {
      const u = await db.get('SELECT display_name FROM users WHERE id = ?', [removeUserId]);
      const content = JSON.stringify({ __notice__: { kind: isSelfLeaving ? 'left' : 'removed', name: (u && u.display_name) || 'ユーザー' } });
      const nid = uuidv4();
      await db.run("INSERT INTO group_messages (id, group_id, sender_id, content, msg_type, encrypted, key_version) VALUES (?, ?, ?, ?, 'notice', false, ?)", [nid, groupId, removeUserId, content, newVersion]);
      const m = await db.get('SELECT * FROM group_messages WHERE id = ?', [nid]);
      const rest = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
      rest.forEach(mm => broadcastToUser(mm.user_id, { type: 'group_message', groupId, message: { id: m.id, groupId, senderId: m.sender_id, content: m.content, msgType: 'notice', encrypted: false, keyVersion: m.key_version, createdAt: m.created_at } }));
      if (newOwnerId) rest.forEach(mm => broadcastToUser(mm.user_id, { type: 'group_updated', groupId }));
    } catch (e) { console.error('[groups] leave notice failed:', e.message); }
  }

  // 自分で抜ける人が作った「新しい鍵」は受け取らない。作った本人が中身を知っているので、
  // それを残りのメンバーに配ると、抜けた後のメッセージも読める鍵を握らせることになる。
  // この場合は新しい版の鍵が誰にも無い状態になり、残ったメンバーの端末が自動で作り直す(key-status)。
  if (!isSelfLeaving && Array.isArray(encryptedKeysForRemainingMembers)) {
    for (const entry of encryptedKeysForRemainingMembers) {
      // 抜けた本人や部外者宛の新しい鍵は保存しない(抜けた人が以後のメッセージを読めてしまう)
      if (!isEncKeyEntry(entry) || entry.userId === removeUserId) continue;
      if (!(await isGroupMember(groupId, entry.userId))) continue;
      await db.run(
        'INSERT INTO group_key_distributions (id, group_id, user_id, key_version, encrypted_group_key) VALUES (?, ?, ?, ?, ?)',
        [uuidv4(), groupId, entry.userId, newVersion, entry.encryptedGroupKey]
      );
      broadcastToUser(entry.userId, {
        type: 'group_key_rotated',
        groupId,
        keyVersion: newVersion,
        reason: 'member_left',
      });
    }
  }

  broadcastToUser(removeUserId, { type: 'removed_from_group', groupId });
  // グループ通話に入っていたら、そこからも外す
  try { require('../ws/wsServer').kickFromGroupCall(groupId, removeUserId); require('../ws/wsServer').kickFromLive(groupId, removeUserId); } catch (_) {}
  if (isSelfLeaving) {
    // 新しい鍵が誰にも無いので、開いている残りのメンバーに作り直してもらう
    const rest = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
    rest.forEach(m => broadcastToUser(m.user_id, { type: 'group_key_rotated', groupId, keyVersion: newVersion, reason: 'member_left' }));
  }

  res.json({ ok: true, groupId, keyVersion: newVersion });
}));

// --- グループアイコン設定 ---
// body: { url } (先に POST /api/icons でアップロードして得たURL。空文字で削除)
router.post('/:groupId/icon', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const { url } = req.body || {};
  require('../utils/auditLog').mark({ action: url ? 'group.icon.update' : 'group.icon.remove', target: 'group:' + groupId });
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  if (url && !isValidIconUrl(url, req)) return res.status(400).json({ error: 'アイコンのURLが不正です' });
  await db.run('UPDATE groups SET avatar_url = ? WHERE id = ?', [url || null, groupId]);
  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  for (const m of members) {
    if (m.user_id !== req.user.userId) broadcastToUser(m.user_id, { type: 'group_updated', groupId });
  }
  res.json({ ok: true, avatarUrl: url || null });
}));

// --- グループ名の変更(メンバーなら誰でも。LINEと同じ) ---
router.post('/:groupId/name', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!(await isGroupMember(groupId, req.user.userId))) return res.status(403).json({ error: 'このグループのメンバーではありません' });
  const name = typeof req.body?.name === 'string' ? req.body.name.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 50) return res.status(400).json({ error: 'グループ名は1〜50文字にしてください' });
  if (/[<>]/.test(name)) return res.status(400).json({ error: '使えない文字が含まれています' });
  if (await rejectIfProfane(req, res, name)) return;
  await db.run('UPDATE groups SET name = ? WHERE id = ?', [name, groupId]);
  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  for (const m of members) if (m.user_id !== req.user.userId) broadcastToUser(m.user_id, { type: 'group_updated', groupId, name });
  res.json({ ok: true, name });
}));

// --- 現行バージョンの鍵をまだ受け取っていないメンバーがいるグループ一覧 ---
// 自分がその現行鍵を持っている(=配れる)グループだけを返す。
// 暗号鍵をまだ作っていないメンバーがいても先にグループを作れるようにするための仕組み。
router.get('/pending-keys', verifyToken, asyncHandler(async (req, res) => {
  const mine = await db.all(
    `SELECT g.id, g.key_version
     FROM groups g
     JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ? AND gm.left_at IS NULL
     JOIN group_key_distributions d ON d.group_id = g.id AND d.user_id = ? AND d.key_version = g.key_version`,
    [req.user.userId, req.user.userId]
  );
  const groups = [];
  for (const g of mine) {
    const rows = await db.all(
      `SELECT gm.user_id
       FROM group_members gm
       WHERE gm.group_id = ? AND gm.left_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM group_key_distributions d
           WHERE d.group_id = gm.group_id AND d.user_id = gm.user_id AND d.key_version = ?
         )`,
      [g.id, g.key_version]
    );
    const ids = rows.map(r => r.user_id);
    // 届いてはいるが、新しい端末に届かない形のもの(PCとスマホの両方で読めるように配り直す)
    const have = await db.all(
      `SELECT d.user_id, d.encrypted_group_key, d.created_at FROM group_key_distributions d
         JOIN group_members gm ON gm.group_id = d.group_id AND gm.user_id = d.user_id AND gm.left_at IS NULL
        WHERE d.group_id = ? AND d.key_version = ?`,
      [g.id, g.key_version]
    );
    for (const r of have) if (!ids.includes(r.user_id) && await distributionStale(r)) ids.push(r.user_id);
    if (ids.length) groups.push({ groupId: g.id, keyVersion: g.key_version, userIds: ids });
  }
  res.json({ groups });
}));

// --- 鍵の作り直し ---
// 誰も今の鍵を読めなくなった(端末の入れ替えなどで鍵が合わなくなった)グループを立て直す。
// 現メンバーなら誰でも、新しい鍵を作って全メンバー宛に配れる。これ以降のメッセージは全員読める。
// 以前のメッセージは、元の鍵を持っている端末でだけ読める(鍵が無ければ復元できない)。
// body: { expectedVersion, encryptedKeysForMembers: [{userId, encryptedGroupKey}] }
// 鍵の作り直しは、普通は新しい端末の時くらいしか起きない。悪意あるメンバーが何度も作り直して、
// ほかの人あてに壊れた鍵を配り続ける嫌がらせを抑える(1人1時間に5回まで)
const rotateLimiter = require('express-rate-limit')({
  windowMs: 60 * 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false,
  ...require('../utils/rateLimits').perUser,
  message: { error: '鍵の作り直しが多すぎます。しばらくしてから試してください' },
});
// 承認待ちの端末(パスワードを知った別人かもしれない)には、鍵の入れ替え・配布をさせない
router.post('/:groupId/rotate-key', rotateLimiter, verifyToken, deviceKeys.requireApprovedSession, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const { expectedVersion, encryptedKeysForMembers } = req.body || {};
  const group = await db.get('SELECT * FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  // 同時に誰かが作り直していたら、二重に版が進まないようにする
  if (Number(expectedVersion) !== group.key_version) {
    return res.status(409).json({ error: '鍵のバージョンが変わっています。開き直してください', keyVersion: group.key_version });
  }
  if (!Array.isArray(encryptedKeysForMembers) || !encryptedKeysForMembers.length) {
    return res.status(400).json({ error: '配布データが不正です' });
  }
  const mine = encryptedKeysForMembers.find(e => e && e.userId === req.user.userId && typeof e.encryptedGroupKey === 'string');
  if (!mine) return res.status(400).json({ error: '自分宛の鍵が含まれていません' });
  // オーナー以外が作り直す時は、鍵を受け取れる(身元鍵を登録済みの)メンバー全員分を必須にする。
  // 以前は自分の分だけで版を進められ、他のメンバー全員が新しいメッセージを読めなくなる嫌がらせができた(コミュニティは対策済み)
  if (group.owner_id !== req.user.userId) {
    const need = await db.all(
      `SELECT m.user_id FROM group_members m JOIN identity_keys k ON k.user_id = m.user_id
        WHERE m.group_id = ? AND m.left_at IS NULL`,
      [groupId]
    );
    const given = new Set(encryptedKeysForMembers.filter(isEncKeyEntry).map(e => e.userId));
    if (need.some(n => !given.has(n.user_id))) {
      return res.status(400).json({ error: 'メンバー全員分の鍵が必要です' });
    }
  }

  const newVersion = group.key_version + 1;
  // 版の更新は「期待した版のときだけ」。先に取った人が勝つ
  const upd = await db.run('UPDATE groups SET key_version = ? WHERE id = ? AND key_version = ?', [newVersion, groupId, group.key_version]);
  // 同時に2台が作り直すと、後で読み直した版はどちらから見ても newVersion になる。実際に自分の更新が効いたかで判定する
  if (!upd || !upd.changes) {
    return res.status(409).json({ error: '鍵のバージョンが変わっています。開き直してください' });
  }
  let delivered = 0;
  for (const entry of encryptedKeysForMembers) {
    if (!isEncKeyEntry(entry)) continue;
    if (!(await isGroupMember(groupId, entry.userId))) continue;
    await db.run(
      'INSERT INTO group_key_distributions (id, group_id, user_id, key_version, encrypted_group_key) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), groupId, entry.userId, newVersion, entry.encryptedGroupKey]
    );
    delivered++;
    if (entry.userId !== req.user.userId) {
      broadcastToUser(entry.userId, { type: 'group_key_rotated', groupId, keyVersion: newVersion, reason: 'rekey' });
    }
  }
  res.json({ ok: true, groupId, keyVersion: newVersion, delivered });
}));

// --- 後から鍵を配る ---
// body: { keyVersion, encryptedKeysForMembers: [{userId, encryptedGroupKey}] }
// 現行バージョンの鍵を持つ現メンバーだけが、まだ鍵を持っていない現メンバー宛にのみ配れる(上書き不可)。
// 承認待ちの端末(パスワードを知った別人かもしれない)には、鍵の入れ替え・配布をさせない
router.post('/:groupId/distribute-keys', verifyToken, deviceKeys.requireApprovedSession, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const { keyVersion, encryptedKeysForMembers } = req.body;
  const group = await db.get('SELECT * FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  if (Number(keyVersion) !== group.key_version) {
    return res.status(409).json({ error: '鍵のバージョンが古くなっています', keyVersion: group.key_version });
  }
  const holds = await db.get(
    'SELECT 1 FROM group_key_distributions WHERE group_id=? AND user_id=? AND key_version=?',
    [groupId, req.user.userId, group.key_version]
  );
  if (!holds) return res.status(403).json({ error: 'このグループの現在の鍵を持っていません' });
  if (!Array.isArray(encryptedKeysForMembers)) return res.status(400).json({ error: '配布データが不正です' });

  let delivered = 0;
  for (const entry of encryptedKeysForMembers) {
    if (!isEncKeyEntry(entry)) continue;
    if (!(await isGroupMember(groupId, entry.userId))) continue;
    const exists = await db.get(
      'SELECT id, user_id, encrypted_group_key, created_at FROM group_key_distributions WHERE group_id=? AND user_id=? AND key_version=?',
      [groupId, entry.userId, group.key_version]
    );
    if (exists) {
      // 新しい端末に届かない古い形のときだけ、端末ごとの形(e3)で置き換える
      if (!entry.encryptedGroupKey.includes('"e3"') || !(await distributionStale(exists))) continue;
      await db.run('UPDATE group_key_distributions SET encrypted_group_key = ?, created_at = CURRENT_TIMESTAMP WHERE id = ?', [entry.encryptedGroupKey, exists.id]);
      delivered++;
      broadcastToUser(entry.userId, { type: 'group_key_rotated', groupId, keyVersion: group.key_version, reason: 'key_delivered' });
      continue;
    }
    await db.run(
      'INSERT INTO group_key_distributions (id, group_id, user_id, key_version, encrypted_group_key) VALUES (?, ?, ?, ?, ?)',
      [uuidv4(), groupId, entry.userId, group.key_version, entry.encryptedGroupKey]
    );
    delivered++;
    broadcastToUser(entry.userId, { type: 'group_key_rotated', groupId, keyVersion: group.key_version, reason: 'key_delivered' });
  }
  res.json({ ok: true, delivered });
}));

// --- 自分宛の最新グループ鍵を取得 ---
// --- 今の版の鍵を誰か持っているか ---
// 誰も持っていない(本人が抜けた直後など)なら、残ったメンバーの端末が新しい鍵を作って配る。
router.get('/:groupId/key-status', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  const group = await db.get('SELECT key_version FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });
  const holder = await db.get(
    `SELECT 1 AS ok FROM group_key_distributions d
       JOIN group_members gm ON gm.group_id = d.group_id AND gm.user_id = d.user_id AND gm.left_at IS NULL
      WHERE d.group_id = ? AND d.key_version = ? LIMIT 1`,
    [groupId, group.key_version]
  );
  res.json({ keyVersion: group.key_version, orphaned: !holder });
}));

router.get('/:groupId/my-key', verifyToken, asyncHandler(async (req, res) => {
  // 今のメンバーだけ(抜けた人に、在籍中に受け取った分も含めて鍵を渡し続けない)
  if (!(await isGroupMember(req.params.groupId, req.user.userId))) return res.status(403).json({ error: 'このグループのメンバーではありません' });
  const wantVer = parseInt(req.query.version, 10);
  const row = Number.isInteger(wantVer)
    ? await db.get(
        `SELECT * FROM group_key_distributions WHERE group_id=? AND user_id=? AND key_version=? ORDER BY created_at DESC LIMIT 1`,
        [req.params.groupId, req.user.userId, wantVer]
      )
    : await db.get(
        `SELECT * FROM group_key_distributions WHERE group_id=? AND user_id=? ORDER BY key_version DESC LIMIT 1`,
        [req.params.groupId, req.user.userId]
      );
  if (!row) return res.status(404).json({ error: '鍵が見つかりません' });
  res.json({ keyVersion: row.key_version, encryptedGroupKey: row.encrypted_group_key });
}));

// --- グループメッセージ送信 ---
// body: { content, mediaType?, mediaData?, encrypted? }
// mediaType: 'image' | 'video' | null（テキスト）
// mediaData: base64エンコードされたデータ
router.post('/:groupId/messages/send', messageSendLimiter, verifyToken, deviceKeys.requireApprovedSession, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  // 暗号化されていない(平文で届いた)時だけサーバーで調べられる。暗号文は送る側の端末が調べる
  if (!req.body?.encrypted) censorBodyAndBanAfter(req, res, ['content'], { groupId });
  const { content, mediaType, mediaData, mediaUrl, mediaPublicId, encryptedMetadata, chunkCount, encrypted, keyVersion, repliedToId } = req.body;
  if (!content) return res.status(400).json({ error: 'content required' });
  if (repliedToId !== undefined && repliedToId !== null && (typeof repliedToId !== 'string' || repliedToId.length > 64)) return res.status(400).json({ error: 'repliedToId が不正です' });
  // 個人チャットと同じ基準(本文の形と長さ、メディアの種類、mediaUrlはCloudinaryのみ)
  const badInput = validateMessageInput(req.body);
  if (badInput) return res.status(badInput === 'メッセージが長すぎます' ? 413 : 400).json({ error: badInput });

  const group = await db.get('SELECT * FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }

  const msgType = mediaType || 'text';
  // 画像・動画の場合、個人チャットと同じ形式でJSONとして保存する。
  // Cloudinary方式(mediaUrl)とBase64直送り方式(mediaData)の両方に対応する。
  let finalContent = content;
  if (mediaUrl) {
    finalContent = JSON.stringify({
      text: content,
      mediaType,
      mediaUrl,
      mediaPublicId: mediaPublicId || null,
      encryptedMetadata: encryptedMetadata || null,
      chunkCount: chunkCount || null,
    });
  } else if (mediaData) {
    finalContent = JSON.stringify({ text: content, media: mediaData, mediaType });
  }

  // 古い版の鍵で暗号化した文字は、後から入った人が読めない。送り直してもらう(画像・動画は長いアップロード中に版が進むことがあるので受け付ける)
  if (encrypted && !mediaUrl && Number.isInteger(keyVersion) && keyVersion < group.key_version) {
    return res.status(409).json({ error: 'グループの鍵が新しくなりました', staleKey: true, keyVersion: group.key_version });
  }
  // 返信先は同じグループの、消されていないメッセージだけ(ほかのグループのIDを指して中身を探られないように)
  let replyTo = null;
  if (repliedToId) {
    const r = await db.get(`SELECT id FROM group_messages WHERE id = ? AND group_id = ? AND deleted_at IS NULL AND ${disappearing.notExpiredSql()}`, [repliedToId, groupId, disappearing.nowParam()]);
    if (!r) return res.status(400).json({ error: '返信先のメッセージが見つかりません' });
    replyTo = r.id;
  }
  const msgId = uuidv4();
  // 消えるメッセージ: グループにタイマーがあれば期限を押す(無ければ NULL = 消えない)
  const expiresAt = await disappearing.expiresAtFor(disappearing.groupKey(groupId));
  await db.run(
    'INSERT INTO group_messages (id, group_id, sender_id, content, msg_type, encrypted, key_version, replied_to_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [msgId, groupId, req.user.userId, finalContent, msgType, !!encrypted, (Number.isInteger(keyVersion) && keyVersion >= 1 && keyVersion <= group.key_version) ? keyVersion : group.key_version, replyTo, expiresAt]
  );

  const msg = await db.get('SELECT * FROM group_messages WHERE id = ?', [msgId]);

  // グループメンバー全員にWebSocket通知
  const members = await db.all(
    'SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL',
    [groupId]
  );
  const { broadcastToUser, isUserOnline } = require('../ws/wsServer');
  const sender = await db.get('SELECT display_name, profile_pic FROM users WHERE id = ?', [req.user.userId]);
  const senderPic = require('../utils/pushPic').pushPic(sender?.profile_pic);
  const { sendPushToUser } = require('../utils/webPush');

  // このグループをミュートしているメンバーには、Push(FCM / Web Push)を送らない(画面のリアルタイム表示は今まで通り)
  const mutedIds = await chatPrefs.mutedUserIds(members.map(m => m.user_id), 'group', groupId);

  members.forEach(m => {
    const isSelf = m.user_id === req.user.userId;
    broadcastToUser(m.user_id, {
      type: 'group_message',
      groupId,
      message: {
        id: msg.id,
        groupId: msg.group_id,
        senderId: msg.sender_id,
        content: msg.content,
        msgType: msg.msg_type,
        encrypted: !!msg.encrypted,
        keyVersion: msg.key_version,
        repliedToId: msg.replied_to_id || null,
        createdAt: msg.created_at,
        expiresAt,
      }
    });

    // 自分自身はスキップ(送信元端末には既に表示済み)、Push通知も不要
    if (isSelf || mutedIds.has(m.user_id)) return;

    require('../utils/fcm').sendMessageNotification(
      m.user_id, `${sender?.display_name || 'ユーザー'} (${group.name})`,
      mediaType ? `[${mediaType === 'image' ? '画像' : mediaType === 'file' ? 'ファイル' : '動画'}]` : 'メッセージが届きました',
      'group', { containsMessage: true, senderId: req.userId, chatId: groupId, senderPic }
    ).catch(err => console.error('[fcm] group message failed:', err.message));

    // オフラインのメンバーにはPush通知。E2E暗号化のためcontentは復号できないので、
    // 通知には「誰から・どのグループに届いたか」だけを載せる。
    if (!isUserOnline(m.user_id)) {
      sendPushToUser(m.user_id, {
        type: 'new_group_message',
        groupId,
        groupName: group.name,
        senderName: sender?.display_name || 'ユーザー',
        senderPic,
        preview: mediaType ? `[${mediaType === 'image' ? '画像' : mediaType === 'file' ? 'ファイル' : '動画'}]` : 'メッセージが届きました',
      }, { containsMessage: true }).catch(err => console.error('[push] group message send failed:', err.message));
    }
  });

  res.json({ ok: true, message: msg });
}));

// --- グループメッセージ履歴取得 ---
router.get('/:groupId/messages', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const group = await db.get('SELECT * FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }

  // before: これより前を読む(上にスクロールした時)。日時として読めない値は無視する
  const before = typeof req.query.before === 'string' && req.query.before.length < 40 && !isNaN(Date.parse(req.query.before)) ? req.query.before : null;
  // 参加する前のメッセージは出さない(LINEと同じ。鍵も配られていないので、出しても「復号に失敗」が並ぶだけだった)
  const mem = await db.get('SELECT joined_at FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL', [groupId, req.user.userId]);
  const params = [groupId];
  let where = 'gm.group_id = ? AND gm.deleted_at IS NULL AND ' + disappearing.notExpiredSql('gm');
  params.push(disappearing.nowParam());
  if (mem && mem.joined_at) { where += ' AND gm.created_at >= ?'; params.push(mem.joined_at); }
  if (before) { where += ' AND gm.created_at < ?'; params.push(before); }
  // 「トークを削除」(自分だけ)した時刻より前は、この人にだけ見せない
  const { clearedAt } = await chatPrefs.getPref(req.user.userId, 'group', groupId);
  if (clearedAt > 0) {
    const after = chatPrefs.afterCond('gm.created_at', clearedAt);
    where += ' AND ' + after.sql;
    params.push(after.param);
  }
  const messages = await db.all(
    `SELECT gm.*, u.display_name FROM group_messages gm
     LEFT JOIN users u ON u.id = gm.sender_id
     WHERE ${where}
     ORDER BY gm.created_at DESC LIMIT 100`,
    params
  );

  // 誰が読んだか(既読アイコン用)。以前は読まれた瞬間のリアルタイム通知でしか表示されず、
  // 画面を開き直すと既読アイコンが全部消えていた。
  const readersBy = new Map();
  if (messages.length) {
    const ids = messages.map(m => m.id);
    const reads = await db.all(
      `SELECT message_id, user_id FROM group_message_reads WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY read_at ASC`,
      ids
    );
    for (const r of reads) {
      if (!readersBy.has(r.message_id)) readersBy.set(r.message_id, []);
      readersBy.get(r.message_id).push(r.user_id);
    }
  }
  for (const m of messages) m.reader_ids = readersBy.get(m.id) || [];
  // リアクション(絵文字ごとに押した人の一覧)
  if (messages.length) {
    const ids = messages.map(m => m.id);
    const rx = await db.all(
      `SELECT message_id, emoji, user_id FROM group_message_reactions WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC`,
      ids
    );
    const byMsg = new Map();
    for (const r of rx) {
      if (!byMsg.has(r.message_id)) byMsg.set(r.message_id, new Map());
      const em = byMsg.get(r.message_id);
      if (!em.has(r.emoji)) em.set(r.emoji, []);
      em.get(r.emoji).push(r.user_id);
    }
    for (const m of messages) {
      const em = byMsg.get(m.id);
      m.reactions = em ? [...em].map(([emoji, userIds]) => ({ emoji, userIds })) : [];
    }
  }

  res.json(messages.reverse());
}));

// --- グループを開いた(未読を0にする) ---
router.post('/:groupId/seen', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  await db.run('UPDATE group_members SET last_read_at = CURRENT_TIMESTAMP WHERE group_id = ? AND user_id = ? AND left_at IS NULL', [groupId, req.user.userId]);
  res.json({ ok: true });
}));

// --- グループを開かずに既読にする(トークリストの「既読にする」) ---
// 開いた時と同じこと(/seen で未読を0にする + 未読メッセージを既読として記録する)をサーバー側でやる。
// 個別の既読API(/messages/read)と同じく、既読を知らせない設定の人には記録しない・1回200件まで
router.post('/:groupId/read-all', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const me = req.user.userId;
  const group = await db.get('SELECT id FROM groups WHERE id = ?', [groupId]);
  if (!group) return res.status(404).json({ error: 'グループが見つかりません' });
  if (!(await isGroupMember(groupId, me))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  const mem = await db.get('SELECT joined_at FROM group_members WHERE group_id = ? AND user_id = ? AND left_at IS NULL', [groupId, me]);
  // 未読にあたるメッセージ(自分以外が送った・まだ自分が既読にしていない・参加前のものと消えたものは除く)を、先に取っておく
  let unread = [];
  if ((await require('../utils/userSettings').getSettings(me)).sendReadReceipts !== false) {
    const params = [me, groupId, me, disappearing.nowParam()];
    let where = `x.sender_id != ? AND x.group_id = ? AND x.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM group_message_reads r WHERE r.message_id = x.id AND r.user_id = ?)
      AND ${disappearing.notExpiredSql('x')}`;
    if (mem && mem.joined_at) { where += ' AND x.created_at >= ?'; params.push(mem.joined_at); }
    unread = await db.all(`SELECT x.id FROM group_messages x WHERE ${where} ORDER BY x.created_at DESC LIMIT 200`, params);
  }
  await db.run('UPDATE group_members SET last_read_at = CURRENT_TIMESTAMP WHERE group_id = ? AND user_id = ? AND left_at IS NULL', [groupId, me]);
  if (unread.length) await recordGroupReads(groupId, me, unread.map(r => r.id));
  res.json({ ok: true });
}));

// --- グループメッセージのリアクション(押す/もう一度押すと外す) ---
// body: { emoji }
router.post('/:groupId/messages/:msgId/react', verifyToken, asyncHandler(async (req, res) => {
  const { groupId, msgId } = req.params;
  const me = req.user.userId;
  const emoji = req.body && req.body.emoji;
  if (typeof emoji !== 'string' || !emoji || emoji.length > 10) return res.status(400).json({ error: '不正なemojiです' });
  if (!(await isGroupMember(groupId, me))) return res.status(403).json({ error: 'このグループのメンバーではありません' });
  const msg = await db.get('SELECT id FROM group_messages WHERE id = ? AND group_id = ? AND deleted_at IS NULL', [msgId, groupId]);
  if (!msg) return res.status(404).json({ error: 'メッセージが見つかりません' });
  const existing = await db.get('SELECT 1 AS ok FROM group_message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [msgId, me, emoji]);
  if (existing) {
    await db.run('DELETE FROM group_message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [msgId, me, emoji]);
  } else {
    // 1人が付けられる種類は12まで(連打でDBを埋められないように)
    const cnt = await db.get('SELECT COUNT(*) AS c FROM group_message_reactions WHERE message_id = ? AND user_id = ?', [msgId, me]);
    if (Number(cnt && cnt.c) >= 12) return res.status(429).json({ error: 'リアクションが多すぎます' });
    try {
      await db.run('INSERT INTO group_message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)', [msgId, me, emoji]);
    } catch (e) {
      // 同時に2回押された時の重複は成功として扱う
      const again = await db.get('SELECT 1 AS ok FROM group_message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [msgId, me, emoji]);
      if (!again) throw e;
    }
  }
  const rows = await db.all('SELECT emoji, user_id FROM group_message_reactions WHERE message_id = ? ORDER BY created_at ASC', [msgId]);
  const em = new Map();
  for (const r of rows) { if (!em.has(r.emoji)) em.set(r.emoji, []); em.get(r.emoji).push(r.user_id); }
  const reactions = [...em].map(([e, userIds]) => ({ emoji: e, userIds }));
  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  members.forEach(m => broadcastToUser(m.user_id, { type: 'group_message_reaction', groupId, messageId: msgId, reactions }));
  res.json({ ok: true, reactions });
}));

// 自分(readerId)が読んだメッセージを group_message_reads に記録し、メンバー全員へ何人読んだかを流す。
// 自分の送信メッセージ・このグループのものでないID・すでに記録済みのものは数えない(個別の既読API・まとめて既読で共通)
async function recordGroupReads(groupId, readerId, messageIds) {
  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);

  for (const msgId of messageIds) {
    if (typeof msgId !== 'string') continue;
    const msg = await db.get('SELECT sender_id FROM group_messages WHERE id = ? AND group_id = ?', [msgId, groupId]);
    if (!msg) continue;
    if (msg.sender_id === readerId) continue; // 自分の送信メッセージは既読対象外
    const already = await db.get('SELECT * FROM group_message_reads WHERE message_id = ? AND user_id = ?', [msgId, readerId]);
    if (already) continue;
    try {
      await db.run('INSERT INTO group_message_reads (message_id, user_id) VALUES (?, ?)', [msgId, readerId]);
    } catch (e) {
      // 同時に2回呼ばれた時の重複は、もう既読になっているだけなので飛ばす
      const dup = await db.get('SELECT 1 AS ok FROM group_message_reads WHERE message_id = ? AND user_id = ?', [msgId, readerId]);
      if (dup) continue;
      throw e;
    }

    // 何人が既読したかをメンバー全員に通知(自分のアイコンを表示するのではなく人数ベースで良い)
    const readCount = await db.get('SELECT COUNT(*) as cnt FROM group_message_reads WHERE message_id = ?', [msgId]);
    members.forEach(m => {
      broadcastToUser(m.user_id, {
        type: 'group_message_read',
        groupId,
        messageId: msgId,
        readerUserId: readerId,
        readCount: Number(readCount.cnt),
        totalMembers: members.length,
      });
    });
  }
}

// --- グループメッセージ既読マーク ---
// body: { messageIds: [id, ...] } (まとめて既読にする)
router.post('/:groupId/messages/read', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const { messageIds } = req.body;
  if (!Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > 200) {
    return res.status(400).json({ error: 'messageIds required' });
  }
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  // 既読を知らせない設定の人は、グループでも既読にしない(個人チャットと同じ)
  if ((await require('../utils/userSettings').getSettings(req.user.userId)).sendReadReceipts === false) return res.json({ ok: true });

  await recordGroupReads(groupId, req.user.userId, messageIds);

  res.json({ ok: true });
}));

// --- グループメッセージの既読者一覧取得 ---
router.get('/:groupId/messages/:msgId/reads', verifyToken, asyncHandler(async (req, res) => {
  if (!(await isGroupMember(req.params.groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  const reads = await db.all(
    `SELECT gmr.user_id, gmr.read_at, u.display_name FROM group_message_reads gmr
     JOIN users u ON u.id = gmr.user_id
     JOIN group_messages gmm ON gmm.id = gmr.message_id AND gmm.group_id = ?
     WHERE gmr.message_id = ?`,
    [req.params.groupId, req.params.msgId]
  );
  res.json({ reads: reads.map(r => ({ userId: r.user_id, displayName: r.display_name, readAt: r.read_at })) });
}));

// --- グループメッセージ編集 ---
router.post('/:groupId/messages/:msgId/edit', verifyToken, deviceKeys.requireApprovedSession, asyncHandler(async (req, res) => {
  const { groupId, msgId } = req.params;
  if (!req.body?.encrypted) censorBodyAndBanAfter(req, res, ['content'], { groupId });
  const { content, encrypted, keyVersion } = req.body;
  if (!content) return res.status(400).json({ error: 'content required' });
  const badEdit = validateMessageInput(req.body, { allowMedia: false });
  if (badEdit) return res.status(badEdit === 'メッセージが長すぎます' ? 413 : 400).json({ error: badEdit });
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }

  const msg = await db.get('SELECT * FROM group_messages WHERE id = ? AND group_id = ?', [msgId, groupId]);
  if (!msg) return res.status(404).json({ error: 'メッセージが見つかりません' });
  if (msg.sender_id !== req.user.userId) return res.status(403).json({ error: '権限がありません' });
  if (msg.msg_type === 'notice') return res.status(400).json({ error: 'この種類のメッセージは編集できません' });

  const now = new Date().toISOString();
  const grp = await db.get('SELECT key_version FROM groups WHERE id = ?', [groupId]);
  const newKv = (Number.isInteger(keyVersion) && keyVersion >= 1 && keyVersion <= (grp?.key_version || 1)) ? keyVersion : (grp?.key_version || msg.key_version);
  await db.run('UPDATE group_messages SET content = ?, encrypted = ?, key_version = ?, edited_at = ? WHERE id = ?', [content, !!encrypted, newKv, now, msgId]);

  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  members.forEach(m => {
    broadcastToUser(m.user_id, {
      type: 'group_message_edited',
      groupId,
      messageId: msgId,
      content,
      encrypted: !!encrypted,
      keyVersion: newKv,
      editedAt: now,
    });
  });

  res.json({ ok: true });
}));

// --- グループメッセージのピン留め切り替え ---
router.post('/:groupId/messages/:msgId/pin', verifyToken, asyncHandler(async (req, res) => {
  const { groupId, msgId } = req.params;
  const { pinned } = req.body;
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }

  const msg = await db.get('SELECT * FROM group_messages WHERE id = ? AND group_id = ?', [msgId, groupId]);
  if (!msg) return res.status(404).json({ error: 'メッセージが見つかりません' });

  const now = pinned ? new Date().toISOString() : null;
  await db.run('UPDATE group_messages SET pinned_at = ? WHERE id = ?', [now, msgId]);

  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  members.forEach(m => {
    broadcastToUser(m.user_id, { type: 'group_message_pinned', groupId, messageId: msgId, pinned: !!pinned });
  });

  res.json({ ok: true, pinned: !!pinned });
}));

// --- グループのピン留めメッセージ一覧取得 ---
router.get('/:groupId/pinned', verifyToken, asyncHandler(async (req, res) => {
  if (!(await isGroupMember(req.params.groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  const rows = await db.all(
    `SELECT gm.*, u.display_name FROM group_messages gm
     LEFT JOIN users u ON u.id = gm.sender_id
     WHERE gm.group_id = ? AND gm.pinned_at IS NOT NULL AND gm.deleted_at IS NULL AND ${disappearing.notExpiredSql('gm')}
     ORDER BY gm.pinned_at DESC LIMIT 100`,
    [req.params.groupId, disappearing.nowParam()]
  );
  res.json(rows);
}));

// --- 消えるメッセージ(グループ) ---
// メンバーなら誰でも見たり変えたりできる(グループ名の変更と同じ)。部外者は403。
// GET /api/groups/:groupId/ttl -> { ttlSeconds }
// PUT /api/groups/:groupId/ttl  body: { ttlSeconds: 0 | 3600 | 86400 | 604800 } -> { ok, ttlSeconds }
router.get('/:groupId/ttl', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!(await isGroupMember(groupId, req.user.userId))) return res.status(403).json({ error: 'このグループのメンバーではありません' });
  res.json({ ttlSeconds: await disappearing.getTtl(disappearing.groupKey(groupId)) });
}));

router.put('/:groupId/ttl', verifyToken, asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  const me = req.user.userId;
  if (!(await isGroupMember(groupId, me))) return res.status(403).json({ error: 'このグループのメンバーではありません' });
  const ttl = req.body && req.body.ttlSeconds;
  if (!disappearing.isAllowedTtl(ttl)) return res.status(400).json({ error: '指定できない時間です' });
  const key = disappearing.groupKey(groupId);
  if ((await disappearing.getTtl(key)) === ttl) return res.json({ ok: true, ttlSeconds: ttl, changed: false });
  await disappearing.setTtl(key, ttl, me);
  await disappearing.postTtlNotice({ actorId: me, groupId, ttlSeconds: ttl });
  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  members.forEach(m => broadcastToUser(m.user_id, { type: 'conversation_ttl', scope: 'group', conversationKey: key, groupId, ttlSeconds: ttl, changedBy: me }));
  res.json({ ok: true, ttlSeconds: ttl, changed: true });
}));

// --- グループメッセージ削除 ---
router.post('/:groupId/messages/:msgId/delete', verifyToken, asyncHandler(async (req, res) => {
  const { groupId, msgId } = req.params;
  if (!(await isGroupMember(groupId, req.user.userId))) {
    return res.status(403).json({ error: 'このグループのメンバーではありません' });
  }
  const msg = await db.get('SELECT * FROM group_messages WHERE id = ? AND group_id = ?', [msgId, groupId]);
  if (!msg) return res.status(404).json({ error: 'メッセージが見つかりません' });
  if (msg.sender_id !== req.user.userId) return res.status(403).json({ error: '権限がありません' });

  const now = new Date().toISOString();
  await db.run('UPDATE group_messages SET deleted_at = ? WHERE id = ?', [now, msgId]);
  require('../utils/mediaCleanup').cleanupDeletedMessage(msg.sender_id, msg.content, { groupId });

  // グループメンバーに通知
  const { broadcastToUser } = require('../ws/wsServer');
  const members = await db.all('SELECT user_id FROM group_members WHERE group_id = ? AND left_at IS NULL', [groupId]);
  members.forEach(m => {
    broadcastToUser(m.user_id, {
      type: 'group_message_deleted',
      groupId,
      messageId: msgId,
    });
  });

  res.json({ ok: true });
}));

module.exports = router;
