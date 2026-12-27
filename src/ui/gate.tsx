/** 進場：新增人員 → 拍頭盔 → 拍監視器 → ✓ 可入室、⏸ 暫緩、✕ 不可入室 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { ENTRY_ROLE, FRONTLINE_ROLES, ROLES, UNITS } from '../config/units';
import { addByPhoto, AUTO_UNIT, claimPerson, confirmName, dropDuplicate, refer, releaseClaim, setName, setPhoto, setUnit as changeUnit, submitAssessment } from '../db/actions';
import { operatorName, undo } from '../db/commit';
import { deviceId, deviceSpread } from '../db/device';
import { dropDraft, getDraft, isReading, useDrafts } from '../db/drafts';
import type { Alert } from '../engine/alerts';
import { assess, isLocked, priorOf } from '../engine/assess';
import { canDecide, GATE, gateOf, gateOfPerson, type Gate } from '../engine/gate';
import { assessQueue, byUrgency, dispatchList, effectiveAssessments, prevHrOf, type PersonInfo } from '../engine/people';
import { restRounds } from '../engine/release';
import { claimedBy, gatherPace, nextFor, sameBpAs } from '../engine/scale';
import { STATUS_LABEL } from '../engine/text';
import { hhmm, MIN } from '../engine/time';
import { useSync } from '../sync/client';
import type { CommanderDecision, Person, Vitals } from '../engine/types';
import { FULL, ReleaseItems, VitalsForm } from './assess';
import { useApp } from './context';
import { Finder } from './finder';
import { lastMethod, rememberMethod, type VitalField } from './form';
import { recognise, recogniseAgain, resumeHelmets, usePending } from './helmets';
import { envText, Face, HeatTag, matches, More, SearchBox, timerOf, Title, UnitFilter } from './parts';
import type { Shot } from './photo';
import { Alerts, NextStep } from './screens';

// ── 名單 ────────────────────────────────────────────────

const GROUPS: { key: Gate | 'NEW'; title: string }[] = [
  { key: 'NEW', title: '待量測' }, { key: 'GO', title: '✓ 可入室' }, { key: 'HOLD', title: '⏸ 暫緩' }, { key: 'NO', title: '✕ 不可入室' },
];

/** 分隊篩選換頁後仍保留：一台負責幾個分隊時不必重選 */
let keptUnit = '';

export function GatePage({ alerts, alarm }: { alerts: Alert[]; alarm: React.ReactNode }) {
  const { people, snap, now, go, wake } = useApp();
  useDrafts();
  useEffect(resumeHelmets, []);
  const [unit, setUnitState] = useState(keptUnit);
  const [q, setQ] = useState('');
  const setUnit = (u: string) => { keptUnit = u; setUnitState(u); };
  const env = snap.envs.at(-1);
  const all = people.filter((i) => !['WORKING', 'ARRIVED'].includes(i.status) && (gateOfPerson(i) || FRONTLINE_ROLES.includes(i.person.role)));
  const units = [...new Set(all.map((i) => i.person.unit))];
  const inUnit = (i: PersonInfo) => !units.includes(unit) || i.person.unit === unit;
  const listed = all.filter((i) => inUnit(i) && matches(i, q)).sort(byUrgency);
  const long = all.length > P.ui.longList;
  const ready = dispatchList(people, now).length;
  const waiting = assessQueue(people).filter(inUnit).length;
  const pace = long ? gatherPace(snap.assessments, people, now, P) : undefined;
  return (
    <div className="page">
      <Alerts alerts={alerts} alarm={alarm} />
      <button type="button" className="btn go block add" onClick={() => go({ v: 'check' })} data-testid="add">＋ 新增人員<small>拍頭盔 → 拍監視器 → 判定</small></button>
      <button type="button" className="btn sm block" onClick={() => go({ v: 'env' })} data-testid="env">
        🌡 {env ? `${hhmm(env.at)} ${envText(env)}` : '輸入氣溫與濕度，評估不適程度'}
      </button>
      {pace && (
        <div className={`panel ${pace.tooSlow ? 'warn' : 'info'}`} role="status" data-testid="pace">
          <b>還有 {pace.waiting} 人待量測，照目前速度約 {hhmm(pace.doneAt)} 量完</b>（平均每人 {Math.max(1, Math.round(pace.each / 1000))} 秒）
          {pace.tooSlow && <><br /><b>最早量的人 {hhmm(pace.firstExpiry!)} 就到期。</b>請加一台量測，或先讓量完的小組入室。</>}
        </div>
      )}
      {long && (
        <section className="card stack">
          <SearchBox value={q} onChange={setQ} />
          <UnitFilter units={units} value={unit} onChange={setUnit} count={(u) => all.filter((i) => i.person.unit === u).length} />
          {waiting > 1 && <button type="button" className="btn primary block" onClick={() => go({ v: 'check', queue: true, unit: units.includes(unit) ? unit : undefined })}>▶ 逐一量測{units.includes(unit) ? ` ${unit}` : ''} {waiting} 人</button>}
        </section>
      )}
      {GROUPS.map(({ key, title }) => {
        const list = listed.filter((i) => (gateOfPerson(i) ?? 'NEW') === key);
        // 快到期的排前面
        if (key === 'GO') list.sort((a, b) => (a.person.readyAt ?? 0) - (b.person.readyAt ?? 0));
        if (!list.length) return null;
        return (
          <section key={key} className={`card gate-group g-${key}`} aria-label={title}>
            <h2>{title} <span className="muted">{list.length} 人</span></h2>
            <More list={list} first={P.ui.longList}>{(i) => <GateCard key={i.person.id} i={i} />}</More>
          </section>
        );
      })}
      {listed.length === 0 && <div className="empty">{all.length ? '沒有符合的人員' : '集合要入室的人，按「＋ 新增人員」開始'}</div>}
      <details className="card">
        <summary>其他方式</summary>
        <div className="grid2">
          <button type="button" className="btn sm" onClick={() => go({ v: 'add' })}>人員建檔（整批、已在火場內）</button>
          <button type="button" className="btn sm" onClick={() => go({ v: 'grid' })}>生命徵象表</button>
          <button type="button" className="btn sm" onClick={() => go({ v: 'roster' })}>編組與姓名</button>
        </div>
      </details>
      {wake === 'unsupported' && <div className="panel info">此裝置無法自動保持螢幕開啟，請到系統設定把螢幕鎖定時間調到最長。</div>}
      {ready > 0 && (
        <div className="foot">
          <button type="button" className="btn primary block" onClick={() => go({ v: 'dispatch' })} data-testid="ready">🔥 入室：選人或整組（可入室 {ready} 人）</button>
        </div>
      )}
    </div>
  );
}

function GateCard({ i }: { i: PersonInfo }) {
  const { snap, now, go } = useApp();
  const pending = usePending();
  const { person: p, status } = i;
  const gate = gateOfPerson(i);
  const t = timerOf(i, now);
  const last = effectiveAssessments(snap.assessments.filter((a) => a.personId === p.id)).at(-1);
  const why = gate && gate !== 'GO' ? last?.reasons.join('、') : undefined;
  const open = ['UNASSESSED', 'RESTING'].includes(status);
  const draft = open ? getDraft(p.id) : undefined;
  const other = open ? claimedBy(snap.claims, p.id, deviceId, now, P) : undefined;
  return (
    <article className="gcard" data-code={p.code} data-gate={gate ?? 'NEW'}>
      <button type="button" className="open" onClick={() => go({ v: 'person', id: p.id })}>
        <span className={`mark m-${gate ?? 'NEW'}`} aria-label={gate ? GATE[gate].label : '待量測'}>{gate ? GATE[gate].mark : '？'}</span>
        <Face id={p.id} code={p.code} />
        <span className="txt">
          <b>{p.name ?? p.code}</b> <span className="muted">{p.name && p.code}{p.team ? ` 第 ${p.team} 組` : ''}</span><br />
          {gate === 'NO' && <b>{STATUS_LABEL[status]} </b>}
          <span className="muted num">{t.label} {t.value}</span>
          {why && <><br /><span className="why">{why}</span></>}
          {(p.unsure || p.hadEmergency) && <br />}
          {p.unsure && <span className="tag">姓名請確認</span>}<HeatTag show={p.hadEmergency} />
          {pending.has(p.id) && <><br /><span className="muted">頭盔辨識中</span></>}
          {open && isReading(p.id) && <><br /><span className="muted">讀取監視器中</span></>}
          {draft && !isReading(p.id) && <><br /><span className="tag">已有數值，待判定</span></>}
          {other && <><br /><span className="tag">{other.by || '另一台'} 量測中</span></>}
          {i.overdue && gate === 'HOLD' && <><br /><span className="tag">時間到，請重新量測</span></>}
        </span>
      </button>
      {draft ? <button type="button" className="btn primary" onClick={() => go({ v: 'check', id: p.id })}>判定</button> : <NextStep i={i} />}
    </article>
  );
}

// ── 新增與量測流程 ───────────────────────────────────────

interface Last { id: string; code: string; gate: Gate; line: string; events: string[] }

/** 沒有 id：連續新增（拍頭盔起）。有 id：量測這一位。queue：時間到的人一位接一位 */
export function CheckPage({ id, queue, unit: only }: { id?: string; queue?: boolean; unit?: string }) {
  const { people, snap, now, back, go, run, notify } = useApp();
  const sync = useSync();
  const pending = usePending();
  const [pid, setPid] = useState(id);
  const [last, setLast] = useState<Last>();
  const [skipped, setSkipped] = useState<string[]>([]);
  // 分隊、類別、組別沿用到下一位，不必每人重選
  const [preset, setPreset] = useState<Preset>({ unit: AUTO_UNIT, role: ENTRY_ROLE, team: 0 });
  const waiting = queue ? assessQueue(people).filter((i) => (!only || i.person.unit === only) && !skipped.includes(i.person.id)) : [];
  // 鎖定目前這位，避免計時更新造成跳動
  const current = pid ?? (queue ? nextFor(waiting, snap.claims, deviceId, sync.on ? deviceSpread : 0, now, P)?.person.id : undefined);
  useEffect(() => { if (queue && current && current !== pid) setPid(current); }, [queue, current, pid]);
  useEffect(() => { document.querySelector('.main')?.scrollTo(0, 0); }, [current]);
  // 告訴其他裝置這台正在量這位
  const shared = sync.on && sync.role === 'edit';
  const { id: incidentId } = snap.incident;
  useEffect(() => {
    if (!shared || !current) return;
    const tell = () => void claimPerson(incidentId, current, deviceId, operatorName());
    tell();
    const t = setInterval(tell, MIN);
    return () => { clearInterval(t); void releaseClaim(current, deviceId); };
  }, [shared, current, incidentId]);

  const done = (l?: Last) => {
    setSkipped((s) => (current ? [...s, current] : s));
    if (id && !queue) { back(); if (l) notify(`${l.code} ${GATE[l.gate].mark} ${l.line}`, l.events.length ? l.events : undefined); return; }
    setLast(l);
    setPid(undefined);
  };
  const lastLine = last && (
    <div className={`lastline m-${last.gate}`} role="status">
      <span><b>{GATE[last.gate].mark} 上一位 {last.code}</b> {last.line}</span>
      {last.events.length > 0 && (
        <button type="button" className="btn sm" onClick={async () => {
          if ((await run(async () => { await undo(last.events); return true; }, '已復原，請重新判定'))) { setSkipped(skipped.filter((x) => x !== last.id)); setPid(last.id); setLast(undefined); }
        }}>復原上一位</button>
      )}
    </div>
  );
  const info = people.find((i) => i.person.id === current);
  if (!current && queue) {
    return (
      <div className="page"><Title onBack={() => go({ v: 'home' })}>量測</Title>{lastLine}
        <div className="empty">{only ? `${only}都量完了` : '時間到的人都量完了'}</div>
        <button type="button" className="btn primary block" onClick={() => go({ v: 'home' })}>回進場名單</button>
      </div>
    );
  }
  if (!current) return <HelmetStep top={lastLine} preset={preset} onPreset={setPreset} onTaken={(person, shot) => { setLast(undefined); setPid(person); if (shot) void recognise(person, shot.pixels); }} />;
  if (!info) return <div className="page"><p>讀取中</p></div>;
  if (!['UNASSESSED', 'READY', 'RESTING'].includes(info.status)) {
    return (
      <div className="page"><Title onBack={back}>{info.person.code} {info.person.name}</Title>
        <div className="panel warn"><b>目前是「{STATUS_LABEL[info.status]}」，不在進場判定。</b></div>
        <NextStep i={info} />
        <button type="button" className="btn" onClick={() => done()}>{id ? '返回' : '下一位'}</button>
      </div>
    );
  }
  return (
    <MeasureStep
      key={current} info={info} reading={pending.has(current)} top={lastLine} left={queue ? waiting.length : undefined}
      onDone={done} onSame={setPid}
      onLater={() => { setLast(undefined); done(); }} laterLabel={queue ? '略過' : id ? '返回' : '先拍下一頂'}
    />
  );
}

interface Preset { unit: string; role: string; team: number }

function HelmetStep({ top, preset, onPreset, onTaken }: {
  top?: React.ReactNode; preset: Preset; onPreset: (p: Preset) => void; onTaken: (id: string, shot?: Shot) => void;
}) {
  const { snap, back, run } = useApp();
  const { unit, role, team } = preset;
  const add = async (shot?: Shot) => {
    const r = await run(() => addByPhoto(snap.incident.id, { unit, role, team: team || undefined }, shot?.thumb));
    if (r) onTaken(r.id, shot);
  };
  const inTeam = snap.persons.filter((p) => team && p.team === team && !p.mergedInto);
  // 組號全場不重複，才不會併進其他分隊既有的同號小組
  const nextTeam = Math.max(team, ...snap.persons.map((p) => p.team ?? 0)) + 1;
  return (
    <div className="page">
      <Title onBack={back}><Steps at={1} /></Title>
      {top}
      <Finder label="拍頭盔" hint="讓分隊與姓名填滿框內，盡量正面、不反光" onShot={add} />
      <div className="setrow plain" role="group" aria-label="小組">
        <span>{team ? <>第 {team} 組<span className="muted">　已 {inTeam.length} 人</span></> : '不分組'}</span>
        <div className="seg">
          {team > 0 && <button type="button" className="btn sm" onClick={() => onPreset({ ...preset, team: 0 })}>不分組</button>}
          <button type="button" className="btn sm" disabled={team > 0 && !inTeam.length} onClick={() => onPreset({ ...preset, team: nextTeam })}>{team ? '下一組' : '開始分組'}</button>
        </div>
      </div>
      <button type="button" className="btn block" onClick={() => add()}>⌨ 沒有頭盔，自己填</button>
      <div className="grid2">
        <label className="field">分隊
          <select value={unit} aria-label="分隊" onChange={(e) => onPreset({ ...preset, unit: e.target.value })}><option value={AUTO_UNIT}>自動辨識</option>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>
        </label>
        <label className="field">類別
          <select value={role} aria-label="類別" onChange={(e) => onPreset({ ...preset, role: e.target.value })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
        </label>
      </div>
      <p className="muted">頭盔脫下後，放在他的座位旁。</p>
    </div>
  );
}

const Steps = ({ at }: { at: 1 | 2 }) => (
  <span className="steps"><b className={at === 1 ? 'on' : ''}>① 頭盔</b><b className={at === 2 ? 'on' : ''}>② 監視器與判定</b></span>
);

/** 還沒量過的人與名單上同分隊同姓名者：可能是同一個人又拍了一次 */
const kept = new Set<string>();
const twinOf = (p: Person, all: readonly Person[]) =>
  p.name && !kept.has(p.id) ? all.find((x) => x.id !== p.id && !x.mergedInto && x.name === p.name && x.unit === p.unit) : undefined;

function MeasureStep({ info, reading, top, left, onDone, onSame, onLater, laterLabel }: {
  info: PersonInfo; reading: boolean; top?: React.ReactNode; left?: number;
  onDone: (l?: Last) => void; onSame: (id: string) => void; onLater: () => void; laterLabel: string;
}) {
  const { snap, photos, now, run, openEmergency } = useApp();
  const { person: p } = info;
  const [editing, setEditing] = useState(false);
  const [, redraw] = useState(0);
  /** 已確認不是殘留數字的血壓 */
  const [bpOk, setBpOk] = useState('');
  const other = claimedBy(snap.claims, p.id, deviceId, now, P);
  const lastA = useMemo(() => effectiveAssessments(snap.assessments.filter((a) => a.personId === p.id)).at(-1), [snap.assessments, p.id]);
  const busy = useRef(false);
  const kind = restRounds(info.completedRounds, p.restStartedAt) > 0 ? 'RELEASE' : 'ENTRY';
  const person = { ...p, status: info.status };
  const prevHr = prevHrOf(snap.assessments, p.id, now);
  const measured = snap.assessments.some((a) => a.personId === p.id);
  const twin = measured || info.completedRounds ? undefined : twinOf(p, snap.persons);
  // 整批建檔的人本來就沒填姓名，不必催
  const nameless = !reading && !p.name && Boolean(photos[p.id] || p.unit === AUTO_UNIT);

  const decide = async (gate: Gate, suggested: Gate | undefined, v: Vitals, to?: 'MEDICAL' | 'COOLING') => {
    if (busy.current) return;
    busy.current = true;
    if (v.tempMethod) rememberMethod(v.tempMethod);
    const decision: CommanderDecision | undefined = gate === suggested || gate === 'GO' ? undefined : gate;
    const r = await run(() => submitAssessment(p.id, kind, v, undefined, decision));
    let events = r?.events ?? [];
    if (r && to) events = [...events, ...((await run(() => refer(p.id, to))) ?? [])];
    busy.current = false;
    if (!r || r.outcome.result === 'INCOMPLETE') return;
    dropDraft(p.id);
    const red = r.outcome.result === 'RED';
    const line = red ? '已啟動紅色流程' : gate === 'GO' ? '可入室' : to || gate === 'NO' ? `不可入室，轉${STATUS_LABEL[to ?? r.outcome.toStatus]}` : `暫緩，${hhmm(r.outcome.patch.recheckAt ?? now)} 重測`;
    onDone({ id: p.id, code: p.name ? `${p.code} ${p.name}` : p.code, gate: to ? 'NO' : gate, line, events: red ? [] : events });
    if (red) openEmergency(p.id);
  };

  return (
    <div className="page">
      {top}
      <div className="row who">
        <Face id={p.id} code={p.code} large />
        <div className="grow">
          <h1>{p.code} {p.name}</h1>
          {reading ? <span className="muted">頭盔辨識中</span> : nameless ? <span className="tag">姓名未填</span> : p.unsure ? <span className="tag">請確認姓名</span> : null}
          <HeatTag show={p.hadEmergency} />
          {!nameless && !p.unsure && !reading && <button type="button" className="link" onClick={() => setEditing(!editing)}>改分隊、姓名</button>}
        </div>
        <button type="button" className="btn sm" onClick={onLater}>{laterLabel}</button>
      </div>
      {left !== undefined && <p className="muted">待量測 {left} 人</p>}
      {other && <div className="panel warn"><b>{other.by || '另一台裝置'} 也在量測這位</b>，可按「{laterLabel}」換人。</div>}
      {p.recheckAt !== undefined && now < p.recheckAt && lastA && lastA.reasons.length > 0 && (
        <div className="panel warn" data-testid="early"><b>{hhmm(lastA.at)} 判定暫緩：{lastA.reasons.join('、')}</b><br />建議 {hhmm(p.recheckAt)} 再量，現在是提早重量。</div>
      )}
      {!reading && (editing || nameless || p.unsure) && <section className="card stack"><IdentityFields p={p} />{nameless && photos[p.id] && <button type="button" className="btn sm" onClick={() => void recogniseAgain(p.id)}>🔁 再辨識一次</button>}</section>}
      {twin && (
        <div className="panel warn stack">
          <b>已經有 {twin.code} {twin.name}，是同一個人嗎？</b>
          <div className="grid2">
            <button type="button" className="btn primary" onClick={async () => { if (await run(async () => { await dropDuplicate(p.id, twin.id); return true; })) onSame(twin.id); }}>同一人</button>
            <button type="button" className="btn" onClick={() => { kept.add(p.id); redraw((n) => n + 1); }}>不同人</button>
          </div>
        </div>
      )}
      <VitalsForm
        spec={{ ...FULL, medic: kind === 'RELEASE' }} method={lastMethod()} camera="open" draftId={p.id}
        footer={(v, _invalid, unseen) => {
          const same = `${v.sbp}/${v.dbp}` === bpOk ? undefined : sameBpAs(snap.assessments, p.id, v.sbp, v.dbp, now, P);
          const who = snap.persons.find((x) => x.id === same?.personId);
          return (
            <>
              {same && who && (
                <div className="panel warn stack" data-testid="same-bp">
                  <b>血壓 {v.sbp}/{v.dbp} 和 {who.code} {who.name}（{hhmm(same.at)}）完全相同，可能是儀器上還沒更新的數字。</b>
                  <button type="button" className="btn" onClick={() => setBpOk(`${v.sbp}/${v.dbp}`)}>這是他剛量的，沒錯</button>
                </div>
              )}
              <Verdict v={v} unseen={unseen} stale={Boolean(same)} outcome={assess({ kind, vitals: v, prior: priorOf(person), locked: isLocked(person), rounds: info.completedRounds, prevHr, at: now }, P)} onDecide={decide} />
            </>
          );
        }}
      />
    </div>
  );
}

function Verdict({ v, unseen, stale, outcome: o, onDecide }: {
  v: Vitals; unseen: VitalField[]; stale: boolean; outcome: ReturnType<typeof assess>;
  onDecide: (gate: Gate, suggested: Gate | undefined, v: Vitals, to?: 'MEDICAL' | 'COOLING') => void;
}) {
  const system = gateOf(o);
  // 照片沒把握的數字核對過，才給可入室
  const suggested = system === 'GO' && (unseen.length || stale) ? undefined : system;
  const failed = o.release?.failed.map((i) => `${i.label} ${i.value}（須 ${i.criterion}）`) ?? [];
  const missing = o.release?.missing.map((i) => i.label) ?? [];
  const to = o.toStatus !== 'MEDICAL' ? o.referral : undefined;
  const text = suggested === 'GO' ? '✓ 符合放行條件'
    : suggested === 'NO' ? `✕ ${o.reasons.join('、')} → ${o.result === 'RED' ? '紅色流程' : STATUS_LABEL[o.toStatus]}`
      : suggested === 'HOLD' ? `⏸ ${failed.join('、')}`
        : stale && !missing.length ? '請先確認血壓是剛量的'
        : unseen.length && !missing.length ? '請先核對標示的數字'
          : `${failed.length ? `${failed.join('、')}。` : ''}尚缺${missing.length > 3 ? ` ${missing.length} 項` : `：${missing.join('、')}`}`;
  const sub: Record<Gate, string> = {
    GO: '列入名單',
    HOLD: `${hhmm(suggested === 'HOLD' ? o.patch.recheckAt ?? 0 : Date.now() + P.release.recheckMin * 60_000)} 重測`,
    NO: suggested === 'NO' ? (o.result === 'RED' ? '啟動紅色流程' : `轉${STATUS_LABEL[o.toStatus]}`) : '轉醫療評估',
  };
  return (
    <>
      <ReleaseItems outcome={o} />
      <div className="foot">
        <div className={`verdict m-${suggested ?? 'NEW'}`} data-testid="verdict" data-gate={suggested ?? 'NEW'}><b>{text}</b></div>
        {to && <button type="button" className="btn sm" onClick={() => onDecide('HOLD', suggested, v, to)}>✕ 不等重測，直接轉{STATUS_LABEL[to]}</button>}
        <div className="grid3">
          {(['GO', 'HOLD', 'NO'] as const).map((g) => (
            <button key={g} type="button" className={`btn gate b-${g} ${suggested === g ? 'on' : ''}`} disabled={!canDecide(suggested, g)} onClick={() => onDecide(g, suggested, v)}>
              <span>{GATE[g].mark} {GATE[g].label}</span><small>{sub[g]}</small>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/** 分隊與姓名的修改欄，量測頁與編組頁共用 */
export function IdentityFields({ p }: { p: Person }) {
  const { run } = useApp();
  const [name, setText] = useState(p.name ?? '');
  useEffect(() => setText(p.name ?? ''), [p.name]);
  const save = () => { if (name.trim() !== (p.name ?? '')) void run(() => setName(p.id, name)); };
  const units: string[] = [...UNITS];
  if (!units.includes(p.unit)) units.unshift(p.unit);
  return (
    <form className="grid2" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <label className="field">分隊
        <select value={p.unit} aria-label={`${p.code} 分隊`} onChange={(e) => run(() => changeUnit(p.id, e.target.value))}>
          {units.map((u) => <option key={u}>{u}</option>)}
        </select>
      </label>
      <label className="field">姓名
        <input value={name} aria-label={`${p.code} 姓名`} maxLength={20} autoComplete="off" enterKeyHint="done" onChange={(e) => setText(e.target.value)} onBlur={save} />
      </label>
      {p.unsure && p.name && <button type="button" className="btn primary wide2" onClick={() => run(() => confirmName(p.id))}>正確，確認</button>}
    </form>
  );
}

/** 替既有的人補拍頭盔 */
export function RephotoPage({ id }: { id: string }) {
  const { people, back, run, notify } = useApp();
  const p = people.find((i) => i.person.id === id)?.person;
  if (!p) return null;
  return (
    <div className="page">
      <Title onBack={back}>{p.code} 拍頭盔</Title>
      <Finder label="拍頭盔" hint="讓分隊與姓名填滿框內，盡量正面、不反光" onShot={async (s) => {
        if (!(await run(async () => { await setPhoto(p.id, s.thumb); return true; }))) return;
        if (!p.name) void recognise(p.id, s.pixels);
        back();
        notify(`${p.code} 已更新照片`);
      }} />
    </div>
  );
}
