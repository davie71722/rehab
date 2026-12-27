/** 隨機測試找到的合併問題，固定下來避免再發生 */
import { describe, expect, it } from 'vitest';
import type { Assessment, Emergency, Person, WorkRound } from '../src/engine/types';
import { apply, clean, diff, emptyShared, type Row, type Shared } from '../src/sync/merge';
import { assessment, at, emergency, P, person, round } from './helpers';

const rows = (o: { persons?: Person[]; emergencies?: Emergency[]; rounds?: WorkRound[]; assessments?: Assessment[] }): Shared => {
  const s = emptyShared();
  for (const [t, list] of Object.entries(o)) for (const r of list) s[t as 'persons'][r.id] = clean(r) as unknown as Row;
  return s;
};
/** A、B 從同一份資料各自修改，A 先同步 */
const merge = (base: Shared, a: Shared, b: Shared) => apply(apply(base, diff(base, a)), diff(base, b));

describe('熱急症', () => {
  const ghost = person({ id: 'g', code: '待確認-01', unit: '待確認', status: 'EMERGENCY', statusSince: at(0), hadEmergency: true });
  const who = person({ id: 'p', code: '湖口-01', status: 'RESTING', restStartedAt: at(-5) });
  const e = emergency('g', at(0), { id: 'e' });
  const base = rows({ persons: [ghost, who], emergencies: [e] });
  const named = rows({
    persons: [{ ...ghost, mergedInto: 'p' }, { ...who, status: 'EMERGENCY', statusSince: at(0), restStartedAt: undefined, hadEmergency: true }],
    emergencies: [{ ...e, personId: 'p' }],
  });
  it('一台判誤觸、另一台指認了人：繼續計時，不會卡住打不開', () => {
    const tapped = rows({ persons: [{ ...ghost, mergedInto: 'g' }, who], emergencies: [{ ...e, endedAt: at(2), outcome: '誤觸' }] });
    const s = merge(base, tapped, named);
    expect(s.persons.p!.status).toBe('EMERGENCY');
    expect(s.emergencies.e).toMatchObject({ personId: 'p' });
    expect(s.emergencies.e!.endedAt).toBeUndefined();
  });
  it('紀錄已解除，人就要離開熱急症，並保留標示', () => {
    const cleared = rows({ persons: [ghost, who], emergencies: [{ ...e, endedAt: at(9), outcome: '解除' }] });
    const s = merge(base, cleared, named);
    expect(s.persons.p).toMatchObject({ status: 'MEDICAL', hadEmergency: true, emergencyClearedAt: at(9) });
  });
});

it('斷線的裝置以為還在火場內，別台已登記出來並休息過：回到待快篩，不會變成沒有計時的作業中', () => {
  const p = person({ id: 'p', status: 'READY', readyAt: at(0), statusSince: at(0) });
  const base = rows({ persons: [p] });
  const stale = rows({ persons: [{ ...p, status: 'WORKING', statusSince: at(5), readyAt: undefined }], rounds: [{ ...round('p', 1, at(5)), id: 'p-r1' }] });
  const moved = rows({ persons: [{ ...p, status: 'READY', statusSince: at(70), readyAt: at(70) }], rounds: [{ ...round('p', 1, at(4), at(25)), id: 'p-r1' }] });
  const s = merge(base, moved, stale);
  expect(s.persons.p).toMatchObject({ status: 'ARRIVED', statusSince: at(25) });
});

describe('兩台各量過同一人', () => {
  const p = person({ id: 'p' });
  const base = rows({ persons: [p] });
  const pass = (m: number) => rows({ persons: [{ ...p, status: 'READY', statusSince: at(m), readyAt: at(m) }], assessments: [assessment('p', at(m), { id: `a${m}`, kind: 'ENTRY', result: 'PASS', toStatus: 'READY' })] });
  const fail = (m: number) => rows({ persons: [{ ...p, recheckAt: at(m + P.release.recheckMin) }], assessments: [assessment('p', at(m), { id: `f${m}`, kind: 'ENTRY', result: 'FAIL', toStatus: 'UNASSESSED' })] });
  it.each([['不合格先同步', true], ['合格先同步', false]])('較晚的不合格不會被較早的合格蓋過（%s）', (_, failFirst) => {
    const s = failFirst ? merge(base, fail(10), pass(4)) : merge(base, pass(4), fail(10));
    expect(s.persons.p).toMatchObject({ status: 'UNASSESSED', recheckAt: at(10 + P.release.recheckMin) });
  });
  it('兩次都合格：有效時間從較晚的那次起算', () => expect(merge(base, pass(4), pass(10)).persons.p!.readyAt).toBe(at(10)));
});
