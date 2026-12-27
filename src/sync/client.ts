/** 多裝置即時同步。資料先加密再送出；離線時照常操作，恢復後自動合併。 */
import { useSyncExternalStore } from 'react';
import { ActionError, committed, setReadOnly } from '../db/commit';
import { db } from '../db/db';
import { clearDrafts } from '../db/drafts';
import type { EventLog, Incident, Photo, PhotoRef } from '../engine/types';
import { newSecret, open, seal, type Sealed } from './crypto';
import { apply, clean, diff, emptyShared, same, TABLES, type Op, type Row, type Shared } from './merge';

export type Role = 'edit' | 'view';

interface Session {
  incidentId: string;
  url: string;
  room: string;
  key: string;
  secret: string;
  role: Role;
  editKey?: string;
  viewKey?: string;
  rev: number;
  epoch?: string;
  /** 由別台分享而加入（不是開案的裝置） */
  joined: boolean;
  /** 上次同步的內容，用來找出本機改了什麼 */
  base: Shared;
}

export interface SyncState {
  on: boolean;
  role?: Role;
  joined: boolean;
  lastOk?: number;
  error?: string;
  /** 對方結束同步後，等待使用者決定是否清除本機資料 */
  endedIncident?: string;
}

/** 有人在操作時較快，閒置時放慢，減少共用後端的負擔 */
const POLL_MS = 4000;
const IDLE_POLL_MS = 10_000;
const ACTIVE_FOR_MS = 60_000;
let lastChange = 0;
/** 還有照片要傳時不等下一輪 */
let hurry = false;
const TIMEOUT_MS = 25_000;
const EVENT_LIMIT = 1500;
const URL_KEY = 'rehab.syncUrl';
const GAS = /^https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec$/;

let session: Session | undefined;
let state: SyncState = { on: false, joined: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<SyncState>) => {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
};
export const useSync = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => state);

// ── 後端 ────────────────────────────────────────────────

export const syncUrl = () => localStorage.getItem(URL_KEY) ?? import.meta.env.VITE_SYNC_URL ?? '';
export function setSyncUrl(url: string) {
  if (!url.trim() || url.trim() === import.meta.env.VITE_SYNC_URL) return localStorage.removeItem(URL_KEY);
  if (!GAS.test(url.trim())) throw new ActionError('網址格式應為 https://script.google.com/macros/s/…/exec');
  localStorage.setItem(URL_KEY, url.trim());
}

async function call<T>(url: string, body: object): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    // text/plain 才不會觸發跨網域預檢，GAS 不支援預檢
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctl.signal });
    const data = (await res.json()) as T & { error?: string };
    if (data.error) throw new SyncError(data.error);
    return data;
  } finally {
    clearTimeout(t);
  }
}
class SyncError extends Error {}

export interface PlaceHit { name: string; address: string; lat: number; lng: number; /** 只對到鄉鎮等概略位置 */ approximate?: boolean }
/** 地標、店家、地址搜尋，與大傷後送小幫手用同一個服務 */
export const searchPlaces = async (q: string) => (await call<{ places?: PlaceHit[] }>(syncUrl(), { search: q })).places ?? [];

/** 展開 Google 地圖短網址（需要已設定同步後端） */
export const resolveShortLink = async (link: string) => (await call<{ url: string }>(syncUrl(), { resolve: link })).url;

interface Reply { rev: number; epoch?: string; role?: Role; keys?: { editKey?: string; viewKey?: string }; state?: Sealed; conflict?: boolean }
type Payload = { rows: Shared } | { ended: true };

// ── 本機資料 ─────────────────────────────────────────────

const slim = ({ id, incidentId, at, action, by, personId }: EventLog) => ({ id, incidentId, at, action, by, personId });

async function readLocal(incidentId: string): Promise<Shared> {
  const s = emptyShared();
  for (const t of TABLES) {
    let rows: Row[];
    if (t === 'incidents') rows = [await db.incidents.get(incidentId)].filter(Boolean) as unknown as Row[];
    else if (t === 'events') rows = (await db.events.where({ incidentId }).sortBy('at')).slice(-EVENT_LIMIT).map(slim) as unknown as Row[];
    else rows = (await db.table(t).where({ incidentId }).toArray()) as Row[];
    for (const r of rows) s[t][r.id] = clean(r);
  }
  return s;
}

/** 只寫有變動的列，沒變的列保持原樣（復原功能依賴這點） */
async function writeLocal(from: Shared, to: Shared) {
  for (const t of TABLES) {
    const table = db.table<Row, string>(t);
    if (t === 'events') {
      const fresh = Object.values(to.events).filter((r) => !from.events[r.id]);
      const have = await table.bulkGet(fresh.map((r) => r.id));
      await table.bulkAdd(fresh.filter((_, i) => !have[i]));
      continue;
    }
    for (const r of Object.values(to[t])) if (!same(from[t][r.id], r)) await table.put(r);
    for (const id of Object.keys(from[t])) if (!to[t][id]) await table.delete(id);
  }
}

const saveSession = () => db.meta.put({ key: 'sync', value: session });

/** 收到新的共用內容：保留等待期間本機又做的修改，一併寫回 */
async function adopt(server: Shared, sent: Shared, rev: number, epoch: string | undefined) {
  lastChange = Date.now();
  const s = session!;
  await db.transaction('rw', db.tables, async () => {
    const cur = await readLocal(s.incidentId);
    await writeLocal(cur, apply(server, diff(sent, cur)));
    s.base = server;
    s.rev = rev;
    s.epoch = epoch;
    await saveSession();
  });
}

// ── 同步迴圈 ─────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | undefined;

function schedule(ms: number) {
  clearTimeout(timer);
  if (session) timer = setTimeout(() => void tick(), ms);
}

const openRows = async (s: Session, sealed: Sealed): Promise<Shared | undefined> => {
  const p = await open<Payload>(sealed, s.secret);
  return 'ended' in p ? undefined : { ...emptyShared(), ...p.rows };
};

async function round() {
  const s = session!;
  const auth = { room: s.room, key: s.key };
  const local = await readLocal(s.incidentId);
  let ops: Op[] = s.role === 'edit' ? diff(s.base, local) : [];

  /** 後端被清掉後重建的內容可能較舊：以本機補齊，不刪任何東西 */
  const rebase = (server: Shared, epoch?: string) => {
    if (epoch !== s.epoch && s.epoch !== undefined) ops = s.role === 'edit' ? diff(server, local).filter((o) => o.kind !== 'del') : [];
  };

  if (!ops.length) {
    const r = await call<Reply>(s.url, { sync: 'get', ...auth, rev: s.rev, epoch: s.epoch });
    if (r.role && r.role !== s.role) { s.role = r.role; applyRole(); }
    if (r.keys) Object.assign(s, r.keys);
    if (!r.state) return;
    const server = await openRows(s, r.state);
    if (!server) return ended();
    rebase(server, r.epoch);
    await adopt(server, s.role === 'edit' && ops.length ? server : local, r.rev, r.epoch);
    return;
  }

  let server = s.base;
  let { rev, epoch } = s;
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = apply(server, ops);
    const r = await call<Reply>(s.url, { sync: 'put', ...auth, rev, epoch, state: await seal({ rows: next } satisfies Payload, s.secret) });
    if (!r.conflict) return adopt(next, local, r.rev, r.epoch);
    const latest = await openRows(s, r.state!);
    if (!latest) return ended();
    rebase(latest, r.epoch);
    server = latest;
    rev = r.rev;
    epoch = r.epoch;
  }
}

/** 後端快取提早消失時，用原本的房號與金鑰重建 */
async function restore() {
  const s = session!;
  if (s.role !== 'edit' || !s.editKey || !s.viewKey) return false;
  const rows = await readLocal(s.incidentId);
  const r = await call<Reply>(s.url, { sync: 'restore', room: s.room, editKey: s.editKey, viewKey: s.viewKey, state: await seal({ rows } satisfies Payload, s.secret) });
  s.base = rows;
  s.rev = r.rev;
  s.epoch = r.epoch;
  await saveSession();
  return true;
}

// ── 頭盔照片 ─────────────────────────────────────────────

const PHOTO_BATCH = 10;
const PHOTO_ROOMS_PER_ROUND = 2;
type PhotoPayload = { photos: Pick<Photo, 'id' | 'at' | 'data'>[] };
interface OwnRoom { room: string; key: string; rev: number; epoch?: string }

/** 每批照片放一個獨立房間，上傳後不再變動；主資料只帶房號，不會拖慢每次更新 */
async function syncPhotos() {
  hurry = false;
  const s = session!;
  const of = { incidentId: s.incidentId };
  const [photos, refs, persons] = await Promise.all([
    db.photos.where(of).toArray(), db.photoRefs.where(of).toArray(), db.persons.where(of).primaryKeys(),
  ]);
  const alive = new Set(persons);
  const refAt = new Map(refs.map((x) => [x.id, x.at]));
  const mineAt = new Map(photos.map((x) => [x.id, x.at]));

  const fresh = s.role === 'edit' ? photos.filter((x) => alive.has(x.id) && (refAt.get(x.id) ?? 0) < x.at) : [];
  if (fresh.length) {
    const batch = fresh.slice(0, PHOTO_BATCH);
    const state = await seal({ photos: batch.map(({ id, at, data }) => ({ id, at, data })) } satisfies PhotoPayload, s.secret);
    const r = await call<{ room: string; editKey: string; viewKey: string; rev: number; epoch?: string }>(s.url, { sync: 'create', state });
    if (session !== s) return;
    await db.transaction('rw', [db.photoRefs, db.meta], async () => {
      await db.photoRefs.bulkPut(batch.map((x) => ({ id: x.id, incidentId: s.incidentId, at: x.at, room: r.room, key: r.viewKey })));
      const own = ((await db.meta.get('photoRooms'))?.value as OwnRoom[] | undefined) ?? [];
      await db.meta.put({ key: 'photoRooms', value: [...own, { room: r.room, key: r.editKey, rev: r.rev, epoch: r.epoch }] });
    });
    lastChange = Date.now();
    hurry = true;
  }

  const missing = refs.filter((x) => (mineAt.get(x.id) ?? 0) < x.at);
  for (const room of [...new Set(missing.map((x) => x.room))].slice(0, PHOTO_ROOMS_PER_ROUND)) {
    const ref = missing.find((x) => x.room === room) as PhotoRef;
    const r = await call<Reply>(s.url, { sync: 'get', room, key: ref.key, rev: 0 });
    const p = await open<PhotoPayload | { ended: true }>(r.state!, s.secret);
    if (session !== s || !('photos' in p)) continue;
    const want = new Set(missing.filter((x) => x.room === room).map((x) => x.id));
    await db.photos.bulkPut(p.photos.filter((x) => want.has(x.id)).map((x) => ({ ...x, incidentId: s.incidentId })));
    lastChange = Date.now();
    hurry = true;
  }
}

/** 結束同步：把這台上傳的照片房間也換成結束標記 */
async function endOwnPhotoRooms(s: Session, state: Sealed) {
  const own = ((await db.meta.get('photoRooms'))?.value as OwnRoom[] | undefined) ?? [];
  await db.meta.delete('photoRooms');
  await queueEnding(own.map((o) => ({ ...o, url: s.url, state, passes: 2 })));
}

const ERROR_TEXT: Record<string, string> = {
  bad_key: '分享金鑰無效', room_not_found: '同步已失效，請停止後重新開始', too_large: '資料量超過同步上限', read_only: '這台是唯讀',
};

export function tick(): Promise<void> {
  if (!session) return Promise.resolve();
  running ??= (async () => {
    try {
      await round();
      if (session) {
        set({ lastOk: Date.now(), error: undefined });
        // 照片失敗不影響主資料，下一輪再試
        await syncPhotos().catch(() => undefined);
      }
    } catch (e) {
      const code = e instanceof SyncError ? e.message : '';
      let healed = false;
      if (code === 'room_not_found') healed = await restore().catch(() => false);
      if (!healed && session) set({ error: ERROR_TEXT[code] ?? (e instanceof SyncError ? '同步服務忙碌中' : '連不到同步服務') });
    } finally {
      running = undefined;
      schedule(hurry ? 200 : Date.now() - lastChange < ACTIVE_FOR_MS ? POLL_MS : IDLE_POLL_MS);
    }
  })();
  return running;
}

committed.addEventListener('commit', () => session && schedule(300));
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && session && schedule(0));
  window.addEventListener('online', () => session && schedule(0));
}

function applyRole() {
  setReadOnly(session?.role === 'view');
  set({ on: Boolean(session), role: session?.role, joined: session?.joined ?? false });
}

async function stop() {
  clearTimeout(timer);
  session = undefined;
  await db.meta.delete('sync');
  setReadOnly(false);
  set({ on: false, role: undefined, joined: false, lastOk: undefined, error: undefined });
}

/** 對方結束了同步 */
async function ended() {
  const s = session!;
  const { incidentId, joined } = s;
  await endOwnPhotoRooms(s, await seal({ ended: true } satisfies Payload, s.secret));
  void finishEnd();
  await stop();
  if (joined) set({ endedIncident: incidentId });
}

// ── 對外操作 ─────────────────────────────────────────────

/** 開啟 App 時接續上次的同步 */
export async function resumeSync() {
  void finishEnd();
  const saved = (await db.meta.get('sync'))?.value as Session | undefined;
  if (!saved) return;
  session = saved;
  applyRole();
  schedule(0);
}

export async function startSync(incidentId: string) {
  const url = syncUrl();
  if (!url) throw new ActionError('尚未設定同步後端');
  if (session) return;
  const secret = newSecret();
  const rows = await readLocal(incidentId);
  const r = await call<{ room: string; editKey: string; viewKey: string; rev: number; epoch?: string }>(url, {
    sync: 'create', state: await seal({ rows } satisfies Payload, secret),
  }).catch(() => { throw new ActionError('連不到同步服務，請確認網路後再試'); });
  session = {
    incidentId, url, secret, room: r.room, key: r.editKey, editKey: r.editKey, viewKey: r.viewKey, role: 'edit',
    rev: r.rev, epoch: r.epoch, joined: false, base: rows,
  };
  await saveSession();
  applyRole();
  set({ lastOk: Date.now(), error: undefined });
  lastChange = Date.now();
  schedule(200);
}

export const JOIN_HASH = '#j=';

export function shareLink(role: Role): string {
  const s = session;
  const key = role === 'edit' ? s?.editKey : s?.viewKey;
  if (!s || !key) return '';
  const id = s.url === import.meta.env.VITE_SYNC_URL ? '' : `.${GAS.exec(s.url)?.[1] ?? ''}`;
  return `${location.origin}${location.pathname}${JOIN_HASH}${s.room}.${key}.${s.secret}${id}`;
}

export interface Invite { room: string; key: string; secret: string; url: string }

export function parseInvite(text: string): Invite | undefined {
  const m = text.match(/#j=([\w]+)\.([\w]+)\.([\w-]{40,48})(?:\.([\w-]+))?/);
  if (!m) return undefined;
  const url = m[4] ? `https://script.google.com/macros/s/${m[4]}/exec` : import.meta.env.VITE_SYNC_URL ?? '';
  return url ? { room: m[1]!, key: m[2]!, secret: m[3]!, url } : undefined;
}

/** 加入別台分享的案件，資料會下載到這台裝置 */
export async function joinSync(invite: Invite) {
  if (session) await stop();
  let r: Reply;
  let server: Shared | undefined;
  try {
    r = await call<Reply>(invite.url, { sync: 'get', room: invite.room, key: invite.key, rev: 0 });
    server = await open<Payload>(r.state!, invite.secret).then((p) => ('ended' in p ? undefined : { ...emptyShared(), ...p.rows }));
  } catch (e) {
    throw new ActionError(e instanceof SyncError ? ERROR_TEXT[e.message] ?? '無法加入' : '無法加入，請確認網路與連結是否完整');
  }
  const incident = server && (Object.values(server.incidents)[0] as unknown as Incident | undefined);
  if (!server || !incident) throw new ActionError('這個同步已經結束');
  const mine = Boolean(await db.incidents.get(incident.id));
  session = {
    incidentId: incident.id, ...invite, role: r.role ?? 'view', editKey: r.keys?.editKey, viewKey: r.keys?.viewKey,
    rev: r.rev, epoch: r.epoch, joined: !mine, base: server,
  };
  // 這台原本就有同一案件時合併，不覆蓋
  const local = mine ? await readLocal(incident.id) : emptyShared();
  await db.transaction('rw', db.tables, async () => {
    await writeLocal(local, mine && session!.role === 'edit' ? apply(server, diff(server, local).filter((o) => o.kind !== 'del')) : server);
    await db.meta.put({ key: 'active', value: incident.id });
    await saveSession();
  });
  setSyncUrl(invite.url);
  applyRole();
  set({ lastOk: Date.now(), error: undefined, endedIncident: undefined });
  lastChange = Date.now();
  schedule(200);
}

/** 只有這台離開，其他裝置繼續 */
export async function leaveSync(purge: boolean) {
  const id = session?.incidentId;
  await running?.catch(() => undefined);
  await stop();
  if (purge && id) await purgeIncident(id);
}

interface Ending { url: string; room: string; key: string; rev: number; epoch?: string; state: Sealed; passes: number }
/** 共用後端最多每 30 秒備份一次，隔一段時間再寫一次結束標記，才會蓋掉備份裡的最後一版 */
const BACKUP_GAP_MS = 35_000;
const queueEnding = (items: Ending[]) =>
  db.transaction('rw', db.meta, async () => {
    const old = ((await db.meta.get('ending'))?.value as Ending[] | undefined) ?? [];
    if (old.length + items.length) await db.meta.put({ key: 'ending', value: [...(Array.isArray(old) ? old : []), ...items] });
  });

let finishing = false;
async function finishEnd() {
  const list = (await db.meta.get('ending'))?.value as Ending[] | undefined;
  if (finishing || !Array.isArray(list) || !list.length) return;
  finishing = true;
  const left: Ending[] = [];
  for (const e of list) {
    const { url, passes, ...rest } = e;
    try {
      const r = await call<Reply>(url, { sync: 'put', ...rest });
      const n = r.conflict ? passes : passes - 1;
      if (n > 0) left.push({ ...e, rev: r.rev, epoch: r.epoch, passes: n });
    } catch (err) {
      if (!(err instanceof SyncError && err.message === 'room_not_found')) left.push(e);
    }
  }
  if (left.length) await db.meta.put({ key: 'ending', value: left });
  else await db.meta.delete('ending');
  finishing = false;
  if (left.length) setTimeout(() => void finishEnd(), BACKUP_GAP_MS);
}

/** 結束所有裝置的同步，後端內容換成結束標記 */
export async function endSync() {
  const s = session;
  if (!s) return;
  await tick();
  if (session !== s) return;
  clearTimeout(timer);
  const state = await seal({ ended: true } satisfies Payload, s.secret);
  let { rev, epoch } = s;
  for (let i = 0; i < 5; i++) {
    const r = await call<Reply>(s.url, { sync: 'put', room: s.room, key: s.key, rev, epoch, state })
      .catch(() => { schedule(POLL_MS); throw new ActionError('連不到同步服務，尚未結束。請稍後再試'); });
    if (!r.conflict) {
      await queueEnding([{ url: s.url, room: s.room, key: s.key, rev: r.rev, epoch: r.epoch, state, passes: 1 }]);
      await endOwnPhotoRooms(s, state);
      setTimeout(() => void finishEnd(), BACKUP_GAP_MS);
      return stop();
    }
    ({ rev, epoch } = r);
  }
  schedule(POLL_MS);
  throw new ActionError('其他裝置正在更新，請再按一次');
}

/** 從這台裝置清除一個案件的全部資料 */
export async function purgeIncident(incidentId: string) {
  await db.transaction('rw', db.tables, async () => {
    db.purging = true;
    try {
      await db.incidents.delete(incidentId);
      for (const t of TABLES) if (t !== 'incidents') await db.table(t).where({ incidentId }).delete();
      await db.photos.where({ incidentId }).delete();
      await db.meta.delete('active');
    } finally {
      db.purging = false;
    }
  });
  clearDrafts();
  localStorage.removeItem('rehab.toRead');
  if (state.endedIncident === incidentId) set({ endedIncident: undefined });
}
export const keepEnded = () => set({ endedIncident: undefined });
