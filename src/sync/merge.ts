/**
 * 多裝置同步的合併規則（純函式）。
 * 每台裝置記得上次同步的內容（base），只送出「自己改了哪些欄位」，套用在最新的共用資料上，
 * 所以兩台改同一人的不同欄位不會互相覆蓋。
 */
import type { Emergency, Person, Status, WorkRound } from '../engine/types';

export const TABLES = [
  'incidents', 'persons', 'rounds', 'assessments', 'coolings', 'emergencies', 'envs', 'stations', 'moves', 'counts', 'orders', 'photoRefs', 'events',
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
  const serverWins = serverMoved && localMoved && RANK[server.status as Status] >= RANK[local.status as Status];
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
  return next;
}

/** 把本機的修改套到共用資料上 */
export function apply(server: Shared, ops: readonly Op[]): Shared {
  const next = Object.fromEntries(TABLES.map((t) => [t, { ...server[t] }])) as Shared;
  for (const op of ops) {
    const rows = next[op.table];
    const cur = rows[op.id];
    if (op.kind === 'add') {
      if (!cur) rows[op.id] = op.row;
      else if (op.table !== 'events') {
        // 兩台各自建立同一筆（同一輪次、同一站點設定）：以先到者為底，補上本機的內容
        const edits = fieldEdits(cur, op.row).filter((e) => e.value !== undefined);
        rows[op.id] = applyEdits(cur, op.table === 'rounds' ? edits.filter((e) => cur[e.path[0]] === undefined) : edits);
      }
    } else if (op.kind === 'del') {
      // 別台已改過的就不刪
      if (cur && same(cur, op.before)) delete rows[op.id];
    } else if (cur) {
      rows[op.id] = op.table === 'persons' ? mergePerson(cur, op.edits, op.before) : applyEdits(cur, op.edits);
    }
  }
  return normalize(next);
}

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

  // 已不在作業中的人，不留下沒結束的輪次
  for (const r of Object.values(rounds) as unknown as WorkRound[]) {
    const p = persons[r.personId] as unknown as Person | undefined;
    if (r.outAt === undefined && p && p.status !== 'WORKING') {
      rounds[r.id] = { ...(r as unknown as Row), outAt: Math.max(r.inAt, p.statusSince) };
    }
  }
  return { ...s, persons, rounds, emergencies };
}
