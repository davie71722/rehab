import type { EventLog } from '../engine/types';
import { db } from './db';

type DataTable = 'incidents' | 'persons' | 'rounds' | 'assessments' | 'coolings' | 'emergencies' | 'envs'
  | 'stations' | 'moves' | 'counts' | 'orders';
interface Row { id: string }
export interface Change { table: DataTable; id: string; before?: Row; after?: Row }
interface Logged { table: DataTable; id: string; row?: Row }

export class ActionError extends Error {}

/** 有新的寫入時通知同步 */
export const committed = new EventTarget();
let readOnly = false;
export const setReadOnly = (on: boolean) => { readOnly = on; };
export const isReadOnly = () => readOnly;
let operator = '';
/** 進入系統時填的姓名，記在每一筆事件上 */
export const setOperator = (name: string) => { operator = name; };
export const operatorName = () => operator;

export const uid = () =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export const created = (table: DataTable, after: Row): Change => ({ table, id: after.id, after });
export const changed = <T extends Row>(table: DataTable, before: T, patch: Partial<T>): Change => ({
  table,
  id: before.id,
  before,
  after: { ...before, ...patch },
});

/** 所有寫入都包在同一個交易內，資料與事件不會只寫一半 */
export const tx = <T>(fn: () => Promise<T>): Promise<T> =>
  db.transaction('rw', db.tables, fn);

/** 套用變更並寫下前後值。必須在 tx 內呼叫。 */
export async function commit(
  e: { id?: string; incidentId: string; action: string; at: number; personId?: string },
  changes: Change[],
): Promise<string> {
  if (readOnly) throw new ActionError('這台是唯讀，不能修改');
  for (const c of changes) {
    const table = db.table<Row, string>(c.table);
    if (c.after) await table.put(c.after);
    else await table.delete(c.id);
  }
  const log = (pick: 'before' | 'after'): Logged[] => changes.map((c) => ({ table: c.table, id: c.id, row: c[pick] }));
  const event: EventLog = { ...e, ...(operator ? { by: operator } : {}), id: e.id ?? uid(), before: log('before'), after: log('after') };
  await db.events.add(event);
  committed.dispatchEvent(new Event('commit'));
  return event.id;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 復原一批操作：寫回原值並新增一筆「復原」事件，原事件保留。
 * 之後已有新操作，或牽涉熱急症身分者，不可復原。
 */
export function undo(eventIds: string[], now = Date.now()): Promise<void> {
  return tx(async () => {
    for (const id of [...eventIds].reverse()) {
      const ev = await db.events.get(id);
      if (!ev) throw new ActionError('找不到要復原的操作');
      const before = ev.before as Logged[];
      const after = ev.after as Logged[];
      const changes: Change[] = [];
      for (const [i, a] of after.entries()) {
        const current = await db.table<Row, string>(a.table).get(a.id);
        if (!same(current, a.row)) throw new ActionError('之後已有新的操作，無法復原');
        const old = before[i]!.row;
        const inEmergency = (r?: Row) => (r as { status?: string } | undefined)?.status === 'EMERGENCY';
        if (a.table === 'persons' && inEmergency(a.row) && !inEmergency(old)) {
          throw new ActionError('熱急症不可復原，請到紅色流程按「解除熱急症」');
        }
        changes.push({ table: a.table, id: a.id, before: a.row, after: old });
      }
      await commit({ incidentId: ev.incidentId, personId: ev.personId, at: now, action: `復原：${ev.action}` }, changes);
    }
  });
}
