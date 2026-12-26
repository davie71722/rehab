import { useEffect, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { ENTRY_ROLE } from '../config/units';
import {
  addDangerSign, cancelMistap, clearEmergency, identify, identifyNew, shiftCollapseTime, startCooling, stopCooling,
  toggleStep, transport, UNKNOWN_UNIT,
} from '../db/actions';
import { emergencyRecords, handoverText, nextRecordAt, stopAdvice } from '../engine/emergency';
import { effectiveAssessments } from '../engine/people';
import { clock, elapsed, hhmm, MIN } from '../engine/time';
import type { CoolingMethod, Emergency } from '../engine/types';
import { AssessmentLine, ObserveForm } from './assess';
import { useApp } from './context';
import { copyText } from './hooks';
import { Face, matches, RolePicker, SearchBox, StatusChip, Title, UnitPicker } from './parts';

const DANGER = ['嘔吐', '抽搐', '呼吸道無法維持', '心跳停止'] as const;

export function EmergencyView({ emergency: e, all, onSelect, onClose, alarm }: {
  emergency: Emergency;
  all: Emergency[];
  onSelect: (id: string) => void;
  onClose: () => void;
  alarm: React.ReactNode;
}) {
  const { snap, now, run, confirm, notify, go } = useApp();
  const [panel, setPanel] = useState<'identify' | 'record' | null>(null);
  // 指認或記錄後回到頂端，計時與降溫按鈕一定看得到
  useEffect(() => { document.querySelector('.overlay')?.scrollTo(0, 0); }, [panel]);
  const person = snap.persons.find((p) => p.id === e.personId)!;
  const { assessments: mine, coolings: cools } = emergencyRecords(e, snap);
  const ms = elapsed(e.startedAt, now);
  const goal = P.emergency.goalMin * MIN;
  const span = Math.max(goal * 1.25, ms);
  const unknown = person.unit === UNKNOWN_UNIT;
  const code = (id: string) => snap.persons.find((p) => p.id === id)?.code ?? '';

  if (panel === 'identify') return <Identify emergency={e} onDone={() => setPanel(null)} />;
  if (panel === 'record') {
    return (
      <div className="page">
        <Title onBack={() => setPanel(null)}>{person.code} 記錄</Title>
        <div className="panel red num"><b>倒下後 {clock(ms)}，計時繼續</b></div>
        <ObserveForm personId={person.id} onSaved={() => setPanel(null)} />
      </div>
    );
  }

  const advice = stopAdvice(mine, cools, now, P);
  const recordAt = nextRecordAt(e, mine, P);
  const recordDue = now >= recordAt;
  const handover = handoverText(person, e, mine, cools, now);

  const CoolButton = ({ method, start }: { method: CoolingMethod; start: string }) => {
    const running = cools.find((c) => c.method === method && c.endAt === undefined);
    const past = cools.filter((c) => c.method === method && c.endAt !== undefined);
    return (
      <>
        {past.length > 0 && <span className="muted">{past.map((c) => `${hhmm(c.startAt)}–${hhmm(c.endAt!)}`).join('、')}</span>}
        {running ? (
          <button type="button" className="btn primary block num" onClick={() => run(() => stopCooling(running.id), `結束${method}`)}>
            {method}進行中 {clock(elapsed(running.startAt, now))}，按下結束
          </button>
        ) : (
          <button type="button" className={`btn block ${method === '冰浴' ? 'primary' : ''}`} onClick={() => run(() => startCooling(person.id, method))}>{start}</button>
        )}
      </>
    );
  };
  const StepButton = ({ id }: { id: string }) => (
    <button type="button" className="btn block" aria-pressed={Boolean(e.steps[id])} onClick={() => run(() => toggleStep(e.id, id))}>
      {e.steps[id] ? `✓ ${hhmm(e.steps[id])} 完成` : '完成'}
    </button>
  );
  const steps = [
    { text: '呼叫 EMT-P 與救護車，通知現場指揮官', action: <StepButton id="1" /> },
    { text: '脫除裝備與衣物；如有化學暴露，同步沖洗除污', action: <StepButton id="2" /> },
    {
      text: '冰浴：全身泡冰水（充氣泳池＋冰塊水），攪動水流，保護呼吸道、全程有人扶住頭頸',
      action: null,
    },
    {
      text: '沒有冰浴時：全身持續淋水＋強風，不可等待器材',
      action: null,
    },
    {
      text: `每 ${P.emergency.recordEveryMin} 分鐘記錄體溫與意識`,
      action: (
        <button type="button" className={`btn block ${recordDue ? 'primary' : ''}`} onClick={() => setPanel('record')}>
          {recordDue ? '該記錄了：記錄體溫與意識' : `記錄體溫與意識（下次 ${hhmm(recordAt)}）`}
        </button>
      ),
    },
  ];

  return (
    <div className="page">
      {all.length > 1 && (
        <div className="grid2">
          {all.map((x) => (
            <button key={x.id} type="button" className="btn quiet num" aria-pressed={x.id === e.id} onClick={() => onSelect(x.id)}>
              {code(x.personId)} {clock(elapsed(x.startedAt, now))}
            </button>
          ))}
        </div>
      )}
      <h1 style={{ textAlign: 'center', fontSize: '1.75rem' }}>先降溫，再送醫</h1>
      <div className="cols">
        <div className="stack">
          <div className="timer" role="timer" data-testid="collapse-timer">{clock(ms)}</div>
          <div className="stack">
            <CoolButton method="冰浴" start="開始冰浴" />
            <CoolButton method="灑水吹風" start="開始淋水＋強風" />
          </div>
          {unknown ? (
            <button type="button" className="btn block" onClick={() => setPanel('identify')}>確認倒下的人是誰</button>
          ) : (
            <p className="row" style={{ justifyContent: 'center' }}><Face id={person.id} code={person.code} /><b style={{ fontSize: '1.375rem' }}>{person.code}</b>　{person.role}</p>
          )}
          <div>
            <div className="bar"><i style={{ width: `${(ms / span) * 100}%` }} /><u style={{ left: `${(goal / span) * 100}%` }} /></div>
            <div className="barlabel"><span style={{ left: `${(goal / span) * 100}%` }}>{P.emergency.goalMin} 分鐘目標</span></div>
          </div>
          <div className="row">
            <span className="grow num">倒下時間 {hhmm(e.startedAt)}</span>
            <button type="button" className="btn quiet" onClick={() => run(() => shiftCollapseTime(e.id, -1))}>早 1 分</button>
            <button type="button" className="btn quiet" onClick={() => run(() => shiftCollapseTime(e.id, 1))}>晚 1 分</button>
          </div>
          {alarm}
          {advice.text && (
            <div className={`panel ${advice.level === 'STOP' ? 'ok' : 'warn'}`} role="status" data-testid="stop-advice">
              <b style={{ fontSize: '1.375rem' }}>{advice.text}</b>
            </div>
          )}
          {advice.discuss && <div className="panel warn" role="status"><b>{advice.discuss}</b></div>}
          {e.dangerSigns.length > 0 && (
            <div className="panel red" role="status">
              <b>{e.dangerSigns.at(-1)!.sign}：離開冰浴，依既有急救流程處置</b>
            </div>
          )}
          <ol className="stack">
            {steps.map((s, i) => (
              <li key={s.text} className="card step">
                <span className="no">{i + 1}</span>
                <div className="stack"><p>{s.text}</p>{s.action}</div>
              </li>
            ))}
          </ol>
        </div>
        <div className="stack">
          <section className="card stack">
            <h2>出現以下情形：離開冰浴，依既有急救流程處置</h2>
            <div className="grid2">
              {DANGER.map((d) => (
                <button key={d} type="button" className="btn quiet" onClick={() => run(() => addDangerSign(e.id, d), `已記錄：${d}`)}>{d}</button>
              ))}
            </div>
          </section>
          <div className="panel info"><b>退燒藥對熱中暑無效。</b></div>
          {mine.length > 0 && (
            <section className="card">
              <h2>紀錄</h2>
              <ul>
                {effectiveAssessments(mine).reverse().map((a) => (
                  <AssessmentLine key={a.id} a={a} onCorrect={() => { onClose(); go({ v: 'correct', id: a.id }); }} />
                ))}
              </ul>
            </section>
          )}
          <section className="card stack">
            <h2>交班</h2>
            <pre data-testid="handover">{handover}</pre>
            <button type="button" className="btn block" onClick={async () => notify((await copyText(handover)) ? '已複製交班文字' : '無法複製，請長按文字選取')}>
              複製交班文字
            </button>
          </section>
          <button type="button" className="btn block" onClick={onClose}>收起，計時繼續</button>
          <button
            type="button" className="btn primary block"
            onClick={async () => {
              if (unknown) return setPanel('identify');
              if (await confirm({ title: `${person.code} 送醫？`, body: '紅色流程結束，本案停止出勤。請先複製交班文字。', ok: '確認送醫' })) {
                await run(() => transport(e.id));
              }
            }}
          >{unknown ? '送醫（請先確認是誰）' : '送醫，結束紅色流程'}</button>
          {!unknown && (
            <button
              type="button" className="btn quiet block"
              onClick={async () => {
                if (await confirm({
                  title: `解除 ${person.code} 的熱急症？`,
                  body: '會一直標示「曾熱急症」。先轉醫療評估，之後要休息滿並重新評估才可入室。', ok: '解除熱急症', danger: true,
                })) await run(() => clearEmergency(e.id), `${person.code} 已解除，轉醫療評估`);
              }}
            >解除熱急症</button>
          )}
          {unknown && (
            <button
              type="button" className="btn quiet block"
              onClick={async () => {
                if (await confirm({ title: '確定是誤觸？', body: '計時會結束，事件紀錄仍會保留。', ok: '是誤觸' })) await run(() => cancelMistap(e.id));
              }}
            >誤觸，沒有人倒下</button>
          )}
        </div>
      </div>
    </div>
  );
}

function Identify({ emergency: e, onDone }: { emergency: Emergency; onDone: () => void }) {
  const { people, now, run, confirm } = useApp();
  const [isNew, setIsNew] = useState(false);
  const [unit, setUnit] = useState('');
  const [role, setRole] = useState<string>(ENTRY_ROLE);
  const order = ['WORKING', 'ARRIVED'];
  const rank = (s: string) => (order.includes(s) ? order.indexOf(s) : order.length);
  const [q, setQ] = useState('');
  const list = people
    .filter((i) => i.status !== 'EMERGENCY' && i.person.unit !== UNKNOWN_UNIT && matches(i, q))
    .sort((a, b) => rank(a.status) - rank(b.status) || a.person.code.localeCompare(b.person.code, 'zh-Hant'));
  return (
    <div className="page">
      <Title onBack={() => (isNew ? setIsNew(false) : onDone())}>倒下的人是誰？</Title>
      <div className="panel red num"><b>倒下後 {clock(elapsed(e.startedAt, now))}，計時繼續</b></div>
      {isNew ? (
        <>
          <UnitPicker value={unit} onChange={setUnit} />
          <RolePicker value={role} onChange={setRole} />
          <div className="foot">
            <button
              type="button" className="btn primary block" disabled={!unit}
              onClick={async () => { await run(() => identifyNew(e.id, unit, role)); onDone(); }}
            >{unit ? '確認並建檔' : '請選分隊'}</button>
          </div>
        </>
      ) : (
        <>
          <button type="button" className="btn block" onClick={() => setIsNew(true)}>尚未建檔的人</button>
          <SearchBox value={q} onChange={setQ} />
          <div className="people">
            {list.map((i) => (
              <button
                key={i.person.id} type="button" className="btn quiet row"
                onClick={async () => {
                  const ok = await confirm({
                    title: `確認是 ${i.person.code}？`, body: '確認後，此人會標示「曾熱急症」。', ok: `是 ${i.person.code}`, danger: true,
                  });
                  if (ok) { await run(() => identify(e.id, i.person.id)); onDone(); }
                }}
              >
                <Face id={i.person.id} code={i.person.code} />
                <b className="grow" style={{ textAlign: 'left' }}>{i.person.code} {i.person.name}</b><StatusChip status={i.status} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
