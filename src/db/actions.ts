/** 使用者操作。每個動作：讀目前資料 → 由規則引擎判斷 → commit。回傳事件 id，供 10 秒復原。 */
import { PROTOCOL as P } from '../config/protocol';
import { applyDecision, assess, enter, isLocked, priorOf, type AssessOutcome } from '../engine/assess';
import { effectiveAssessments, effectiveStatus, prevHrOf, readyExpiresAt } from '../engine/people';
import { STATUS_LABEL } from '../engine/text';
import { MIN } from '../engine/time';
import { LOW_AIR } from '../engine/triage';
import type {
  Assessment, AssessmentKind, CommanderDecision, Cooling, CoolingMethod, Emergency, EnvReading, Incident, LatLng, Station, StationMove, SupplyCount, SupplyOrder, Person, Vitals, WorkRound,
} from '../engine/types';
import { ActionError, changed, commit, committed, created, isReadOnly, tx, uid, type Change } from './commit';
import { db } from './db';

export const UNKNOWN_UNIT = '待確認';

async function getPerson(id: string): Promise<Person> {
  const p = await db.persons.get(id);
  if (!p) throw new ActionError('找不到此人員');
  return p;
}
async function getEmergency(id: string): Promise<Emergency> {
  const e = await db.emergencies.get(id);
  if (!e) throw new ActionError('找不到此熱急症紀錄');
  return e;
}
const roundsOf = (personId: string) => db.rounds.where('personId').equals(personId).sortBy('no');

/** 進入熱急症：鎖定身分、結束作業輪次、開始計時 */
async function emergencyChanges(person: Person, at: number, from: Person = person): Promise<Change[]> {
  const open = (await roundsOf(person.id)).filter((r) => r.outAt === undefined);
  const e: Emergency = {
    id: uid(), incidentId: person.incidentId, personId: person.id, startedAt: at, steps: {}, dangerSigns: [],
  };
  return [
    { table: 'persons', id: person.id, before: from, after: { ...person, ...enter('EMERGENCY', at) } },
    ...open.map((r) => changed('rounds', r, { outAt: Math.max(at, r.inAt) })),
    created('emergencies', e),
  ];
}

const endCoolings = async (personId: string, at: number) =>
  (await db.coolings.where('personId').equals(personId).toArray())
    .filter((c) => c.endAt === undefined)
    .map((c) => changed('coolings', c, { endAt: Math.max(at, c.startAt) }));

// ── 案件 ────────────────────────────────────────────────

export type IncidentInput = Pick<Incident, 'name' | 'location' | 'type' | 'commander' | 'drill' | 'date' | 'address'>;
/** 事發地點：座標同時作為火場中心 */
export interface PlaceInput extends LatLng { label: string; address?: string }

const resupplyFor = (type: Incident['type']) =>
  type.includes('山區') ? P.supply.resupplyMountainMin : P.supply.resupplyFlatMin;

export const createIncident = (input: IncidentInput, now = Date.now(), place?: PlaceInput) =>
  tx(async () => {
    const incident: Incident = {
      id: uid(), ...input, startedAt: now, resupplyMin: resupplyFor(input.type), protocolVersion: P.version,
    };
    if (place) Object.assign(incident, { location: place.label, address: place.address });
    await commit({ incidentId: incident.id, at: now, action: `開案：${incident.name}` }, [
      created('incidents', incident),
      ...(place ? [created('stations', { ...blankStation(incident.id), fire: { lat: place.lat, lng: place.lng } } as Station)] : []),
    ]);
    return incident.id;
  });

/** 改事發地點。火場中心一起移動，其他點位不動。 */
export const setPlace = (id: string, place: PlaceInput, now = Date.now()) =>
  tx(async () => {
    const i = await db.incidents.get(id);
    if (!i) throw new ActionError('找不到案件');
    const saved = await db.stations.get(id);
    const after: Station = { ...(saved ?? blankStation(id)), fire: { lat: place.lat, lng: place.lng } };
    return [
      await commit({ incidentId: id, at: now, action: `事發地點：${place.label}` }, [
        changed('incidents', i, { location: place.label, address: place.address }),
        { table: 'stations', id, before: saved, after },
      ]),
    ];
  });

export const updateIncident = (id: string, input: Partial<IncidentInput>, now = Date.now()) =>
  tx(async () => {
    const i = await db.incidents.get(id);
    if (!i) throw new ActionError('找不到案件');
    await commit({ incidentId: id, at: now, action: '修改案件資料' }, [
      changed('incidents', i, {
        ...input,
        // 類型沒變就保留手動調整過的補給時間
        ...(input.type && resupplyFor(input.type) !== resupplyFor(i.type) ? { resupplyMin: resupplyFor(input.type) } : {}),
      }),
    ]);
  });

export const closeIncident = (id: string, now = Date.now()) =>
  tx(async () => {
    const i = await db.incidents.get(id);
    if (!i) throw new ActionError('找不到案件');
    await commit({ incidentId: id, at: now, action: '結案' }, [changed('incidents', i, { closedAt: now })]);
  });

// ── 建檔、入室、到站 ─────────────────────────────────────

const codePrefix = (unit: string) => unit.replace(/（.*?）/g, '');

async function nextNumber(incidentId: string, prefix: string) {
  const all = await db.persons.where('incidentId').equals(incidentId).toArray();
  const nums = all.map((p) => p.code.match(/^(.*)-(\d+)$/)).filter((m) => m?.[1] === prefix).map((m) => Number(m![2]));
  return Math.max(0, ...nums) + 1;
}
const codeOf = (prefix: string, n: number) => `${prefix}-${String(n).padStart(2, '0')}`;

function newPerson(incidentId: string, unit: string, role: string, code: string, arrivedSceneAt: number, now: number): Person {
  return {
    id: uid(), incidentId, code, unit, role, status: 'UNASSESSED', statusSince: now, arrivedSceneAt,
    hadEmergency: false, coolingFails: 0,
  };
}

const backfill = (p: Person, inAt: number): WorkRound => ({
  id: `${p.id}-r1`, incidentId: p.incidentId, personId: p.id, no: 1, inAt, backfilled: true,
});

/** 補登：已建檔但未評估的人其實已在火場內。只記錄事實並標示，不是放行。 */
export const registerInside = (personId: string, inAt: number, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (p.status !== 'UNASSESSED' || (await roundsOf(personId)).length) throw new ActionError(`${p.code} 不能補登，請先完成評估`);
    const at = Math.min(inAt, now);
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 補登為已在火場內，未經進場前評估` }, [
        changed('persons', p, enter('WORKING', at)),
        created('rounds', backfill(p, at)),
      ]),
    ];
  });

/** 拍頭盔建檔：一張照片一個人。照片另外存，不寫進事件紀錄。 */
export const addByPhoto = (incidentId: string, input: { unit: string; role: string; team?: number }, data?: string, now = Date.now()) =>
  tx(async () => {
    const prefix = codePrefix(input.unit);
    const p: Person = {
      ...newPerson(incidentId, input.unit, input.role, codeOf(prefix, await nextNumber(incidentId, prefix)), now, now),
      ...(input.team ? { team: input.team } : {}),
    };
    const event = await commit({ incidentId, personId: p.id, at: now, action: `${data ? '拍頭盔' : '手動'}建檔：${p.code}（${p.role}）` }, [created('persons', p)]);
    if (data) await db.photos.put({ id: p.id, incidentId, at: now, data });
    return { code: p.code, id: p.id, events: [event] };
  });

/** 還沒量過、也沒進過場：可以安全地改代號或合併 */
const untouched = async (p: Person) =>
  p.status === 'UNASSESSED' && !p.hadEmergency && !(await roundsOf(p.id)).length &&
  !(await db.assessments.where('personId').equals(p.id).count());

/** 改分隊。還沒量過的人連代號一起換，否則代號不動，避免現場叫錯人。 */
export const setUnit = (personId: string, unit: string, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (p.unit === unit) return [];
    const prefix = codePrefix(unit);
    const code = (await untouched(p)) ? codeOf(prefix, await nextNumber(p.incidentId, prefix)) : p.code;
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 改為 ${unit}${code === p.code ? '' : ` ${code}`}` }, [
        changed('persons', p, { unit, code, team: undefined }),
      ]),
    ];
  });

/** 沒有指定分隊、由照片辨識 */
export const AUTO_UNIT = '未分隊';

/** 套用頭盔辨識結果。使用者已手動改過的不覆蓋；回傳同分隊同姓名的既有人員，供確認是否重複。 */
export const applyHelmet = (personId: string, h: { unit?: string; name?: string; unsure: boolean }, now = Date.now()) =>
  tx(async () => {
    const p = await db.persons.get(personId);
    if (!p || p.name) return { events: [] };
    const patch: Partial<Person> = { name: h.name, unsure: h.unsure || undefined };
    if (p.unit === AUTO_UNIT && h.unit && (await untouched(p))) {
      const prefix = codePrefix(h.unit);
      Object.assign(patch, { unit: h.unit, code: codeOf(prefix, await nextNumber(p.incidentId, prefix)) });
    }
    const next = { ...p, ...patch };
    const events = [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `頭盔辨識：${next.code}${h.unsure ? '（待確認）' : ''}` }, [changed('persons', p, patch)]),
    ];
    const twin = h.name
      ? (await db.persons.where('incidentId').equals(p.incidentId).toArray()).find((x) => x.id !== p.id && !x.mergedInto && x.name === h.name && x.unit === next.unit)
      : undefined;
    return { events, twin: twin?.id };
  });

export const confirmName = (personId: string, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    return [await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 姓名已確認` }, [changed('persons', p, { unsure: undefined })])];
  });

/** 重複拍到同一人：移除剛建立的這筆，保留原本的紀錄 */
export const dropDuplicate = (personId: string, keepId: string, now = Date.now()) =>
  tx(async () => {
    const [p, keep] = [await getPerson(personId), await getPerson(keepId)];
    if (!(await untouched(p))) throw new ActionError(`${p.code} 已有紀錄，不能合併`);
    await commit({ incidentId: p.incidentId, personId: keepId, at: now, action: `${p.code} 與 ${keep.code} 為同一人，移除重複建檔` }, [
      { table: 'persons', id: p.id, before: p },
    ]);
    await db.photos.delete(p.id);
  });

export const setPhoto = (personId: string, data: string, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 更新頭盔照片` }, []);
    await db.photos.put({ id: personId, incidentId: p.incidentId, at: now, data });
  });

export const setTeam = (personId: string, team: number, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} ${team ? `編入第 ${team} 組` : '不編組'}` }, [
        changed('persons', p, { team: team || undefined }),
      ]),
    ];
  });

/** 批次建檔（§8） */
export const addPersons = (
  incidentId: string,
  /** teamSize：每組人數；insideSince：開站前已在火場內者的進場時間 */
  input: { unit: string; role: string; count: number; arrivedSceneAt: number; teamSize?: number; insideSince?: number },
  now = Date.now(),
) =>
  tx(async () => {
    const prefix = codePrefix(input.unit);
    const first = await nextNumber(incidentId, prefix);
    const teams = (await db.persons.where('incidentId').equals(incidentId).toArray()).filter((p) => p.unit === input.unit).map((p) => p.team ?? 0);
    const lastTeam = Math.max(0, ...teams);
    const inside = input.insideSince === undefined ? undefined : Math.min(input.insideSince, now);
    const people = Array.from({ length: input.count }, (_, k): Person => ({
      ...newPerson(incidentId, input.unit, input.role, codeOf(prefix, first + k), Math.min(input.arrivedSceneAt, inside ?? now, now), now),
      ...(input.teamSize ? { team: lastTeam + 1 + Math.floor(k / input.teamSize) } : {}),
      ...(inside === undefined ? {} : enter('WORKING', inside)),
    }));
    const range = people.length > 1 ? `${people[0]!.code} 至 ${people.at(-1)!.code}` : people[0]!.code;
    return [
      await commit(
        { incidentId, at: now, action: `建檔 ${people.length} 人（${input.role}）：${range}${inside === undefined ? '' : '，補登為已在火場內，未經進場前評估'}` },
        [...people.map((p) => created('persons', p)), ...(inside === undefined ? [] : people.map((p) => created('rounds', backfill(p, inside))))],
      ),
    ];
  });

export const setName = (personId: string, name: string, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: '修改姓名' }, [
        changed('persons', p, { name: name.trim() || undefined, unsure: undefined }),
      ]),
    ];
  });

/** 入室。只接受目前仍為「可入室」的人，沒有強制選項。 */
export const dispatchPersons = (ids: string[], now = Date.now()) =>
  tx(async () => {
    const events: string[] = [];
    for (const id of ids) {
      const p = await getPerson(id);
      if (isLocked(p) || effectiveStatus(p, now, P) !== 'READY') throw new ActionError(`${p.code} 目前不可入室`);
      const no = (await roundsOf(id)).length + 1;
      // 固定的編號：兩台裝置同時入室同一人時，合併後仍是同一輪
      const round: WorkRound = { id: `${id}-r${no}`, incidentId: p.incidentId, personId: id, no, inAt: now };
      events.push(
        await commit({ incidentId: p.incidentId, personId: id, at: now, action: `${p.code} 進場，第 ${round.no} 輪` }, [
          changed('persons', p, enter('WORKING', now)),
          created('rounds', round),
        ]),
      );
    }
    return events;
  });

export const arrivePersons = (ids: string[], now = Date.now()) =>
  tx(async () => {
    const events: string[] = [];
    for (const id of ids) {
      const p = await getPerson(id);
      if (p.status !== 'WORKING') throw new ActionError(`${p.code} 不在作業中`);
      const open = (await roundsOf(id)).filter((r) => r.outAt === undefined);
      events.push(
        await commit({ incidentId: p.incidentId, personId: id, at: now, action: `${p.code} 出場到站，待篩檢` }, [
          changed('persons', p, enter('ARRIVED', now)),
          ...open.map((r) => changed('rounds', r, { outAt: now })),
        ]),
      );
    }
    return events;
  });

export const setLowAir = (personId: string, on: boolean, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    const last = (await roundsOf(personId)).at(-1);
    if (!last || !['WORKING', 'ARRIVED'].includes(p.status)) throw new ActionError('只有作業中或待篩檢者可以標記');
    return [
      await commit(
        { incidentId: p.incidentId, personId, at: now, action: `${p.code} ${on ? '殘壓警報早響' : '取消殘壓早響標記'}` },
        [changed('rounds', last, { earlyLowAirAlarm: on })],
      ),
    ];
  });

// ── 評估 ────────────────────────────────────────────────

export interface AssessedResult {
  outcome: AssessOutcome;
  events: string[];
  /** 更正未改變目前狀態時的說明 */
  note?: string;
}

const completedBefore = (rounds: WorkRound[], at: number) => rounds.filter((r) => r.outAt !== undefined && r.outAt <= at).length;

const RESULT_TEXT: Record<AssessOutcome['result'], string> = {
  RED: '紅：熱急症', MEDICAL: '醫療評估', ORANGE: '橙：主動降溫', GREEN: '綠：休息補水',
  PASS: '符合放行條件，指揮官確認可入室', FAIL: '不符合放行條件', INCOMPLETE: '未完成', RECORDED: '已記錄',
};
const KIND_TEXT: Record<AssessmentKind, string> = {
  ENTRY: '進場前評估', SCREEN: '出場快篩', RELEASE: '放行評估', RECHECK: '重測',
};

const cleanVitals = (v: Vitals): Vitals => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));

const ALLOWED: Record<AssessmentKind, Person['status'][]> = {
  SCREEN: ['ARRIVED'],
  ENTRY: ['UNASSESSED', 'READY'],
  RELEASE: ['RESTING', 'UNASSESSED', 'READY'],
  RECHECK: ['COOLING', 'EMERGENCY', 'MEDICAL'],
};

export const submitAssessment = (personId: string, kind: AssessmentKind, vitals: Vitals, now = Date.now(), decision?: CommanderDecision) =>
  tx(async (): Promise<AssessedResult> => {
    let p = await getPerson(personId);
    if (!ALLOWED[kind].includes(p.status)) throw new ActionError(`${p.code} 的狀態已改變，請重新開啟`);
    if (effectiveStatus(p, now, P) !== p.status) p = { ...p, ...enter('UNASSESSED', readyExpiresAt(p, P)) };
    const rounds = await roundsOf(personId);
    const prevHr = prevHrOf(await db.assessments.where('personId').equals(personId).toArray(), personId, now);
    const outcome = applyDecision(assess(
      { kind, vitals, prior: priorOf(p), locked: isLocked(p), rounds: completedBefore(rounds, now), prevHr, at: now }, P,
    ), decision, priorOf(p), now, P);
    if (outcome.result === 'INCOMPLETE') return { outcome, events: [] };
    const record: Assessment = {
      id: uid(), incidentId: p.incidentId, personId, at: now, kind, ...cleanVitals(vitals),
      result: outcome.result, reasons: outcome.reasons, prior: priorOf(p), toStatus: outcome.toStatus, ...(decision ? { decision } : {}),
    };
    const changes: Change[] = [created('assessments', record)];
    const last = rounds.at(-1);
    if (kind === 'SCREEN' && last && vitals.symptoms) {
      const lowAir = vitals.symptoms.includes(LOW_AIR);
      if (lowAir !== Boolean(last.earlyLowAirAlarm)) changes.push(changed('rounds', last, { earlyLowAirAlarm: lowAir }));
    }
    if (outcome.toStatus === 'EMERGENCY' && p.status !== 'EMERGENCY') changes.push(...(await emergencyChanges(p, now)));
    else {
      if (Object.keys(outcome.patch).length) changes.push(changed('persons', p, outcome.patch));
      if (p.status === 'COOLING' && outcome.toStatus !== 'COOLING') changes.push(...(await endCoolings(personId, now)));
    }
    const action = `${p.code} ${KIND_TEXT[kind]}：${RESULT_TEXT[outcome.result]}`;
    return { outcome, events: [await commit({ incidentId: p.incidentId, personId, at: now, action }, changes)] };
  });

/**
 * 更正輸入錯誤（§3.2）：新增一筆 correctedFrom 指向原紀錄，兩筆都保留。
 * 人員仍停在該次評估的結果時，依更正值重算狀態；已往下走則只更正紀錄。
 * 更正值符合紅色條件者一律啟動紅色流程；熱急症不會因更正而自動解除。
 */
export const correctAssessment = (assessmentId: string, vitals: Vitals, now = Date.now()) =>
  tx(async (): Promise<AssessedResult> => {
    const orig = await db.assessments.get(assessmentId);
    if (!orig) throw new ActionError('找不到此筆評估');
    const p = await getPerson(orig.personId);
    const every = await db.assessments.where('personId').equals(p.id).toArray();
    const all = effectiveAssessments(every);
    if (!all.some((a) => a.id === assessmentId)) throw new ActionError('此筆已更正過，請更正最新的一筆');

    const inEmergency = orig.prior.status === 'EMERGENCY';
    const rounds = await roundsOf(p.id);
    const outcome = applyDecision(assess(
      { kind: orig.kind, vitals, prior: orig.prior, locked: false, rounds: completedBefore(rounds, orig.at), prevHr: prevHrOf(every, p.id, orig.at, orig.id), at: orig.at }, P,
    ), orig.decision, orig.prior, orig.at, P);
    if (outcome.result === 'INCOMPLETE') return { outcome, events: [] };

    const since = orig.toStatus === orig.prior.status ? orig.prior.statusSince : orig.at;
    const newest = all.at(-1)!.id === assessmentId;
    // 兩台各量過一次時，可入室的起算時間可能來自另一筆；最新一筆更正為不合格，仍要撤回可入室
    const current = newest && ((p.status === orig.toStatus && p.statusSince === since) || (p.status === 'READY' && outcome.result !== 'PASS'));
    const reapply = current && !isLocked(p) && !inEmergency;
    const toRed = outcome.result === 'RED' && !isLocked(p) && p.status !== 'OUT';

    const record: Assessment = {
      id: uid(), incidentId: p.incidentId, personId: p.id, at: orig.at, kind: orig.kind, ...cleanVitals(vitals),
      result: outcome.result, reasons: outcome.reasons, prior: orig.prior,
      toStatus: reapply ? outcome.toStatus : orig.toStatus, correctedFrom: orig.id, ...(orig.decision ? { decision: orig.decision } : {}),
    };
    const changes: Change[] = [created('assessments', record)];
    let note: string | undefined;
    if (toRed) changes.push(...(await emergencyChanges(p, now)));
    else if (reapply) {
      const next: Person = { ...p, ...orig.prior, ...outcome.patch };
      changes.push({ table: 'persons', id: p.id, before: p, after: next });
      if (p.status === 'COOLING' && next.status !== 'COOLING') changes.push(...(await endCoolings(p.id, now)));
    } else if (!inEmergency) {
      note = p.status === 'EMERGENCY'
        ? '已更正紀錄。熱急症仍在進行，若為誤判請到紅色流程按「解除熱急症」'
        : p.status === 'WORKING' && outcome.result === 'FAIL'
          ? '已更正紀錄。此人作業中，更正後不符合放行條件，請通知現場指揮官'
          : `已更正紀錄，目前狀態仍為「${STATUS_LABEL[p.status]}」`;
    }
    const action = `${p.code} 更正${KIND_TEXT[orig.kind]}：${RESULT_TEXT[outcome.result]}`;
    return { outcome, note, events: [await commit({ incidentId: p.incidentId, personId: p.id, at: now, action }, changes)] };
  });

/** 進場前或放行評估時符合醫療／橙色條件，由指揮官轉送 */
export const refer = (personId: string, to: 'MEDICAL' | 'COOLING', now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (!['UNASSESSED', 'READY', 'RESTING'].includes(p.status)) throw new ActionError(`${p.code} 的狀態已改變`);
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 轉${STATUS_LABEL[to]}` }, [
        changed('persons', p, enter(to, now)),
      ]),
    ];
  });

/** 救護人員評估結果（§3.2） */
export const medicalDecision = (personId: string, to: 'RESTING' | 'OUT', now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (p.status !== 'MEDICAL') throw new ActionError(`${p.code} 不在醫療評估`);
    return [
      await commit(
        { incidentId: p.incidentId, personId, at: now, action: `${p.code} 救護人員評估後：${STATUS_LABEL[to]}` },
        [changed('persons', p, enter(to, now))],
      ),
    ];
  });

export const markOut = (personId: string, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (['WORKING', 'EMERGENCY', 'OUT'].includes(p.status)) throw new ActionError(`${p.code} 目前不可停止出勤`);
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 本案停止出勤` }, [
        changed('persons', p, enter('OUT', now)),
        ...(await endCoolings(personId, now)),
      ]),
    ];
  });

/** READY 逾時者寫回 UNASSESSED。規則本來就以時間推導，這裡只是把結果與事件落地。 */
export const expireReady = (incidentId: string, now = Date.now()) =>
  tx(async () => {
    for (const p of await db.persons.where('incidentId').equals(incidentId).toArray()) {
      if (p.status !== 'READY' || effectiveStatus(p, now, P) === 'READY') continue;
      // 固定的事件編號：多台裝置各自判定逾時，只留一筆
      const eventId = `expire-${p.id}-${p.readyAt ?? p.statusSince}`;
      if (await db.events.get(eventId)) continue;
      await commit({ id: eventId, incidentId, personId: p.id, at: now, action: `${p.code} 可入室逾時，退回未評估` }, [
        changed('persons', p, enter('UNASSESSED', readyExpiresAt(p, P))),
      ]);
    }
  });

// ── 熱急症 ───────────────────────────────────────────────

/** 「有人倒下」：先開始計時，之後再補是誰。at 為按下的瞬間。 */
export const collapse = (incidentId: string, at: number) =>
  tx(async () => {
    const p = newPerson(
      incidentId, UNKNOWN_UNIT, UNKNOWN_UNIT, codeOf(UNKNOWN_UNIT, await nextNumber(incidentId, UNKNOWN_UNIT)), at, at,
    );
    const [person, ...rest] = await emergencyChanges(p, at);
    await commit({ incidentId, personId: p.id, at, action: '有人倒下，開始計時' }, [
      { ...person!, before: undefined },
      ...rest,
    ]);
    return (rest.at(-1)!.after as Emergency).id;
  });

/** 任何狀態一鍵轉為熱急症 */
export const declareEmergency = (personId: string, at = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (p.status === 'EMERGENCY') throw new ActionError(`${p.code} 已在熱急症流程`);
    const changes = await emergencyChanges(p, at);
    await commit({ incidentId: p.incidentId, personId, at, action: `${p.code} 轉熱急症` }, changes);
    return (changes.at(-1)!.after as Emergency).id;
  });

async function getUnidentified(emergencyId: string) {
  const e = await getEmergency(emergencyId);
  const p = await getPerson(e.personId);
  if (p.unit !== UNKNOWN_UNIT) throw new ActionError('已確認身分');
  return { e, p };
}

/** 指認倒下者為已建檔的人：把暫代人員的紀錄併過去 */
export const identify = (emergencyId: string, targetId: string, now = Date.now()) =>
  tx(async () => {
    const { e, p } = await getUnidentified(emergencyId);
    const target = await getPerson(targetId);
    if (target.status === 'EMERGENCY') throw new ActionError(`${target.code} 已在熱急症流程`);
    const open = (await roundsOf(targetId)).filter((r) => r.outAt === undefined);
    const move = { personId: targetId };
    await commit({ incidentId: e.incidentId, personId: targetId, at: now, action: `倒下者確認為 ${target.code}` }, [
      changed('persons', target, enter('EMERGENCY', e.startedAt)),
      changed('persons', p, { mergedInto: targetId }),
      changed('emergencies', e, move),
      ...open.map((r) => changed('rounds', r, { outAt: Math.max(e.startedAt, r.inAt) })),
      ...(await db.assessments.where('personId').equals(p.id).toArray()).map((a) => changed('assessments', a, move)),
      ...(await db.coolings.where('personId').equals(p.id).toArray()).map((c) => changed('coolings', c, move)),
    ]);
  });

/** 倒下者尚未建檔：直接替暫代人員補上分隊與代號 */
export const identifyNew = (emergencyId: string, unit: string, role: string, now = Date.now()) =>
  tx(async () => {
    const { e, p } = await getUnidentified(emergencyId);
    const prefix = codePrefix(unit);
    const code = codeOf(prefix, await nextNumber(e.incidentId, prefix));
    await commit({ incidentId: e.incidentId, personId: p.id, at: now, action: `倒下者確認為 ${code}（新建檔）` }, [
      changed('persons', p, { unit, role, code }),
    ]);
  });

/** 誤觸：只限尚未指認身分的計時。已指認者不提供解除。 */
export const cancelMistap = (emergencyId: string, now = Date.now()) =>
  tx(async () => {
    const { e, p } = await getUnidentified(emergencyId);
    await commit({ incidentId: e.incidentId, personId: p.id, at: now, action: '「有人倒下」誤觸，結束計時' }, [
      changed('emergencies', e, { endedAt: now, outcome: '誤觸' }),
      changed('persons', p, { mergedInto: p.id }),
      ...(await endCoolings(p.id, now)),
    ]);
  });

export const shiftCollapseTime = (emergencyId: string, deltaMin: number, now = Date.now()) =>
  tx(async () => {
    const e = await getEmergency(emergencyId);
    const startedAt = Math.min(now, e.startedAt + deltaMin * MIN);
    await commit({ incidentId: e.incidentId, personId: e.personId, at: now, action: '更正倒下時間' }, [
      changed('emergencies', e, { startedAt }),
    ]);
  });

export const toggleStep = (emergencyId: string, step: string, now = Date.now()) =>
  tx(async () => {
    const e = await getEmergency(emergencyId);
    const { [step]: done, ...others } = e.steps;
    await commit(
      { incidentId: e.incidentId, personId: e.personId, at: now, action: `熱急症步驟 ${step} ${done ? '取消' : '完成'}` },
      [changed('emergencies', e, { steps: done ? others : { ...e.steps, [step]: now } })],
    );
  });

export const addDangerSign = (emergencyId: string, sign: string, now = Date.now()) =>
  tx(async () => {
    const e = await getEmergency(emergencyId);
    return [
      await commit({ incidentId: e.incidentId, personId: e.personId, at: now, action: `危急徵象：${sign}` }, [
        changed('emergencies', e, { dangerSigns: [...e.dangerSigns, { sign, at: now }] }),
      ]),
    ];
  });

/** 紅色流程結束：送醫，本案停止出勤 */
export const transport = (emergencyId: string, now = Date.now()) =>
  tx(async () => {
    const e = await getEmergency(emergencyId);
    const p = await getPerson(e.personId);
    if (p.unit === UNKNOWN_UNIT) throw new ActionError('請先確認倒下的人是誰');
    await commit({ incidentId: e.incidentId, personId: p.id, at: now, action: `${p.code} 送醫` }, [
      changed('emergencies', e, { endedAt: now, outcome: '送醫' }),
      changed('persons', p, enter('OUT', now)),
      ...(await endCoolings(p.id, now)),
    ]);
  });

/**
 * 解除熱急症（2026-12-26 指示，取代規格 §3.2「不提供解除」）。
 * hadEmergency 保留作為標示；先轉醫療評估，之後仍須休息滿並重新評估才可入室。
 */
export const clearEmergency = (emergencyId: string, now = Date.now()) =>
  tx(async () => {
    const e = await getEmergency(emergencyId);
    const p = await getPerson(e.personId);
    if (p.unit === UNKNOWN_UNIT) throw new ActionError('請先確認倒下的人是誰');
    if (e.endedAt !== undefined || p.status !== 'EMERGENCY') throw new ActionError('此熱急症已結束');
    return [
      await commit({ incidentId: e.incidentId, personId: p.id, at: now, action: `${p.code} 解除熱急症，轉醫療評估` }, [
        changed('emergencies', e, { endedAt: now, outcome: '解除' }),
        changed('persons', p, { ...enter('MEDICAL', now), emergencyClearedAt: now }),
        ...(await endCoolings(p.id, now)),
      ]),
    ];
  });

// ── 環境 ────────────────────────────────────────────────

export const addEnv = (incidentId: string, airC: number, rh: number, sun: boolean, now = Date.now()) =>
  tx(async () => {
    const env: EnvReading = { id: uid(), incidentId, at: now, airC, rh, sun };
    return [
      await commit({ incidentId, at: now, action: `環境：氣溫 ${airC.toFixed(1)}°C、濕度 ${rh}%${sun ? '、陽光直射' : ''}` }, [created('envs', env)]),
    ];
  });

// ── 降溫方式紀錄 ─────────────────────────────────────────

export const startCooling = (personId: string, method: CoolingMethod, now = Date.now()) =>
  tx(async () => {
    const p = await getPerson(personId);
    if (!['COOLING', 'EMERGENCY'].includes(p.status)) throw new ActionError(`${p.code} 不在降溫中`);
    const c: Cooling = { id: uid(), incidentId: p.incidentId, personId, method, startAt: now };
    return [
      await commit({ incidentId: p.incidentId, personId, at: now, action: `${p.code} 開始${method}` }, [created('coolings', c)]),
    ];
  });

export const stopCooling = (coolingId: string, now = Date.now()) =>
  tx(async () => {
    const c = await db.coolings.get(coolingId);
    if (!c || c.endAt !== undefined) throw new ActionError('此項降溫已結束');
    const p = await getPerson(c.personId);
    return [
      await commit({ incidentId: c.incidentId, personId: c.personId, at: now, action: `${p.code} 結束${c.method}` }, [
        changed('coolings', c, { endAt: now }),
      ]),
    ];
  });

// ── Rehab 站與火場設定 ────────────────────────────────────

const blankStation = (incidentId: string): Station => ({
  id: incidentId, incidentId, face1Deg: 180, widthM: 20, depthM: 20, marks: {}, staff: {}, checks: {}, gear: {},
});

/** 修改站點設定。進攻開口改變且已設 Rehab 站時，要求重新評估站點（§6.2）。 */
export const updateStation = (incidentId: string, action: string, edit: (s: Station) => Partial<Station>, now = Date.now()) =>
  tx(async () => {
    const saved = await db.stations.get(incidentId);
    const before = saved ?? blankStation(incidentId);
    const after: Station = { ...before, ...edit(before) };
    const opening = (s: Station) => JSON.stringify(s.marks.opening ?? s.openingFace ?? null);
    const hasRehab = Boolean(before.marks.rehab ?? before.rehabFace);
    if (hasRehab && opening(before) !== 'null' && opening(after) !== 'null' && opening(before) !== opening(after)) {
      after.openingChangedAt = now;
    }
    return [await commit({ incidentId, at: now, action }, [{ table: 'stations', id: incidentId, before: saved, after }])];
  });

export const decideStation = (
  incidentId: string,
  input: { opening: string; station: string; walkMin: number; decision: string; reason?: string },
  now = Date.now(),
) =>
  tx(async () => {
    const s = await db.stations.get(incidentId);
    if (!s) throw new ActionError('尚未設定站點');
    const { openingChangedAt: _, ...rest } = s;
    const record: StationMove = { id: uid(), incidentId, at: now, ...input };
    return [
      await commit({ incidentId, at: now, action: `開口變更評估：${input.decision}${input.reason ? `（${input.reason}）` : ''}` }, [
        { table: 'stations', id: incidentId, before: s, after: rest },
        created('moves', record),
      ]),
    ];
  });

// ── 物資 ────────────────────────────────────────────────

export const countSupply = (incidentId: string, item: string, unit: string, remaining: number, now = Date.now()) =>
  tx(async () => {
    const c: SupplyCount = { id: uid(), incidentId, item, at: now, remaining };
    return [await commit({ incidentId, at: now, action: `盤點：${item}剩 ${remaining} ${unit}` }, [created('counts', c)])];
  });

/** §7：負責人必填，且不可為 Rehab 指揮官 */
export function ownerError(owner: string, commander: string): string | undefined {
  if (!owner.trim()) return '請填補給負責人';
  if (commander.trim() && owner.trim() === commander.trim()) return 'Rehab 指揮官不可兼任補給負責人';
  return undefined;
}

export const orderSupplies = (
  incidentId: string,
  lines: { item: string; qty: number; unit: string }[],
  owner: string,
  etaAt: number,
  now = Date.now(),
) =>
  tx(async () => {
    const i = await db.incidents.get(incidentId);
    if (!i) throw new ActionError('找不到案件');
    const error = ownerError(owner, i.commander);
    if (error) throw new ActionError(error);
    if (!lines.length) throw new ActionError('請選擇品項');
    const orders: SupplyOrder[] = lines.map((l) => ({ id: uid(), incidentId, ...l, owner: owner.trim(), orderedAt: now, etaAt }));
    const text = lines.map((l) => `${l.item} ${l.qty} ${l.unit}`).join('、');
    return [await commit({ incidentId, at: now, action: `叫補：${text}` }, orders.map((o) => created('orders', o)))];
  });

export const receiveOrder = (orderId: string, now = Date.now()) =>
  tx(async () => {
    const o = await db.orders.get(orderId);
    if (!o || o.receivedAt !== undefined) throw new ActionError('此筆已點收');
    return [
      await commit({ incidentId: o.incidentId, at: now, action: `到達：${o.item} ${o.qty} ${o.unit}` }, [changed('orders', o, { receivedAt: now })]),
    ];
  });

export const setResupply = (incidentId: string, resupplyMin: number, now = Date.now()) =>
  tx(async () => {
    const i = await db.incidents.get(incidentId);
    if (!i) throw new ActionError('找不到案件');
    return [await commit({ incidentId, at: now, action: `補給來回時間改為 ${resupplyMin} 分` }, [changed('incidents', i, { resupplyMin })])];
  });

// ── 多人量測 ──────────────────────────────────────────────

/** 依代號順序，每 size 人編成一組；size 為 0 時清除編組 */
export const autoTeam = (incidentId: string, unit: string, size: number, now = Date.now()) =>
  tx(async () => {
    const list = (await db.persons.where('incidentId').equals(incidentId).toArray())
      .filter((p) => p.unit === unit && !p.mergedInto && p.status !== 'OUT')
      .sort((a, b) => a.code.localeCompare(b.code, 'zh-Hant', { numeric: true }));
    return [
      await commit({ incidentId, at: now, action: size ? `${unit} 每 ${size} 人編一組` : `${unit} 取消編組` },
        list.map((p, i) => changed('persons', p, { team: size ? Math.floor(i / size) + 1 : undefined }))),
    ];
  });

/** 告訴其他裝置這台正在量這位。不寫事件紀錄，也不影響復原 */
export async function claimPerson(incidentId: string, personId: string, dev: string, by: string, now = Date.now()) {
  if (isReadOnly()) return;
  const cur = await db.claims.get(personId);
  if (cur && cur.dev !== dev && now - cur.at < P.ui.claimMin * MIN) return;
  await db.claims.put({ id: personId, incidentId, dev, by, at: now });
  committed.dispatchEvent(new Event('commit'));
}
/** 沒有判定就離開：讓其他裝置可以接手 */
export async function releaseClaim(personId: string, dev: string) {
  const cur = await db.claims.get(personId);
  if (isReadOnly() || cur?.dev !== dev) return;
  await db.claims.delete(personId);
  committed.dispatchEvent(new Event('commit'));
}
