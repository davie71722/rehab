/**
 * 多裝置同步的合併規則（純函式）。
 * 每台裝置記得上次同步的內容（base），只送出「自己改了哪些欄位」，套用在最新的共用資料上，
 * 所以兩台改同一人的不同欄位不會互相覆蓋。
 */
import { PROTOCOL } from '../config/protocol';
import { enter } from '../engine/assess';
import type { Assessment, Claim, Emergency, Person, Status, WorkRound } from '../engine/types';

export const TABLES = [
  'incidents', 'persons', 'rounds', 'assessments', 'coolings', 'emergencies', 'envs', 'stations', 'moves', 'counts', 'orders', 'photoRefs', 'claims', 'events',
] as const;
export type TableName = (typeof TABLES)[number];
export type Row = { id: string } & Record<string, unknown>;
export type Rows = Record<string, Row>;
export type Shared = Record<TableName, Rows>;

export const emptyShared = (): Shared => Object.fromEntries(TABLES.map((t) => [t, {}])) as Shared;

/** 去掉 undefined，與傳輸後的內容一致 */
export const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 與欄位順序無關的比較；undefined 視同沒有 */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => same(a[k], b[k]));
  }
  return false;
}

/** 欄位路徑：一般欄位為 [k]，marks、staff 等物件欄位細到 [k, 子鍵] */
interface FieldEdit { path: [string] | [string, string]; value?: unknown }
export type Op =
  | { table: TableName; id: string; kind: 'add'; row: Row }
  | { table: TableName; id: string; kind: 'del'; before: Row }
  | { table: TableName; id: string; kind: 'set'; edits: FieldEdit[]; before: Row };

function fieldEdits(a: Row, b: Row): FieldEdit[] {
  const edits: FieldEdit[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[k], b[k]];
    if (same(x, y)) continue;
    if (isObj(x) && isObj(y)) {
      for (const s of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (!same(x[s], y[s])) edits.push({ path: [k, s], value: y[s] });
      }
    } else edits.push({ path: [k], value: y });
  }
  return edits;
}

export function diff(from: Shared, to: Shared): Op[] {
  const ops: Op[] = [];
  for (const table of TABLES) {
    const [a, b] = [from[table], to[table]];
    for (const [id, row] of Object.entries(b)) {
      const old = a[id];
      if (!old) ops.push({ table, id, kind: 'add', row });
      else if (table !== 'events') {
        const edits = fieldEdits(old, row);
        if (edits.length) ops.push({ table, id, kind: 'set', edits, before: old });
      }
    }
    if (table !== 'events') for (const [id, row] of Object.entries(a)) if (!b[id]) ops.push({ table, id, kind: 'del', before: row });
  }
  return ops;
}

function applyEdits(row: Row, edits: FieldEdit[]): Row {
  const next: Row = { ...row };
  for (const { path: [k, s], value } of edits) {
    if (s === undefined) {
      if (value === undefined) delete next[k];
      else next[k] = value;
    } else {
      const child = { ...(isObj(next[k]) ? next[k] : {}) };
      if (value === undefined) delete child[s];
      else child[s] = value;
      next[k] = child;
    }
  }
  return next;
}

const STATUS_FIELDS = new Set([
  'status', 'statusSince', 'readyAt', 'restStartedAt', 'coolingRoundStartAt', 'coolingFails', 'recheckAt', 'emergencyClearedAt',
]);
/** 兩台同時改同一人的狀態時，以較需要注意的為準；READY 最後 */
const RANK: Record<Status, number> = {
  EMERGENCY: 9, OUT: 8, MEDICAL: 7, COOLING: 6, ARRIVED: 5, WORKING: 4, RESTING: 3, UNASSESSED: 2, READY: 1,
};

function mergePerson(server: Row, edits: FieldEdit[], before: Row): Row {
  const local = applyEdits(before, edits);
  const serverMoved = [...STATUS_FIELDS].some((k) => !same(server[k], before[k]));
  const localMoved = edits.some((e) => STATUS_FIELDS.has(e.path[0]));
  const lead = RANK[server.status as Status] - RANK[local.status as Status];
  // 兩台都改成同一種狀態時，以較晚的那次為準
  const serverWins = serverMoved && localMoved && (lead > 0 || (lead === 0 && Number(server.statusSince) >= Number(local.statusSince)));
  const next = applyEdits(server, serverWins ? edits.filter((e) => !STATUS_FIELDS.has(e.path[0])) : edits);
  // 本機勝出時，狀態相關欄位整組採用本機的，不混用兩台的時間
  if (serverMoved && localMoved && !serverWins) {
    for (const k of STATUS_FIELDS) {
      if (local[k] === undefined) delete next[k];
      else next[k] = local[k];
    }
  }
  // 「曾有熱急症」一旦成立就不會被另一台的舊資料抹掉
  if (server.hadEmergency || local.hadEmergency) next.hadEmergency = true;
  // 任一台已解除就保留解除時間，否則會永遠被鎖住
  if (next.status !== 'EMERGENCY') next.emergencyClearedAt ??= server.emergencyClearedAt ?? local.emergencyClearedAt;
  return next;
}

/** 兩台幾乎同時開始量同一人：先開始的算數 */
function heldByOther(cur: Row, mine: Row): boolean {
  const [a, b] = [cur as unknown as Claim, mine as unknown as Claim];
  return a.dev !== b.dev && a.at <= b.at && b.at - a.at < PROTOCOL.ui.claimMin * 60_000;
}

/** 把本機的修改套到共用資料上 */
export function apply(server: Shared, ops: readonly Op[]): Shared {
  const next = Object.fromEntries(TABLES.map((t) => [t, { ...server[t] }])) as Shared;
  for (const op of ops) {
    const rows = next[op.table];
    const cur = rows[op.id];
    if (op.kind === 'add') {
      if (!cur) rows[op.id] = op.row;
      else if (op.table === 'claims') { if (!heldByOther(cur, op.row)) rows[op.id] = op.row; }
      else if (op.table !== 'events') {
        // 兩台各自建立同一筆（同一輪次、同一站點設定）：以先到者為底，補上本機的內容
        const edits = fieldEdits(cur, op.row).filter((e) => e.value !== undefined);
        rows[op.id] = applyEdits(cur, op.table === 'rounds' ? edits.filter((e) => cur[e.path[0]] === undefined) : edits);
      }
    } else if (op.kind === 'del') {
      // 別台已改過的就不刪
      if (cur && same(cur, op.before)) delete rows[op.id];
    } else if (cur && op.table === 'claims') {
      const next = applyEdits(op.before, op.edits);
      if (!heldByOther(cur, next)) rows[op.id] = next;
    } else if (cur) {
      rows[op.id] = op.table === 'persons' ? mergePerson(cur, op.edits, op.before) : applyEdits(cur, op.edits);
    }
  }
  return normalize(next);
}

/** enter() 以 undefined 表示清除，回傳前由 clean() 去掉 */
const drop = (patch: Partial<Person>): Record<string, unknown> => patch as Record<string, unknown>;

const codeParts = (code: string) => code.match(/^(.*)-(\d+)$/);

/** 合併後的一致性整理。結果只取決於內容，每台算出來都一樣。 */
export function normalize(s: Shared): Shared {
  const persons = { ...s.persons };
  const rounds = { ...s.rounds };
  const emergencies = { ...s.emergencies };
  const list = () => Object.values(persons) as unknown as Person[];

  // 代號重複：先建檔者保留，後建檔者往後編
  const order = list().sort((a, b) => a.arrivedSceneAt - b.arrivedSceneAt || a.statusSince - b.statusSince || (a.id < b.id ? -1 : 1));
  const used = new Set<string>();
  for (const p of order) {
    const key = `${p.incidentId}|${p.code}`;
    if (used.has(key)) {
      const m = codeParts(p.code);
      const prefix = m ? m[1]! : p.code;
      const max = Math.max(0, ...list().filter((x) => x.incidentId === p.incidentId).map((x) => codeParts(x.code)).filter((x) => x?.[1] === prefix).map((x) => Number(x![2])));
      const code = `${prefix}-${String(max + 1).padStart(2, '0')}`;
      persons[p.id] = { ...persons[p.id]!, code };
      used.add(`${p.incidentId}|${code}`);
    } else used.add(key);
  }

  // 同一人有兩筆進行中的熱急症：保留最早倒下的那筆
  const active = new Map<string, Emergency>();
  for (const e of (Object.values(emergencies) as unknown as Emergency[]).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1))) {
    if (e.endedAt !== undefined) continue;
    const first = active.get(e.personId);
    if (!first) { active.set(e.personId, e); continue; }
    const steps = { ...e.steps, ...first.steps };
    const merged = { ...first, steps, dangerSigns: [...first.dangerSigns, ...e.dangerSigns] };
    active.set(e.personId, merged);
    emergencies[first.id] = merged as unknown as Row;
    emergencies[e.id] = { ...(e as unknown as Row), endedAt: e.startedAt, outcome: '誤觸' };
  }

  // 一台解除或送醫、另一台同時指認：人與熱急症紀錄要對得起來，否則會卡在熱急症又打不開流程
  const running = new Set((Object.values(emergencies) as unknown as Emergency[]).filter((e) => e.endedAt === undefined).map((e) => e.personId));
  for (const p of list()) {
    if (p.mergedInto) continue;
    if (p.status !== 'EMERGENCY') {
      // 還有人在計時就以熱急症為準
      if (running.has(p.id)) {
        const since = (Object.values(emergencies) as unknown as Emergency[]).find((e) => e.personId === p.id && e.endedAt === undefined)!.startedAt;
        persons[p.id] = { ...persons[p.id]!, ...drop(enter('EMERGENCY', since)) };
      }
      continue;
    }
    if (running.has(p.id)) continue;
    const last = (Object.values(emergencies) as unknown as Emergency[]).filter((e) => e.personId === p.id).sort((a, b) => b.endedAt! - a.endedAt! || (a.id < b.id ? -1 : 1))[0];
    if (last?.outcome === '解除') persons[p.id] = { ...persons[p.id]!, ...drop(enter('MEDICAL', last.endedAt!)), emergencyClearedAt: last.endedAt };
    else if (last?.outcome === '送醫') persons[p.id] = { ...persons[p.id]!, ...drop(enter('OUT', last.endedAt!)) };
    else if (last) {
      // 一台判誤觸、另一台指認了人：寧可繼續計時
      const { endedAt: _e, outcome: _o, ...open } = last;
      emergencies[last.id] = open as unknown as Row;
    } else {
      const id = `${p.id}-e${p.statusSince}`;
      emergencies[id] = { id, incidentId: p.incidentId, personId: p.id, startedAt: p.statusSince, steps: {}, dangerSigns: [] };
    }
  }

  // 解除、送醫都以熱急症紀錄為準，不看哪一台先同步
  const past = new Map<string, Emergency>();
  for (const e of Object.values(emergencies) as unknown as Emergency[]) {
    if (e.outcome !== '解除' && e.outcome !== '送醫') continue;
    const cur = past.get(e.personId);
    if (!cur || e.endedAt! > cur.endedAt! || (e.endedAt === cur.endedAt && e.outcome === '送醫')) past.set(e.personId, e);
  }
  for (const p of list()) {
    const e = past.get(p.id);
    if (p.mergedInto || p.status === 'EMERGENCY') continue;
    if (!e) {
      // 兩台把同一位倒下者指認成不同人：紀錄只跟著其中一位，另一位交給救護人員評估
      if (p.hadEmergency && p.emergencyClearedAt === undefined && p.status !== 'OUT') {
        persons[p.id] = { ...persons[p.id]!, ...(p.status === 'MEDICAL' ? {} : drop(enter('MEDICAL', p.statusSince))), emergencyClearedAt: p.statusSince };
      }
      continue;
    }
    if (e.outcome === '送醫') persons[p.id] = { ...persons[p.id]!, ...(p.status === 'OUT' ? {} : drop(enter('OUT', e.endedAt!))), hadEmergency: true, ...drop({ emergencyClearedAt: undefined }) };
    else {
      // 熱急症結束前量的可入室不算數，要先經醫療評估
      const stale = p.status === 'READY' && (p.readyAt ?? p.statusSince) <= e.endedAt!;
      persons[p.id] = { ...persons[p.id]!, ...(stale ? drop(enter('MEDICAL', e.endedAt!)) : {}), hadEmergency: true, emergencyClearedAt: e.endedAt };
    }
  }

  // 兩台各量過同一人：以較晚的量測為準，較早的「可入室」不能蓋過較晚的不合格
  const assessed = Object.values(s.assessments) as unknown as Assessment[];
  const replaced = new Set(assessed.map((a) => a.correctedFrom).filter(Boolean));
  const latest = new Map<string, Assessment>();
  for (const a of assessed) {
    if (replaced.has(a.id) || (a.kind !== 'ENTRY' && a.kind !== 'RELEASE')) continue;
    const cur = latest.get(a.personId);
    // 同一時間量的兩筆，取不合格的那筆
    if (!cur || a.at > cur.at || (a.at === cur.at && a.result !== 'PASS')) latest.set(a.personId, a);
  }
  for (const p of list()) {
    const a = latest.get(p.id);
    if (a?.result === 'PASS' && p.status === 'READY' && a.at > (p.readyAt ?? p.statusSince)) {
      // 兩次都合格：有效時間從較晚的那次起算
      persons[p.id] = { ...persons[p.id]!, ...drop(enter('READY', a.at)) };
      continue;
    }
    if (!a || a.result !== 'FAIL' || p.recheckAt !== undefined) continue;
    const recheckAt = a.at + PROTOCOL.release.recheckMin * 60_000;
    if (p.status === 'READY' && a.at >= (p.readyAt ?? p.statusSince)) {
      persons[p.id] = { ...persons[p.id]!, ...drop(enter(a.toStatus === 'MEDICAL' ? 'MEDICAL' : 'UNASSESSED', a.at)), ...(a.toStatus === 'MEDICAL' ? {} : { recheckAt }) };
    } else if (p.status === a.toStatus && (p.status === 'UNASSESSED' || p.status === 'RESTING') && a.at >= (p.restStartedAt ?? p.statusSince)) {
      persons[p.id] = { ...persons[p.id]!, recheckAt };
    }
  }

  // 可入室之後其實已經進出過火場：依出場快篩的結果，沒有快篩就回到待快篩
  for (const p of list()) {
    if (p.status !== 'READY' || p.mergedInto) continue;
    const out = Math.max(0, ...(Object.values(rounds) as unknown as WorkRound[]).filter((r) => r.personId === p.id).map((r) => r.outAt ?? 0));
    if (out <= (p.readyAt ?? p.statusSince)) continue;
    const seen = assessed.filter((a) => a.personId === p.id && a.kind === 'SCREEN' && !replaced.has(a.id) && a.at >= out).sort((a, b) => b.at - a.at)[0];
    persons[p.id] = { ...persons[p.id]!, ...drop(seen && seen.toStatus !== 'EMERGENCY' ? enter(seen.toStatus, seen.at) : enter('ARRIVED', out)) };
  }

  // 斷線的裝置以為他還在火場內，別台已登記出來：以已出來為準，重新快篩最保險
  for (const p of list()) {
    if (p.status !== 'WORKING' || p.mergedInto) continue;
    const mine = (Object.values(rounds) as unknown as WorkRound[]).filter((r) => r.personId === p.id).sort((a, b) => a.no - b.no);
    if (mine.some((r) => r.outAt === undefined)) continue;
    const out = Math.max(0, ...mine.map((r) => r.outAt!));
    if (out >= p.statusSince) persons[p.id] = { ...persons[p.id]!, ...drop(enter('ARRIVED', out)) };
    else {
      const no = (mine.at(-1)?.no ?? 0) + 1;
      const id = `${p.id}-r${no}`;
      rounds[id] = { id, incidentId: p.incidentId, personId: p.id, no, inAt: p.statusSince };
    }
  }

  // 已不在作業中的人，不留下沒結束的輪次
  for (const r of Object.values(rounds) as unknown as WorkRound[]) {
    const p = persons[r.personId] as unknown as Person | undefined;
    if (r.outAt === undefined && p && p.status !== 'WORKING') {
      rounds[r.id] = { ...(r as unknown as Row), outAt: Math.max(r.inAt, p.statusSince) };
    }
  }
  return { ...s, persons: clean(persons), rounds, emergencies };
}
