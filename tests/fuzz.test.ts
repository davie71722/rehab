/**
 * 三台裝置隨機操作、隨機斷線與合併，檢查不該發生的狀態。
 * 每台輪流把自己的資料載入同一個資料庫後操作，合併走真正的 diff／apply。
 */
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import * as A from '../src/db/actions';
import { ActionError } from '../src/db/commit';
import { db } from '../src/db/db';
import { effectiveAssessments, effectiveStatus } from '../src/engine/people';
import type { Assessment, Emergency, Person, Status, Vitals, WorkRound } from '../src/engine/types';
import { apply, clean, diff, emptyShared, same, TABLES, type Row, type Shared } from '../src/sync/merge';
import { at, P } from './helpers';

const DEVICES = 3;
const PEOPLE = 8;
const STEPS = 220;
const SEEDS = (process.env.SEEDS ?? '1,2,3').split(',').map(Number);

async function load(rows: Shared) {
  await db.transaction('rw', db.tables, async () => {
    db.purging = true;
    for (const t of TABLES) { await db.table(t).clear(); await db.table(t).bulkAdd(Object.values(rows[t])); }
    db.purging = false;
  });
}
async function dump(): Promise<Shared> {
  const s = emptyShared();
  for (const t of TABLES) for (const r of (await db.table(t).toArray()) as Row[]) {
    const { before: _b, after: _a, ...slim } = r;
    s[t][r.id] = clean(t === 'events' ? (slim as Row) : r);
  }
  return s;
}

function check(s: Shared, where: string, now: number) {
  const persons = Object.values(s.persons) as unknown as Person[];
  const rounds = Object.values(s.rounds) as unknown as WorkRound[];
  const assessed = Object.values(s.assessments) as unknown as Assessment[];
  const em = Object.values(s.emergencies) as unknown as Emergency[];
  const live = persons.filter((p) => !p.mergedInto);
  const bad: string[] = [];
  const codes = live.map((p) => p.code);
  if (new Set(codes).size !== codes.length) bad.push(`代號重複 ${codes.sort().join()}`);
  for (const p of live) {
    const open = rounds.filter((r) => r.personId === p.id && r.outAt === undefined);
    const active = em.filter((e) => e.personId === p.id && e.endedAt === undefined);
    const mine = effectiveAssessments(assessed.filter((a) => a.personId === p.id));
    if (p.status === 'WORKING' && open.length !== 1) bad.push(`${p.code} 作業中但未結束輪次 ${open.length}`);
    if (p.status !== 'WORKING' && open.length) bad.push(`${p.code} ${p.status} 仍有未結束輪次`);
    if (p.status === 'EMERGENCY' && active.length !== 1) bad.push(`${p.code} 熱急症但進行中紀錄 ${active.length}`);
    if (p.status !== 'EMERGENCY' && active.length) bad.push(`${p.code} ${p.status} 仍有進行中熱急症`);
    if (em.some((e) => e.personId === p.id && e.outcome !== '誤觸') && !p.hadEmergency) bad.push(`${p.code} 熱急症標示不見`);
    if (effectiveStatus(p, now, P) === 'READY') {
      if (p.hadEmergency && p.emergencyClearedAt === undefined) bad.push(`${p.code} 熱急症未解除卻可入室`);
      const pass = mine.filter((a) => a.result === 'PASS' && a.at === p.readyAt);
      if (!pass.length) bad.push(`${p.code} 可入室但沒有對應的合格量測`);
      const later = mine.filter((a) => a.at > (p.readyAt ?? 0) && a.result !== 'PASS' && a.result !== 'RECORDED');
      if (later.length) bad.push(`${p.code} 可入室，但之後有不合格量測 ${later.map((a) => a.result).join()}`);
    }
    if (p.hadEmergency && p.emergencyClearedAt === undefined && !['EMERGENCY', 'OUT'].includes(p.status)) bad.push(`${p.code} ${p.status} 被熱急症鎖住，無法再評估`);
    if (p.status === 'RESTING' && p.restStartedAt === undefined) bad.push(`${p.code} 休息中但沒有起算時間`);
    if (p.status === 'COOLING' && p.coolingRoundStartAt === undefined) bad.push(`${p.code} 降溫中但沒有起算時間`);
  }
  expect(bad, where).toEqual([]);
}

it.each(SEEDS)('隨機操作 seed %i', async (seed) => {
  let x = seed * 7919 + 1;
  const rnd = () => ((x = (x * 48271) % 2147483647) / 2147483647);
  const pick = <T,>(l: readonly T[]) => l[Math.floor(rnd() * l.length)]!;
  let now = at(0);
  // 編號也由種子決定，失敗才能重現
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`);
  db.purging = true;
  for (const t of db.tables) await t.clear();
  db.purging = false;
  const inc = await A.createIncident({ name: '測試', location: '', type: [], commander: '' }, now);
  await A.addPersons(inc, { unit: '湖口', role: '入室人員', count: PEOPLE, arrivedSceneAt: now }, now);
  let server = await dump();
  const devs = Array.from({ length: DEVICES }, () => ({ rows: server, base: server }));

  const vitals = (): Vitals => {
    const v: Vitals = { mentalNormal: true, symptoms: [], temp: 36.8, tempMethod: '耳溫', hr: 88, sbp: 126, dbp: 78, spo2: 98, rr: 16, hydrated: true, medicOk: true };
    const k = rnd();
    if (k < 0.08) v.mentalNormal = false; else if (k < 0.16) v.temp = 38.6; else if (k < 0.24) v.hr = 118; else if (k < 0.3) v.sbp = 172; else if (k < 0.36) v.symptoms = ['胸悶、胸痛']; else if (k < 0.4) v.spo2 = 92;
    return v;
  };
  const act = async (): Promise<string> => {
    const list = (await db.persons.toArray()).filter((p) => !p.mergedInto);
    const p = pick(list);
    const st: Status = effectiveStatus(p, now, P);
    const k = rnd();
    if (k < 0.03) { await A.collapse(inc, now); return '有人倒下'; }
    if (k < 0.06) { await A.addPersons(inc, { unit: '湖口', role: '入室人員', count: 1, arrivedSceneAt: now }, now); return '建檔'; }
    if (k < 0.09) { await A.expireReady(inc, now); return '逾時'; }
    if (k < 0.12) { await A.setName(p.id, `甲${Math.floor(rnd() * 9)}`, now); return '改名'; }
    if (k < 0.15 && !['WORKING', 'EMERGENCY', 'OUT'].includes(p.status)) { await A.markOut(p.id, now); return `${p.code} 停止`; }
    const active = (await db.emergencies.toArray()).filter((e) => e.endedAt === undefined);
    if (active.length && k < 0.3) {
      const e = pick(active);
      const j = rnd();
      const who = list.find((q) => q.id === e.personId);
      if (who?.unit === A.UNKNOWN_UNIT && j < 0.6) { const to = pick(list.filter((q) => q.id !== e.personId)); await A.identify(e.id, to.id, now); return `指認 ${to.code}`; }
      if (j < 0.8) { await A.clearEmergency(e.id, now); return '解除'; }
      await A.transport(e.id, now); return '送醫';
    }
    const all = await db.assessments.where('personId').equals(p.id).toArray();
    if (all.length && k > 0.95) { const a = pick(all); await A.correctAssessment(a.id, vitals(), now); return `${p.code} 更正`; }
    switch (st) {
      case 'UNASSESSED': case 'READY': case 'RESTING': {
        if (st === 'READY' && rnd() < 0.7) { await A.dispatchPersons([p.id], now); return `${p.code} 入室`; }
        const d = rnd();
        const r = await A.submitAssessment(p.id, st === 'RESTING' ? 'RELEASE' : 'ENTRY', vitals(), now, d < 0.05 ? 'NO' : d < 0.1 ? 'HOLD' : undefined);
        return `${p.code} 量測 ${r.outcome.result}→${r.outcome.toStatus}`;
      }
      case 'WORKING': await A.arrivePersons([p.id], now); return `${p.code} 到站`;
      case 'ARRIVED': { const r = await A.submitAssessment(p.id, 'SCREEN', vitals(), now); return `${p.code} 快篩→${r.outcome.toStatus}`; }
      case 'COOLING': { const r = await A.submitAssessment(p.id, 'RECHECK', vitals(), now); return `${p.code} 重測→${r.outcome.toStatus}`; }
      case 'MEDICAL': await A.medicalDecision(p.id, rnd() < 0.9 ? 'RESTING' : 'OUT', now); return `${p.code} 醫療決定`;
      default: return '';
    }
  };
  const log: string[] = [];
  const sync = (n: number) => {
    const d = devs[n]!;
    server = apply(server, diff(d.base, d.rows));
    d.rows = server;
    d.base = server;
    log.push(`#${n} 同步`);
    check(server, `seed ${seed} 合併後\n${log.slice(-14).join('\n')}`, now);
  };
  for (let i = 0; i < STEPS; i++) {
    now += Math.floor(rnd() * (rnd() < 0.1 ? 25 : 3) * 60_000) + 1;
    const n = Math.floor(rnd() * DEVICES);
    if (rnd() < 0.25) { sync(n); continue; }
    await load(devs[n]!.rows);
    try {
      log.push(`#${n} ${await act()}`);
    } catch (e) {
      if (!(e instanceof ActionError)) throw e;
      log.push(`#${n} （擋下：${e.message}）`);
    }
    devs[n]!.rows = await dump();
    check(devs[n]!.rows, `seed ${seed} 單機\n${log.slice(-14).join('\n')}`, now);
  }
  for (let r = 0; r < 2; r++) for (let n = 0; n < DEVICES; n++) sync(n);
  for (const d of devs) for (const t of TABLES) for (const id of Object.keys(server[t])) expect(same(d.rows[t][id], server[t][id]), `${t} ${id}`).toBe(true);
}, 60_000);
