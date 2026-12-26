import { PROTOCOL, type Protocol } from '../src/config/protocol';
import { ENTRY_ROLE } from '../src/config/units';
import { MIN } from '../src/engine/time';
import type { Assessment, Cooling, Emergency, Person, Snapshot, Vitals, WorkRound } from '../src/engine/types';

export const P = PROTOCOL;
export const T0 = new Date('2026-09-10T10:00:00+08:00').getTime();
export const at = (min: number) => T0 + min * MIN;

export const OK_VITALS: Vitals = {
  mentalNormal: true, symptoms: [], temp: 36.8, tempMethod: '耳溫',
  hr: 88, sbp: 128, dbp: 78, rr: 16, spo2: 98, hydrated: true, medicOk: true,
};

let n = 0;
const id = (x: string) => `${x}${++n}`;

export const person = (o: Partial<Person> = {}): Person => ({
  id: id('p'), incidentId: 'i', code: `湖口-${String(n).padStart(2, '0')}`, unit: '湖口', role: ENTRY_ROLE,
  status: 'UNASSESSED', statusSince: T0, arrivedSceneAt: T0, hadEmergency: false, coolingFails: 0, ...o,
});

export const round = (personId: string, no: number, inAt: number, outAt?: number): WorkRound => ({
  id: id('r'), incidentId: 'i', personId, no, inAt, outAt,
});

export const assessment = (personId: string, when: number, v: Partial<Assessment>): Assessment => ({
  id: id('a'), incidentId: 'i', personId, at: when, kind: 'RECHECK', mentalNormal: false, symptoms: [],
  result: 'RECORDED', reasons: [], toStatus: 'EMERGENCY',
  prior: { status: 'EMERGENCY', statusSince: T0, coolingFails: 0 }, ...v,
});

export const cooling = (personId: string, method: Cooling['method'], startAt: number, endAt?: number): Cooling => ({
  id: id('c'), incidentId: 'i', personId, method, startAt, endAt,
});

export const emergency = (personId: string, startedAt: number, o: Partial<Emergency> = {}): Emergency => ({
  id: id('e'), incidentId: 'i', personId, startedAt, steps: {}, dangerSigns: [], ...o,
});

export const snap = (o: Partial<Snapshot>): Snapshot => ({
  incident: {
    id: 'i', name: '測試', location: '', type: [], startedAt: T0, resupplyMin: 40, commander: '', protocolVersion: P.version,
  },
  persons: [], rounds: [], assessments: [], coolings: [], emergencies: [], envs: [], moves: [], counts: [], orders: [], ...o,
});

/** 深拷貝 protocol 後改值 */
export function tweak(fn: (p: any) => void): Protocol {
  const p = structuredClone(PROTOCOL);
  fn(p);
  return p;
}
