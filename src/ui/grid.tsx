/** 生命徵象表格：一人一列，點格子輸入，數字打完自動跳下一格 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { FRONTLINE_ROLES } from '../config/units';
import { submitAssessment } from '../db/actions';
import { assess, isLocked, priorOf, type AssessOutcome } from '../engine/assess';
import { assessQueue, effectiveAssessments, prevHrOf, type PersonInfo } from '../engine/people';
import { restRounds } from '../engine/release';
import { STATUS_LABEL } from '../engine/text';
import { hhmm } from '../engine/time';
import type { TempMethod, Vitals } from '../engine/types';
import { SYMPTOM_GROUPS } from './assess';
import { useApp } from './context';
import { dropDraft, getDraft, setDraft, type Draft } from '../db/drafts';
import { display, FIELD_LABEL, isFull, lastMethod, parse, rememberMethod, type VitalField } from './form';
import { Face, Keypad, MethodPicker, SymptomPicker, Title } from './parts';

const COLS: VitalField[] = ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr'];
type Cell = { id: string; col: VitalField | 'symptoms' };

/** 是 → 否 → 清空 */
const cycle = (v?: boolean) => (v === undefined ? true : v ? false : undefined);

export function VitalsGrid() {
  const { people, snap, now, back, run, notify, openEmergency } = useApp();
  const [all, setAll] = useState(false);
  const [method, setMethod] = useState<TempMethod>(lastMethod);
  const [cell, setCell] = useState<Cell>();
  const [, redraw] = useState(0);
  const [results, setResults] = useState<Record<string, string>>({});
  const fresh = useRef(false);

  const due = useMemo(() => {
    const queue = assessQueue(people);
    if (!all) return queue;
    const rest = people.filter((i) => ['UNASSESSED', 'RESTING'].includes(i.status) && !queue.includes(i));
    return [...queue, ...rest];
  }, [people, all]);
  // 列的順序固定，不因計時更新而跳動；新到時間的人接在後面
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const more = due.map((i) => i.person.id).filter((id) => !ids.includes(id));
    if (more.length) setIds([...ids, ...more]);
  }, [due, ids]);
  const rows = ids.map((id) => people.find((i) => i.person.id === id)).filter((i): i is PersonInfo => Boolean(i))
    .filter((i) => results[i.person.id] || ['UNASSESSED', 'RESTING'].includes(i.status));

  const draft = (id: string): Draft => getDraft(id) ?? { digits: {}, at: Date.now() };
  const edit = (id: string, patch: Partial<Draft>) => { setDraft(id, { ...draft(id), ...patch }); redraw((n) => n + 1); };
  const open = (c?: Cell) => {
    setCell(c);
    fresh.current = true;
    const left = c && draft(c.id).unseen;
    if (c && left?.length) edit(c.id, { unseen: left.filter((x) => x !== c.col) });
  };

  const vitalsOf = (id: string): Vitals => {
    const d = draft(id);
    const v: Vitals = { mentalNormal: d.mental, symptoms: d.symptoms, hydrated: d.hydrated, medicOk: d.medicOk };
    for (const c of COLS) v[c] = parse(c, d.digits[c], P);
    if (v.temp !== undefined) v.tempMethod = method;
    return v;
  };
  const kindOf = (i: PersonInfo) => (restRounds(i.completedRounds, i.person.restStartedAt) > 0 ? 'RELEASE' : 'ENTRY');
  const outcomeOf = (i: PersonInfo): AssessOutcome =>
    assess({
      kind: kindOf(i), vitals: vitalsOf(i.person.id), prior: priorOf({ ...i.person, status: i.status }), locked: isLocked(i.person),
      rounds: i.completedRounds, prevHr: prevHrOf(snap.assessments, i.person.id, now), at: now,
    }, P);

  const submit = async (i: PersonInfo) => {
    const { id, code } = i.person;
    rememberMethod(method);
    const r = await run(() => submitAssessment(id, kindOf(i), vitalsOf(id)));
    if (!r || r.outcome.result === 'INCOMPLETE') return false;
    dropDraft(id);
    const text = r.outcome.result === 'PASS' ? '✓ 可入室' : r.outcome.toStatus === i.status ? `✕ ${hhmm(r.outcome.patch.recheckAt ?? now)} 重測` : `→ ${STATUS_LABEL[r.outcome.toStatus]}`;
    setResults((x) => ({ ...x, [id]: text }));
    if (r.outcome.result === 'RED') openEmergency(id);
    else notify(`${code} ${text}`, r.events);
    return true;
  };

  const pending = rows.filter((i) => !results[i.person.id]);
  const passing = pending.filter((i) => outcomeOf(i).result === 'PASS' && !draft(i.person.id).unseen?.length);
  const type = (value: string) => {
    const { id, col } = cell as { id: string; col: VitalField };
    const old = draft(id).digits[col] ?? '';
    const typed = fresh.current || value.length > old.length;
    fresh.current = false;
    edit(id, { digits: { ...draft(id).digits, [col]: value } });
    if (typed && isFull(col, value)) step(1);
  };
  const step = (dir: 1 | -1) => {
    const { id, col } = cell as { id: string; col: VitalField };
    const c = COLS.indexOf(col) + dir;
    if (COLS[c]) return open({ id, col: COLS[c] });
    const n = pending.findIndex((i) => i.person.id === id) + dir;
    const row = pending[n];
    open(row ? { id: row.person.id, col: dir > 0 ? COLS[0]! : COLS.at(-1)! } : undefined);
  };
  // 目前的格子捲進畫面
  useEffect(() => {
    if (cell) document.querySelector(`[data-cell="${cell.id}:${cell.col}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [cell]);
  const active = people.find((i) => i.person.id === cell?.id);

  return (
    <div className="page gridpage">
      <Title onBack={back}>生命徵象表</Title>
      <div className="row">
        <div className="grow"><MethodPicker value={method} onChange={setMethod} /></div>
        <button type="button" className="btn quiet" aria-pressed={all} onClick={() => { setAll(!all); if (all) setIds([]); }}>含未到時間</button>
      </div>
      {rows.length === 0 ? <p>目前沒有需要評估的人。</p> : (
        <div className="sheet" role="table" aria-label="生命徵象表">
          <div className="tr head" role="row">
            <span role="columnheader">人員</span><span role="columnheader">意識步態</span>
            {COLS.map((c) => <span key={c} role="columnheader">{FIELD_LABEL[c]}</span>)}
            <span role="columnheader">症狀</span><span role="columnheader">補水</span><span role="columnheader">救護確認</span><span role="columnheader">結果</span>
          </div>
          {rows.map((i) => {
            const { id, code, name } = i.person;
            const done = results[id];
            const d = draft(id);
            const o = outcomeOf(i);
            const bad = new Set(o.release?.failed.map((f) => f.key));
            const v = vitalsOf(id);
            const last = effectiveAssessments(snap.assessments.filter((a) => a.personId === id)).reverse();
            const before = (c: VitalField) => last.find((a) => a[c] !== undefined)?.[c];
            const isBad = (c: VitalField) =>
              c === 'sbp' ? bad.has('bp') && v.sbp !== undefined && (v.sbp > P.release.sbpMax || (P.release.sbpMin !== null && v.sbp < P.release.sbpMin))
                : c === 'dbp' ? bad.has('bp') && v.dbp !== undefined && (v.dbp > P.release.dbpMax || (P.release.dbpMin !== null && v.dbp < P.release.dbpMin))
                  : bad.has(c);
            const forcedTemp = o.forced && v.temp !== undefined && v.temp >= P.release.forceCoolingTempC;
            const tri = (label: string, value: boolean | undefined, yes: string, no: string, set: (b?: boolean) => void) => (
              <button type="button" className={`cell ${value === false ? 'bad' : ''}`} aria-label={`${code} ${label}`} disabled={Boolean(done)} onClick={() => { open(); set(cycle(value)); }}>
                <b>{value === undefined ? '—' : value ? yes : no}</b>
              </button>
            );
            const label = o.result === 'RED' ? '紅色流程' : o.result === 'PASS' ? '確認可入室' : o.forced ? `轉${STATUS_LABEL[o.toStatus]}`
              : o.result === 'INCOMPLETE' ? (o.release?.failed.length ? `休息未滿` : `缺 ${o.release?.missing.length} 項`) : o.toStatus === 'MEDICAL' ? '轉醫療評估' : '記錄不符合';
            return (
              <div className={`tr ${done ? 'done' : ''}`} role="row" key={id} data-row={code}>
                <span className="who"><Face id={id} code={code} /><small>{code}{name && ` ${name}`}</small></span>
                {tri('意識', d.mental, '正常', '異常', (b) => edit(id, { mental: b }))}
                {COLS.map((c) => (
                  <button
                    key={c} type="button" data-cell={`${id}:${c}`} aria-label={`${code} ${FIELD_LABEL[c]}`} disabled={Boolean(done)}
                    aria-pressed={cell?.id === id && cell.col === c}
                    className={`cell ${isBad(c) || (c === 'temp' && forcedTemp) || (d.digits[c] && v[c] === undefined && cell?.col !== c) || d.unseen?.includes(c) ? 'bad' : ''}`}
                    onClick={() => open({ id, col: c })}
                  >
                    <b>{display(c, d.digits[c])}</b>
                    <small>{before(c) !== undefined ? `前 ${c === 'temp' ? before(c)!.toFixed(1) : before(c)}` : ' '}</small>
                  </button>
                ))}
                <button type="button" data-cell={`${id}:symptoms`} aria-label={`${code} 症狀`} className={`cell ${d.symptoms?.length ? 'bad' : ''}`} disabled={Boolean(done)} aria-pressed={cell?.id === id && cell.col === 'symptoms'} onClick={() => open({ id, col: 'symptoms' })}>
                  <b>{d.symptoms === undefined ? '—' : d.symptoms.length ? `${d.symptoms.length} 項` : '無'}</b>
                </button>
                {tri('補水', d.hydrated, '已補', '未補', (b) => edit(id, { hydrated: b }))}
                {kindOf(i) === 'ENTRY' ? <span className="cell off">免</span> : tri('救護確認', d.medicOk, '恢復', '未恢復', (b) => edit(id, { medicOk: b }))}
                {done ? <b className="end">{done}</b> : (
                  <button type="button" className={`btn ${o.result === 'RED' ? 'danger' : o.result === 'PASS' ? 'primary' : ''}`} disabled={o.result === 'INCOMPLETE' || (o.result === 'PASS' && Boolean(d.unseen?.length))} onClick={() => submit(i)}>{o.result === 'PASS' && d.unseen?.length ? '先核對' : label}</button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="foot">
        {cell && active && cell.col !== 'symptoms' && (
          <div className="pad">
            <div className="row padhead"><Face id={cell.id} code={active.person.code} />
              <span className="grow">{active.person.code} {FIELD_LABEL[cell.col]}<br /><b className="num">{display(cell.col, draft(cell.id).digits[cell.col])}</b></span>
              <button type="button" className="btn quiet" onClick={() => open()}>收起</button></div>
            <Keypad value={draft(cell.id).digits[cell.col] ?? ''} replace={fresh.current} onChange={type} onNext={() => step(1)} onPrev={() => step(-1)} />
          </div>
        )}
        {cell && active && cell.col === 'symptoms' && (
          <div className="pad picker">
            <div className="row"><Face id={cell.id} code={active.person.code} /><b className="grow">{active.person.code} 症狀</b><button type="button" className="btn quiet" onClick={() => open()}>完成</button></div>
            <button type="button" className="btn primary" onClick={() => { edit(cell.id, { symptoms: [] }); open(); }}>無症狀</button>
            <SymptomPicker groups={SYMPTOM_GROUPS} value={draft(cell.id).symptoms ?? []} onChange={(s) => edit(cell.id, { symptoms: s.length ? s : undefined })} />
          </div>
        )}
        {!cell && (
          <button
            type="button" className="btn primary block" disabled={!passing.length}
            onClick={async () => { for (const i of passing) if (!(await submit(i))) break; }}
          >{passing.length ? `指揮官確認：${passing.length} 人可入室` : '填完且符合的人，可在這裡一次確認'}</button>
        )}
      </div>
      {all && rows.some((i) => !FRONTLINE_ROLES.includes(i.person.role)) && <p className="muted">不進火場的人員免量測；要進場才需要填。</p>}
    </div>
  );
}
