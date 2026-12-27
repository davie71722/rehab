/** 50 人入室時才會遇到的問題 */
import { describe, expect, it } from 'vitest';
import { buildAlerts } from '../src/engine/alerts';
import { buildPeople } from '../src/engine/people';
import { claimedBy, codesText, gatherPace, insideTeams, nextFor, sameBpAs } from '../src/engine/scale';
import { apply, emptyShared, type Row } from '../src/sync/merge';
import { assessment, at, P, person, round, snap } from './helpers';

const crowd = (n: number, o: (i: number) => object = () => ({})) => Array.from({ length: n }, (_, i) => person({ id: `p${i}`, code: `湖口-${String(i + 1).padStart(2, '0')}`, ...o(i) }));

describe('量測速度', () => {
  it('50 人每人 90 秒：量不完最早的人就到期，要提醒', () => {
    const s = snap({
      persons: crowd(50, (i) => (i < 10 ? { status: 'READY', readyAt: at(i * 1.5), statusSince: at(i * 1.5) } : {})),
      assessments: Array.from({ length: 10 }, (_, i) => assessment(`p${i}`, at(i * 1.5), { id: `a${i}`, kind: 'ENTRY' })),
    });
    const now = at(14);
    const pace = gatherPace(s.assessments, buildPeople(s, now, P), now, P)!;
    expect(pace.waiting).toBe(40);
    expect(pace.each / 1000).toBeCloseTo(90);
    expect(pace.firstExpiry).toBe(at(P.timing.readyValidMin));
    expect(pace.tooSlow).toBe(true);
  });
  it('樣本太少不估', () => {
    const s = snap({ persons: crowd(5), assessments: [assessment('p0', at(0), { kind: 'ENTRY' })] });
    expect(gatherPace(s.assessments, buildPeople(s, at(1), P), at(1), P)).toBeUndefined();
  });
  it('可入室資格快到期時警示', () => {
    const people = (m: number) => buildPeople(snap({ persons: crowd(2, () => ({ status: 'READY', readyAt: at(0) })) }), at(m), P);
    const kinds = (m: number) => buildAlerts(people(m), [], at(m), P).map((a) => a.kind);
    expect(kinds(P.timing.readyValidMin - P.ui.expireSoonMin - 1)).toEqual([]);
    expect(kinds(P.timing.readyValidMin - P.ui.expireSoonMin)).toEqual(['READY_EXPIRING']);
    expect(kinds(P.timing.readyValidMin)).toEqual([]);
  });
});

describe('多台一起量', () => {
  const queue = crowd(6).map((x) => ({ person: x }));
  const claim = (id: string, dev: string, min: number) => ({ id, incidentId: 'i', dev, by: '乙', at: at(min) });
  it('跳過別台正在量的人；過期就不算', () => {
    const claims = [claim('p0', 'B', 0)];
    expect(nextFor(queue, claims, 'A', 0, at(1), P)?.person.id).toBe('p1');
    expect(nextFor(queue, claims, 'B', 0, at(1), P)?.person.id).toBe('p0');
    expect(nextFor(queue, claims, 'A', 0, at(P.ui.claimMin), P)?.person.id).toBe('p0');
    expect(claimedBy(claims, 'p0', 'A', at(1), P)?.by).toBe('乙');
  });
  it('同時開始時，各台從不同的人開始；剩一人仍找得到', () => {
    expect(nextFor(queue, [], 'A', 1, at(0), P)?.person.id).toBe('p1');
    expect(nextFor(queue.slice(0, 1), [], 'A', 3, at(0), P)?.person.id).toBe('p0');
    expect(nextFor([], [], 'A', 3, at(0), P)).toBeUndefined();
  });
  it('合併時先開始的算數', () => {
    const s = emptyShared();
    const row = (dev: string, min: number) => claim('p0', dev, min) as unknown as Row;
    const first = apply(s, [{ table: 'claims', id: 'p0', kind: 'add', row: row('A', 0) }]);
    expect(apply(first, [{ table: 'claims', id: 'p0', kind: 'add', row: row('B', 0.1) }]).claims.p0!.dev).toBe('A');
    expect(apply(first, [{ table: 'claims', id: 'p0', kind: 'add', row: row('B', P.ui.claimMin) }]).claims.p0!.dev).toBe('B');
  });
});

describe('整理', () => {
  it('代號縮寫', () => {
    expect(codesText(['湖口-01', '湖口-02', '湖口-03', '湖口-05', '新豐-02', '新豐-01'])).toBe('湖口-01～03、05；新豐-01、02');
    expect(codesText([])).toBe('');
  });
  it('火場內依小組，最早該出來的在前', () => {
    const persons = crowd(4, (i) => ({ status: 'WORKING', team: i < 2 ? 1 : 2 }));
    const s = snap({ persons, rounds: persons.map((x, i) => round(x.id, 1, at(i < 2 ? 10 : 0))) });
    const teams = insideTeams(buildPeople(s, at(32), P), at(32), P);
    expect(teams.map((t) => [t.no, t.members.length, t.overdue])).toEqual([[2, 2, true], [1, 2, false]]);
  });
  it('血壓與上一位完全相同', () => {
    const list = [assessment('p1', at(0), { sbp: 128, dbp: 78 })];
    expect(sameBpAs(list, 'p2', 128, 78, at(2), P)?.personId).toBe('p1');
    expect(sameBpAs(list, 'p1', 128, 78, at(2), P)).toBeUndefined();
    expect(sameBpAs(list, 'p2', 128, 80, at(2), P)).toBeUndefined();
    expect(sameBpAs(list, 'p2', 128, 78, at(P.ui.sameBpMin), P)).toBeUndefined();
  });
});
