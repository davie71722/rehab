import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import * as A from '../src/db/actions';
import { undo } from '../src/db/commit';
import { db } from '../src/db/db';
import { ENTRY_ROLE } from '../src/config/units';
import { LOW_AIR } from '../src/engine/triage';
import type { Vitals } from '../src/engine/types';
import { at, OK_VITALS, P, T0 } from './helpers';

let inc = '';
const cool: Vitals = { mentalNormal: true, temp: 37, tempMethod: '耳溫', symptoms: [] };

beforeEach(async () => {
  await db.delete();
  await db.open();
  inc = await A.createIncident({ name: '測試', location: '', type: ['山區'], commander: '指揮官' }, T0);
});

const people = () => db.persons.where('incidentId').equals(inc).sortBy('code');
const get = async (id: string) => (await db.persons.get(id))!;
async function add(count = 1, role = ENTRY_ROLE) {
  await A.addPersons(inc, { unit: '湖口', role, count, arrivedSceneAt: T0 }, T0);
  return (await people()).map((p) => p.id);
}
async function working(id: string, t = 0) {
  await A.submitAssessment(id, 'ENTRY', OK_VITALS, at(t));
  await A.dispatchPersons([id], at(t));
}

describe('建檔與入室', () => {
  it('代號接續、山區補給預設 90 分鐘、protocol 版本入案', async () => {
    await add(3);
    await add(2);
    await A.addPersons(inc, { unit: '新工（工業）', role: ENTRY_ROLE, count: 1, arrivedSceneAt: T0 }, T0);
    expect((await people()).map((p) => p.code)).toEqual(['新工-01', '湖口-01', '湖口-02', '湖口-03', '湖口-04', '湖口-05'].sort());
    expect(await db.incidents.get(inc)).toMatchObject({ resupplyMin: 90, protocolVersion: P.version });
  });
  it('未評估、逾時者不可入室；整批失敗不留半套', async () => {
    const [a, b] = await add(2);
    await A.submitAssessment(a!, 'ENTRY', OK_VITALS, at(0));
    await expect(A.dispatchPersons([a!, b!], at(1))).rejects.toThrow('不可入室');
    expect((await get(a!)).status).toBe('READY');
    expect(await db.rounds.count()).toBe(0);
    await expect(A.dispatchPersons([a!], at(60))).rejects.toThrow('不可入室');
    await A.expireReady(inc, at(61));
    expect(await get(a!)).toMatchObject({ status: 'UNASSESSED', statusSince: at(60) });
  });
});

it('補登已在火場內：作業計時從進場起算、標示未經評估，出來先快篩；已評估過的人不能補登', async () => {
  await A.addPersons(inc, { unit: '湖口', role: ENTRY_ROLE, count: 5, arrivedSceneAt: at(30), teamSize: 2, insideSince: at(10) }, at(30));
  const list = await people();
  expect(list.map((p) => p.team)).toEqual([1, 1, 2, 2, 3]);
  expect(list[0]).toMatchObject({ status: 'WORKING', statusSince: at(10), arrivedSceneAt: at(10) });
  expect((await db.rounds.toArray())[0]).toMatchObject({ no: 1, inAt: at(10), backfilled: true });
  await A.arrivePersons([list[0]!.id], at(35));
  expect((await A.submitAssessment(list[0]!.id, 'SCREEN', { ...cool, temp: 38.4 }, at(36))).outcome.toStatus).toBe('COOLING');
  await A.addPersons(inc, { unit: '竹北', role: ENTRY_ROLE, count: 1, arrivedSceneAt: at(30) }, at(30));
  const b = (await people()).find((p) => p.unit === '竹北')!;
  await A.registerInside(b.id, at(20), at(31));
  expect(await get(b.id)).toMatchObject({ status: 'WORKING', statusSince: at(20) });
  await expect(A.registerInside(b.id, at(20), at(32))).rejects.toThrow('不能補登');
});

describe('完整循環', () => {
  it('評估 → 入室 → 到站 → 綠 → 休息 → 放行 → 第 2 輪', async () => {
    const [id] = await add();
    await working(id!);
    await A.arrivePersons([id!], at(25));
    await A.submitAssessment(id!, 'SCREEN', cool, at(27));
    expect(await get(id!)).toMatchObject({ status: 'RESTING', restStartedAt: at(27) });
    expect((await A.submitAssessment(id!, 'RELEASE', OK_VITALS, at(56))).outcome.result).toBe('FAIL');
    expect((await A.submitAssessment(id!, 'RELEASE', OK_VITALS, at(57))).outcome.result).toBe('PASS');
    await A.dispatchPersons([id!], at(58));
    expect((await db.rounds.where('personId').equals(id!).sortBy('no')).map((r) => r.no)).toEqual([1, 2]);
  });
  it('橙 → 降溫達標 → 休息，降溫紀錄自動結束', async () => {
    const [id] = await add();
    await working(id!);
    await A.setLowAir(id!, true, at(10));
    await A.arrivePersons([id!], at(20));
    await A.submitAssessment(id!, 'SCREEN', { ...cool, symptoms: [LOW_AIR] }, at(21));
    expect((await get(id!)).status).toBe('COOLING');
    await A.startCooling(id!, '灑水吹風', at(22));
    await A.submitAssessment(id!, 'RECHECK', cool, at(36));
    expect((await get(id!)).status).toBe('RESTING');
    expect((await db.coolings.toArray())[0]!.endAt).toBe(at(36));
  });
  it('漏填不寫入任何紀錄', async () => {
    const [id] = await add();
    const n = await db.events.count();
    const r = await A.submitAssessment(id!, 'ENTRY', { ...OK_VITALS, sbp: undefined }, at(1));
    expect(r.outcome.reasons).toEqual(['缺少血壓']);
    expect([await db.assessments.count(), await db.events.count()]).toEqual([0, n]);
  });
});

describe('熱急症', () => {
  it('有人倒下 → 先計時後指認；紀錄、降溫、輪次一併併入，倒下時間不變', async () => {
    const [id] = await add();
    await working(id!);
    const e = await A.collapse(inc, at(12));
    const temp = (await db.emergencies.get(e))!.personId;
    await A.submitAssessment(temp, 'RECHECK', { mentalNormal: false, temp: 41, tempMethod: '肛溫' }, at(13));
    await A.startCooling(temp, '冰浴', at(13));
    await expect(A.transport(e, at(14))).rejects.toThrow('請先確認');
    await A.identify(e, id!, at(15));
    expect(await get(id!)).toMatchObject({ status: 'EMERGENCY', hadEmergency: true, statusSince: at(12) });
    expect(await db.emergencies.get(e)).toMatchObject({ personId: id, startedAt: at(12) });
    expect((await db.rounds.toArray())[0]!.outAt).toBe(at(12));
    expect([(await db.assessments.toArray()).at(-1)!.personId, (await db.coolings.toArray())[0]!.personId]).toContain(id);
    expect((await get(temp)).mergedInto).toBe(id);
    await expect(A.cancelMistap(e, at(16))).rejects.toThrow('已確認身分');
    await A.transport(e, at(40));
    expect((await get(id!)).status).toBe('OUT');
    await expect(A.submitAssessment(id!, 'RELEASE', OK_VITALS, at(99))).rejects.toThrow();
  });
  it('尚未建檔者可直接補代號；誤觸只限未指認', async () => {
    await add(2);
    const e = await A.collapse(inc, at(1));
    await A.identifyNew(e, '湖口', '司機／幫浦操作', at(2));
    expect((await people()).map((p) => p.code)).toContain('湖口-03');
    const e2 = await A.collapse(inc, at(3));
    await A.cancelMistap(e2, at(4));
    expect(await db.emergencies.get(e2)).toMatchObject({ outcome: '誤觸', endedAt: at(4) });
  });
  it('任何狀態一鍵轉熱急症，且不可復原', async () => {
    const [id] = await add();
    await working(id!);
    await A.arrivePersons([id!], at(5));
    const r = await A.submitAssessment(id!, 'SCREEN', { mentalNormal: false }, at(6));
    expect(r.outcome.toStatus).toBe('EMERGENCY');
    await expect(undo(r.events, at(6))).rejects.toThrow('熱急症不可復原');
    expect(await db.emergencies.count()).toBe(1);
  });
});

describe('解除熱急症', () => {
  it('轉醫療評估、標示保留；休息滿並重新評估才可入室；誤按解除可復原', async () => {
    const [id] = await add();
    await working(id!);
    const e = await A.declareEmergency(id!, at(5));
    await A.startCooling(id!, '冰浴', at(6));
    const ev = await A.clearEmergency(e, at(8));
    await undo(ev, at(8));
    expect((await get(id!)).status).toBe('EMERGENCY');
    await A.clearEmergency(e, at(9));
    expect(await get(id!)).toMatchObject({ status: 'MEDICAL', hadEmergency: true, emergencyClearedAt: at(9) });
    expect((await db.coolings.toArray())[0]!.endAt).toBe(at(9));
    await expect(A.dispatchPersons([id!], at(10))).rejects.toThrow('不可入室');
    await A.medicalDecision(id!, 'RESTING', at(12));
    expect((await A.submitAssessment(id!, 'RELEASE', OK_VITALS, at(41))).outcome.result).toBe('FAIL');
    expect((await A.submitAssessment(id!, 'RELEASE', OK_VITALS, at(42))).outcome.result).toBe('PASS');
    await A.dispatchPersons([id!], at(43));
    expect((await get(id!)).hadEmergency).toBe(true);
    await A.declareEmergency(id!, at(50));
    expect((await get(id!)).emergencyClearedAt).toBeUndefined();
    expect(await db.emergencies.count()).toBe(2);
  });
  it('送醫後不可解除', async () => {
    const [id] = await add();
    const e = await A.declareEmergency(id!, at(1));
    await A.transport(e, at(2));
    await expect(A.clearEmergency(e, at(3))).rejects.toThrow('已結束');
  });
});

it('未進場者強制轉降溫後，可走完重測、休息、放行（UNASSESSED → COOLING → RESTING → READY）', async () => {
  const [id] = await add();
  const r = await A.submitAssessment(id!, 'ENTRY', { temp: 38.6, tempMethod: '耳溫' }, at(0));
  expect(r.outcome).toMatchObject({ toStatus: 'COOLING', forced: true });
  expect((await db.assessments.toArray())[0]!.mentalNormal).toBeUndefined(); // 沒填就不寫成正常
  await A.submitAssessment(id!, 'RECHECK', cool, at(20));
  expect((await A.submitAssessment(id!, 'RELEASE', OK_VITALS, at(50))).outcome.result).toBe('PASS');
});

it('氣溫與濕度入紀錄', async () => {
  await A.addEnv(inc, 32, 70, true, at(1));
  expect(await db.envs.toArray()).toMatchObject([{ incidentId: inc, at: at(1), airC: 32, rh: 70, sun: true }]);
  expect((await db.events.toArray()).some((e) => e.action === '環境：氣溫 32.0°C、濕度 70%、陽光直射')).toBe(true);
});

it('連續兩次心率過快 → 醫療評估，監測後由救護人員決定', async () => {
  const [id] = await add();
  const fast = { ...OK_VITALS, hr: 120 };
  expect((await A.submitAssessment(id!, 'ENTRY', fast, at(0))).outcome.toStatus).toBe('UNASSESSED');
  expect((await A.submitAssessment(id!, 'ENTRY', fast, at(10))).outcome.toStatus).toBe('MEDICAL');
  await A.submitAssessment(id!, 'RECHECK', { mentalNormal: true, hr: 96 }, at(20));
  expect((await get(id!)).status).toBe('MEDICAL');
  await A.medicalDecision(id!, 'RESTING', at(25));
  expect((await get(id!)).restStartedAt).toBe(at(25));
});

describe('更正與復原', () => {
  it('38.4 誤植 → 更正為 37.4：橙改綠，前後兩筆都在', async () => {
    const [id] = await add();
    await working(id!);
    await A.arrivePersons([id!], at(20));
    await A.submitAssessment(id!, 'SCREEN', { ...cool, temp: 38.4 }, at(21));
    const wrong = (await db.assessments.where('personId').equals(id!).toArray()).find((a) => a.kind === 'SCREEN')!;
    await A.correctAssessment(wrong.id, { ...cool, temp: 37.4 }, at(23));
    expect(await get(id!)).toMatchObject({ status: 'RESTING', restStartedAt: at(21) });
    const all = (await db.assessments.toArray()).filter((a) => a.kind === 'SCREEN');
    expect(all.map((a) => a.temp).sort()).toEqual([37.4, 38.4]);
    expect(all.find((a) => a.temp === 37.4)!.correctedFrom).toBe(wrong.id);
    await expect(A.correctAssessment(wrong.id, cool, at(24))).rejects.toThrow('已更正過');
  });
  it('可入室者更正後不符合 → 撤回；作業中者只更正紀錄並提醒', async () => {
    const [a, b] = await add(2);
    for (const id of [a!, b!]) await A.submitAssessment(id, 'ENTRY', OK_VITALS, at(0));
    await A.dispatchPersons([b!], at(1));
    const of = async (id: string) => (await db.assessments.where('personId').equals(id).toArray())[0]!.id;
    await A.correctAssessment(await of(a!), { ...OK_VITALS, hr: 130 }, at(2));
    expect((await get(a!)).status).toBe('UNASSESSED');
    const r = await A.correctAssessment(await of(b!), { ...OK_VITALS, hr: 130 }, at(2));
    expect(r.note).toContain('不符合放行條件');
    expect((await get(b!)).status).toBe('WORKING');
  });
  it('更正不會自動解除熱急症；更正成紅色條件會啟動紅色流程', async () => {
    const [a, b] = await add(2);
    await A.submitAssessment(a!, 'ENTRY', { ...OK_VITALS, temp: 40.5 }, at(0));
    const wrong = (await db.assessments.where('personId').equals(a!).toArray())[0]!;
    const r = await A.correctAssessment(wrong.id, OK_VITALS, at(1));
    expect(r.note).toContain('解除熱急症');
    expect(await get(a!)).toMatchObject({ status: 'EMERGENCY', hadEmergency: true });
    await working(b!);
    const entry = (await db.assessments.where('personId').equals(b!).toArray())[0]!;
    await A.correctAssessment(entry.id, { ...OK_VITALS, mentalNormal: false }, at(3));
    expect((await get(b!)).status).toBe('EMERGENCY');
  });
  it('整梯次到站可一次復原；之後有新操作則拒絕', async () => {
    const ids = await add(3);
    for (const id of ids) await working(id);
    const ev = await A.arrivePersons(ids, at(20));
    await undo(ev, at(20));
    expect((await people()).map((p) => p.status)).toEqual(['WORKING', 'WORKING', 'WORKING']);
    expect((await db.rounds.toArray()).every((r) => r.outAt === undefined)).toBe(true);
    const again = await A.arrivePersons(ids, at(21));
    await A.submitAssessment(ids[1]!, 'SCREEN', cool, at(22));
    await expect(undo(again, at(22))).rejects.toThrow('無法復原');
    expect((await people()).map((p) => p.status)).toEqual(['ARRIVED', 'RESTING', 'ARRIVED']);
  });
});

it('事件紀錄不可修改、不可刪除，且保留前後值', async () => {
  const [id] = await add();
  await A.submitAssessment(id!, 'ENTRY', OK_VITALS, at(1));
  const last = (await db.events.orderBy('at').toArray()).at(-1)!;
  expect(JSON.stringify(last.before)).toContain('"UNASSESSED"');
  expect(JSON.stringify(last.after)).toContain('"READY"');
  await expect(db.events.update(last.id, { action: 'x' })).rejects.toThrow('不可修改');
  await expect(db.events.put({ ...last, action: 'x' })).rejects.toThrow('不可修改');
  await expect(db.events.delete(last.id)).rejects.toThrow('不可刪除');
  expect((await db.events.get(last.id))!.action).toBe(last.action);
});
