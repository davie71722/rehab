/** 入室三級判定與指揮官改判 */
import { describe, expect, it } from 'vitest';
import { applyDecision, assess, priorOf } from '../src/engine/assess';
import { canDecide, gateOf, gateOfPerson } from '../src/engine/gate';
import type { Person, Vitals } from '../src/engine/types';
import { at, OK_VITALS as OK, P, person } from './helpers';

const run = (v: Vitals, p: Person = person(), rounds = 0) =>
  assess({ kind: rounds ? 'RELEASE' : 'ENTRY', vitals: v, prior: priorOf(p), locked: false, rounds, at: at(0) }, P);

describe('三級判定', () => {
  it('全部符合 → 可入室；沒量完 → 還沒有判定', () => {
    expect(gateOf(run(OK))).toBe('GO');
    expect(gateOf(run({ ...OK, sbp: undefined }))).toBeUndefined();
  });
  it('不符合但可重測 → 暫緩', () => expect(gateOf(run({ ...OK, spo2: 93 }))).toBe('HOLD'));
  it.each([['38.5°C', { temp: 38.5 }], ['意識異常', { mentalNormal: false }], ['收縮壓 99', { sbp: 99 }]] as const)('%s → 不可入室', (_, v) => {
    expect(gateOf(run({ ...OK, ...v }))).toBe('NO');
  });
  it('名單：待量測、休息中、重測中、處置中', () => {
    const of = (o: Partial<Person>) => gateOfPerson({ person: person(o), status: o.status ?? 'UNASSESSED' });
    expect(of({})).toBeUndefined();
    expect(of({ recheckAt: at(20) })).toBe('HOLD');
    expect(of({ status: 'RESTING' })).toBe('HOLD');
    expect(of({ status: 'READY' })).toBe('GO');
    for (const status of ['COOLING', 'MEDICAL', 'EMERGENCY', 'OUT'] as const) expect(of({ status })).toBe('NO');
    expect(of({ status: 'WORKING' })).toBeUndefined();
  });
});

describe('指揮官只能改判得更嚴', () => {
  it('不符合、不可入室的人不能按可入室', () => {
    expect(canDecide('GO', 'GO')).toBe(true);
    expect(canDecide('GO', 'NO')).toBe(true);
    expect(canDecide('HOLD', 'GO')).toBe(false);
    expect(canDecide('NO', 'HOLD')).toBe(false);
    expect(canDecide(undefined, 'GO')).toBe(false);
    expect(canDecide(undefined, 'HOLD')).toBe(true);
  });
  it('符合但改判暫緩：不列入名單，隔重測時間再量', () => {
    const o = applyDecision(run(OK), 'HOLD', priorOf(person()), at(0), P);
    expect(o).toMatchObject({ result: 'FAIL', toStatus: 'UNASSESSED', patch: { recheckAt: at(P.release.recheckMin) } });
    expect(o.reasons).toEqual(['指揮官判定暫緩']);
  });
  it('原本可入室者改判暫緩：立即撤回', () => {
    const p = person({ status: 'READY', readyAt: at(-5) });
    expect(applyDecision(run(OK, p), 'HOLD', priorOf(p), at(0), P).patch).toMatchObject({ status: 'UNASSESSED', readyAt: undefined, recheckAt: at(P.release.recheckMin) });
  });
  it('改判不可入室 → 醫療評估；沒量完也能按', () => {
    for (const v of [OK, {}]) expect(applyDecision(run(v), 'NO', priorOf(person()), at(0), P)).toMatchObject({ result: 'FAIL', toStatus: 'MEDICAL' });
  });
  it('系統已判定降溫或紅色時，改判不影響去處', () => {
    expect(applyDecision(run({ ...OK, temp: 38.6 }), 'NO', priorOf(person()), at(0), P).toStatus).toBe('COOLING');
    expect(applyDecision(run({ ...OK, mentalNormal: false }), 'HOLD', priorOf(person()), at(0), P).toStatus).toBe('EMERGENCY');
  });
});
