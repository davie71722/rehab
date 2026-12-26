import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { endSync, joinSync, leaveSync, parseInvite, setSyncUrl, shareLink, startSync, syncUrl, useSync, type Role } from '../sync/client';
import { elapsed, wholeMin } from '../engine/time';
import { useApp } from './context';
import { copyText } from './hooks';
import { Title } from './parts';

export function SyncPage() {
  const { snap, back, run, confirm, notify } = useApp();
  const sync = useSync();
  const [role, setRole] = useState<Role>('edit');
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState('');
  const [url, setUrl] = useState(syncUrl);
  const ready = Boolean(syncUrl());
  const link = sync.on && sync.role === 'edit' ? shareLink(role) : '';
  useEffect(() => {
    setQr('');
    if (link) void QRCode.toDataURL(link, { width: 560, margin: 2, errorCorrectionLevel: 'M' }).then(setQr);
  }, [link]);

  const wait = async <T,>(fn: () => Promise<T>) => {
    setBusy(true);
    const r = await run(fn);
    setBusy(false);
    return r;
  };
  return (
    <div className="page">
      <Title onBack={back}>多裝置同步</Title>
      {!sync.on && (
        <>
          <div className="panel info">
            <b>同步內容：</b>站點、物資、人員代號與姓名、頭盔照片、生命徵象、熱急症紀錄。送出前先在這台裝置加密，後端（與大傷後送小幫手共用）只存密文，看不到內容。
          </div>
          {ready ? (
            <button type="button" className="btn primary block" disabled={busy} onClick={() => wait(() => startSync(snap.incident.id))}>
              {busy ? '連線中' : '開始同步此案件'}
            </button>
          ) : <div className="panel warn"><b>尚未設定同步後端。</b>請在下方貼上 Google Apps Script 網址。</div>}
        </>
      )}
      {sync.on && sync.role === 'edit' && (
        <section className="card stack">
          <h2>讓其他手機、平板加入</h2>
          <div className="grid2">
            <button type="button" className="btn quiet" aria-pressed={role === 'edit'} onClick={() => setRole('edit')}>可操作</button>
            <button type="button" className="btn quiet" aria-pressed={role === 'view'} onClick={() => setRole('view')}>唯讀</button>
          </div>
          {qr && <img className="shot qr" src={qr} alt={`加入同步的 QR code（${role === 'edit' ? '可操作' : '唯讀'}）`} data-testid="qr" />}
          <button type="button" className="btn" onClick={async () => notify((await copyText(link)) ? '已複製加入連結' : '無法複製')}>複製加入連結</button>
          <div className="panel warn"><b>拿到 QR code 或連結的人，就能看到人員健康資料。</b>請當面掃描，不要貼到大群組。</div>
        </section>
      )}
      {sync.on && sync.role === 'view' && <div className="panel info"><b>這台是唯讀</b>，內容會自動更新。</div>}
      {sync.on && (
        <section className="card stack">
          <h2>結束</h2>
          {sync.joined ? (
            <button
              type="button" className="btn" disabled={busy}
              onClick={async () => {
                if (await confirm({ title: '離開同步，並清除這台裝置上的此案資料？', body: '其他裝置不受影響。', ok: '離開並清除', danger: true })) {
                  await wait(() => leaveSync(true));
                  back();
                }
              }}
            >離開，並清除這台的資料</button>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => wait(() => leaveSync(false))}>只有這台停止同步</button>
          )}
          {sync.role === 'edit' && (
            <button
              type="button" className="btn quiet" disabled={busy}
              onClick={async () => {
                if (await confirm({ title: '結束所有裝置的同步？', body: '分享連結會失效，加入的裝置會被詢問是否清除資料。', ok: '結束同步', danger: true })) await wait(endSync);
              }}
            >結束所有裝置的同步</button>
          )}
        </section>
      )}
      {!sync.on && (
        <section className="card stack">
          <JoinField value={paste} onChange={setPaste} />
          <details>
          <summary>進階：改用其他同步後端</summary>
          <div className="stack">
          <label className="field">Google Apps Script 網址
            <input value={url} inputMode="url" autoComplete="off" onChange={(e) => setUrl(e.target.value)} />
          </label>
          <button type="button" className="btn quiet" disabled={url.trim() === syncUrl()} onClick={() => run(async () => { setSyncUrl(url); notify('已儲存同步後端'); setUrl(syncUrl()); })}>儲存網址</button>
          </div>
          </details>
        </section>
      )}
    </div>
  );
}

/** 已安裝到主畫面的 App 不會接到連結，提供貼上加入 */
export function JoinField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { run, go } = useApp();
  const [busy, setBusy] = useState(false);
  const invite = parseInvite(value);
  return (
    <>
      <h2>加入別台的案件</h2>
      <label className="field">貼上加入連結
        <input value={value} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      </label>
      <button
        type="button" className="btn" disabled={!invite || busy}
        onClick={async () => {
          setBusy(true);
          const ok = await run(async () => { await joinSync(invite!); return true; }, '已加入同步');
          setBusy(false);
          if (ok) { onChange(''); go({ v: 'home' }, true); }
        }}
      >{busy ? '加入中' : value && !invite ? '連結不完整' : '加入'}</button>
    </>
  );
}

/** 標題列的一行狀態 */
export function syncLabel(s: ReturnType<typeof useSync>, now: number): string {
  if (!s.on) return '';
  const role = s.role === 'view' ? '唯讀，' : '';
  if (isStale(s, now)) return `${role}同步中斷`;
  return `${role}同步中`;
}
export const isStale = (s: ReturnType<typeof useSync>, now: number) =>
  s.on && (s.lastOk === undefined ? Boolean(s.error) : elapsed(s.lastOk, now) > P.ui.syncStaleSec * 1000);

export function StaleBanner({ now }: { now: number }) {
  const s = useSync();
  if (!isStale(s, now)) return null;
  const min = s.lastOk === undefined ? 0 : wholeMin(elapsed(s.lastOk, now));
  return (
    <div className="stale" role="status">
      同步中斷{min > 0 && ` ${min} 分`}：{s.error ?? '連不到同步服務'}。這台可繼續操作，但看到的可能不是最新
    </div>
  );
}
