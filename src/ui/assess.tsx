import { useEffect, useMemo, useRef, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { undo } from '../db/commit';
import { correctAssessment, refer, submitAssessment, type AssessedResult } from '../db/actions';
import { assess, isLocked, priorOf, type AssessOutcome } from '../engine/assess';
import { assessQueue, byUrgency, effectiveAssessments, prevHrOf, type PersonInfo } from '../engine/people';
import { mentalText } from '../engine/emergency';
import { restRounds } from '../engine/release';
import { bpLowerPending, COOL_DOWN_TIP, hydrationText, STATUS_LABEL } from '../engine/text';
import { hhmm } from '../engine/time';
import { EXIT_EVENTS, HEAT_SYMPTOMS, LOW_AIR, MEDICAL_SYMPTOMS, MENTAL_SIGNS, redReasons, screen } from '../engine/triage';
import type { Assessment, TempMethod, Vitals } from '../engine/types';
import { useApp } from './context';
import { display, FIELD_LABEL, isFull, lastMethod, maxDigits, parse, rememberMethod, toDigits, type Digits, type VitalField } from './form';
import { envText, Face, HeatTag, Keypad, MethodPicker, Readout, StatusChip, SymptomPicker, Title } from './parts';

export const EAR_NOTE = '耳溫只能抓出高的人，不能排除熱中暑。意識異常時，體溫正常也走紅色流程。';

const RESULT_LINE: Record<string, string> = {
  RED: '紅：熱急症流程', MEDICAL: '醫療評估', ORANGE: '橙：主動降溫', GREEN: '綠：休息補水',
};

const symptomGroups = (withEvents: boolean) => [
  { title: '需要醫療評估', items: MEDICAL_SYMPTOMS },
  { title: '需要主動降溫', items: withEvents ? [...HEAT_SYMPTOMS, ...EXIT_EVENTS] : HEAT_SYMPTOMS },
];

export const SYMPTOM_GROUPS = symptomGroups(false);

/** §4.1 三步驟：意識 → 體溫 → 症狀。出場快篩與降溫後重測共用。 */
function QuickSteps({ info, kind, onDone, heading, top }: {
  info: PersonInfo; kind: 'SCREEN' | 'RECHECK'; onDone: (r: AssessedResult) => void;
  /** 第一步的標題列與提示；後兩步只留代號，讓選項不必捲動就看得到 */
  heading: React.ReactNode; top?: React.ReactNode;
}) {
  const { run } = useApp();
  const [step, setStep] = useState<'mental' | 'temp' | 'symptoms'>('mental');
  const [digits, setDigits] = useState('');
  const [method, setMethod] = useState<TempMethod>(lastMethod);
  const [symptoms, setSymptoms] = useState<string[]>(kind === 'SCREEN' && info.lowAir ? [LOW_AIR] : []);
  const busy = useRef(false);

  useEffect(() => { document.querySelector('.main')?.scrollTo(0, 0); }, [step]);

  const temp = parse('temp', digits, P);
  const submit = async (v: Vitals) => {
    if (busy.current) return;
    busy.current = true;
    const r = await run(() => submitAssessment(info.person.id, kind, v));
    busy.current = false;
    if (r) onDone(r);
  };
  const withTemp: Vitals = { mentalNormal: true, temp, tempMethod: method };

  if (step === 'mental') {
    return (
      <div className="stack">
        {top}
        {heading}
        <h2>意識、步態正常嗎？</h2>
        <button type="button" className="btn danger tall block" onClick={() => submit({ mentalNormal: false })}>
          異常：啟動紅色流程
        </button>
        <p className="muted">{MENTAL_SIGNS.join('、')}，任一項就是異常，不論體溫。</p>
        <button type="button" className="btn primary tall block" style={{ marginTop: 24 }} onClick={() => setStep('temp')}>
          正常
        </button>
      </div>
    );
  }
  if (step === 'temp') {
    const red = temp !== undefined && redReasons(withTemp, P).length > 0;
    const next = () => {
      rememberMethod(method);
      if (red) void submit(withTemp);
      else setStep('symptoms');
    };
    return (
      <div className="stack">
        <div className="row"><Face id={info.person.id} code={info.person.code} /><h1 className="grow">{info.person.code} 體溫</h1>
          <button type="button" className="btn quiet" onClick={() => setStep('mental')}>上一步</button>
        </div>
        <MethodPicker value={method} onChange={setMethod} />
        <Readout field="temp" digits={digits} />
        <Keypad
          value={digits} onChange={setDigits} onNext={next} nextDisabled={temp === undefined} danger={red}
          nextLabel={red ? '啟動紅色流程' : temp === undefined && digits.length === maxDigits ? '數值不合理' : '下一步'}
        />
        <p className="muted">{EAR_NOTE}</p>
      </div>
    );
  }
  const vitals: Vitals = { ...withTemp, symptoms };
  const preview = screen(vitals, P).result;
  return (
    <div className="stack">
      <div className="row"><Face id={info.person.id} code={info.person.code} /><h1 className="grow">{info.person.code} 症狀</h1>
        <button type="button" className="btn quiet" onClick={() => setStep('temp')}>改體溫 {display('temp', digits)}</button>
      </div>
      <SymptomPicker groups={symptomGroups(kind === 'SCREEN')} value={symptoms} onChange={setSymptoms} />
      <div className="foot">
        <button type="button" className="btn primary block" onClick={() => submit(vitals)}>
          {symptoms.length ? `已選 ${symptoms.length} 項` : '以上皆無'} → {RESULT_LINE[preview]}
        </button>
      </div>
    </div>
  );
}

/** 連續快篩：一位完成自動跳下一位 */
export function ScreenFlow({ first }: { first?: string }) {
  const { people, go, openEmergency, snap, now, run } = useApp();
  const queue = people.filter((i) => i.status === 'ARRIVED').sort(byUrgency);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [last, setLast] = useState<{ id: string; code: string; result: string; reasons: string[]; events: string[]; at: number }>();
  // 鎖定目前這位，避免計時更新造成順序跳動
  const [currentId, setCurrentId] = useState<string | undefined>(first);
  const waiting = queue.filter((i) => !skipped.includes(i.person.id));
  const current = queue.find((i) => i.person.id === currentId) ?? waiting[0];
  useEffect(() => {
    if (current && current.person.id !== currentId) setCurrentId(current.person.id);
  }, [current, currentId]);

  const lastLine = last && (
    <div className={`panel ${last.result === 'GREEN' ? 'ok' : last.result === 'RED' ? 'red' : 'warn'}`} role="status">
      <b>上一位 {last.code}：{RESULT_LINE[last.result]}</b>
      {last.reasons.length > 0 && <p>{last.reasons.join('、')}</p>}
      {last.result !== 'RED' && now < last.at + P.ui.undoSec * 1000 && (
        <button
          type="button" className="btn"
          onClick={async () => {
            await run(() => undo(last.events), `${last.code} 已復原，請重新篩檢`);
            setLast(undefined);
            setCurrentId(last.id);
          }}
        >復原上一位</button>
      )}
    </div>
  );

  if (!current) {
    return (
      <div className="page">
        <Title onBack={() => go({ v: 'home' })}>快篩</Title>
        {lastLine}
        <div className="card stack">
          <h2>{queue.length ? `還有 ${queue.length} 人略過未篩檢` : '目前沒有待篩檢的人'}</h2>
          {queue.length > 0 && <button type="button" className="btn primary" onClick={() => setSkipped([])}>繼續篩檢</button>}
          <button type="button" className="btn" onClick={() => go({ v: 'home' })}>回總覽</button>
        </div>
      </div>
    );
  }
  return (
    <div className="page">
      <QuickSteps
        key={current.person.id}
        heading={
          <div className="row">
            <Face id={current.person.id} code={current.person.code} large />
            <h1 className="grow">{current.person.code}</h1>
            <span className="muted">待篩檢 {queue.length} 人</span>
            <button type="button" className="btn quiet" onClick={() => { setSkipped([...skipped, current.person.id]); setCurrentId(undefined); }}>
              略過
            </button>
          </div>
        }
        top={
          <>
            {lastLine}
            {current.lowAir && <div className="panel warn"><b>殘壓警報早響：優先評估</b></div>}
          </>
        }
        info={current}
        kind="SCREEN"
        onDone={(r) => {
          setLast({
            id: current.person.id, code: current.person.code, result: r.outcome.result, reasons: r.outcome.reasons,
            events: r.events, at: Date.now(),
          });
          setCurrentId(undefined);
          if (r.outcome.result === 'RED') openEmergency(current.person.id);
        }}
      />
      {snap.incident.type.some((t) => t === '化學' || t === '工廠') && <p className="muted">此案件須先除污，再進脫裝區與 Rehab 站。</p>}
    </div>
  );
}

export function RecheckPage({ id }: { id: string }) {
  const { people, back, notify, openEmergency } = useApp();
  const info = people.find((i) => i.person.id === id);
  if (!info || info.status !== 'COOLING') return <Gone />;
  return (
    <div className="page">
      <QuickSteps
        heading={<Title onBack={back}>{info.person.code} 降溫後重測</Title>}
        info={info}
        kind="RECHECK"
        onDone={(r) => {
          back();
          if (r.outcome.result === 'RED') openEmergency(id);
          else if (r.outcome.toStatus === 'COOLING') notify(`${info.person.code} 未達標：再降溫 ${P.cooling.roundMin} 分鐘後重測`, r.events);
          else notify(`${info.person.code}：轉${STATUS_LABEL[r.outcome.toStatus]}`, r.events);
        }}
      />
    </div>
  );
}

export const Gone = () => {
  const { go } = useApp();
  return (
    <div className="page">
      <p>此人員的狀態已改變。</p>
      <button type="button" className="btn" onClick={() => go({ v: 'home' }, true)}>回總覽</button>
    </div>
  );
};

export interface FormSpec { numbers: VitalField[]; symptoms: false | 'plain' | 'exit'; hydrated: boolean; medic: boolean }
export const FULL: FormSpec = { numbers: ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr', 'spco'], symptoms: 'plain', hydrated: true, medic: false };
export const OBSERVE: FormSpec = { numbers: ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr', 'spco'], symptoms: false, hydrated: false, medic: false };
const QUICK: FormSpec = { numbers: ['temp'], symptoms: 'plain', hydrated: false, medic: false };

/** 可自由順序填寫的評估表 */
export function VitalsForm({ spec, initial = {}, method: startMethod, footer }: {
  spec: FormSpec;
  initial?: Vitals;
  method?: TempMethod;
  footer: (v: Vitals, invalid: VitalField[]) => React.ReactNode;
}) {
  const [mental, setMental] = useState(initial.mentalNormal);
  const [digits, setDigits] = useState<Digits>(() => toDigits(initial));
  const [method, setMethod] = useState<TempMethod | undefined>(initial.tempMethod ?? startMethod);
  const [symptoms, setSymptoms] = useState(initial.symptoms);
  const [hydrated, setHydrated] = useState(initial.hydrated);
  const [medicOk, setMedicOk] = useState(initial.medicOk);
  const [active, setActive] = useState<VitalField | undefined>();

  const vitals: Vitals = { mentalNormal: mental };
  for (const f of spec.numbers) vitals[f] = parse(f, digits[f], P);
  if (vitals.temp !== undefined) vitals.tempMethod = method;
  if (spec.symptoms) vitals.symptoms = symptoms;
  if (spec.hydrated) vitals.hydrated = hydrated;
  if (spec.medic) vitals.medicOk = medicOk;
  const invalid = spec.numbers.filter((f) => digits[f] && vitals[f] === undefined);
  // 剛點開已有數值的格子時，第一個數字直接取代舊值
  const fresh = useRef(false);
  const rest = useRef<HTMLDivElement>(null);
  const activate = (f?: VitalField) => { setActive(f); fresh.current = true; };
  // 鍵盤出現時捲進畫面，不必自己找
  const pad = useRef<HTMLDivElement>(null);
  const padOpen = active !== undefined;
  useEffect(() => { if (padOpen) pad.current?.scrollIntoView({ block: 'end' }); }, [padOpen]);
  const finish = () => { setActive(undefined); setTimeout(() => rest.current?.scrollIntoView({ block: 'start' }), 0); };
  const next = () => {
    const f = spec.numbers[spec.numbers.indexOf(active!) + 1];
    if (f) activate(f);
    else finish();
  };
  const type = (f: VitalField, value: string) => {
    const typed = fresh.current || value.length > (digits[f] ?? '').length;
    fresh.current = false;
    setDigits({ ...digits, [f]: value });
    if (!typed || !isFull(f, value)) return;
    // SpCO 有儀器才量，不自動跳入
    const following = spec.numbers[spec.numbers.indexOf(f) + 1];
    if (!following || following === 'spco') finish();
    else activate(following);
  };

  return (
    <>
      <section className="card stack">
        <h2>意識、步態</h2>
        <div className="grid2">
          <button type="button" className="btn quiet" aria-pressed={mental === true} onClick={() => { setMental(true); if (!digits.temp) activate('temp'); }}>正常</button>
          <button type="button" className={`btn ${mental === false ? 'danger' : 'quiet'}`} onClick={() => setMental(false)}>異常</button>
        </div>
      </section>
      <section className="card stack">
        <h2>量測</h2>
        <MethodPicker value={method} onChange={setMethod} />
        <div className="grid3">
          {spec.numbers.map((f) => (
            <button
              key={f} type="button" className={`tile ${invalid.includes(f) && active !== f ? 'bad' : ''}`} aria-pressed={active === f}
              onClick={() => activate(active === f ? undefined : f)}
            >
              {FIELD_LABEL[f]}
              <b>{display(f, digits[f])}</b>
              {invalid.includes(f) && active !== f && <span>請確認</span>}
            </button>
          ))}
        </div>
        {active && (
          <div ref={pad} className="pad">
          <b className="num">{FIELD_LABEL[active]}　{display(active, digits[active])}</b>
          <Keypad
            value={digits[active] ?? ''}
            replace={fresh.current}
            onChange={(v) => type(active, v)}
            onNext={next}
            onPrev={() => activate(spec.numbers[spec.numbers.indexOf(active) - 1] ?? active)}
            nextLabel={active === spec.numbers.at(-1) ? '完成' : '下一項'}
          />
          </div>
        )}
      </section>
      <div ref={rest} />
      {spec.symptoms && (
        <section className="card stack">
          <h2>症狀</h2>
          <button type="button" className="btn quiet block" aria-pressed={symptoms?.length === 0} onClick={() => setSymptoms([])}>無症狀</button>
          <SymptomPicker
            groups={symptomGroups(spec.symptoms === 'exit')} value={symptoms ?? []}
            onChange={(v) => setSymptoms(v.length ? v : undefined)}
          />
        </section>
      )}
      {spec.hydrated && (
        <section className="card stack">
          <h2>補水</h2>
          {spec.medic && <p>{hydrationText(P)}</p>}
          <div className="grid2">
            <button type="button" className="btn quiet" aria-pressed={hydrated === true} onClick={() => setHydrated(true)}>已補水</button>
            <button type="button" className="btn quiet" aria-pressed={hydrated === false} onClick={() => setHydrated(false)}>未補水</button>
          </div>
        </section>
      )}
      {spec.medic && (
        <section className="card stack">
          <h2>救護人員評估：體能已恢復，可執行任務？</h2>
          <div className="grid2">
            <button type="button" className="btn quiet" aria-pressed={medicOk === true} onClick={() => setMedicOk(true)}>已確認恢復</button>
            <button type="button" className="btn quiet" aria-pressed={medicOk === false} onClick={() => setMedicOk(false)}>尚未恢復</button>
          </div>
        </section>
      )}
      {footer(vitals, invalid)}
    </>
  );
}

/** 紅色流程與醫療評估中的定時監測：意識必填，其餘量到什麼記什麼 */
export function ObserveForm({ personId, onSaved }: { personId: string; onSaved: (r: AssessedResult) => void }) {
  const { run } = useApp();
  return (
    <VitalsForm
      spec={OBSERVE}
      footer={(v) => {
        const need = [v.mentalNormal === undefined && '意識', v.temp !== undefined && !v.tempMethod && '量測方式'].filter(Boolean);
        return (
          <div className="foot">
            <button
              type="button" className="btn primary block" disabled={need.length > 0}
              onClick={async () => { const r = await run(() => submitAssessment(personId, 'RECHECK', v)); if (r) onSaved(r); }}
            >{need.length ? `尚缺：${need.join('、')}` : '儲存紀錄'}</button>
          </div>
        );
      }}
    />
  );
}

/** 醫療評估中的定時監測（消防署指引十四(一)） */
export function ObservePage({ id }: { id: string }) {
  const { people, back, notify, openEmergency } = useApp();
  const info = people.find((i) => i.person.id === id);
  if (!info || info.status !== 'MEDICAL') return <Gone />;
  return (
    <div className="page">
      <Title onBack={back}>{info.person.code} 醫療監測</Title>
      <ObserveForm
        personId={id}
        onSaved={(r) => {
          back();
          if (r.outcome.result === 'RED') openEmergency(id);
          else notify(`${info.person.code} 已記錄`, r.events);
        }}
      />
    </div>
  );
}

function ReleaseItems({ outcome }: { outcome: AssessOutcome }) {
  if (!outcome.release) return null;
  const mark = { pass: '✓', fail: '✕', missing: '？', exempt: '—' } as const;
  const word = { pass: '符合', fail: '不符合', missing: '未填', exempt: '免計' } as const;
  return (
    <section className="card">
      <h2>放行條件</h2>
      <ul className="items">
        {outcome.release.items.map((i) => (
          <li key={i.key}>
            <b aria-hidden>{mark[i.state]}</b>
            <span>
              <b>{i.label} {i.value ?? ''}　{i.key === 'spco' && i.state === 'exempt' ? '未量測' : word[i.state]}</b><br />
              <span className="muted">條件：{i.criterion}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="muted">一氧化碳中毒時，SpO₂ 可能假性正常。{EAR_NOTE}</p>
      {bpLowerPending(P).length > 0 && <p><b>{bpLowerPending(P).join('、')}下限尚未訂定，過低時 App 不會攔下，請由救護人員判斷。</b></p>}
    </section>
  );
}

/** 依目前輸入預覽結果，按鈕文字就是按下後會發生的事 */
function SubmitBar({ outcome, onSubmit, verb = '' }: { outcome: AssessOutcome; onSubmit: () => void; verb?: string }) {
  const missing = outcome.release ? outcome.release.missing.map((i) => i.label) : outcome.reasons.map((r) => r.replace('缺少', ''));
  const text: Record<AssessOutcome['result'], string> = {
    RED: '啟動紅色流程',
    PASS: '指揮官確認：列入可派',
    FAIL: outcome.toStatus === 'MEDICAL' ? '記錄不符合，轉醫療評估' : `記錄不符合，${hhmm(outcome.patch.recheckAt ?? 0)} 重測`,
    INCOMPLETE: missing.length > 3 ? `尚缺 ${missing.length} 項` : `尚缺：${missing.join('、')}`,
    MEDICAL: outcome.forced ? '強制轉醫療評估' : RESULT_LINE.MEDICAL!, ORANGE: outcome.forced ? '強制轉主動降溫' : RESULT_LINE.ORANGE!, GREEN: RESULT_LINE.GREEN!, RECORDED: '儲存紀錄',
  };
  return (
    <div className="foot">
      {outcome.result === 'PASS' && <div className="panel ok"><b>符合放行條件</b></div>}
      {outcome.forced && <div className="panel warn"><b>不可進場：{outcome.reasons.join('、')}</b></div>}
      {(outcome.release?.failed.length ?? 0) > 0 && (
        <div className="panel warn"><b>不符合：{outcome.release!.failed.map((i) => `${i.label} ${i.value}`).join('、')}</b></div>
      )}
      <button
        type="button" className={`btn block ${outcome.result === 'RED' ? 'danger' : 'primary'}`}
        disabled={outcome.result === 'INCOMPLETE'} onClick={onSubmit}
      >{verb}{text[outcome.result]}</button>
    </div>
  );
}

interface Flow { left: number; next: (line: string, events: string[]) => void; skip: () => void; last?: React.ReactNode }

/** 連續評估：一位完成自動跳下一位 */
export function AssessFlow() {
  const { people, go, run, now } = useApp();
  const [done, setDone] = useState<string[]>([]);
  const [currentId, setCurrentId] = useState<string>();
  const [last, setLast] = useState<{ id: string; line: string; events: string[]; at: number }>();
  const queue = assessQueue(people).filter((i) => !done.includes(i.person.id));
  const id = currentId ?? queue[0]?.person.id;
  useEffect(() => { if (id && id !== currentId) setCurrentId(id); }, [id, currentId]);
  const lastLine = last && (
    <div className="panel info" role="status">
      <b>上一位 {last.line}</b>
      {last.events.length > 0 && now < last.at + P.ui.undoSec * 1000 && (
        <button
          type="button" className="btn"
          onClick={async () => {
            if (await run(() => undo(last.events), '已復原，請重新評估')) return;
            setDone(done.filter((x) => x !== last.id));
            setCurrentId(last.id);
            setLast(undefined);
          }}
        >復原上一位</button>
      )}
    </div>
  );
  if (!id) {
    return (
      <div className="page">
        <Title onBack={() => go({ v: 'home' })}>連續評估</Title>
        {lastLine}
        <div className="card stack">
          <h2>{done.length ? '名單已評估完' : '目前沒有需要評估的人'}</h2>
          <button type="button" className="btn primary" onClick={() => go({ v: 'home' })}>回總覽</button>
        </div>
      </div>
    );
  }
  const advance = () => { setDone([...done, id]); setCurrentId(undefined); document.querySelector('.main')?.scrollTo(0, 0); };
  return (
    <AssessPage
      key={id} id={id}
      flow={{
        left: queue.length, last: lastLine, skip: advance,
        next: (line, events) => { setLast({ id, line, events, at: Date.now() }); advance(); },
      }}
    />
  );
}

/** 進場前評估／放行評估（§4.2） */
export function AssessPage({ id, flow }: { id: string; flow?: Flow }) {
  const { people, snap, now, back, run, notify, openEmergency } = useApp();
  /** 單人評估回上一頁；連續評估跳下一位 */
  const done = (line: string, events: string[] = []) => {
    if (flow) flow.next(line, events);
    else { back(); if (line) notify(line, events.length ? events : undefined); }
  };
  const info = people.find((i) => i.person.id === id);
  const env = snap.envs.at(-1);
  const [failed, setFailed] = useState<AssessOutcome>();
  if (failed && info) {
    const to = failed.referral;
    return (
      <div className="page">
        <Title onBack={flow ? undefined : back}>{info.person.code} 不符合放行條件</Title>
        <div className="panel warn stack">
          {failed.reasons.map((r) => <b key={r}>{r}</b>)}
        </div>
        <p>{failed.toStatus === 'MEDICAL' ? '已轉醫療評估，請救護人員評估。' : `下次重測：${hhmm(failed.patch.recheckAt ?? now)}。${COOL_DOWN_TIP}`}</p>
        {to && failed.toStatus !== 'MEDICAL' && (
          <div className="card stack">
            <p>這些情形在出場快篩屬於「{STATUS_LABEL[to]}」。要現在轉送嗎？</p>
            <button type="button" className="btn primary" onClick={async () => { if (await run(() => refer(id, to), flow ? undefined : `${info.person.code} 轉${STATUS_LABEL[to]}`)) done(flow ? `${info.person.code}：轉${STATUS_LABEL[to]}` : ''); }}>
              轉{STATUS_LABEL[to]}
            </button>
          </div>
        )}
        <button type="button" className="btn" onClick={() => done(flow ? `${info.person.code}：不符合放行條件` : '')}>{to && failed.toStatus !== 'MEDICAL' ? '先不轉' : flow ? '下一位' : '完成'}</button>
      </div>
    );
  }
  if (!info || !['UNASSESSED', 'READY', 'RESTING'].includes(info.status)) return <Gone />;
  const kind = restRounds(info.completedRounds, info.person.restStartedAt) > 0 ? 'RELEASE' : 'ENTRY';
  const person = { ...info.person, status: info.status };
  const prevHr = prevHrOf(snap.assessments, id, now);
  return (
    <div className="page">
      {flow?.last}
      {flow && (
        <div className="row"><span className="grow muted">待評估 {flow.left} 人</span>
          <button type="button" className="btn quiet" onClick={flow.skip}>略過</button>
        </div>
      )}
      <Title onBack={flow ? undefined : back}><Face id={id} code={info.person.code} /> {info.person.code} {info.person.name} {kind === 'ENTRY' ? '進場前評估' : '放行評估'} <HeatTag show={person.hadEmergency} /></Title>
      {env && <div className="panel info">{hhmm(env.at)} {envText(env)}</div>}
      <VitalsForm
        spec={{ ...FULL, medic: kind === 'RELEASE' }}
        method={lastMethod()}
        footer={(v) => {
          const outcome = assess({ kind, vitals: v, prior: priorOf(person), locked: isLocked(person), rounds: info.completedRounds, prevHr, at: now }, P);
          return (
            <>
              <ReleaseItems outcome={outcome} />
              <SubmitBar
                outcome={outcome}
                onSubmit={async () => {
                  if (v.tempMethod) rememberMethod(v.tempMethod);
                  const r = await run(() => submitAssessment(id, kind, v));
                  if (!r) return;
                  const { code } = info.person;
                  if (r.outcome.result === 'RED') { done(flow ? `${code}：紅色流程` : ''); openEmergency(id); }
                  else if (r.outcome.result === 'PASS') done(`${code} 已列入可派`, r.events);
                  else if (r.outcome.forced) done(`${code} 不可進場，已轉${STATUS_LABEL[r.outcome.toStatus]}`, r.events);
                  else if (r.outcome.result === 'FAIL') setFailed(r.outcome);
                }}
              />
            </>
          );
        }}
      />
    </div>
  );
}

/** 更正輸入。原紀錄保留。 */
export function CorrectPage({ id }: { id: string }) {
  const { snap, back, run, notify, confirm, openEmergency } = useApp();
  const orig = snap.assessments.find((a) => a.id === id);
  const person = snap.persons.find((p) => p.id === orig?.personId);
  const rounds = useMemo(
    () => snap.rounds.filter((r) => r.personId === orig?.personId && r.outAt !== undefined && r.outAt <= orig.at).length,
    [snap.rounds, orig],
  );
  if (!orig || !person || !effectiveAssessments(snap.assessments).some((a) => a.id === id)) return <Gone />;
  const full = orig.kind === 'ENTRY' || orig.kind === 'RELEASE';
  const observing = orig.kind === 'RECHECK' && ['EMERGENCY', 'MEDICAL'].includes(orig.prior.status);
  const prevHr = prevHrOf(snap.assessments, orig.personId, orig.at, orig.id);
  const medic = orig.kind === 'RELEASE' || restRounds(rounds, orig.prior.restStartedAt) > 0;
  const spec: FormSpec = full ? { ...FULL, medic } : observing ? OBSERVE : orig.kind === 'SCREEN' ? { ...QUICK, symptoms: 'exit' } : QUICK;
  return (
    <div className="page">
      <Title onBack={back}>更正 {person.code} {hhmm(orig.at)} 的紀錄</Title>
      <p className="muted">更正前後的值都會保留。量測時間仍為 {hhmm(orig.at)}。</p>
      <VitalsForm
        spec={spec}
        initial={orig}
        footer={(v) => {
          const outcome = assess({ kind: orig.kind, vitals: v, prior: orig.prior, locked: false, rounds, prevHr, at: orig.at }, P);
          return (
            <>
              <ReleaseItems outcome={outcome} />
              <SubmitBar
                outcome={outcome}
                verb="更正："
                onSubmit={async () => {
                  const toRed = outcome.result === 'RED' && !isLocked(person) && person.status !== 'OUT';
                  if (toRed && !(await confirm({
                    title: `${person.code} 將啟動紅色流程`, body: '啟動後，此人會標示「曾熱急症」。', ok: '啟動紅色流程', danger: true,
                  }))) return;
                  const r = await run(() => correctAssessment(id, v));
                  if (!r) return;
                  back();
                  if (toRed) openEmergency(person.id);
                  else notify(r.note ?? `${person.code} 已更正`);
                }}
              />
            </>
          );
        }}
      />
    </div>
  );
}

export function AssessmentLine({ a, person, onCorrect }: { a: Assessment; person?: PersonInfo; onCorrect?: () => void }) {
  const kinds = { ENTRY: '進場前評估', SCREEN: '出場快篩', RELEASE: '放行評估', RECHECK: '重測' } as const;
  const parts = [
    `意識${mentalText(a)}`,
    a.temp !== undefined && `${a.tempMethod ?? '體溫'} ${a.temp.toFixed(1)}°C`,
    a.hr !== undefined && `心率 ${a.hr}`,
    a.sbp !== undefined && `血壓 ${a.sbp}/${a.dbp ?? '—'}`,
    a.spo2 !== undefined && `SpO₂ ${a.spo2}%`,
    a.rr !== undefined && `呼吸 ${a.rr}`,
    a.spco !== undefined && `SpCO ${a.spco}%`,
    a.medicOk !== undefined && `救護人員${a.medicOk ? '確認已恢復' : '評估未恢復'}`,
    a.hydrated !== undefined && (a.hydrated ? '已補水' : '未補水'),
    ...(a.symptoms ?? []),
  ].filter(Boolean);
  return (
    <li className="row" style={{ padding: '8px 0' }}>
      <span className="grow">
        <b>{hhmm(a.at)} {kinds[a.kind]}</b>{a.correctedFrom && '（已更正）'}
        {a.toStatus !== a.prior.status && person && <> <StatusChip status={a.toStatus} /></>}
        <br />{parts.join('、')}
      </span>
      {onCorrect && <button type="button" className="btn quiet" onClick={onCorrect}>更正</button>}
    </li>
  );
}
