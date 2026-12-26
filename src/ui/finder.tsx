/** 取景畫面：頭盔與生理監視器共用。相機開不了時改用手機的相機 App。 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { OCR_MB, prepareOcr, useOcr } from '../ocr/client';
import { useApp } from './context';
import { fromFile, fromVideo, type Shot } from './photo';

type Torch = MediaTrackConstraintSet & { torch?: boolean };

export function Finder({ label, hint, onShot, children }: {
  label: string; hint: string; onShot: (s: Shot) => void | Promise<void>;
  /** 疊在取景畫面下緣的訊息 */
  children?: ReactNode;
}) {
  const { notify } = useApp();
  const [error, setError] = useState('');
  const [torch, setTorch] = useState<boolean>();
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack>(undefined);
  const busy = useRef(false);
  useEffect(prepareOcr, []);
  useEffect(() => {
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
        if (!stopped) setError('相機沒有開啟，請允許相機權限');
      }
    };
    void start();
    return () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  const once = async (make: () => Shot | Promise<Shot>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const s = await make();
      navigator.vibrate?.(60);
      await onShot(s);
    } catch (e) { notify((e as Error).message); } finally { busy.current = false; }
  };
  return (
    <div className="stack">
      <div className="finder" hidden={Boolean(error)}>
        <video ref={video} playsInline muted autoPlay data-testid="finder" />
        <span aria-hidden />
        {children}
      </div>
      {error && <div className="panel warn"><b>{error}</b>，或用「相機 App」拍。</div>}
      <OcrStatus />
      {!error && <p className="pick-hint">👆 {hint}</p>}
      <div className="shootbar">
        <button type="button" className="btn go tall" disabled={Boolean(error)} onClick={() => once(() => {
          if (!video.current?.videoWidth) throw new Error('相機還沒準備好，請再按一次');
          return fromVideo(video.current);
        })}>📷 {label}</button>
        <label className="btn filebtn">相機 App
          <input type="file" accept="image/*" capture="environment" aria-label={`用相機 App ${label}`} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void once(() => fromFile(f)); }} />
        </label>
        {torch !== undefined && (
          <button type="button" className="btn" aria-pressed={torch} onClick={() => { void track.current?.applyConstraints({ advanced: [{ torch: !torch } as Torch] }); setTorch(!torch); }}>🔦</button>
        )}
      </div>
    </div>
  );
}

export function OcrStatus() {
  const ocr = useOcr();
  if (ocr.status === 'loading') return <div className="panel info" role="status">文字辨識準備中 {ocr.percent}%（共 {OCR_MB} MB，只下載一次）。可以先拍，稍後自動填入。</div>;
  if (ocr.status !== 'failed') return null;
  return (
    <div className="panel warn stack"><b>文字辨識沒有載入，第一次使用需要網路。請先自己打字。</b>
      <button type="button" className="btn" onClick={prepareOcr}>再試一次</button></div>
  );
}
