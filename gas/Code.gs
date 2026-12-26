/**
 * 竹縣 Rehab 指揮官小幫手：同步後端（Google Apps Script，免費）
 *
 *  - 多人同步：{ sync: 'create' | 'get' | 'put' | 'restore', room, key, rev, state }
 *      state 是 App 加密後的密文，這裡沒有金鑰，看不到內容。
 *      資料只放在 CacheService，6 小時無人使用就消失，不寫入試算表或雲端硬碟。
 *  - Google 地圖短網址展開：{ resolve: 'https://maps.app.goo.gl/…' }
 *
 *  介面與「竹縣大傷後送小幫手」相同。部署方式見 README.md。
 */
var ROOM_SEC = 21600; // CacheService 上限 6 小時；有人在用就會一直延長
var CHUNK = 90000; // 每段字元數。密文是英數字，單筆上限 100KB
var MAX_CHARS = 900000; // 單一案件上限

function doGet() {
  return ContentService.createTextOutput('Rehab sync OK');
}

function doPost(e) {
  var body = e && e.postData ? e.postData.contents : '';
  return ContentService.createTextOutput(api(body)).setMimeType(ContentService.MimeType.JSON);
}

function api(reqText) {
  try {
    var req = JSON.parse(reqText);
    if (typeof req.resolve === 'string') return JSON.stringify({ url: resolve_(req.resolve) });
    if (typeof req.sync === 'string') return JSON.stringify(sync_(req));
    return JSON.stringify({ error: 'unknown_request' });
  } catch (err) {
    return JSON.stringify({ error: String((err && err.message) || err) });
  }
}

/** 只展開 Google 地圖短網址，不接受其他網址 */
function resolve_(url) {
  if (!/^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(url)) throw new Error('bad_url');
  var res = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
  var h = res.getHeaders();
  return String(h['Location'] || h['location'] || url);
}

function rid_(n) {
  var a = 'abcdefghijkmnpqrstuvwxyz23456789';
  var s = '';
  while (s.length < n) {
    // UUID 的亂數來源比 Math.random 安全
    var hex = Utilities.getUuid().replace(/-/g, '');
    for (var i = 0; i + 1 < hex.length && s.length < n; i += 2) s += a.charAt(parseInt(hex.substr(i, 2), 16) % a.length);
  }
  return s;
}

/** 每一版用不同的鍵，讀到一半被更新也不會拼到兩個版本 */
function part_(room, meta, i) {
  return 'rehab:' + room + ':' + meta.epoch + ':' + meta.rev + ':' + i;
}

function roomLoad_(cache, room) {
  var m = cache.get('rehab:' + room);
  if (!m) return null;
  var meta = JSON.parse(m);
  var keys = [];
  for (var i = 0; i < meta.n; i++) keys.push(part_(room, meta, i));
  var parts = cache.getAll(keys);
  var text = '';
  for (var j = 0; j < keys.length; j++) {
    if (parts[keys[j]] === undefined || parts[keys[j]] === null) return null;
    text += parts[keys[j]];
  }
  meta.state = text;
  return meta;
}

function roomSave_(cache, room, meta, text) {
  if (text.length > MAX_CHARS) throw new Error('too_large');
  var put = {};
  var n = Math.max(1, Math.ceil(text.length / CHUNK));
  for (var i = 0; i < n; i++) put[part_(room, meta, i)] = text.slice(i * CHUNK, (i + 1) * CHUNK);
  put['rehab:' + room] = JSON.stringify({
    editKey: meta.editKey, viewKey: meta.viewKey, rev: meta.rev, epoch: meta.epoch, n: n, saved: Date.now()
  });
  cache.putAll(put, ROOM_SEC);
}

function sync_(req) {
  var cache = CacheService.getScriptCache();
  if (req.sync === 'create') {
    var room = rid_(12);
    var meta = { editKey: rid_(16), viewKey: rid_(16), rev: 1, epoch: rid_(8) };
    roomSave_(cache, room, meta, JSON.stringify(req.state || {}));
    return { room: room, editKey: meta.editKey, viewKey: meta.viewKey, rev: 1, epoch: meta.epoch, role: 'edit' };
  }
  var id = String(req.room || '');
  // 只有寫入需要排隊；讀取不鎖，多台同時看也不互相等待
  var lock = req.sync === 'get' ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(15000);
  try {
    var cur = roomLoad_(cache, id);
    // 快取可能提早被 Google 清掉：由仍有資料的裝置用原本的房號與金鑰重建，分享連結不失效
    if (!cur && req.sync === 'restore' && /^[a-z2-9]{12}$/.test(id) && req.editKey && req.viewKey) {
      cur = { editKey: String(req.editKey), viewKey: String(req.viewKey), rev: 1, epoch: rid_(8) };
      roomSave_(cache, id, cur, JSON.stringify(req.state || {}));
      return { rev: 1, epoch: cur.epoch, role: 'edit' };
    }
    if (!cur) return { error: 'room_not_found' };
    var role = req.key === cur.editKey ? 'edit' : req.key === cur.viewKey ? 'view' : '';
    if (!role) return { error: 'bad_key' };
    var keys = role === 'edit' ? { editKey: cur.editKey, viewKey: cur.viewKey } : {};
    if (req.sync === 'get') {
      // 每 30 分鐘延長保存一次
      if (Date.now() - (cur.saved || 0) > 1800000) touch_(cache, id, cur);
      if (req.rev === cur.rev && req.epoch === cur.epoch) return { rev: cur.rev, epoch: cur.epoch, role: role, keys: keys };
      return { rev: cur.rev, epoch: cur.epoch, role: role, keys: keys, state: JSON.parse(cur.state) };
    }
    if (req.sync === 'put') {
      if (role !== 'edit') return { error: 'read_only' };
      // 版本不符：回傳最新內容，由 App 合併後重送
      if (req.rev !== cur.rev || req.epoch !== cur.epoch) return { conflict: true, rev: cur.rev, epoch: cur.epoch, role: role, state: JSON.parse(cur.state) };
      cur.rev += 1;
      roomSave_(cache, id, cur, JSON.stringify(req.state || {}));
      return { rev: cur.rev, epoch: cur.epoch, role: role };
    }
    return { error: 'unknown_sync' };
  } finally {
    if (lock) lock.releaseLock();
  }
}

/** 延長保存；取得鎖後重新讀取，避免把新版蓋回舊版 */
function touch_(cache, id, cur) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var latest = roomLoad_(cache, id);
    if (latest && latest.rev === cur.rev && latest.epoch === cur.epoch) roomSave_(cache, id, latest, latest.state);
  } finally {
    lock.releaseLock();
  }
}

/** 部署前在編輯器執行一次：完成授權並確認可用 */
function test() {
  var r = JSON.parse(api(JSON.stringify({ sync: 'create', state: { ok: 1 } })));
  Logger.log(api(JSON.stringify({ sync: 'get', room: r.room, key: r.viewKey, rev: 0 })));
}
