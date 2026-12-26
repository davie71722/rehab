/** 頂部列：版面與大傷後送小幫手相同，第二排改為入室判定人數與「有人倒下」 */
import { useEffect, useState } from 'react';
import { updateIncident } from '../db/actions';
import { gateOfPerson, type Gate } from '../engine/gate';
import { clock, elapsed } from '../engine/time';
import { useSync } from '../sync/client';
import { useApp } from './context';
import { setPrefs, SIZE_NAME, usePrefs, type TextSize } from './prefs';
import { isStale, syncLabel } from './sync';

const NEXT: Record<TextSize, TextSize> = { normal: 'large', large: 'xl', xl: 'normal' };
export function SizeButton({ label }: { label?: boolean }) {
  const { size } = usePrefs();
  return (
    <button type="button" className={`theme-btn size-btn ${size === 'normal' ? '' : 'on'}`} aria-label={`文字大小：${SIZE_NAME[size]}，點一下切換`} onClick={() => setPrefs({ size: NEXT[size] })}>
      {{ normal: 'A+', large: 'A++', xl: 'A' }[size]}{label && <span className="size-label">{SIZE_NAME[size]}</span>}
    </button>
  );
}

function useOnline() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const f = () => setOn(navigator.onLine);
    window.addEventListener('online', f);
    window.addEventListener('offline', f);
    return () => { window.removeEventListener('online', f); window.removeEventListener('offline', f); };
  }, []);
  return on;
}

/** 真實／演練：連按兩下切換 */
function EnvBadge() {
  const { snap, run, go } = useApp();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const { drill } = snap.incident;
  if (drill === undefined) return <button type="button" className="env-badge unset" onClick={() => go({ v: 'event' })}>未設定</button>;
  return (
    <button
      type="button" className={`env-badge ${drill ? 'drill' : 'real'}`} title="連按兩下切換真實事件或演練"
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        void run(() => updateIncident(snap.incident.id, { drill: !drill }), `已改為${drill ? '真實事件' : '演練'}`);
      }}
    >{armed ? `改為${drill ? '真實' : '演練'}？` : drill ? '演練' : '真實'}</button>
  );
}

export function Header({ onCollapse }: { onCollapse: () => void }) {
  const { snap, people, now, go } = useApp();
  const { theme } = usePrefs();
  const sync = useSync();
  const online = useOnline();
  const { incident } = snap;
  const count = (g: Gate) => people.filter((i) => gateOfPerson(i) === g).length;
  const inside = people.filter((i) => i.status === 'WORKING').length;
  return (
    <header className="topbar">
      <div className="r1">
        <span className="clock">{incident.id ? clock(elapsed(incident.startedAt, now)) : '--:--'}</span>
        <span className="meta"><b className="case-title">{incident.name || '未設定案件'}</b>｜{incident.location || '未選地點'}</span>
        <button type="button" className="theme-btn" aria-label="切換日間或夜間模式" onClick={() => setPrefs({ theme: theme === 'day' ? 'night' : 'day' })}>{theme === 'day' ? '☾' : '☀'}</button>
        <SizeButton />
        <EnvBadge />
        {sync.on
          ? <span className={`sync-badge ${isStale(sync, now) ? 'err' : sync.role === 'view' ? 'view' : ''}`}>{syncLabel(sync, now)}</span>
          : <span className="online"><i className={online ? 'up' : 'down'} />{online ? '連線' : '離線'}</span>}
      </div>
      <div className="counts">
        <button type="button" className="chip G" data-count="GO" onClick={() => go({ v: 'home' })}><small>可入室</small>✓ {count('GO')}</button>
        <button type="button" className="chip Y" data-count="HOLD" onClick={() => go({ v: 'home' })}><small>暫緩</small>⏸ {count('HOLD')}</button>
        <button type="button" className="chip R" data-count="NO" onClick={() => go({ v: 'home' })}><small>不可</small>✕ {count('NO')}</button>
        <button type="button" className="chip B" data-count="IN" onClick={() => go({ v: 'people', status: 'WORKING' })}><small>火場內</small>{inside}</button>
        <button type="button" className="btn danger down" onClick={onCollapse}>有人倒下</button>
      </div>
    </header>
  );
}
