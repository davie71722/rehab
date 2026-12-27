import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { operatorName, undo } from '../db/commit';
import { claimPerson, correctAssessment, submitAssessment, type AssessedResult } from '../db/actions';
import { deviceId, deviceSpread } from '../db/device';
import { nextFor } from '../engine/scale';
import { useSync } from '../sync/client';
import { applyDecision, assess, isLocked, type AssessOutcome } from '../engine/assess';
import { readMonitor } from '../ocr/client';
import { byUrgency, effectiveAssessments, prevHrOf, type PersonInfo } from '../engine/people';
import { mentalText } from '../engine/emergency';
import { restRounds } from '../engine/release';
import { bpLowerPending, hydrationText, STATUS_LABEL } from '../engine/text';
import { hhmm } from '../engine/time';
import { EXIT_EVENTS, HEAT_SYMPTOMS, LOW_AIR, MEDICAL_SYMPTOMS, MENTAL_SIGNS, redReasons, screen } from '../engine/triage';
import { TEMP_METHODS, type Assessment, type TempMethod, type Vitals } from '../engine/types';
import { useApp } from './context';
import { display, FIELD_LABEL, isFull, lastMethod, maxDigits, parse, rememberMethod, toDigits, type Digits, type VitalField } from './form';
import { beginReading, getDraft, setDraft } from '../db/drafts';
import { Finder } from './finder';
import { Face, Keypad, MethodPicker, Readout, StatusChip, SymptomPicker, Title } from './parts';
import type { Shot } from './photo';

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
  // 多台一起快篩時，各台做不同的人
  const sync = useSync();
  const shared = sync.on && sync.role === 'edit';
  const current = queue.find((i) => i.person.id === currentId) ?? nextFor(waiting, snap.claims, deviceId, sync.on ? deviceSpread : 0, now, P);
  const claimId = shared ? current?.person.id : undefined;
  useEffect(() => { if (claimId) void claimPerson(snap.incident.id, claimId, deviceId, operatorName()); }, [claimId, snap.incident.id]);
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
          <button type="button" className="btn" onClick={() => go({ v: 'home' })}>回進場名單</button>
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
      <button type="button" className="btn" onClick={() => go({ v: 'home' }, true)}>回進場名單</button>
    </div>
  );
};

export interface FormSpec { numbers: VitalField[]; symptoms: false | 'plain' | 'exit'; hydrated: boolean; medic: boolean }
export const FULL: FormSpec = { numbers: ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr', 'spco'], symptoms: 'plain', hydrated: true, medic: false };
export const OBSERVE: FormSpec = { numbers: ['temp', 'hr', 'sbp', 'dbp', 'spo2', 'rr', 'spco'], symptoms: false, hydrated: false, medic: false };
const QUICK: FormSpec = { numbers: ['temp'], symptoms: 'plain', hydrated: false, medic: false };

/** 可自由順序填寫的量測表。照片讀到的數值自動填入，每一格都能自己改。 */
export function VitalsForm({ spec, initial = {}, method: startMethod, camera, draftId, footer }: {
  spec: FormSpec;
  initial?: Vitals;
  method?: TempMethod;
  /** open：一進來就開相機；button：需要時再開 */
  camera?: 'open' | 'button';
  /** 填到一半離開時，以人員 id 保留 */
  draftId?: string;
  footer: (v: Vitals, invalid: VitalField[], unseen: VitalField[]) => React.ReactNode;
}) {
  const [kept] = useState(() => (draftId ? getDraft(draftId) : undefined));
  const [mental, setMental] = useState(kept?.mental ?? initial.mentalNormal);
  const [digits, setDigits] = useState<Digits>(() => kept?.digits ?? toDigits(initial));
  const [method, setMethod] = useState<TempMethod | undefined>(kept?.method ?? initial.tempMethod ?? startMethod);
  const [symptoms, setSymptoms] = useState(kept?.symptoms ?? initial.symptoms);
  const [picking, setPicking] = useState(Boolean(symptoms?.length));
  const [hydrated, setHydrated] = useState(kept?.hydrated ?? initial.hydrated);
  const [medicOk, setMedicOk] = useState(kept?.medicOk ?? initial.medicOk);
  const [active, setActive] = useState<VitalField | undefined>();
  const [finder, setFinder] = useState(camera === 'open' && !Object.values(digits).some(Boolean));
  const [reading, setReading] = useState(false);
  const [shot, setShot] = useState<{ thumb: string; got: VitalField[] }>();
  const [unseen, setUnseen] = useState<VitalField[]>(kept?.unseen ?? []);

  useEffect(() => {
    if (draftId && (mental !== undefined || symptoms || Object.values(digits).some(Boolean))) setDraft(draftId, { mental, digits, method, symptoms, hydrated, medicOk, unseen });
  }, [draftId, mental, digits, method, symptoms, hydrated, medicOk, unseen]);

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
  const activate = (f?: VitalField) => { setActive(f); fresh.current = true; setUnseen((u) => u.filter((x) => x !== f)); };
  // 鍵盤出現時捲進畫面，不必自己找
  const pad = useRef<HTMLDivElement>(null);
  const padOpen = active !== undefined;
  useEffect(() => { if (padOpen) pad.current?.scrollIntoView({ block: 'end' }); }, [padOpen]);
  // 數字填完，同一次更新就捲到下一段，避免使用者按下時畫面還在移動
  const [finished, setFinished] = useState(0);
  useLayoutEffect(() => { if (finished) rest.current?.scrollIntoView({ block: 'start' }); }, [finished]);
  const finish = () => { setActive(undefined); setFinished((n) => n + 1); };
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
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const read = async (s: Shot) => {
    setFinder(false);
    setActive(undefined);
    setReading(true);
    const keep = draftId ? beginReading(draftId) : undefined;
    const r = await readMonitor(s.pixels);
    const values = toDigits(r?.values ?? {});
    const got = spec.numbers.filter((f) => values[f] !== undefined);
    // 已經離開這一頁：結果存起來，回名單可以接著判定
    const fresh = keep ? keep(values, got.filter((f) => f !== 'spco' && r!.unsure.includes(f)), method) : true;
    if (!mounted.current || !fresh) return;
    setDigits((d) => ({ ...d, ...Object.fromEntries(got.map((f) => [f, values[f]])) }));
    setUnseen((u) => [...u.filter((f) => !got.includes(f)), ...got.filter((f) => f !== 'spco' && r!.unsure.includes(f))]);
    setShot({ thumb: s.thumb, got });
    setReading(false);
  };
  const allFine = mental === true && symptoms?.length === 0 && (!spec.hydrated || hydrated === true);
  const pair = (label: string, value: boolean | undefined, yes: string, no: string, set: (b: boolean) => void) => (
    <div className="setrow" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="seg">
        <button type="button" className="btn sm" aria-pressed={value === true} onClick={() => set(true)}>{yes}</button>
        <button type="button" className={`btn sm ${value === false ? 'danger' : ''}`} aria-pressed={value === false} onClick={() => set(false)}>{no}</button>
      </div>
    </div>
  );

  return (
    <>
      {finder && <Finder label="拍監視器" hint="整個螢幕放進框內，盡量正面、不反光" onShot={read} />}
      {camera && finder && <button type="button" className="btn block" onClick={() => { setFinder(false); activate(spec.numbers.find((f) => !digits[f]) ?? 'temp'); }}>⌨ 自己打數字</button>}
      {camera && !finder && !shot && <button type="button" className="btn block" disabled={reading} onClick={() => setFinder(true)}>📷 拍監視器自動填入</button>}
      {reading && <div className="panel info" role="status">讀取數字中</div>}
      {shot && !reading && !finder && (
        <div className="shotline" role="status" data-testid="shot">
          <img src={shot.thumb} alt="剛拍的儀器畫面" />
          <span>{shot.got.length
            ? <span><b>讀到 {shot.got.length} 項</b>，請和照片核對，錯的點一下就能改</span>
            : <b>沒有讀到數字。靠近一點再拍，或點格子自己打</b>}
            <button type="button" className="btn sm" onClick={() => setFinder(true)}>📷 再拍一張</button></span>
        </div>
      )}
      <section className="card stack">
        <div className="tiles">
          {spec.numbers.map((f) => (
            <button
              key={f} type="button" className={`tile ${(invalid.includes(f) && active !== f) || unseen.includes(f) ? 'bad' : ''}`} aria-pressed={active === f}
              aria-label={`${FIELD_LABEL[f]} ${display(f, digits[f])}`}
              onClick={() => activate(active === f ? undefined : f)}
            >
              {FIELD_LABEL[f]}
              <b>{display(f, digits[f])}</b>
              {invalid.includes(f) && active !== f ? <span>請確認</span> : unseen.includes(f) ? <span>請核對</span> : null}
            </button>
          ))}
          <label className="tile method">量測方式
            <select value={method ?? ''} aria-label="量測方式" onChange={(e) => setMethod(e.target.value as TempMethod)}>
              {!method && <option value="">選擇</option>}
              {TEMP_METHODS.map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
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
      <section className="card stack">
        {spec.symptoms && (
          <button type="button" className={`btn block ${allFine ? 'go' : ''}`} aria-pressed={allFine} onClick={() => { setMental(true); setSymptoms([]); setPicking(false); if (spec.hydrated) setHydrated(true); }}>
            ✔ 都正常：意識步態、無症狀{spec.hydrated && '、已補水'}
          </button>
        )}
        {pair('意識、步態', mental, '正常', '異常', setMental)}
        {spec.symptoms && (
          <div className="setrow" role="group" aria-label="症狀">
            <span>症狀</span>
            <div className="seg">
              <button type="button" className="btn sm" aria-pressed={symptoms?.length === 0} onClick={() => { setSymptoms([]); setPicking(false); }}>無症狀</button>
              <button type="button" className={`btn sm ${symptoms?.length ? 'danger' : ''}`} aria-expanded={picking} onClick={() => setPicking(!picking)}>{symptoms?.length ? `有 ${symptoms.length} 項` : '有症狀'}</button>
            </div>
          </div>
        )}
        {spec.symptoms && picking && (
          <SymptomPicker groups={symptomGroups(spec.symptoms === 'exit')} value={symptoms ?? []} onChange={(v) => setSymptoms(v.length ? v : undefined)} />
        )}
        {spec.hydrated && pair('補水', hydrated, '已補水', '未補水', setHydrated)}
        {spec.medic && (
          <>
            <p className="muted">{hydrationText(P)}</p>
            {pair('救護人員確認體能', medicOk, '已確認恢復', '尚未恢復', setMedicOk)}
          </>
        )}
      </section>
      {footer(vitals, invalid, unseen)}
    </>
  );
}

/** 紅色流程與醫療評估中的定時監測：意識必填，其餘量到什麼記什麼 */
export function ObserveForm({ personId, onSaved }: { personId: string; onSaved: (r: AssessedResult) => void }) {
  const { run } = useApp();
  return (
    <VitalsForm
      spec={OBSERVE}
      camera="button"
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

export function ReleaseItems({ outcome }: { outcome: AssessOutcome }) {
  if (!outcome.release) return null;
  const mark = { pass: '✓', fail: '✕', missing: '？', exempt: '—' } as const;
  const word = { pass: '符合', fail: '不符合', missing: '未填', exempt: '免計' } as const;
  return (
    <details className="card">
      <summary>判定條件</summary>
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
    </details>
  );
}

/** 依目前輸入預覽結果，按鈕文字就是按下後會發生的事 */
function SubmitBar({ outcome, onSubmit, verb = '' }: { outcome: AssessOutcome; onSubmit: () => void; verb?: string }) {
  const missing = outcome.release ? outcome.release.missing.map((i) => i.label) : outcome.reasons.map((r) => r.replace('缺少', ''));
  const text: Record<AssessOutcome['result'], string> = {
    RED: '啟動紅色流程',
    PASS: '✓ 可入室',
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
          const outcome = applyDecision(assess({ kind: orig.kind, vitals: v, prior: orig.prior, locked: false, rounds, prevHr, at: orig.at }, P), orig.decision, orig.prior, orig.at, P);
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
