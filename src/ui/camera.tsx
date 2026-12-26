import { useEffect, useRef, useState } from 'react';
import { ENTRY_ROLE, UNITS } from '../config/units';
import { addByPhoto, applyHelmet, AUTO_UNIT, confirmName, dropDuplicate, setName, setPhoto, setUnit as changeUnit } from '../db/actions';
import { undo } from '../db/commit';
import type { Person } from '../engine/types';
import { OCR_MB, prepareOcr, readHelmet, useOcr } from '../ocr/client';
import { useApp } from './context';
import { Face, RolePicker, Title, UnitPicker } from './parts';
import { fromFile, fromVideo, type Shot } from './photo';

type Torch = MediaTrackConstraintSet & { torch?: boolean };
interface Taken { id: string; events: string[]; reading: boolean; twin?: string }

/** 拍頭盔。帶 id 時是替既有的人補拍，否則連續拍、一張建一個人，分隊與姓名自動辨識。 */
export function CameraPage({ id }: { id?: string }) {
  const { snap, people, back, go, run, notify } = useApp();
  const ocr = useOcr();
  const target = people.find((i) => i.person.id === id)?.person;
  const [unit, setUnit] = useState<string>(AUTO_UNIT);
  const [role, setRole] = useState<string>(ENTRY_ROLE);
  const [picking, setPicking] = useState(false);
  const [team, setTeam] = useState(0);
  const [taken, setTaken] = useState<Taken[]>([]);
  const [error, setError] = useState('');
  const [torch, setTorch] = useState<boolean>();
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack>(undefined);
  const busy = useRef(false);

  useEffect(prepareOcr, []);
  useEffect(() => {
    if (picking) return;
    let stream: MediaStream | undefined;
    let stopped = false;
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setError('這個瀏覽器不能直接開相機');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        track.current = stream.getVideoTracks()[0];
        if ((track.current?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setTorch(false);
        video.current!.srcObject = stream;
        await video.current!.play();
        setError('');
      } catch {
        setError('相機沒有開啟，請允許相機權限');
      }
    };
    void start();
    return () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [picking]);

  const patch = (pid: string, p: Partial<Taken> | ((t: Taken) => Partial<Taken>)) =>
    setTaken((list) => list.map((t) => (t.id === pid ? { ...t, ...(typeof p === 'function' ? p(t) : p) } : t)));

  /** 背景辨識並填入；不擋下一張拍照 */
  const recognise = async (pid: string, shot: Shot) => {
    const h = await readHelmet(shot.pixels);
    const r = h && (await run(() => applyHelmet(pid, h)));
    patch(pid, (t) => ({ reading: false, twin: r?.twin, events: [...t.events, ...(r?.events ?? [])] }));
  };
  const save = async (shot: Shot) => {
    if (target) {
      if (!(await run(async () => { await setPhoto(target.id, shot.thumb); return true; }))) return;
      if (!target.name) void readHelmet(shot.pixels).then((h) => h && applyHelmet(target.id, h).catch(() => undefined));
      back();
      return notify(`${target.code} 已更新照片`);
    }
    const r = await run(() => addByPhoto(snap.incident.id, { unit, role, team: team || undefined }, shot.thumb));
    if (!r) return;
    setTaken((t) => [{ id: r.id, events: r.events, reading: true }, ...t]);
    navigator.vibrate?.(60);
    void recognise(r.id, shot);
  };
  const once = async (make: () => Shot | Promise<Shot>) => {
    if (busy.current) return;
    busy.current = true;
    try { await save(await make()); } catch (e) { notify((e as Error).message); } finally { busy.current = false; }
  };

  if (picking) {
    return (
      <div className="page">
        <Title onBack={() => setPicking(false)}>拍照設定</Title>
        <section className="card stack">
          <h2>分隊</h2>
          <button type="button" className="btn quiet block" aria-pressed={unit === AUTO_UNIT} onClick={() => setUnit(AUTO_UNIT)}>自動辨識分隊</button>
          <p className="muted">頭盔上沒有分隊名稱時，才需要在下面指定。</p>
          <UnitPicker value={unit} onChange={setUnit} />
        </section>
        <section className="card stack"><h2>類別</h2><RolePicker value={role} onChange={setRole} /></section>
        <div className="foot"><button type="button" className="btn primary block" disabled={!unit} onClick={() => setPicking(false)}>完成設定</button></div>
      </div>
    );
  }
  const maxTeam = Math.max(0, ...snap.persons.filter((p) => p.unit === unit).map((p) => p.team ?? 0));
  return (
    <div className="page">
      <div className="row">
        <h1 className="grow">{target ? `${target.code} 拍頭盔` : `已拍 ${taken.length} 人`}</h1>
        {!target && <button type="button" className="btn quiet" onClick={() => setPicking(true)}>{unit === AUTO_UNIT ? '設定' : unit}</button>}
        <button type="button" className="btn" onClick={back}>{target ? '取消' : '完成'}</button>
      </div>
      <div className="finder">
        <video ref={video} playsInline muted autoPlay data-testid="finder" />
        <span aria-hidden />
        {!target && taken[0] && <Latest t={taken[0]} rest={taken.slice(1)} />}
      </div>
      {error && <div className="panel warn"><b>{error}</b>，或用下方的「相機 App」。</div>}
      {ocr.status === 'loading' && <div className="panel info" role="status">文字辨識準備中 {ocr.percent}%（共 {OCR_MB} MB，只需下載一次）。可以先拍，稍後自動填入。</div>}
      {ocr.status === 'failed' && (
        <div className="panel warn stack"><b>文字辨識沒有載入，第一次使用需要網路。照片照常保存，姓名請手動填。</b>
          <button type="button" className="btn" onClick={prepareOcr}>再試一次</button></div>
      )}
      {!target && taken.map((t) => <TakenCard key={t.id} t={t} onTwin={() => setTaken((l) => l.filter((x) => x.id !== t.id))} onKeep={() => patch(t.id, { twin: undefined })} />)}
      <p className="muted">讓分隊與姓名填滿框內，盡量正面、不反光。頭盔脫下後，放在他的座位旁。</p>
      {!target && unit !== AUTO_UNIT && (
        <div className="row">
          <span className="grow">{team ? `第 ${team} 組，${snap.persons.filter((p) => p.unit === unit && p.team === team && !p.mergedInto).length} 人` : '未分組'}</span>
          <button type="button" className="btn quiet" onClick={() => setTeam(maxTeam + 1)}>{team ? '下一組' : '開始分組'}</button>
        </div>
      )}
      <div className="foot">
        <button type="button" className="btn primary block tall" disabled={Boolean(error)} onClick={() => once(() => {
          if (!video.current?.videoWidth) throw new Error('相機還沒準備好，請再按一次');
          return fromVideo(video.current);
        })}>{target ? '拍照' : '拍下一位'}</button>
        <div className={target ? 'grid2' : 'grid3'}>
          <label className="btn quiet filebtn">相機 App
            <input type="file" accept="image/*" capture="environment" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void once(() => fromFile(f)); }} />
          </label>
          {!target && (
            <button type="button" className="btn quiet" disabled={!taken.length || taken[0]!.reading} onClick={async () => {
              const last = taken[0]!;
              if (await run(async () => { await undo(last.events); return true; })) { setTaken(taken.slice(1)); notify('已取消上一張'); }
            }}>取消上一張</button>
          )}
          {!target && <button type="button" className="btn" disabled={!taken.length} onClick={() => go({ v: 'grid' })}>登打數值</button>}
          {torch !== undefined && (
            <button type="button" className="btn quiet" aria-pressed={torch} onClick={() => { void track.current?.applyConstraints({ advanced: [{ torch: !torch } as Torch] }); setTorch(!torch); }}>補光</button>
          )}
        </div>
      </div>
    </div>
  );
}

/** 疊在取景畫面下緣：剛拍那位的辨識結果，點一下捲到要確認的人 */
function Latest({ t, rest }: { t: Taken; rest: Taken[] }) {
  const { snap } = useApp();
  const find = (x: Taken) => snap.persons.find((p) => p.id === x.id);
  const todo = (x: Taken) => { const p = find(x); return !x.reading && Boolean(p && (x.twin || !p.name || p.unsure)); };
  const p = find(t);
  if (!p) return null;
  const twin = snap.persons.find((x) => x.id === t.twin);
  const more = rest.filter(todo).length;
  const text = t.reading ? '辨識中' : twin ? `已有 ${twin.code} ${twin.name}，點這裡確認` : !p.name ? `${p.code} 沒讀到姓名，點這裡填` : p.unsure ? `${p.code} ${p.name}，請確認` : `✓ ${p.code} ${p.name}`;
  const jump = () => {
    const target = [t, ...rest].find(todo) ?? t;
    document.querySelector(`[data-taken="${target.id}"]`)?.scrollIntoView({ block: 'start' });
  };
  return (
    <button type="button" className={`latest ${todo(t) ? 'warn' : ''}`} role="status" onClick={jump}>
      {text}{more > 0 && <small>還有 {more} 人待確認</small>}
    </button>
  );
}

/** 剛拍的一張：辨識結果可直接修改或確認 */
function TakenCard({ t, onTwin, onKeep }: { t: Taken; onTwin: () => void; onKeep: () => void }) {
  const { snap, run, go } = useApp();
  const p = snap.persons.find((x) => x.id === t.id);
  const twin = snap.persons.find((x) => x.id === t.twin);
  if (!p) return null;
  return (
    <section className="card stack" data-testid="taken" data-taken={p.id}>
      <div className="row"><Face id={p.id} code={p.code} large />
        <div className="grow"><b style={{ fontSize: 21 }}>{p.code}</b><br />
          {t.reading ? '辨識中' : !p.name ? <span className="tag">沒讀到姓名，請填寫</span> : p.unsure ? <span className="tag">請確認</span> : '✓ 已辨識'}
        </div>
      </div>
      {!t.reading && <IdentityFields p={p} />}
      {twin && (
        <div className="panel warn stack">
          <b>已經有 {twin.code} {twin.name}，是同一個人嗎？</b>
          <div className="grid2">
            <button type="button" className="btn primary" onClick={async () => { if (await run(async () => { await dropDuplicate(p.id, twin.id); return true; })) { onTwin(); go({ v: 'person', id: twin.id }); } }}>同一人，開啟他</button>
            <button type="button" className="btn" onClick={onKeep}>不同人</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** 分隊與姓名的修改欄，拍照頁與編組頁共用 */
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
