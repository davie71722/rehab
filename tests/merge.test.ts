import { describe, expect, it } from 'vitest';
import { apply, clean, diff, emptyShared, normalize, same, type Row, type Shared } from '../src/sync/merge';
import { newSecret, open, seal } from '../src/sync/crypto';
import { enter } from '../src/engine/assess';
import type { Person } from '../src/engine/types';
import { at, emergency, person, round } from './helpers';

const put = (s: Shared, t: keyof Shared, ...rows: object[]): Shared => ({
  ...s, [t]: { ...s[t], ...Object.fromEntries(rows.map((r) => [(r as Row).id, clean(r)])) },
});
const P = (s: Shared, id: string) => s.persons[id] as unknown as Person;
/** 兩台都從 base 出發，a 先送達，b 後送達 */
const both = (base: Shared, a: Shared, b: Shared) => apply(apply(base, diff(base, a)), diff(base, b));

describe('兩台同時操作', () => {
  const x = person({ id: 'x', code: '湖口-01', status: 'RESTING', restStartedAt: at(0) });
  const base = put(emptyShared(), 'persons', x);
  const with_ = (o: Partial<Person>) => put(base, 'persons', { ...x, ...o });

  it('改不同欄位 → 都保留', () => {
    const s = both(base, with_({ name: '甲' }), with_({ recheckAt: at(20) }));
    expect(P(s, 'x')).toMatchObject({ name: '甲', recheckAt: at(20) });
  });
  it('熱急症不會被另一台的舊資料蓋掉，先後順序都一樣', () => {
    const em = with_(enter('EMERGENCY', at(5)));
    const ready = with_(enter('READY', at(6)));
    for (const s of [both(base, em, ready), both(base, ready, em)]) {
      expect(P(s, 'x')).toMatchObject({ status: 'EMERGENCY', statusSince: at(5), hadEmergency: true });
      expect(P(s, 'x').readyAt).toBeUndefined();
    }
  });
  it('離線那台晚點才改姓名，不影響熱急症', () => {
    const s = both(base, with_(enter('EMERGENCY', at(5))), with_({ name: '乙' }));
    expect(P(s, 'x')).toMatchObject({ status: 'EMERGENCY', name: '乙' });
  });
  it('解除後的標示保留', () => {
    const e0 = put(emptyShared(), 'persons', { ...x, ...enter('EMERGENCY', at(1)) });
    const cleared = put(e0, 'persons', { ...x, ...enter('EMERGENCY', at(1)), ...enter('MEDICAL', at(9)), emergencyClearedAt: at(9) });
    expect(P(apply(e0, diff(e0, cleared)), 'x')).toMatchObject({ status: 'MEDICAL', hadEmergency: true, emergencyClearedAt: at(9) });
  });
  it('可入室與醫療評估衝突 → 醫療評估', () => {
    const s = both(base, with_(enter('READY', at(5))), with_(enter('MEDICAL', at(4))));
    expect(P(s, 'x').status).toBe('MEDICAL');
  });
  it('兩台同時入室同一人 → 只算一輪', () => {
    const r = (t: number) => ({ ...round('x', 1, at(t)), id: 'x-r1' });
    const w = (t: number) => put(with_(enter('WORKING', at(t))), 'rounds', r(t));
    const s = both(base, w(5), w(6));
    expect(Object.keys(s.rounds)).toHaveLength(1);
    expect(s.rounds['x-r1']!.inAt).toBe(at(5));
  });
  it('兩台同時建檔 → 代號不重複，結果與先後無關', () => {
    const a = put(base, 'persons', person({ id: 'a', code: '湖口-02', arrivedSceneAt: at(1) }));
    const b = put(base, 'persons', person({ id: 'b', code: '湖口-02', arrivedSceneAt: at(2) }));
    for (const s of [both(base, a, b), both(base, b, a)]) expect([P(s, 'a').code, P(s, 'b').code]).toEqual(['湖口-02', '湖口-03']);
  });
  it('同一人兩筆熱急症 → 保留最早倒下時間，步驟合併', () => {
    const s = normalize(put(base, 'emergencies',
      emergency('x', at(3), { id: 'e1', steps: { 1: at(4) } }), emergency('x', at(2), { id: 'e2', steps: { 2: at(5) } })));
    expect(s.emergencies.e2).toMatchObject({ steps: { 1: at(4), 2: at(5) } });
    expect(s.emergencies.e1).toMatchObject({ outcome: '誤觸' });
  });
  it('站點：一台標地圖、一台填人員 → 都保留；刪除標示也同步', () => {
    const st = (o: object) => ({ id: 'i', incidentId: 'i', face1Deg: 180, marks: {}, staff: {}, ...o });
    const b0 = put(base, 'stations', st({ marks: { decon: { lat: 1, lng: 1 } } }));
    const s = both(b0, put(b0, 'stations', st({ marks: { rehab: { lat: 2, lng: 2 } } })), put(b0, 'stations', st({ marks: { decon: { lat: 1, lng: 1 } }, staff: { supply: '乙' } })));
    expect(s.stations.i).toMatchObject({ marks: { rehab: { lat: 2, lng: 2 } }, staff: { supply: '乙' } });
    expect((s.stations.i as unknown as { marks: object }).marks).not.toHaveProperty('decon');
  });
  it('復原（刪除）不會刪掉別台已改過的資料；沒改過的才刪', () => {
    const gone = emptyShared();
    expect(both(base, with_({ name: '甲' }), gone).persons.x).toBeDefined();
    expect(apply(base, diff(base, gone)).persons.x).toBeUndefined();
  });
  it('離開作業的人，未結束輪次自動結束', () => {
    const s = normalize(put(with_(enter('MEDICAL', at(9))), 'rounds', round('x', 1, at(0))));
    expect(Object.values(s.rounds)[0]!.outAt).toBe(at(9));
  });
  it('重複套用同一份修改結果不變', () => {
    const ops = diff(base, with_(enter('COOLING', at(3))));
    const once = apply(base, ops);
    expect(same(apply(once, ops), once)).toBe(true);
    expect(diff(once, once)).toEqual([]);
  });
});

describe('加密', () => {
  it('可還原；密文看不到內容；金鑰不對或被竄改就打不開', async () => {
    const [k, k2] = [newSecret(), newSecret()];
    const s = await seal({ name: '王小明', temp: 41.2 }, k);
    expect(JSON.stringify(s)).not.toContain('41.2');
    expect(await open(s, k)).toEqual({ name: '王小明', temp: 41.2 });
    await expect(open(s, k2)).rejects.toThrow();
    await expect(open({ ...s, c: `${s.c.slice(0, -4)}AAAA` }, k)).rejects.toThrow();
  });
});
