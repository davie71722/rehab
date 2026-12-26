import { useEffect, useRef, useState } from 'react';
import { ENTRY_ROLE } from '../config/units';
import { addByPhoto, setPhoto } from '../db/actions';
import { undo } from '../db/commit';
import { useApp } from './context';
import { Face, RolePicker, Title, UnitPicker } from './parts';
import { fromFile, fromVideo } from './photo';

type Torch = MediaTrackConstraintSet & { torch?: boolean };

/** 拍頭盔。帶 id 時是替既有的人補拍，否則連續拍、一張建一個人。 */
export function CameraPage({ id }: { id?: string }) {
  const { snap, people, back, run, notify } = useApp();
  const target = people.find((i) => i.person.id === id)?.person;
  const [unit, setUnit] = useState('');
  const [role, setRole] = useState<string>(ENTRY_ROLE);
  const [picking, setPicking] = useState(!id);
  const [team, setTeam] = useState(0);
  const [taken, setTaken] = useState<{ id: string; code: string; events: string[] }[]>([]);
  const [error, setError] = useState('');
  const [torch, setTorch] = useState<boolean>();
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack>(undefined);
  const busy = useRef(false);

  useEffect(() => {
    if (picking) return;
    let stream: MediaStream | undefined;
    let stopped = false;
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setError('這個瀏覽器不能直接開相機');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } } });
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

  const save = async (data: string) => {
    if (target) {
      if (await run(async () => { await setPhoto(target.id, data); return true; })) { back(); notify(`${target.code} 已更新照片`); }
      return;
    }
    const r = await run(() => addByPhoto(snap.incident.id, { unit, role, team: team || undefined }, data));
    if (r) { setTaken((t) => [r, ...t]); navigator.vibrate?.(60); }
  };
  const once = async (make: () => string | Promise<string>) => {
    if (busy.current) return;
    busy.current = true;
    try { await save(await make()); } catch (e) { notify((e as Error).message); } finally { busy.current = false; }
  };

  if (picking) {
    return (
      <div className="page">
        <Title onBack={back}>拍頭盔建檔</Title>
        <p>先選分隊，接著一人拍一張，不用打字。<b>請在脫裝前拍。</b></p>
        <section className="card stack"><h2>分隊</h2><UnitPicker value={unit} onChange={setUnit} /></section>
        <section className="card stack"><h2>類別</h2><RolePicker value={role} onChange={setRole} /></section>
        <div className="foot">
          <button type="button" className="btn primary block" disabled={!unit} onClick={() => setPicking(false)}>{unit ? `開始拍 ${unit}` : '請選分隊'}</button>
        </div>
      </div>
    );
  }
  const maxTeam = Math.max(0, ...snap.persons.filter((p) => p.unit === unit).map((p) => p.team ?? 0));
  const inTeam = snap.persons.filter((p) => p.unit === unit && p.team === team && !p.mergedInto).length;
  return (
    <div className="page">
      <div className="row">
        <h1 className="grow">{target ? `${target.code} 拍頭盔` : `${unit} 已拍 ${taken.length} 人`}</h1>
        {!target && <button type="button" className="btn quiet" onClick={() => setPicking(true)}>換分隊</button>}
        <button type="button" className="btn" onClick={back}>{target ? '取消' : '完成'}</button>
      </div>
      <div className="finder">
        <video ref={video} playsInline muted autoPlay data-testid="finder" />
        <span aria-hidden />
      </div>
      {error && <div className="panel warn"><b>{error}</b>，或用下方的「用相機 App 拍」。</div>}
      <p className="muted">讓頭盔上的分隊與姓名填滿框內。頭盔脫下後，放在他的座位旁。</p>
      {!target && (
        <div className="row">
          <span className="grow">{team ? `第 ${team} 組，${inTeam} 人` : '未分組'}</span>
          <button type="button" className="btn quiet" onClick={() => setTeam(maxTeam + 1)}>{team ? '下一組' : '開始分組'}</button>
        </div>
      )}
      {taken.length > 0 && (
        <div className="strip" data-testid="taken">
          {taken.slice(0, 6).map((t) => <figure key={t.id}><Face id={t.id} code={t.code} /><figcaption>{t.code}</figcaption></figure>)}
        </div>
      )}
      <div className="foot">
        <button type="button" className="btn primary block tall" disabled={Boolean(error)} onClick={() => once(() => {
          if (!video.current?.videoWidth) throw new Error('相機還沒準備好，請再按一次');
          return fromVideo(video.current);
        })}>{target ? '拍照' : '拍下一位'}</button>
        <div className="grid2">
          <label className="btn quiet filebtn">用相機 App 拍
            <input type="file" accept="image/*" capture="environment" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void once(() => fromFile(f)); }} />
          </label>
          {!target && (
            <button type="button" className="btn quiet" disabled={!taken.length} onClick={async () => {
              const last = taken[0]!;
              if (await run(async () => { await undo(last.events); return true; })) { setTaken(taken.slice(1)); notify(`已取消 ${last.code}`); }
            }}>取消上一張</button>
          )}
          {torch !== undefined && (
            <button type="button" className="btn quiet" aria-pressed={torch} onClick={() => { void track.current?.applyConstraints({ advanced: [{ torch: !torch } as Torch] }); setTorch(!torch); }}>補光</button>
          )}
        </div>
      </div>
    </div>
  );
}
