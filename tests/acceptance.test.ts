/** REHAB_SPEC §11「規則引擎必過」，編號與規格一致。第 1、5、7 項依 2026-12-26 指示修改。 */
import { describe, expect, it } from 'vitest';
import { assess, isLocked, priorOf, type AssessInput } from '../src/engine/assess';
import { buildAlerts } from '../src/engine/alerts';
import { stopAdvice } from '../src/engine/emergency';
import { heatLoad } from '../src/engine/heat';
import { buildPeople, dispatchList } from '../src/engine/people';
import { evaluateRelease } from '../src/engine/release';
import { supplyStatus } from '../src/engine/supply';
import { protocolTable, releaseCriteria } from '../src/engine/text';
import { screen } from '../src/engine/triage';
import type { Person, Vitals } from '../src/engine/types';
import { assessment, at, cooling, OK_VITALS, P, person, round, snap, tweak } from './helpers';

const run = (kind: AssessInput['kind'], vitals: Vitals, p: Person, when: number, rounds = 0) =>
  assess({ kind, vitals, prior: priorOf(p), locked: isLocked(p), rounds, at: when }, P);

describe('§11 規則引擎驗收', () => {
  it('1（修改）台北情境：司機到場 5 小時、從未評估 → 不進火場免提醒，但絕對不可入室', () => {
    const driver = person({ role: '司機／幫浦操作' });
    const people = buildPeople(snap({ persons: [driver] }), at(300), P);
    expect(dispatchList(people, at(300))).toEqual([]);
    expect(buildAlerts(people, [], at(300), P)).toEqual([]);
    // 設回每 60 分鐘時，提醒會恢復
    const q = tweak((x) => { x.timing.nonEntryAssessEveryMin = 60; });
    const again = buildAlerts(buildPeople(snap({ persons: [driver] }), at(300), q), [], at(300), q);
    expect(again.map((a) => [a.kind, a.personIds])).toEqual([['NON_ENTRY_OVERDUE', [driver.id]]]);
  });

  it('2 意識混亂、耳溫 37.2 → 紅色流程', () => {
    const v: Vitals = { mentalNormal: false, temp: 37.2, tempMethod: '耳溫', symptoms: [] };
    expect(screen(v, P).result).toBe('RED');
    const o = run('SCREEN', v, person({ status: 'ARRIVED' }), at(1));
    expect(o.toStatus).toBe('EMERGENCY');
    expect(o.patch.hadEmergency).toBe(true);
  });

  it('3 意識正常、38.4 → 橙色；不要求血壓', () => {
    const o = run('SCREEN', { mentalNormal: true, temp: 38.4, symptoms: [] }, person({ status: 'ARRIVED' }), at(1));
    expect(o.result).toBe('ORANGE');
    expect(o.toStatus).toBe('COOLING');
    expect(o.reasons.join()).not.toContain('血壓');
  });

  it('4 37.4 但殘壓警報早響 → 橙色', () => {
    expect(screen({ mentalNormal: true, temp: 37.4, symptoms: ['殘壓警報比同梯次早響'] }, P).result).toBe('ORANGE');
  });

  it('5（修改）任何一輪後都要休息滿 30 分鐘：25 分不可，30 分可', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    for (const rounds of [1, 2]) {
      const early = run('RELEASE', OK_VITALS, p, at(25), rounds);
      expect(early.toStatus).toBe('RESTING');
      expect(early.reasons.join()).toContain('休息時間');
      expect(run('RELEASE', OK_VITALS, p, at(30), rounds).toStatus).toBe('READY');
    }
  });

  it('6 漏填血壓 → 不通過，指出缺少血壓', () => {
    for (const missing of [{ sbp: undefined, dbp: undefined }, { dbp: undefined }]) {
      const r = evaluateRelease({ ...OK_VITALS, ...missing }, { rounds: 0, restMin: 0, locked: false }, P);
      expect(r.passed).toBe(false);
      expect(r.reasons).toEqual(['缺少血壓']);
    }
  });

  it('7（修改）熱急症未解除或已送醫者，全部數值正常 → 仍不可入室', () => {
    expect(evaluateRelease(OK_VITALS, { rounds: 1, restMin: 99, locked: true }, P).passed).toBe(false);
    for (const status of ['EMERGENCY', 'OUT', 'RESTING', 'UNASSESSED'] as const) {
      const p = person({ status, hadEmergency: true, restStartedAt: at(0) });
      expect(run('RELEASE', OK_VITALS, p, at(60), 1).toStatus).not.toBe('READY');
    }
    // 解除後可以重新評估，標示仍在
    const cleared = person({ status: 'RESTING', hadEmergency: true, emergencyClearedAt: at(0), restStartedAt: at(1) });
    const o = run('RELEASE', OK_VITALS, cleared, at(31), 1);
    expect(o.toStatus).toBe('READY');
    expect(o.patch.hadEmergency).toBeUndefined();
    // 即使資料被寫成 READY，可入室名單仍不列入
    const bad = person({ status: 'READY', readyAt: at(0), hadEmergency: true });
    expect(dispatchList(buildPeople(snap({ persons: [bad] }), at(1), P), at(1))).toEqual([]);
  });

  it('8 冰浴中只有耳溫 38.5 → 不顯示停止；肛溫 38.6 → 顯示停止', () => {
    const bath = [cooling('p', '冰浴', at(0))];
    const ear = stopAdvice([assessment('p', at(5), { temp: 38.5, tempMethod: '耳溫' })], bath, at(6), P);
    expect(ear.level).toBe('NOT_VALID');
    expect(ear.text).toBe('耳溫不可作為停止依據');
    const rectal = stopAdvice([assessment('p', at(5), { temp: 38.6, tempMethod: '肛溫' })], bath, at(6), P);
    expect(rectal.level).toBe('STOP');
    expect(rectal.text).toContain('停止冰浴、擦乾、送醫');
  });

  it('9 READY 滿 60 分鐘 → 退回未評估', () => {
    const p = person({ status: 'READY', readyAt: at(0) });
    const status = (m: number) => buildPeople(snap({ persons: [p] }), at(m), P)[0]!.status;
    expect(status(59.9)).toBe('READY');
    expect(status(60)).toBe('UNASSESSED');
  });

  it('10 水剩 1 箱、每 30 分鐘 1 箱、來回 40 分鐘 → 紅色', () => {
    const s = supplyStatus([{ at: at(0), remaining: 2 }, { at: at(30), remaining: 1 }], 40, P);
    expect(s).toEqual({ minutesLeft: 30, estimated: false, level: 'RED' });
  });

  it.each([
    [29, 70, 32.7, 38.3],
    [32, 70, 40.4, 46.0],
    [34, 65, 44.4, 50.0],
  ])('11 熱指數 %d°C／%d%% → %d，修正後 %d', (c, rh, hi, gear) => {
    const h = heatLoad(c, rh, P);
    expect(Math.abs(h.heatIndexC! - hi)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(h.withGearC! - gear)).toBeLessThanOrEqual(0.1);
  });

  it('11b 低於 27°C 不套用公式', () => {
    expect(heatLoad(26.9, 80, P)).toEqual({ applicable: false });
  });

  it('12 修改 protocol 後，規則與文字同步改變', () => {
    const q = tweak((x) => {
      x.screen.redTempC = 39.5;
      x.screen.orangeTempC = 37.5;
      x.release.tempBelowC = 37.5;
      x.release.hrMax = 90;
      x.release.sbpMin = 95;
      x.release.dbpMin = 55;
      x.release.restMinByRound = [15, 25];
      x.emergency.rectalStopC = 38.2;
    });
    expect(screen({ mentalNormal: true, temp: 39.5, symptoms: [] }, P).result).toBe('ORANGE');
    expect(screen({ mentalNormal: true, temp: 39.5, symptoms: [] }, q).result).toBe('RED');
    expect(screen({ mentalNormal: true, temp: 37.5, symptoms: [] }, q).reasons[0]).toContain('≥ 37.5');

    const ctx = { rounds: 1, restMin: 15, locked: false };
    const v = { ...OK_VITALS, hr: 95, sbp: 92 };
    const loose = tweak((x) => { x.release.sbpMin = null; x.release.restMinByRound = [20]; });
    const r = evaluateRelease(v, ctx, q);
    expect(r.failed.map((i) => i.key)).toEqual(['hr', 'bp']);
    expect(r.reasons.join()).toContain('≤ 90／分');
    expect(evaluateRelease(v, { ...ctx, restMin: 20 }, loose).passed).toBe(true);

    expect(releaseCriteria(q, 1).rest.criterion).toBe('≥ 15 分鐘');
    expect(releaseCriteria(q, 1).bp.criterion).toBe('收縮壓 95–160 且舒張壓 55–100');
    const table = JSON.stringify(protocolTable(q));
    for (const s of ['39.5', '37.5', '≤ 90', '第 1 輪 15 分鐘；第 2 輪起 25 分鐘', '38.2']) expect(table).toContain(s);

    const temps = [assessment('p', at(5), { temp: 38.6, tempMethod: '肛溫' })];
    expect(stopAdvice(temps, [], at(6), q).level).toBe('PREPARE');
  });

  it('5b 未進場過者免計休息時間', () => {
    expect(run('ENTRY', OK_VITALS, person(), at(1)).toStatus).toBe('READY');
  });

  it('輪次由紀錄推導', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(60) });
    const s = snap({ persons: [p], rounds: [round(p.id, 1, at(0), at(20)), round(p.id, 2, at(40), at(55))] });
    const i = buildPeople(s, at(61), P)[0]!;
    expect([i.completedRounds, i.workMs / 60000]).toEqual([2, 35]);
    expect(i.dueAt).toBe(at(90));
  });
});
