// Service Worker - キャッシュ戦略 + 着信通知 + バックグラウンド処理
//
// キャッシュ更新方針:
// このファイル(sw.js)自体が変わるたびにCACHE_NAMEも変える必要がある。
// でなければブラウザは「sw.jsのバイト列が同じ」と判定してactivateが走らず、
// 新しいコードをデプロイしても誰にも届かない(いわゆる「アプリを開いても
// 更新されない」問題の典型的な原因)。
// CACHE_VERSIONはbump-version.js実行時に自動で書き換えられる。
const CACHE_VERSION = 'v2.3.1';
const CACHE_NAME = `bro-chat-${CACHE_VERSION}`;

// 通知の本文をこの端末の中でだけ復号するため(サーバーは本文を読めないまま)
try { importScripts('/js/nacl.min.js', '/js/nacl-util.min.js', '/js/e2eMulti.js', '/js/ratchet.js'); } catch (e) {}
function idbGetKeyring() {
  return new Promise(resolve => {
    try {
      const req = indexedDB.open('brochat-e2e', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => {
        const tx = req.result.transaction('kv', 'readonly');
        const g = tx.objectStore('kv').get('keyring');
        g.onsuccess = () => resolve(g.result || null);
        g.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
function idbGetKv(name) {
  return new Promise(resolve => {
    try {
      const req = indexedDB.open('brochat-e2e', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => {
        const g = req.result.transaction('kv', 'readonly').objectStore('kv').get(name);
        g.onsuccess = () => resolve(g.result || null);
        g.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
async function swDecrypt(cipher, senderPubB64, senderId) {
  try {
    if (!cipher || !self.nacl || !nacl.util) return null;
    const ring = await idbGetKeyring();
    if (!Array.isArray(ring) || !ring.length) return null;
    if (self.E2ERatchet && E2ERatchet.isRatchet(cipher)) {
      // 通知で開いた分も端末の中に保存される(鍵は進むが、後でトークを開いた時に同じ本文が読める)
      const p = E2ERatchet.parse(cipher);
      const uid = await idbGetKv('uid');
      const mine = p && ring.find(k => { try { return p.entries.has(nacl.util.encodeBase64(new Uint8Array(k.publicKey))); } catch (e) { return false; } });
      if (!uid || !mine || !senderId) return null;
      const client = E2ERatchet.makeClient({
        uid,
        identity: () => ({ pub: new Uint8Array(mine.publicKey), sec: new Uint8Array(mine.secretKey) }),
        http: async () => null,
      });
      const out = await client.open(cipher, { from: senderId, to: uid });
      if (!out) return null;
      let t = nacl.util.encodeUTF8(out);
      if (t.trim().startsWith('{')) { try { const o = JSON.parse(t); if (o && typeof o.text === 'string') t = o.text; } catch (e) {} }
      return t.length > 200 ? t.slice(0, 200) + '…' : t;
    }
    let body = cipher, embS = null, embR = null;
    if (self.E2EMulti && E2EMulti.isMulti(cipher)) {
      const out = E2EMulti.open(cipher, ring.map(k => { try { return { pk: nacl.util.encodeBase64(new Uint8Array(k.publicKey)), sk: new Uint8Array(k.secretKey) }; } catch (e) { return null; } }).filter(Boolean));
      if (!out) return null;
      let t = nacl.util.encodeUTF8(out);
      return t.length > 200 ? t.slice(0, 200) + '…' : t;
    }
    if (cipher.startsWith('e2:')) { const p = cipher.slice(3).split(':'); if (p.length !== 3) return null; [embS, embR, body] = p; }
    const full = nacl.util.decodeBase64(body);
    const nonce = full.slice(0, 24), box = full.slice(24);
    const peers = [embS, senderPubB64].filter((v, i, a) => v && a.indexOf(v) === i);
    for (const pb of peers) {
      const peer = nacl.util.decodeBase64(pb);
      if (peer.length !== 32) continue;
      for (const k of ring) {
        const out = nacl.box.open(box, nonce, peer, new Uint8Array(k.secretKey));
        if (out) {
          let t = nacl.util.encodeUTF8(out);
          if (t.trim().startsWith('{')) { try { const o = JSON.parse(t); if (o && typeof o.text === 'string') t = o.text; } catch (e) {} }
          return t.length > 200 ? t.slice(0, 200) + '…' : t;
        }
      }
    }
  } catch (e) {}
  return null;
}
const urlsToCache = [
  '/',
  '/splash.html',
  '/welcome.html',
  '/auth.html',
  '/talklist.html',
  '/admin.html',
  '/groupchat.html',
  '/community.html',
  '/js/session.js',
  '/js/pasteMedia.js',
  '/js/keyBackup.js',
  '/js/sessionProof.js',
  '/js/actions.js',
  '/js/i18n.js',
  '/js/nacl.min.js',
  '/js/nacl-util.min.js',
  '/js/e2eMulti.js',
  '/js/lineImport.js',
  '/js/chatPeek.js',
  '/js/ratchet.js',
  '/js/ratchetClient.js',
  '/js/historyBackup.js',
  '/js/stripMeta.js',
  '/js/qrcode.min.js',
  '/js/safetyNumber.js',
  '/js/callAuth.js',
  '/js/cloudinarySign.js',
  '/js/e2eKeys.js',
  '/js/globalBg.js',
  '/js/themeBoot.js',
  '/js/videoPlayer.js',
  '/js/globalSettings.js',
  '/js/userSettings.js',
  '/js/mediaGallery.js',
  '/js/appLock.js',
  '/js/schoolMode.js',
  '/js/broIntro.js',
  '/js/privacyScreen.js',
  '/js/blurhash.js',
  '/js/chatSearch.js',
  '/js/chatMedia.js',
  '/js/draftStore.js',
  '/js/outbox.js',
  '/js/linkPreview.js',
  '/js/ttlSheet.js',
  '/js/loadingDots.js',
  '/js/mediaSave.js',
  '/js/communityE2E.js',
  '/js/liquidGlass.js',
  '/js/lgControls.js',
  '/js/pushSubscribe.js',
  '/js/announce.js',
  '/css/globalTheme.css',
  '/css/liquidGlass.css',
];

// 次のページ読み込みだけはネットワークを優先する期限(ページ側の版チェックで「古い」と分かった時に使う)
let freshUntil = 0;

// インカミング通話の保持（バックグラウンド→フォアグラウンド引継ぎ用）
const pendingCalls = new Map();

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(urlsToCache).catch(err => {
        console.log('Cache addAll failed (some URLs may not exist):', err);
        return Promise.resolve();
      });
    })
  );
  // 新しいService Workerを即座に有効化する。ユーザーがタブを閉じるまで
  // 待たず、次にアプリを開いた瞬間から新バージョンが使われるようにするため。
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(cacheNames => {
      // CACHE_NAMEと一致しない(=古いバージョンの)キャッシュを全て削除
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => {
      // 既に開いている全タブを新しいService Workerの制御下に置く
      return self.clients.claim();
    }).then(() => {
      // 開いている全タブに「更新されたのでリロードしてほしい」と通知する。
      // これにより「アプリを開くだけで自動的に最新版に切り替わる」を実現する
      // (何もしなくても、次にフォアグラウンドに戻った瞬間に反映される)。
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
        clientList.forEach(client => client.postMessage({ type: 'SW_UPDATED', version: CACHE_VERSION }));
      });
    })
  );
});

// 通知のアイコン: 相手のプロフィール画像があればそれを使う(https か このサーバーの /icons/ だけ。それ以外はアプリのアイコン)
function notifIcon(pic) {
  return (typeof pic === 'string' && pic.length < 512 && (/^https:\/\//.test(pic) || /^\/icons\/[A-Za-z0-9-]+$/.test(pic)))
    ? pic : '/images/icons/icon-192.png';
}

// 通話着信通知（バックグラウンドで受け取り）
self.addEventListener('push', event => {
  if (!event.data) return;

  try {
    const data = event.data.json();
    
    // 着信イベント（音声・ビデオ共通）
    if (data.type === 'call_incoming') {
      const { callerId, callerName, callerPic, callId, isVideo } = data;
      
      // 通話データをメモリに保持
      pendingCalls.set(callId, { callerId, callerName, callerPic, isVideo, timestamp: Date.now() });
      
      // Chromeは「着信: 〇〇 / タップして応答」のような文面を偽の着信通知(詐欺)として隠すことがあるので、
      // メッセージ通知と同じ作り(相手の名前 + 短い種類)にする
      const title = callerName || 'ユーザー';
      const options = {
        body: isVideo ? 'Bro Chat ビデオ通話' : 'Bro Chat 音声通話',
        icon: notifIcon(callerPic),
        badge: '/images/icons/icon-192.png',
        tag: `call-${callId}`,
        renotify: true, // 同じtagでも再通知（バイブ/音を再度鳴らす）
        requireInteraction: true, // ユーザー操作まで消えない
        vibrate: [800, 300, 800, 300, 800, 300, 800, 300, 800], // 電話の着信バイブ(次の再通知までの約4秒を埋める長さ)
        actions: [
          { action: 'accept', title: isVideo ? 'ビデオで応答' : '応答' },
          { action: 'decline', title: '拒否' }
        ],
        data: { callId, callerId, callerName, callerPic, isVideo }
      };
      
      event.waitUntil(self.registration.showNotification(title, options));
    }
    
    // 相手が通話を切った/拒否した場合 → バックグラウンドで出していた着信通知を消す
    if (data.type === 'call_cancelled') {
      const { callId } = data;
      pendingCalls.delete(callId);
      event.waitUntil(
        self.registration.getNotifications({ tag: `call-${callId}` })
          .then(notifications => notifications.forEach(n => n.close()))
      );
    }

    // 応答されないまま切れた/時間切れ → 着信通知を「不在着信」に差し替える(同じtagで置き換わる)
    // タップすると発信者とのトークが開く
    if (data.type === 'call_missed') {
      const { callId, callerId, callerName, callerPic } = data;
      pendingCalls.delete(callId);
      event.waitUntil(self.registration.showNotification('不在着信', {
        body: callerName || 'ユーザー',
        icon: notifIcon(callerPic),
        badge: '/images/icons/icon-192.png',
        tag: `call-${callId}`,
        data: { type: 'dm', senderId: callerId },
      }));
    }

    // 1対1チャットの新着メッセージ
    if (data.type === 'new_message') {
      const { senderId, senderName, senderPic, preview, cipher, senderPub } = data;
      const title = senderName || 'メッセージ';
      event.waitUntil((async () => {
      let text = (await swDecrypt(cipher, senderPub, senderId)) || preview || 'メッセージ';
      // スタンプ(本文が [[stamp:ID]] だけ。自作スタンプはIDが長い符号)は中身の文字列を出さない
      if (/^\s*\[\[stamp:[^\]\s]+(\]\]\s*$|…$)/.test(text)) text = 'スタンプ';
      const options = {
        body: text,
        icon: notifIcon(senderPic),
        badge: '/images/icons/icon-192.png',
        tag: `dm-${senderId}`, // 同じ相手からの連続通知はまとめる(通知欄が埋まらないように)
        renotify: true,
        data: { type: 'dm', senderId },
      };
      await self.registration.showNotification(title, options);
      })());
    }

    // 運営向け: バグ報告・ユーザー通報が届いた
    if (data.type === 'admin_report') {
      event.waitUntil(self.registration.showNotification(data.title || '報告が届きました', {
        body: data.body || '',
        icon: '/images/icons/icon-192.png',
        badge: '/images/icons/icon-192.png',
        tag: 'admin-report',
        renotify: true,
        data: { type: 'admin_report' },
      }));
    }

    // 運営から全員へのお知らせ(アップデートのお知らせ等)。中身はトーク一覧のポップアップで見せる
    if (data.type === 'announcement') {
      event.waitUntil(self.registration.showNotification(data.title || 'Bro Chat からのお知らせ', {
        body: data.body || '',
        icon: '/images/icons/icon-192.png',
        badge: '/images/icons/icon-192.png',
        tag: `announce-${data.id || ''}`,
        data: { type: 'announcement', id: data.id || '' },
      }));
    }

    // グループチャットの新着メッセージ
    if (data.type === 'new_group_message') {
      const { groupId, groupName, senderName, senderPic, preview } = data;
      const title = groupName || 'グループ';
      const options = {
        body: `${senderName || 'ユーザー'}: ${preview || 'メッセージ'}`,
        icon: notifIcon(senderPic),
        badge: '/images/icons/icon-192.png',
        tag: `group-${groupId}`,
        renotify: true,
        data: { type: 'group', groupId },
      };
      event.waitUntil(self.registration.showNotification(title, options));
    }
  } catch (e) {
    console.error('Push event parse error:', e);
  }
});

// 通知クリック → アプリをフォアグラウンドに
self.addEventListener('notificationclick', event => {
  event.notification.close();

  const notifData = event.notification.data || {};
  const action = event.action;

  // DM/グループの新着メッセージ通知 → 該当のトーク画面を開く/フォーカスする
  if (notifData.type === 'dm' || notifData.type === 'group') {
    const targetUrl = notifData.type === 'dm'
      ? `/admin.html?userId=${encodeURIComponent(notifData.senderId)}`
      : `/groupchat.html?groupId=${encodeURIComponent(notifData.groupId)}`;

    event.waitUntil(
      clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then(clientList => {
          for (let client of clientList) {
            // 既に同じトークを開いていればフォーカスして即座にsync通知を送る
            if (client.url.includes(targetUrl.split('?')[0]) && client.url.includes(
              notifData.type === 'dm' ? notifData.senderId : notifData.groupId
            )) {
              client.postMessage({ type: 'NOTIF_TAP_SYNC' });
              return client.focus();
            }
          }
          return clients.openWindow(targetUrl);
        })
    );
    return;
  }

  // お知らせ → トーク一覧を開く(開いていればそこでポップアップを出させる)。通話中の画面などは動かさない
  if (notifData.type === 'announcement') {
    event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (client.url.includes('/talklist.html')) {
          client.postMessage({ type: 'SHOW_ANNOUNCEMENT', id: notifData.id || '' });
          return client.focus();
        }
      }
      return clients.openWindow('/talklist.html');
    }));
    return;
  }

  // 運営向けの報告通知 → アプリを開く(中身は管理exeの「報告」タブで見る)
  if (notifData.type === 'admin_report') {
    event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      if (list.length) return list[0].focus();
      return clients.openWindow('/talklist.html');
    }));
    return;
  }

  // 以下は通話系(call_incoming)の既存ロジック
  const { callId, callerId, isVideo } = notifData;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(clientList => {
        // 既にアプリが開いていたら focus
        const callUrl = `/admin.html?callId=${callId}&callerId=${callerId}&isVideo=${isVideo ? '1' : '0'}${action === 'accept' ? '&action=accept' : action === 'decline' ? '&action=decline' : ''}`;
        // 開いている画面があれば、その画面をそのまま着信画面へ移す(iPhoneのホーム画面アプリでも確実に)
        for (let client of clientList) {
          if ('navigate' in client && !client.url.includes('callId=' + callId)) {
            return client.focus().then(c => (c || client).navigate(callUrl)).catch(() => clients.openWindow(callUrl));
          }
        }
        for (let client of clientList) {
          if (client.url.includes('/admin.html') || client.url.includes('/talklist.html')) {
            client.focus();
            // フォアグラウンドに戻ったら、pendingCallを渡す
            client.postMessage({
              type: 'INCOMING_CALL_RESUMED',
              callId,
              callerId,
              isVideo,
              action // 'accept', 'decline', or null
            });
            return;
          }
        }
        
        // アプリが開いていない → admin.htmlを開く
        return clients.openWindow(`/admin.html?callId=${callId}&callerId=${callerId}&isVideo=${isVideo ? '1' : '0'}`)
          .then(client => {
            if (client) {
              client.postMessage({
                type: 'INCOMING_CALL_DIRECT',
                callId,
                callerId,
                isVideo,
                action
              });
            }
          });
      })
  );
});

// クライアントからのメッセージ受信（キープアライブ + 通話制御）
self.addEventListener('message', event => {
  const { type, callId } = event.data || {};
  
  if (type === 'FRESH_NEXT') {
    // ページ側が「サーバーの方が新しい版」と気づいた。しばらくはキャッシュを使わず取りに行く
    freshUntil = Date.now() + 20000;
  }

  if (type === 'CALL_ENDED') {
    // 通話終了時、pendingCallsから削除
    pendingCalls.delete(callId);
  }
  
  if (type === 'KEEPALIVE') {
    // 定期的なキープアライブシグナル（WebSocket リトライ用）
    // Service Workerをアクティブに保つ（デバイス制限下でも通話受信を継続）
    if (event.ports && event.ports[0]) event.ports[0].postMessage({ ack: true });
  }
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // GET以外(POST/PUT/DELETE等)はキャッシュ対象外、素通しする
  if (request.method !== 'GET') return;

  // APIリクエストは常にネットワーク優先、オフライン時のみキャッシュにフォールバック
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request)
        .then(response => response)
        .catch(() => caches.match(request))
    );
    return;
  }

  // 他のサイト(Cloudinary・CDN等)はブラウザ任せ
  if (url.origin !== self.location.origin) return;
  // 招待リンク(/i/コード)は毎回サーバーから。コードごとにキャッシュを作らない
  if (url.pathname.startsWith('/i/')) return;
  // ドライブのメディア(暗号化済み・大きい)はSWのキャッシュに入れない。ブラウザのHTTPキャッシュに任せる
  if (url.pathname.startsWith('/m/')) return;

  // manifest は見た目(クッキー)で中身が変わるので、キャッシュを先に返さず常にサーバーから取る
  if (url.pathname === '/manifest.json') {
    event.respondWith(fetch(request).catch(() => caches.match(request)));
    return;
  }

  // HTML/CSS/JS等: 端末のキャッシュを先に返し、裏でネットワークから取り直して次回に備える
  // (stale-while-revalidate)。以前はネットワーク優先で、ページを開くたびにサーバー
  // (Renderのオレゴン)の応答を待っていたため、起動時に真っ黒→真っ白の画面が1〜2秒出ていた。
  // 新しい版をデプロイすると sw.js の CACHE_VERSION が変わり、新しいSWが入った時点で古い
  // キャッシュは丸ごと消える(activate)ので、版をまたいで古いファイルが混ざることはない。
  const fetchAndStore = () => fetch(request).then(response => {
    if (response && response.status === 200 && response.type === 'basic') {
      const copy = response.clone();
      // ページはクエリ抜きのパスで1つだけ持つ(相手ごとに ?userId= が違ってもキャッシュが増えないように)
      const key = request.mode === 'navigate' ? url.pathname : request;
      caches.open(CACHE_NAME).then(cache => cache.put(key, copy)).catch(() => {});
    }
    return response;
  });

  if (Date.now() < freshUntil) {
    event.respondWith(fetchAndStore().catch(() => caches.match(request.mode === 'navigate' ? url.pathname : request)));
    return;
  }

  event.respondWith(
    // ページはクエリ(?userId=...)違いでも中身は同じファイルなので、クエリを無視して探す
    caches.match(request.mode === 'navigate' ? url.pathname : request).then(cached => {
      const network = fetchAndStore();
      if (cached) {
        event.waitUntil(network.then(() => {}).catch(() => {}));
        return cached;
      }
      return network.catch(() => {
        if (request.mode === 'navigate') return caches.match('/splash.html');
        return Response.error();
      });
    })
  );
});
