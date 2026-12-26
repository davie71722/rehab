import { describe, expect, it } from 'vitest';
import { buildAlerts } from '../src/engine/alerts';
import { assess, isLocked, priorOf, type AssessInput } from '../src/engine/assess';
import { emergencyRecords, handoverText, nextRecordAt, stopAdvice } from '../src/engine/emergency';
import { heatLoad } from '../src/engine/heat';
import { reportText } from '../src/engine/logistics';
import { isFull } from '../src/ui/form';
import { assessQueue, teamsOf, buildPeople, byUrgency, dispatchList, effectiveAssessments, workLimitMin } from '../src/engine/people';
import { evaluateRelease } from '../src/engine/release';
import { supplyLevel, supplyStatus, estimatedWaterPerMin } from '../src/engine/supply';
import { clock } from '../src/engine/time';
import { HEAT_SYMPTOMS, MEDICAL_SYMPTOMS, screen } from '../src/engine/triage';
import type { Person, Vitals } from '../src/engine/types';
import { assessment, at, cooling, emergency, OK_VITALS, P, person, round, snap, tweak } from './helpers';

const run = (kind: AssessInput['kind'], vitals: Vitals, p: Person, when: number, rounds = 0) =>
  assess({ kind, vitals, prior: priorOf(p), locked: isLocked(p), rounds, at: when }, P);
const base: Vitals = { mentalNormal: true, temp: 37, symptoms: [] };

describe('出場快篩', () => {
  it.each([[37.9, 'GREEN'], [38.0, 'ORANGE'], [39.9, 'ORANGE'], [40.0, 'RED']])('體溫 %d → %s', (temp, r) => {
    expect(screen({ ...base, temp: temp as number }, P).result).toBe(r);
  });
  it('順序：紅 > 醫療 > 橙', () => {
    expect(screen({ ...base, temp: 40, symptoms: ['胸悶、胸痛'] }, P).result).toBe('RED');
    expect(screen({ ...base, temp: 38.5, symptoms: ['胸悶、胸痛', '頭痛'] }, P).result).toBe('MEDICAL');
  });
  it.each([...MEDICAL_SYMPTOMS])('%s → 醫療評估', (s) => expect(screen({ ...base, symptoms: [s] }, P).result).toBe('MEDICAL'));
  it.each([...HEAT_SYMPTOMS, '被隊友帶出'])('%s → 橙', (s) => expect(screen({ ...base, symptoms: [s] }, P).result).toBe('ORANGE'));
  it('未填齊不會判為綠色；意識異常不必等體溫', () => {
    expect(screen({ mentalNormal: true, symptoms: [] }, P).result).toBe('INCOMPLETE');
    expect(screen({ mentalNormal: true, temp: 37 }, P).result).toBe('INCOMPLETE');
    expect(screen({ temp: 37, symptoms: [] }, P).result).toBe('INCOMPLETE');
    expect(screen({ mentalNormal: false }, P).result).toBe('RED');
  });
});

describe('放行評估', () => {
  const ctx = { rounds: 0, restMin: 0, locked: false };
  it.each<[Vitals, boolean]>([
    [{ temp: 37.9 }, true], [{ temp: 38.0 }, false],
    [{ hr: 110 }, true], [{ hr: 111 }, false],
    [{ sbp: 160 }, true], [{ sbp: 161 }, false], [{ sbp: 100 }, true], [{ sbp: 99 }, false], [{ dbp: 100 }, true], [{ dbp: 101 }, false],
    [{ spo2: 95 }, true], [{ spo2: 94 }, false],
    [{ rr: 12 }, true], [{ rr: 11 }, false], [{ rr: 20 }, true], [{ rr: 21 }, false],
    [{ symptoms: ['頭痛'] }, false], [{ hydrated: false }, false], [{ mentalNormal: false }, false],
  ])('%o → %s', (v, ok) => expect(evaluateRelease({ ...OK_VITALS, ...v }, ctx, P).passed).toBe(ok));

  it('心率：初次進場 ≤ 110，回場 ≤ 100', () => {
    const hr = (v: number, rounds: number) => evaluateRelease({ ...OK_VITALS, hr: v }, { rounds, restMin: 60, locked: false }, P).passed;
    expect([hr(110, 0), hr(111, 0), hr(100, 1), hr(101, 1)]).toEqual([true, false, true, false]);
  });
  it('任何一項未填都不通過', () => {
    for (const k of ['mentalNormal', 'symptoms', 'temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr', 'hydrated'] as const) {
      const r = evaluateRelease({ ...OK_VITALS, [k]: undefined }, ctx, P);
      expect(r.passed, k).toBe(false);
      expect(r.missing, k).toHaveLength(1);
    }
  });
  it('不符合 → 20 分鐘後重測；只差休息時間 → 休息滿再評', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    expect(run('RELEASE', { ...OK_VITALS, hr: 120 }, p, at(21), 1).patch.recheckAt).toBe(at(41));
    expect(run('RELEASE', OK_VITALS, p, at(5), 1).patch.recheckAt).toBe(at(30));
  });
  it('還沒量完、只有休息不足 → 未完成，不產生紀錄', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    expect(run('RELEASE', {}, p, at(5), 1).result).toBe('INCOMPLETE');
    expect(run('RELEASE', { hr: 130 }, p, at(5), 1).result).toBe('FAIL');
  });
  it('休息滿 30 分鐘第一次不符合 → 降溫後重測；重測仍不符合 → 醫療評估', () => {
    const bad = { ...OK_VITALS, hr: 104 };
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    // 休息未滿時的不符合不計
    const early = run('RELEASE', bad, p, at(15), 1);
    const first = run('RELEASE', bad, { ...p, ...early.patch }, at(35), 1);
    expect(first).toMatchObject({ toStatus: 'RESTING', patch: { recheckAt: at(55) } });
    expect(run('RELEASE', bad, { ...p, ...first.patch }, at(55), 1).toStatus).toBe('MEDICAL');
    expect(run('RELEASE', OK_VITALS, { ...p, ...first.patch }, at(55), 1).toStatus).toBe('READY');
    expect(run('RELEASE', { ...OK_VITALS, hr: undefined }, p, at(30), 1).result).toBe('INCOMPLETE');
  });
  it('評估中意識異常或 40°C → 紅', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    expect(run('RELEASE', { mentalNormal: false }, p, at(5), 1).toStatus).toBe('EMERGENCY');
    expect(run('ENTRY', { ...OK_VITALS, temp: 40 }, person(), at(5)).toStatus).toBe('EMERGENCY');
  });
  it('胸悶胸痛或 38.5°C → 強制轉送，不必填完，任何可評估狀態都適用', () => {
    for (const p of [person(), person({ status: 'READY', readyAt: at(0) }), person({ status: 'RESTING', restStartedAt: at(0) })]) {
      expect(run('RELEASE', { symptoms: ['胸悶、胸痛'] }, p, at(35), 1)).toMatchObject({ toStatus: 'MEDICAL', forced: true });
      expect(run('RELEASE', { temp: 38.5 }, p, at(35), 1)).toMatchObject({ toStatus: 'COOLING', forced: true });
      expect(run('RELEASE', { temp: 39, symptoms: ['胸悶、胸痛'] }, p, at(35), 1).toStatus).toBe('MEDICAL');
    }
  });
  it('38.0–38.4 或其他症狀 → 不可入室，只建議轉送', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    expect(run('RELEASE', { ...OK_VITALS, temp: 38.4 }, p, at(22), 1)).toMatchObject({ toStatus: 'RESTING', referral: 'COOLING' });
    expect(run('RELEASE', { ...OK_VITALS, symptoms: ['呼吸困難'] }, p, at(22), 1)).toMatchObject({ toStatus: 'RESTING', referral: 'MEDICAL' });
  });
  it('未進場就被轉進休息站的人，也要休息滿 30 分鐘', () => {
    const p = person({ status: 'RESTING', restStartedAt: at(0) });
    expect(run('RELEASE', OK_VITALS, p, at(29), 0).toStatus).toBe('RESTING');
    expect(run('RELEASE', OK_VITALS, p, at(30), 0).toStatus).toBe('READY');
  });
});

it('可入室者重新評估不符合 → 撤回可入室', () => {
  const p = person({ status: 'READY', readyAt: at(0), restStartedAt: at(-30) });
  expect(run('RELEASE', { ...OK_VITALS, hr: 120 }, p, at(10), 1)).toMatchObject({ toStatus: 'UNASSESSED', patch: { recheckAt: at(30) } });
});

describe('主動降溫重測', () => {
  const c = person({ status: 'COOLING', coolingRoundStartAt: at(0) });
  const hot = { ...base, temp: 38.6 };
  it('達標 → 休息，重新計休息時間', () => {
    expect(run('RECHECK', base, c, at(20))).toMatchObject({ toStatus: 'RESTING', patch: { restStartedAt: at(20), coolingFails: 0 } });
  });
  it('第一輪未達標 → 再一輪；第二輪 → 醫療評估', () => {
    const one = run('RECHECK', hot, c, at(20));
    expect(one).toMatchObject({ toStatus: 'COOLING', patch: { coolingFails: 1, coolingRoundStartAt: at(20) } });
    expect(run('RECHECK', hot, { ...c, ...one.patch }, at(40)).toStatus).toBe('MEDICAL');
  });
  it('未滿一輪就重測：未達標不計次、不重設計時', () => {
    expect(run('RECHECK', hot, c, at(8))).toMatchObject({ toStatus: 'COOLING', patch: {} });
  });
});

describe('紅色流程', () => {
  const rectal = (m: number, temp: number) => assessment('p', at(m), { temp, tempMethod: '肛溫' });
  it('肛溫 39.0 準備停止，39.1 不提示；看最近一次肛溫', () => {
    expect(stopAdvice([rectal(1, 39.1)], [], at(2), P).level).toBe('NONE');
    expect(stopAdvice([rectal(1, 39.0)], [], at(2), P).level).toBe('PREPARE');
    expect(stopAdvice([rectal(1, 38.5), rectal(6, 39.5)], [], at(7), P).level).toBe('NONE');
  });
  it('額溫也不可作為停止依據', () => {
    const a = assessment('p', at(1), { temp: 37, tempMethod: '額溫' });
    expect(stopAdvice([a], [], at(2), P)).toMatchObject({ level: 'NOT_VALID', text: '額溫不可作為停止依據' });
  });
  it('沒有肛溫、冰浴滿 10 分鐘 → 討論送醫；有肛溫則不出現', () => {
    const bath = [cooling('p', '冰浴', at(0))];
    expect(stopAdvice([], bath, at(9), P).discuss).toBeUndefined();
    expect(stopAdvice([], bath, at(10), P).discuss).toContain('醫療指導醫師');
    expect(stopAdvice([rectal(1, 40)], bath, at(12), P).discuss).toBeUndefined();
    expect(stopAdvice([], [cooling('p', '灑水吹風', at(0))], at(20), P).discuss).toBeUndefined();
  });
  it('更正過的肛溫不再作為依據', () => {
    const wrong = rectal(5, 38.6);
    const fixed = { ...rectal(5, 39.6), correctedFrom: wrong.id };
    expect(effectiveAssessments([wrong, fixed]).map((a) => a.temp)).toEqual([39.6]);
    expect(stopAdvice([wrong, fixed], [], at(6), P).level).toBe('NONE');
  });
  it('每 5 分鐘記錄', () => {
    const e = emergency('p', at(0));
    expect(nextRecordAt(e, [], P)).toBe(at(5));
    expect(nextRecordAt(e, [rectal(6, 40)], P)).toBe(at(11));
  });
  it('交班文字含必要項目，不含姓名', () => {
    const p = person({ name: '王小明', code: '湖口-03' });
    const text = handoverText(
      p, emergency(p.id, at(0)),
      [rectal(2, 41.2), assessment(p.id, at(7), { temp: 39.8, tempMethod: '肛溫', mentalNormal: true, hr: 120, sbp: 100, dbp: 60 })],
      [cooling(p.id, '冰浴', at(3))], at(10),
    );
    for (const s of ['湖口-03', '倒下時間：', '已 10 分鐘', '最高體溫：41.2°C（肛溫', '最近體溫：39.8', '冰浴', '進行中', '異常；', '正常', '心率 120、血壓 100/60']) {
      expect(text).toContain(s);
    }
    expect(text).not.toContain('王小明');
  });
});

describe('解除後再次熱急症', () => {
  it('不混入前一次的體溫與降溫', () => {
    const first = emergency('p', at(0), { endedAt: at(20), outcome: '解除' });
    const second = emergency('p', at(60));
    const s = {
      emergencies: [first, second],
      assessments: [assessment('p', at(10), { temp: 38.5, tempMethod: '肛溫' }), assessment('p', at(61), { temp: 40.5, tempMethod: '肛溫' })],
      coolings: [cooling('p', '冰浴', at(1), at(20)), cooling('p', '冰浴', at(62))],
    };
    const now = emergencyRecords(second, s);
    expect(now.assessments.map((a) => a.temp)).toEqual([40.5]);
    expect(now.coolings).toHaveLength(1);
    expect(emergencyRecords(first, { ...s, emergencies: [first] }).assessments[0]!.temp).toBe(38.5);
  });
});

describe('名單、排序、警示', () => {
  it('可入室排序：輪次少 → 作業短 → 休息長', () => {
    const mk = (code: string, restStartedAt?: number) => person({ code, status: 'READY', readyAt: at(100), restStartedAt });
    const [a, b, c, d] = [mk('A', at(60)), mk('B', at(60)), mk('C', at(70)), mk('D')];
    const rounds = [round(a!.id, 1, at(0), at(30)), round(b!.id, 1, at(0), at(20)), round(c!.id, 1, at(0), at(20))];
    const list = dispatchList(buildPeople(snap({ persons: [a!, c!, b!, d!], rounds }), at(101), P), at(101));
    expect(list.map((i) => i.person.code)).toEqual(['D', 'B', 'C', 'A']);
  });
  it('作業時限依輪次縮短', () => expect([1, 2, 3, 7].map((n) => workLimitMin(n, P))).toEqual([30, 20, 15, 15]));
  it('警示依順位、同類合併；第 1、2 項有聲', () => {
    const w = [1, 2].map(() => person({ status: 'WORKING' }));
    const ar = [1, 2, 3].map(() => person({ status: 'ARRIVED', statusSince: at(30) }));
    const co = person({ status: 'COOLING', coolingRoundStartAt: at(16) });
    const em = person({ status: 'EMERGENCY', hadEmergency: true });
    const s = snap({
      persons: [co, ...ar, ...w, em], rounds: w.map((p) => round(p.id, 1, at(0))), emergencies: [emergency(em.id, at(0))],
    });
    const alerts = buildAlerts(buildPeople(s, at(36), P), s.emergencies, at(36), P);
    expect(alerts.map((a) => [a.level, a.loud, a.personIds.length])).toEqual([[1, true, 1], [2, true, 2], [3, false, 3], [4, false, 1]]);
    expect(alerts[0]!.text).toContain('超過 30 分鐘目標');
  });
  it('卡片急迫度：逾時的排前面，殘壓早響優先', () => {
    const late = person({ code: '1', status: 'ARRIVED', statusSince: at(0) });
    const low = person({ code: '2', status: 'ARRIVED', statusSince: at(9) });
    const rest = person({ code: '3', status: 'RESTING', restStartedAt: at(9) });
    const s = snap({ persons: [rest, late, low], rounds: [{ ...round(low.id, 1, at(0), at(9)), earlyLowAirAlarm: true }] });
    expect(buildPeople(s, at(10), P).sort(byUrgency).map((i) => i.person.code)).toEqual(['2', '1', '3']);
  });
  it('（可設定）非入室人員每 60 分鐘提醒；入室人員不套用', () => {
    const q = tweak((x) => { x.timing.nonEntryAssessEveryMin = 60; });
    const d = person({ role: '幕僚與指揮官', status: 'UNASSESSED' });
    const f = person();
    const s = snap({ persons: [d, f], assessments: [assessment(d.id, at(50), { kind: 'ENTRY', toStatus: 'UNASSESSED' })] });
    const kinds = (m: number) => buildAlerts(buildPeople(s, at(m), q), [], at(m), q).map((a) => a.personIds);
    expect(kinds(109)).toEqual([]);
    expect(kinds(110)).toEqual([[d.id]]);
  });
});

it.each([[26.9, 70, undefined], [27, 40, '第二級'], [29, 70, '第二級'], [32, 70, '第三級（危險）'], [36, 75, '第四級']])(
  '環境 %d°C／%d%% → %s', (c, rh, level) => expect(heatLoad(c as number, rh as number, P).level).toBe(level),
);

it('熱指數與消防署指引表一相符（表為整數 °F 換算，容許 0.6）；日照再加 5.6', () => {
  for (const [c, rh, table] of [[26.7, 40, 26.7], [28.9, 70, 32.2], [31.1, 80, 41.1], [32.2, 70, 40.6], [33.3, 60, 40.6], [36.7, 65, 53.3], [41.1, 45, 54.4]]) {
    const f = heatLoad(c!, rh!, tweak((x) => { x.heat.minAirTempC = 26; })).heatIndexC!;
    expect(Math.abs(f - table!), `${c}/${rh}`).toBeLessThanOrEqual(0.6);
  }
  const shade = heatLoad(29, 70, P);
  const sun = heatLoad(29, 70, P, true);
  expect(sun.withGearC! - shade.withGearC!).toBeCloseTo(5.6);
  expect([shade.action, sun.action]).toEqual(['應實施危害預防措施', '應啟動後勤照護作業']);
});

describe('消防署指引', () => {
  const p = person({ status: 'RESTING', restStartedAt: at(0) });
  const rel = (v: Vitals, prevHr?: number) =>
    assess({ kind: 'RELEASE', vitals: { ...OK_VITALS, ...v }, prior: priorOf(p), locked: false, rounds: 1, prevHr, at: at(20) }, P);
  it.each<[Vitals, string]>([
    [{ sbp: 99 }, 'MEDICAL'], [{ sbp: 100 }, 'RESTING'], [{ sbp: 161 }, 'MEDICAL'], [{ sbp: 160 }, 'RESTING'],
    [{ spco: 6 }, 'RESTING'], [{ spco: 15 }, 'RESTING'], [{ spco: 16 }, 'MEDICAL'],
  ])('%o → %s', (v, to) => expect(rel(v).toStatus).toBe(to));
  it('收縮壓 < 80 標示需緊急救護', () => expect(rel({ sbp: 79 }).reasons[0]).toContain('需緊急救護'));
  it('心率 > 110 要連續兩次才轉', () => {
    expect(rel({ hr: 111 }).toStatus).toBe('RESTING');
    expect(rel({ hr: 111 }, 110).toStatus).toBe('RESTING');
    expect(rel({ hr: 111 }, 115).toStatus).toBe('MEDICAL');
  });
  it('SpCO 未量不擋，> 5% 不可入室；回場須救護人員確認，初次進場不需要', () => {
    const ctx = { rounds: 1, restMin: 30, locked: false };
    expect(evaluateRelease(OK_VITALS, ctx, P).passed).toBe(true);
    expect(evaluateRelease({ ...OK_VITALS, spco: 5 }, ctx, P).passed).toBe(true);
    expect(evaluateRelease({ ...OK_VITALS, spco: 6 }, ctx, P).passed).toBe(false);
    expect(evaluateRelease({ ...OK_VITALS, medicOk: undefined }, ctx, P).reasons).toEqual(['缺少救護人員評估']);
    expect(evaluateRelease({ ...OK_VITALS, medicOk: false }, ctx, P).passed).toBe(false);
    expect(evaluateRelease({ ...OK_VITALS, medicOk: undefined }, { ...ctx, rounds: 0 }, P).passed).toBe(true);
  });
  it('抽筋 → 醫療評估', () => expect(screen({ ...base, symptoms: ['抽筋'] }, P).result).toBe('MEDICAL'));
  it('醫療評估中 20 分鐘未監測 → 提醒；記錄後重新起算，且不改變狀態', () => {
    const m = person({ status: 'MEDICAL', statusSince: at(0) });
    const kinds = (list: ReturnType<typeof assessment>[], t: number) =>
      buildAlerts(buildPeople(snap({ persons: [m], assessments: list }), at(t), P), [], at(t), P).map((a) => a.kind);
    expect([kinds([], 19), kinds([], 20)]).toEqual([[], ['MEDICAL_OVERDUE']]);
    expect(kinds([assessment(m.id, at(15), { toStatus: 'MEDICAL' })], 29)).toEqual([]);
    expect(run('RECHECK', { mentalNormal: true, hr: 90 }, m, at(15))).toMatchObject({ result: 'RECORDED', toStatus: 'MEDICAL', patch: {} });
    expect(run('RECHECK', { mentalNormal: false }, m, at(15)).toStatus).toBe('EMERGENCY');
  });
});

describe('連續評估、小組、回報', () => {
  const rest = person({ code: '湖口-01', status: 'RESTING', restStartedAt: at(0), team: 1 });
  const fresh = person({ code: '湖口-02', team: 1 });
  const driver = person({ code: '湖口-03', role: '司機／幫浦操作' });
  const s = snap({ persons: [driver, fresh, rest], rounds: [round(rest.id, 1, at(-30), at(-5))] });
  it('休息滿就警示；連續評估先排時間到的人，不含司機', () => {
    const p30 = buildPeople(s, at(30), P);
    expect(buildAlerts(p30, [], at(30), P).map((a) => [a.kind, a.personIds])).toEqual([['ASSESS_DUE', [rest.id]]]);
    expect(assessQueue(p30).map((i) => i.person.code)).toEqual(['湖口-01', '湖口-02']);
    const p29 = buildPeople(s, at(29), P);
    expect(buildAlerts(p29, [], at(29), P)).toEqual([]);
    expect(assessQueue(p29).map((i) => i.person.code)).toEqual(['湖口-02']);
  });
  it('重測時間未到的人不重複出現', () => {
    const wait = snap({ persons: [{ ...fresh, recheckAt: at(20) }] });
    expect(assessQueue(buildPeople(wait, at(19), P))).toHaveLength(0);
    expect(assessQueue(buildPeople(wait, at(20), P))).toHaveLength(1);
  });
  it('全員可入室才算整組可入室；停止出勤者不計', () => {
    const mk = (status: Person['status']) => person({ status, readyAt: at(0), team: 2 });
    const ready = (...st: Person['status'][]) => teamsOf(buildPeople(snap({ persons: st.map(mk) }), at(1), P))[0]!.ready;
    expect([ready('READY', 'READY'), ready('READY', 'RESTING'), ready('READY', 'OUT')]).toEqual([true, false, true]);
  });
  it('回報文字：人數、逾時、物資；不含姓名與數值', () => {
    const named = snap({ ...s, persons: [{ ...rest, name: '王小明' }, fresh, driver], counts: [{ id: 'c', incidentId: 'i', item: '飲用水', at: at(30), remaining: 2 }] });
    const t = reportText(named, buildPeople(named, at(31), P), at(31), P);
    for (const x of ['可入室 0 人', '休息 1', '逾時未測 1：湖口-01', '飲用水約可撐']) expect(t).toContain(x);
    expect(t).not.toContain('王小明');
  });
  it('數字鍵自動跳格的位數', () => {
    expect([isFull('temp', '37'), isFull('temp', '374'), isFull('hr', '88'), isFull('hr', '11'), isFull('hr', '112'), isFull('dbp', '78'), isFull('spo2', '98'), isFull('spo2', '10'), isFull('rr', '16')])
      .toEqual([false, true, true, false, true, true, true, false, true]);
  });
});

describe('物資與計時', () => {
  it('橙紅邊界', () => expect([40, 41, 70, 71].map((m) => supplyLevel(m, 40, P))).toEqual(['RED', 'ORANGE', 'ORANGE', 'OK']));
  it('只有一次盤點 → 估算並標示', () => {
    expect(supplyStatus([{ at: at(0), remaining: 2 }], 40, P, estimatedWaterPerMin(12, P))).toMatchObject({ minutesLeft: 60, estimated: true });
    expect(supplyStatus([{ at: at(0), remaining: 2 }], 40, P).level).toBeUndefined();
  });
  it('計時格式', () => expect([clock(3000), clock(65_000), clock(3_903_000), clock(-5)]).toEqual(['00:03', '01:05', '1:05:03', '00:00']));
});
