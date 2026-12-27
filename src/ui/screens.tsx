import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { ENTRY_ROLE } from '../config/units';
import * as act from '../db/actions';
import { db } from '../db/db';
import type { Alert } from '../engine/alerts';
import { assessQueue, byUrgency, dispatchList, readyExpiresAt, teamsOf, effectiveAssessments, type PersonInfo } from '../engine/people';
import { codesText, insideTeams } from '../engine/scale';
import { COOL_DOWN_TIP, hydrationText, protocolTable, STATUS_LABEL } from '../engine/text';
import { clock, elapsed, hhmm, MIN, wholeMin } from '../engine/time';
import { type CoolingMethod, type IncidentType, type Status } from '../engine/types';
import { heatLoad } from '../engine/heat';
import { lineShareUrl, reportText } from '../engine/logistics';
import { OCR_MB, prepareOcr, useOcr } from '../ocr/client';
import { IdentityFields } from './gate';
import { AssessmentLine, Gone } from './assess';
import { display, FIELD_LABEL, parse } from './form';
import { useApp } from './context';
import { beep, copyText, unlockAudio, type View } from './hooks';
import { Face, HeatTag, Keypad, matches, More, RolePicker, SearchBox, StatusChip, timerOf, Title, UnitFilter, UnitPicker } from './parts';

export const needsDecon = (types: IncidentType[]) => types.includes('化學') || types.includes('工廠');
export const Decon = () => {
  const { snap } = useApp();
  return needsDecon(snap.incident.type) ? (
    <div className="panel warn"><b>工廠或化學火災：人員先除污，再進脫裝區與 Rehab 站。</b></div>
  ) : null;
};

const ALERT_VIEW: Record<Exclude<Alert['kind'], 'EMERGENCY'>, View> = {
  WORK_OVERTIME: { v: 'people', status: 'WORKING' },
  ARRIVED_OVERDUE: { v: 'screen' },
  COOLING_OVERDUE: { v: 'people', status: 'COOLING' },
  MEDICAL_OVERDUE: { v: 'people', status: 'MEDICAL' },
  NON_ENTRY_OVERDUE: { v: 'people' },
  ASSESS_DUE: { v: 'check', queue: true },
  READY_EXPIRING: { v: 'dispatch' },
  SUPPLY_RED: { v: 'supply' },
  SUPPLY_LOW: { v: 'supply' },
  STATION_REVIEW: { v: 'site' },
};

export function Alerts({ alerts, alarm }: { alerts: Alert[]; alarm: React.ReactNode }) {
  const { go, openEmergency } = useApp();
  if (!alerts.length && !alarm) return null;
  return (
    <section className="stack" aria-label="警示">
      {alerts.map((a) => (
        <button
          key={a.kind} type="button" className={`alert ${a.loud ? 'crit' : 'warn'}`} data-kind={a.kind}
          onClick={() => (a.kind === 'EMERGENCY' ? openEmergency(a.personIds[0]!) : go(ALERT_VIEW[a.kind]))}
        >{a.text}</button>
      ))}
      {alarm}
    </section>
  );
}

/** 每種狀態的下一步，名單與個人頁共用 */
export function NextStep({ i }: { i: PersonInfo }) {
  const { go, run, openEmergency } = useApp();
  const { id, code } = i.person;
  const b = (label: string, onClick: () => void, primary = true) => (
    <button type="button" className={`btn ${primary ? 'primary' : ''}`} onClick={onClick}>{label}</button>
  );
  switch (i.status) {
    case 'UNASSESSED': return b('量測', () => go({ v: 'check', id }), i.person.recheckAt === undefined || i.overdue);
    case 'READY': return b('入室', () => void run(() => act.dispatchPersons([id]), `${code} 已入室`));
    case 'WORKING': return b('到站', async () => { if (await run(() => act.arrivePersons([id]), `${code} 到站`)) go({ v: 'screen', first: id }); });
    case 'ARRIVED': return b('快篩', () => go({ v: 'screen', first: id }));
    case 'COOLING': return b('重測', () => go({ v: 'recheck', id }));
    case 'RESTING': return b('量測', () => go({ v: 'check', id }), i.overdue);
    case 'MEDICAL': if (i.overdue) return b('監測', () => go({ v: 'observe', id })); return b('評估結果', () => go({ v: 'person', id }));
    case 'EMERGENCY': return <button type="button" className="btn danger" onClick={() => openEmergency(id)}>開啟流程</button>;
    case 'OUT': return null;
  }
}

function PersonCard({ i }: { i: PersonInfo }) {
  const { now, go } = useApp();
  const t = timerOf(i, now);
  return (
    <article className={`pcard ${i.overdue ? 'over' : ''}`} data-code={i.person.code}>
      <button type="button" className="open" onClick={() => go({ v: 'person', id: i.person.id })}>
        <Face id={i.person.id} code={i.person.code} />
        <span className="code">{i.person.code}</span>{i.person.name && <b>{i.person.name} </b>}<StatusChip status={i.status} />
        <br />
        <b className="num" style={{ fontSize: '1.5rem' }}>{t.value}</b> <span className="muted">{t.label}</span>
        <br />
        <span className="muted">{i.person.team ? `第 ${i.person.team} 組　` : ''}已完成 {i.completedRounds} 輪　{i.person.role}</span>
        {i.person.unsure && <><br /><span className="tag">姓名請確認</span></>}
        {i.backfilled && <><br /><span className="tag">未經進場前評估</span></>}
        {i.person.hadEmergency && <><br /><HeatTag show /></>}
        {i.lowAir && <><br /><span className="tag">殘壓早響：優先評估</span></>}
        {i.overdue && i.status !== 'WORKING' && <><br /><span className="tag">時間到，未評估</span></>}
        {i.overdue && i.status === 'WORKING' && <><br /><span className="tag">作業逾時</span></>}
      </button>
      <NextStep i={i} />
    </article>
  );
}

export function People({ status, alerts, alarm }: { status?: string; alerts: Alert[]; alarm: React.ReactNode }) {
  const { people, go } = useApp();
  const [unit, setUnit] = useState('');
  const [q, setQ] = useState('');
  const [wall, setWall] = useState(false);
  const units = [...new Set(people.map((i) => i.person.unit))];
  const count = (s: Status) => people.filter((i) => i.status === s).length;
  const statuses = (Object.keys(STATUS_LABEL) as Status[]).filter((s) => count(s) || s === status);
  const list = people.filter((i) => (!unit || i.person.unit === unit) && (!status || i.status === status) && matches(i, q)).sort(byUrgency);
  const due = assessQueue(people).length;
  return (
    <div className="page">
      <Alerts alerts={alerts} alarm={alarm} />
      <div className="grid3">
        <button type="button" className="btn primary" disabled={!count('WORKING')} onClick={() => go({ v: 'arrive' })}>🚪 出火場</button>
        <button type="button" className="btn primary" disabled={!count('ARRIVED')} onClick={() => go({ v: 'screen' })}>快篩 {count('ARRIVED')} 人</button>
        <button type="button" className="btn primary" disabled={!due} onClick={() => go({ v: 'check', queue: true })}>量測 {due} 人</button>
      </div>
      {!wall && !q && (!status || status === 'WORKING') && <InsideBoard unit={unit} />}
      <section className="card stack">
        <h2>人員 {people.length} 人</h2>
        <div className="scroller" role="group" aria-label="狀態篩選">
          <button type="button" className="btn sm" aria-pressed={!status} onClick={() => go({ v: 'people' }, true)}>全部</button>
          {statuses.map((s) => (
            <button key={s} type="button" className="btn sm" data-status={s} aria-pressed={status === s} onClick={() => go({ v: 'people', status: s }, true)}>{STATUS_LABEL[s]} {count(s)}</button>
          ))}
        </div>
        <UnitFilter units={units} value={unit} onChange={setUnit} count={(u) => people.filter((i) => i.person.unit === u && (!status || i.status === status)).length} />
        {people.length > 0 && (
          <div className="row nowrap">
            <div className="grow"><SearchBox value={q} onChange={setQ} /></div>
            <button type="button" className="btn sm" aria-pressed={wall} onClick={() => setWall(!wall)}>照片牆</button>
          </div>
        )}
      </section>
      {list.length === 0 && <div className="empty">沒有符合的人員</div>}
      {wall ? (
        <div className="wall" data-testid="wall">
          {list.map((i) => (
            <button key={i.person.id} type="button" className="btn" onClick={() => go({ v: 'person', id: i.person.id })}>
              <Face id={i.person.id} code={i.person.code} large /><b>{i.person.code} {i.person.name}</b><StatusChip status={i.status} />
            </button>
          ))}
        </div>
      ) : <div className="people"><More list={list} first={P.ui.longList}>{(i) => <PersonCard key={i.person.id} i={i} />}</More></div>}
    </div>
  );
}

/** 火場內依小組列出，最早該出來的在前；一鍵整組到站 */
function InsideBoard({ unit }: { unit: string }) {
  const { people, now, go, run } = useApp();
  const teams = insideTeams(people, now, P).filter((t) => !unit || t.unit === unit);
  if (!teams.length) return null;
  return (
    <section className="card stack" aria-label="火場內">
      <h2>🔥 火場內 <span className="muted">{teams.reduce((n, t) => n + t.members.length, 0)} 人，{teams.length} 組</span></h2>
      {teams.map((t) => (
        <div key={t.key} className={`team ${t.overdue ? 'over' : ''}`} data-team={t.key}>
          <span>
            <b>{t.unit}{t.no ? ` 第 ${t.no} 組` : ' 未編組'}</b> {t.members.length} 人<br />
            <b className="num big">{clock(elapsed(t.inAt, now))}</b> <span className={t.overdue ? 'why' : 'muted'}>{t.overdue ? '逾時，請通知出場' : `${hhmm(t.dueAt)} 該出來`}</span><br />
            <span className="muted">{codesText(t.members.map((i) => i.person.code))}</span>
          </span>
          <button type="button" className="btn primary" onClick={async () => { if (await run(() => act.arrivePersons(t.members.map((i) => i.person.id)), `${t.unit} ${t.members.length} 人到站`)) go({ v: 'screen' }); }}>整組到站</button>
        </div>
      ))}
    </section>
  );
}

export function Dispatch() {
  const { people, now, go, back, run, notify } = useApp();
  const [picked, setPicked] = useState<string[]>([]);
  const list = dispatchList(people, now);
  const chosen = list.filter((i) => picked.includes(i.person.id)).map((i) => i.person.id);
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const teams = teamsOf(people).filter((t) => t.members.some((i) => i.status === 'READY'));
  const text = `可入室 ${list.length} 人：${codesText(list.map((i) => i.person.code))}`;
  const units = [...new Set(list.map((i) => i.person.unit))];
  const flip = (ids: string[]) => setPicked(ids.every((id) => picked.includes(id)) ? picked.filter((x) => !ids.includes(x)) : [...new Set([...picked, ...ids])]);
  const idsOf = (u?: string) => list.filter((i) => !u || i.person.unit === u).map((i) => i.person.id);
  return (
    <div className="page">
      <Title onBack={back}>入室：可入室 {list.length} 人</Title>
      <p className="muted">依輪次少、累積作業短、休息長排序。評估後 {P.timing.readyValidMin} 分鐘內有效。</p>
      {list.length === 0 ? <p>目前沒有符合放行條件的人。</p> : (
        <button type="button" className="btn block" onClick={async () => notify((await copyText(text)) ? '已複製名單' : '無法複製')}>複製名單</button>
      )}
      {teams.length > 0 && (
        <section className="card stack">
          <h2>整組入室</h2>
          {teams.map((t) => {
            const wait = t.members.filter((i) => i.status !== 'READY');
            const ids = t.members.map((i) => i.person.id);
            const on = t.ready && ids.every((id) => picked.includes(id));
            return (
              <button
                key={t.key} type="button" className="btn quiet" aria-pressed={on} disabled={!t.ready}
                onClick={() => setPicked(on ? picked.filter((x) => !ids.includes(x)) : [...new Set([...picked, ...ids])])}
              >
                {t.unit} 第 {t.no} 組 {t.members.length} 人{t.ready ? '，全員可入室' : `，還差 ${wait.map((i) => `${i.person.code}（${STATUS_LABEL[i.status]}）`).join('、')}`}
              </button>
            );
          })}
        </section>
      )}
      {list.length > 1 && (
        <div className="scroller" role="group" aria-label="一次選多人">
          <button type="button" className="btn sm" aria-pressed={idsOf().every((id) => picked.includes(id))} onClick={() => flip(idsOf())}>全選 {list.length} 人</button>
          {units.length > 1 && units.map((u) => <button key={u} type="button" className="btn sm" aria-pressed={idsOf(u).every((id) => picked.includes(id))} onClick={() => flip(idsOf(u))}>{u} {idsOf(u).length}</button>)}
        </div>
      )}
      <div className="people">
        {list.map((i) => {
          const on = picked.includes(i.person.id);
          return (
            <button key={i.person.id} type="button" className="btn quiet pick" aria-pressed={on} onClick={() => toggle(i.person.id)}>
              <span className="box" aria-hidden>{on ? '✓' : ''}</span>
              <span>
                <Face id={i.person.id} code={i.person.code} />
                <b style={{ fontSize: '1.3125rem' }}>{i.person.code} {i.person.name}</b>　{i.person.team ? `第 ${i.person.team} 組` : i.person.role}<br />
                {i.person.hadEmergency && <><b>曾熱急症，請留意</b><br /></>}
                {i.completedRounds === 0
                  ? <b>首次進場，請留意</b>
                  : `已 ${i.completedRounds} 輪，累積作業 ${wholeMin(i.workMs)} 分，休息 ${wholeMin(elapsed(i.person.restStartedAt ?? now, now))} 分`}
                <br /><span className="muted num">{hhmm(readyExpiresAt(i.person, P))} 到期</span>
                {i.completedRounds + 1 >= P.work.considerSwapFromRound && <><br /><b>第 {i.completedRounds + 1} 輪：考慮換人</b></>}
              </span>
            </button>
          );
        })}
      </div>
      {list.length > 0 && (
        <div className="foot">
          <button
            type="button" className="btn primary block" disabled={!chosen.length}
            onClick={async () => { if (await run(() => act.dispatchPersons(chosen), `已入室 ${chosen.length} 人`)) go({ v: 'home' }, true); }}
          >{chosen.length ? `入室 ${chosen.length} 人` : '請選擇要入室的人'}</button>
        </div>
      )}
    </div>
  );
}

/** 整梯次到站：選分隊 → 預設全選 → 到站，接著連續快篩 */
export function Arrive() {
  const { people, now, go, back, run } = useApp();
  const working = people.filter((i) => i.status === 'WORKING');
  const units = [...new Set(working.map((i) => i.person.unit))];
  const [unit, setUnit] = useState<string | undefined>(units.length === 1 ? units[0] : undefined);
  const [off, setOff] = useState<string[]>([]);
  const list = working.filter((i) => i.person.unit === unit).sort(byUrgency);
  const ids = list.map((i) => i.person.id).filter((id) => !off.includes(id));
  const teams = [...new Set(list.map((i) => i.person.team ?? 0))].sort((a, b) => a - b);
  return (
    <div className="page">
      <Title onBack={back}>出火場，到 Rehab 站</Title>
      <Decon />
      {working.length === 0 && <p>目前沒有作業中的人。</p>}
      <div className="grid2" role="group" aria-label="分隊">
        {units.map((u) => (
          <button key={u} type="button" className="btn quiet" aria-pressed={unit === u} onClick={() => { setUnit(u); setOff([]); }}>
            {u} {working.filter((i) => i.person.unit === u).length} 人
          </button>
        ))}
      </div>
      {teams.length > 1 && (
        <div className="grid3" role="group" aria-label="小組">
          {teams.map((t) => (
            <button key={t} type="button" className="btn quiet" onClick={() => setOff(list.filter((i) => (i.person.team ?? 0) !== t).map((i) => i.person.id))}>
              {t ? `只選 ${t} 組` : '只選未編組'}
            </button>
          ))}
        </div>
      )}
      <div className="people">
        {list.map((i) => {
          const on = !off.includes(i.person.id);
          return (
            <button
              key={i.person.id} type="button" className="btn quiet pick" aria-pressed={on}
              onClick={() => setOff(on ? [...off, i.person.id] : off.filter((x) => x !== i.person.id))}
            >
              <span className="box" aria-hidden>{on ? '✓' : ''}</span>
              <span><Face id={i.person.id} code={i.person.code} /><b style={{ fontSize: '1.3125rem' }}>{i.person.code}</b>　<span className="num">作業 {timerOf(i, now).value}</span></span>
            </button>
          );
        })}
      </div>
      {unit && (
        <div className="foot">
          <button
            type="button" className="btn primary block" disabled={!ids.length}
            onClick={async () => { if (await run(() => act.arrivePersons(ids), `${ids.length} 人到站`)) go({ v: 'screen' }, true); }}
          >{ids.length} 人到站，開始快篩</button>
        </div>
      )}
    </div>
  );
}

/** §4.4 現場氣溫與濕度 → 不適程度。只作提示，不改變放行條件。 */
export function EnvPage() {
  const { snap, back, run } = useApp();
  const [digits, setDigits] = useState({ airC: '', rh: '' });
  const [active, setActive] = useState<'airC' | 'rh'>('airC');
  const [sun, setSun] = useState(false);
  const airC = parse('airC', digits.airC, P);
  const rh = parse('rh', digits.rh, P);
  const h = airC !== undefined && rh !== undefined ? heatLoad(airC, rh, P, sun) : undefined;
  return (
    <div className="page">
      <Title onBack={back}>氣溫與濕度</Title>
      <div className="grid3">
        {(['airC', 'rh'] as const).map((f) => (
          <button key={f} type="button" className="tile" aria-pressed={active === f} onClick={() => setActive(f)}>
            {FIELD_LABEL[f]}<b>{display(f, digits[f])}</b>
          </button>
        ))}
        <button type="button" className="btn quiet" aria-pressed={sun} onClick={() => setSun(!sun)}>陽光直射{sun && ' ✓'}</button>
      </div>
      <Keypad
        value={digits[active]} onChange={(v) => setDigits({ ...digits, [active]: v })}
        onNext={() => setActive(active === 'airC' ? 'rh' : 'airC')} nextLabel={active === 'airC' ? '濕度' : '氣溫'}
      />
      <p className="muted">只作情境提示。天氣涼不會放寬個人放行條件。</p>
      <div className="foot">
      {h && (
        <div className="panel warn" data-testid="env-level">
          {h.applicable ? (
            <><b style={{ fontSize: '1.5rem' }}>不適程度：{h.level}</b>{h.action && <p><b>{h.action}</b></p>}
              <p>熱指數 {h.heatIndexC!.toFixed(1)}°C，加防護服{sun && '與日照'}修正後 {h.withGearC!.toFixed(1)}°C</p></>
          ) : <b>熱指數不適用。密閉空間與消防衣內仍可能過熱。</b>}
        </div>
      )}
        <button
          type="button" className="btn primary block" disabled={!h}
          onClick={async () => { if (await run(() => act.addEnv(snap.incident.id, airC!, rh!, sun), '已記錄氣溫與濕度')) back(); }}
        >{h ? '記錄' : '氣溫輸入三個數字，例如 320'}</button>
      </div>
    </div>
  );
}

/** 時:分 → 時間戳。未填就是現在；晚於現在者視為前一天 */
function timeOf(text: string): number {
  if (!text) return Date.now();
  const [h, m] = text.split(':').map(Number);
  const d = new Date();
  d.setHours(h!, m!, 0, 0);
  if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
  return d.getTime();
}

const TEAM_SIZES = [0, 2, 3, 4, 5];
const PRESETS = [1, 2, 4, 6, 12];
const MAX_BATCH = 30;

export function AddPeople() {
  const { snap, back, run } = useApp();
  const [unit, setUnit] = useState('');
  const [role, setRole] = useState<string>(ENTRY_ROLE);
  const [count, setCount] = useState(1);
  const [arrived, setArrived] = useState('');
  const [teamSize, setTeamSize] = useState(0);
  const [inside, setInside] = useState(false);
  const [since, setSince] = useState('');
  return (
    <div className="page">
      <Title onBack={back}>人員建檔</Title>
      <p className="muted">所有到場人員都要建檔，包含司機、幕僚與前進指揮所。代號自動產生，姓名可不填。</p>
      <section className="card stack"><h2>分隊</h2><UnitPicker value={unit} onChange={setUnit} /></section>
      <section className="card stack"><h2>類別</h2><RolePicker value={role} onChange={setRole} /></section>
      <section className="card stack">
        <h2>人數</h2>
        <div className="row">
          <button type="button" className="btn" aria-label="減 1 人" onClick={() => setCount(Math.max(1, count - 1))}>−</button>
          <b className="big grow" style={{ textAlign: 'center' }}>{count}</b>
          <button type="button" className="btn" aria-label="加 1 人" onClick={() => setCount(Math.min(MAX_BATCH, count + 1))}>＋</button>
        </div>
        <div className="grid3">
          {PRESETS.map((n) => <button key={n} type="button" className="btn quiet" aria-pressed={count === n} onClick={() => setCount(n)}>{n} 人</button>)}
        </div>
      </section>
      <section className="card stack">
        <h2>分組</h2>
        <div className="grid3">
          {TEAM_SIZES.map((n) => <button key={n} type="button" className="btn quiet" aria-pressed={teamSize === n} onClick={() => setTeamSize(n)}>{n ? `每組 ${n} 人` : '不分組'}</button>)}
        </div>
      </section>
      <section className="card stack">
        <h2>現在在哪裡</h2>
        <div className="grid2">
          <button type="button" className="btn quiet" aria-pressed={!inside} onClick={() => setInside(false)}>還沒進火場</button>
          <button type="button" className="btn quiet" aria-pressed={inside} onClick={() => setInside(true)}>已在火場內</button>
        </div>
        {inside && (
          <>
            <div className="panel warn"><b>補登為作業中，並標示「未經進場前評估」。</b>只用在開站前就已進去的人，出來後先快篩。</div>
            <label className="field"><b>大約幾點進去</b>
              <input type="time" aria-label="進場時間" value={since} onChange={(e) => setSince(e.target.value)} />
            </label>
          </>
        )}
      </section>
      <label className="card field">
        <b>到場時間</b>
        <span className="muted">未填就是現在。比 Rehab 站早到的人請填實際時間。</span>
        <input type="time" aria-label="到場時間" value={arrived} onChange={(e) => setArrived(e.target.value)} />
      </label>
      <div className="foot">
        <button
          type="button" className="btn primary block" disabled={!unit}
          onClick={async () => {
            const ok = await run(() => act.addPersons(snap.incident.id, {
              unit, role, count, arrivedSceneAt: timeOf(arrived), teamSize: teamSize || undefined, insideSince: inside ? timeOf(since) : undefined,
            }), `${unit} 已建檔 ${count} 人`);
            if (ok) back();
          }}
        >{unit ? `建檔 ${unit} ${count} 人` : '請選分隊'}</button>
      </div>
    </div>
  );
}

const COOL_METHODS: { method: CoolingMethod; how: string }[] = [
  { method: '灑水吹風', how: '脫上半身消防衣，全身淋濕，用工業電扇吹；沒有電扇用排煙機。' },
  { method: '大風扇', how: '脫上半身消防衣，坐在大風扇前直吹。' },
  { method: '冷氣救護車', how: '脫上半身消防衣，進開冷氣的救護車。不要占用待命後送的那一台。' },
  { method: '前臂浸泡', how: `坐折疊椅，雙前臂泡入冰水桶 ${P.cooling.forearmMin} 分鐘；只需脫半裝。可與吹風並用。` },
  { method: '冰敷', how: '備援：頸部、腋下、鼠蹊。效果較差，不可取代前兩項；避免冰塊直接接觸皮膚。' },
];

export function PersonPage({ id }: { id: string }) {
  const { people, snap, photos, now, go, back, run, confirm, openEmergency } = useApp();
  const i = people.find((x) => x.person.id === id);
  const [name, setName] = useState(i?.person.name ?? '');
  const [since, setSince] = useState('');
  if (!i) return <Gone />;
  const { person, status } = i;
  const t = timerOf(i, now);
  const history = effectiveAssessments(snap.assessments.filter((a) => a.personId === id)).reverse();
  const cools = snap.coolings.filter((c) => c.personId === id && c.endAt === undefined);
  const lastTemp = history.find((a) => a.temp !== undefined)?.temp;
  return (
    <div className="page">
      <Title onBack={back}>{person.code} {person.name} <StatusChip status={status} /></Title>
      <div className="cols">
        <div className="stack">
          <section className="card stack">
            <div className="row"><Face id={id} code={person.code} large /><button type="button" className="btn quiet" onClick={() => go({ v: 'rephoto', id })}>{photos[id] ? '重拍頭盔' : '拍頭盔'}</button></div>
            <div><span className="big">{t.value}</span> <span className="muted">{t.label}</span></div>
            <dl className="kv">
              <dt>分隊、類別</dt><dd>{person.unit}、{person.role}</dd>
              <dt>到場</dt><dd>{hhmm(person.arrivedSceneAt)}</dd>
              <dt>已完成輪次</dt><dd>{i.completedRounds} 輪，累積作業 {wholeMin(i.workMs)} 分</dd>
            </dl>
            {person.hadEmergency && (
              <div className="panel red">
                <b>曾熱急症{person.emergencyClearedAt ? `，${hhmm(person.emergencyClearedAt)} 解除` : status === 'OUT' ? '，已送醫，本案不可再入室' : ''}</b>
              </div>
            )}
            {status === 'MEDICAL' ? (
              <>
                <button type="button" className="btn primary" onClick={() => go({ v: 'observe', id })}>記錄生命徵象</button>
                <p>救護人員評估後：</p>
                <div className="grid2">
                  <button type="button" className="btn" onClick={() => run(() => act.medicalDecision(id, 'RESTING'), `${person.code} 回休息補水`)}>回休息補水</button>
                  <button type="button" className="btn" onClick={() => run(() => act.medicalDecision(id, 'OUT'), `${person.code} 停止出勤`)}>停止出勤或送醫</button>
                </div>
              </>
            ) : <NextStep i={i} />}
            {person.recheckAt && (status === 'RESTING' || status === 'UNASSESSED') && <div className="panel warn"><b>{COOL_DOWN_TIP}</b></div>}
            {status === 'RESTING' && <div className="panel info">{hydrationText(P)}</div>}
            {(status === 'WORKING' || status === 'ARRIVED') && (
              <button
                type="button" className="btn quiet" aria-pressed={i.lowAir}
                onClick={() => run(() => act.setLowAir(id, !i.lowAir), i.lowAir ? '已取消殘壓早響標記' : '已標記殘壓早響')}
              >殘壓警報比同梯次早響</button>
            )}
            {status === 'UNASSESSED' && i.completedRounds === 0 && (
              <details>
                <summary>其實已在火場內</summary>
                <div className="stack">
                  <label className="field">大約幾點進去（未填就是現在）
                    <input type="time" value={since} onChange={(e) => setSince(e.target.value)} />
                  </label>
                  <button type="button" className="btn" onClick={() => run(() => act.registerInside(id, timeOf(since)), `${person.code} 已補登為作業中`)}>補登為作業中</button>
                </div>
              </details>
            )}
            {i.backfilled && <div className="panel warn"><b>開站前已在火場內，未經進場前評估。</b></div>}
            {status === 'READY' && <button type="button" className="btn" onClick={() => go({ v: 'check', id })}>重新量測</button>}
          </section>
          {status === 'COOLING' && (
            <section className="card stack">
              <h2>降溫方式</h2>
              {lastTemp !== undefined && lastTemp > P.cooling.immersionAboveC && (
                <div className="panel warn"><b>體溫超過 {P.cooling.immersionAboveC.toFixed(1)}°C：可考慮冷水浸泡或冷卻毯。</b></div>
              )}
              {COOL_METHODS.map(({ method, how }) => {
                const on = cools.find((c) => c.method === method);
                return (
                  <div key={method} className="stack">
                    <button
                      type="button" className="btn quiet num" aria-pressed={Boolean(on)}
                      onClick={() => run(() => (on ? act.stopCooling(on.id) : act.startCooling(id, method)), on ? `結束${method}` : `開始${method}`)}
                    >{on ? `${method}中 ${clock(elapsed(on.startAt, now))}，按下結束` : `開始${method}`}</button>
                    <p className="muted">{how}</p>
                  </div>
                );
              })}
            </section>
          )}
          {status !== 'EMERGENCY' && !(status === 'OUT' && person.hadEmergency && !person.emergencyClearedAt) && (
            <button type="button" className="btn danger block" onClick={async () => { const e = await run(() => act.declareEmergency(id, Date.now())); if (e) openEmergency(id); }}>
              轉熱急症，啟動紅色流程
            </button>
          )}
        </div>
        <div className="stack">
          <section className="card">
            <h2>評估紀錄</h2>
            {history.length === 0 && <p className="muted">尚無評估。</p>}
            <ul>{history.map((a) => <AssessmentLine key={a.id} a={a} person={i} onCorrect={() => go({ v: 'correct', id: a.id })} />)}</ul>
          </section>
          <form className="card field" onSubmit={(e) => { e.preventDefault(); void run(() => act.setName(id, name), '姓名已更新'); }}>
            <label htmlFor="name"><b>姓名</b></label>
            <input id="name" value={name} maxLength={20} autoComplete="off" onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn" disabled={name.trim() === (person.name ?? '')}>儲存姓名</button>
          </form>
          {!['WORKING', 'EMERGENCY', 'OUT', 'MEDICAL'].includes(status) && (
            <button
              type="button" className="btn quiet block"
              onClick={async () => {
                if (await confirm({ title: `${person.code} 本案停止出勤？`, body: '確認後不再列入可入室。', ok: '停止出勤' })) {
                  await run(() => act.markOut(id), `${person.code} 停止出勤`);
                }
              }}
            >本案停止出勤</button>
          )}
        </div>
      </div>
    </div>
  );
}

/** 編組與姓名：讓代號對得上人 */
export function Roster() {
  const { people, snap, back, run } = useApp();
  const units = [...new Set(people.map((i) => i.person.unit))];
  const [unit, setUnit] = useState(units[0] ?? '');
  const list = people.filter((i) => i.person.unit === unit).sort((a, b) => Number(Boolean(b.person.unsure)) - Number(Boolean(a.person.unsure)) || a.person.code.localeCompare(b.person.code, 'zh-Hant', { numeric: true }));
  return (
    <div className="page">
      <Title onBack={back}>編組與姓名</Title>
      <p className="muted">姓名可只填姓或綽號，讓代號對得上人。回報與分享文字不會帶出姓名。</p>
      <div className="scroller">{units.map((u) => <button key={u} type="button" className="btn quiet" aria-pressed={unit === u} onClick={() => setUnit(u)}>{u}</button>)}</div>
      {list.length > 1 && (
        <section className="card stack">
          <h2>{unit} {list.length} 人一次編組 <span className="muted small">依代號順序</span></h2>
          <div className="grid4">
            {[2, 3, 4, 5].map((n) => <button key={n} type="button" className="btn sm" onClick={() => run(() => act.autoTeam(snap.incident.id, unit, n), `${unit} 每 ${n} 人一組`)}>每 {n} 人</button>)}
          </div>
        </section>
      )}
      <div className="people">{list.map((i) => <RosterRow key={i.person.id} i={i} />)}</div>
    </div>
  );
}

function RosterRow({ i }: { i: PersonInfo }) {
  const { run } = useApp();
  const { id, code, team = 0, unsure } = i.person;
  return (
    <section className="card stack">
      <div className="row"><Face id={id} code={code} large /><b style={{ fontSize: '1.3125rem' }}>{code}</b>{unsure && <span className="tag">請確認</span>}</div>
      <IdentityFields p={i.person} />
      <div className="row">
        <span className="grow">{team ? `第 ${team} 組` : '未編組'}</span>
        <button type="button" className="btn" aria-label={`${code} 組別減`} disabled={!team} onClick={() => run(() => act.setTeam(id, team - 1))}>−</button>
        <button type="button" className="btn" aria-label={`${code} 組別加`} onClick={() => run(() => act.setTeam(id, team + 1))}>＋</button>
      </div>
    </section>
  );
}

export function Report() {
  const { snap, people, now, notify, go, run, confirm } = useApp();
  const text = reportText(snap, people, now, P);
  const { incident } = snap;
  const close = async () => {
    const active = people.filter((i) => ['WORKING', 'EMERGENCY', 'COOLING', 'ARRIVED', 'MEDICAL'].includes(i.status)).length;
    const ok = await confirm({
      title: '確定結案？',
      body: `${active ? `仍有 ${active} 人在作業、待篩檢、降溫或醫療中。` : ''}結案後無法再開啟此案。資料仍留在這台裝置，目前還不能匯出；照護紀錄依消防署指引應至少保存五年，請勿清除瀏覽器資料。`,
      ok: '結案', danger: active > 0,
    });
    if (ok) { await run(() => act.closeIncident(incident.id)); go({ v: 'event' }, true); }
  };
  return (
    <div className="page">
      <section className="card stack">
        <h2>📋 回報指揮官</h2>
        <pre className="report" data-testid="report">{text}</pre>
        <p className="muted">只含代號與人數，不含姓名和生命徵象。</p>
        <div className="grid2">
          <button type="button" className="btn primary" onClick={async () => notify((await copyText(text)) ? '已複製回報' : '無法複製')}>📋 複製</button>
          <a className="btn line" href={lineShareUrl(text)} target="_blank" rel="noopener noreferrer">LINE 回報</a>
        </div>
      </section>
      <section className="card stack">
        <h2>🔗 交接、多人同步</h2>
        <p className="muted">掃 QR Code，讓其他手機、平板看到同一個案件。</p>
        <button type="button" className="btn block" onClick={() => go({ v: 'sync' })}>多裝置同步</button>
      </section>
      <section className="card stack">
        <h2>🏁 結束</h2>
        <button type="button" className="btn block" onClick={() => go({ v: 'log' })}>事件紀錄</button>
        <button type="button" className="btn danger soft block" onClick={close}>案件結束</button>
      </section>
    </div>
  );
}

const PAGE_SIZE = 100;

export function Log() {
  const { snap, go } = useApp();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const events = useLiveQuery(
    async () => (await db.events.where('incidentId').equals(snap.incident.id).sortBy('at')).reverse(),
    [snap.incident.id],
  );
  return (
    <div className="page">
      <Title onBack={() => go({ v: 'report' })}>事件紀錄</Title>
      <p className="muted">只新增，不能修改或刪除。只存在這台裝置。</p>
      <ul className="card log">
        {events?.slice(0, limit).map((e) => <li key={e.id}><b className="num">{hhmm(e.at)}</b><span>{e.action}{e.by && <small className="muted"> {e.by}</small>}</span></li>)}
      </ul>
      {events && events.length > limit && <button type="button" className="btn" onClick={() => setLimit(limit + PAGE_SIZE)}>顯示更早的紀錄</button>}
    </div>
  );
}

/** 進階設定：螢幕、文字辨識、警報與判定數值 */
export function AdvancedSettings() {
  const { wake } = useApp();
  const persisted = useLiveQuery(async () => (await navigator.storage?.persisted?.()) ?? false);
  const ocr = useOcr();
  const wakeText = { on: '已保持開啟', off: '未啟用，點一下畫面會再試', unsupported: '此裝置不支援，請調整系統的螢幕鎖定時間' }[wake];
  return (
    <details className="card">
      <summary>⚙ 進階設定</summary>
      <div className="stack">
        <div className="panel info stack">
          <span><b>文字辨識（頭盔、監視器）：</b>{ocr.status === 'ready' ? '已可離線使用' : ocr.status === 'loading' ? `準備中 ${ocr.percent}%` : `第一次使用會下載約 ${OCR_MB} MB。請在有 Wi-Fi 時先下載，之後離線可用。`}</span>
          {ocr.status !== 'ready' && <button type="button" className="btn" disabled={ocr.status === 'loading'} onClick={prepareOcr}>{ocr.status === 'failed' ? '下載失敗，再試一次' : '先下載文字辨識'}</button>}
          <span>照片只在這台裝置上辨識，不會送到外面的辨識服務。</span>
        </div>
        <button type="button" className="btn" onClick={() => { unlockAudio(); setTimeout(beep, 100); }}>🔔 測試警報聲與震動</button>
        <div className="panel warn"><b>請保持畫面開啟。</b>切到背景或鎖定螢幕時，無法保證會發出警報；計時不受影響。</div>
        <dl className="kv">
          <dt>螢幕</dt><dd>{wakeText}</dd>
          <dt>連線</dt><dd>底圖把所看的位置送給國土測繪中心；搜尋地點與查地址送給 Google。人員資料只有開啟同步時才送出，且先加密。</dd>
          <dt>本機儲存</dt><dd>{persisted ? '已設為持久保存' : '瀏覽器未保證持久保存，建議安裝到主畫面'}</dd>
        </dl>
        <h3>判定數值（{P.version}，{P.approved ? '已核定' : '未經核定'}）</h3>
        {protocolTable(P).map((g) => (
          <div key={g.group}>
            <h3>{g.group}</h3>
            <dl className="kv">{g.rows.map(([k, v]) => [<dt key={k}>{k}</dt>, <dd key={`${k}v`}>{v}</dd>])}</dl>
          </div>
        ))}
      </div>
    </details>
  );
}

export const defaultIncidentName = () => `未命名案件 ${hhmm(Date.now())}`;
export const muteLabel = (ms: number) => `已靜音，${Math.ceil(ms / MIN)} 分鐘後恢復`;
