/** 事件頁：案件設定、事發地點、事件類型。版面與大傷後送小幫手相同。 */
import { useState } from 'react';
import { createIncident, setPlace, updateIncident, type IncidentInput, type PlaceInput } from '../db/actions';
import { googleMapsUrl } from '../engine/coords';
import { INCIDENT_TYPES, type LatLng } from '../engine/types';
import { useApp } from './context';
import { LazyMap } from './lazyMap';
import { addressOf, LocationInput, TownPicker } from './locate';
import { AdvancedSettings, needsDecon } from './screens';
import { JoinField } from './sync';

const GUIDE_KEY = 'rehab.guideHidden';
function Guide() {
  const [hidden, setHidden] = useState(() => localStorage.getItem(GUIDE_KEY) === '1');
  if (hidden) return null;
  return (
    <section className="card guide">
      <h2>第一次使用？四個步驟</h2>
      <ol>
        <li><b>事件</b>：選真實事件或演練、填案件名稱、選事發地點，按「確認事件」。</li>
        <li><b>進場</b>：入室前集合人員，按「＋ 新增人員」，拍頭盔、拍監視器，再按 ✓ 可入室、⏸ 暫緩或 ✕ 不可入室。</li>
        <li><b>進度</b>：人員出火場時按「出火場」做快篩；休息時間到會提醒重新量測。</li>
        <li><b>站點物資</b>：在地圖設定 Rehab 站，耗材不夠時用 LINE 發布需求。</li>
      </ol>
      <p className="muted">有人倒下時，隨時按右上角的紅色按鈕。</p>
      <button type="button" className="btn sm block" onClick={() => { localStorage.setItem(GUIDE_KEY, '1'); setHidden(true); }}>我知道了，不再顯示</button>
    </section>
  );
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
type Draft = Pick<IncidentInput, 'name' | 'type' | 'drill' | 'date'>;

export function EventPage() {
  const { snap, run, go } = useApp();
  const { incident, station } = snap;
  const started = Boolean(incident.id);
  const [draft, setDraft] = useState<Draft>({ name: '', type: [], date: today() });
  const [place, setDraftPlace] = useState<PlaceInput>();
  const [name, setName] = useState<string>();
  const [paste, setPaste] = useState('');
  const v: Draft = started ? incident : draft;
  const change = (p: Partial<Draft>) => (started ? void run(() => updateIncident(incident.id, p)) : setDraft({ ...draft, ...p }));
  const pick = (p: PlaceInput) => (started ? run(() => setPlace(incident.id, p), '已更新事發地點') : setDraftPlace(p));
  const at: LatLng | undefined = started ? station?.fire : place;
  const label = started ? incident.location : place?.label;
  const address = started ? incident.address : place?.address;
  const missing = [v.drill === undefined && '真實事件或演練', !v.name.trim() && '案件名稱', !at && '事發地點'].filter(Boolean);
  const typed = name ?? v.name;
  return (
    <div className="page">
      {!started && <Guide />}
      <section className={`card stack case-setup ${v.drill === true ? 'drill' : v.drill === false ? 'real' : ''}`}>
        <h2>案件設定 <span className="muted small">{started ? '加入同步者都看到此案件' : '開始前必填'}</span></h2>
        <div className="grid2 case-mode">
          <button type="button" className={`btn ${v.drill === false ? 'on real' : ''}`} disabled={started && v.drill !== undefined} onClick={() => change({ drill: false })}>🚨 真實事件</button>
          <button type="button" className={`btn ${v.drill === true ? 'on drill' : ''}`} disabled={started && v.drill !== undefined} onClick={() => change({ drill: true })}>🧪 演練</button>
        </div>
        {started && v.drill !== undefined && <p className="muted small">開始後要更正，連按兩下上方的「真實／演練」標籤</p>}
        {v.drill === false && <div className="panel warn"><b>判定數值尚未核定，僅供參考。</b>最終決定以指揮體系與醫療指導為準。</div>}
        <label className="field">案件名稱
          <input value={typed} placeholder="例：湖口工業區廠房火警" maxLength={40} autoComplete="off"
            onChange={(e) => (started ? setName(e.target.value) : change({ name: e.target.value }))}
            onBlur={() => { if (started && name !== undefined && name.trim() && name !== incident.name) change({ name: name.trim() }); setName(undefined); }} />
        </label>
        <label className="field">日期<input type="date" value={v.date ?? ''} onChange={(e) => change({ date: e.target.value })} /></label>
      </section>

      <section className="card stack">
        <h2>事發地點</h2>
        {at && (
          <div className="loc-now" data-testid="place">
            <span><b>{label}</b>{address && address !== label && <><br /><small>{address}</small></>}</span>
            <a className="btn sm" aria-label="在 Google 地圖開啟" href={googleMapsUrl(at)} target="_blank" rel="noopener noreferrer">🗺</a>
          </div>
        )}
        <LocationInput target="事發地點" onPick={pick} />
        <PlaceMap at={at} onPick={pick} open={!started} />
        <TownPicker value={label} onPick={pick} />
      </section>

      <section className="card stack">
        <h2>事件類型 <span className="muted small">選填</span></h2>
        <div className="grid3">
          {INCIDENT_TYPES.map((t) => (
            <button key={t} type="button" className="btn sm" aria-pressed={v.type.includes(t)} onClick={() => change({ type: v.type.includes(t) ? v.type.filter((x) => x !== t) : [...v.type, t] })}>{t}</button>
          ))}
        </div>
        {needsDecon(v.type) && <div className="panel warn"><b>人員先除污，再進脫裝區與 Rehab 站。</b></div>}
      </section>

      {!started && (
        <section className="card stack">
          {missing.length > 0 && <p className="why">請先完成案件設定：{missing.join('、')}</p>}
          <button type="button" className="btn go block tall" disabled={missing.length > 0} onClick={async () => {
            if (await run(() => createIncident({ ...draft, name: draft.name.trim(), location: '', commander: '' }, Date.now(), place))) go({ v: 'home' }, true);
          }}>確認事件 ➔</button>
        </section>
      )}
      {!started && <details className="card"><summary>🔗 加入別台的案件</summary><div className="stack"><JoinField value={paste} onChange={setPaste} /></div></details>}
      <AdvancedSettings />
    </div>
  );
}

/** 點地圖 → 確認後才套用，避免誤觸 */
function PlaceMap({ at, onPick, open: start }: { at?: LatLng; onPick: (p: PlaceInput) => unknown; open: boolean }) {
  const [open, setOpen] = useState(start);
  const [draft, setDraft] = useState<LatLng>();
  const [busy, setBusy] = useState(false);
  return (
    <div className="stack">
      <button type="button" className="btn sm block" aria-expanded={open} aria-pressed={open} onClick={() => { setOpen(!open); setDraft(undefined); }}>🗺 在地圖上選事發地點 {open ? '▲' : '▼'}</button>
      {open && (
        <>
          <p className="pick-hint">{draft ? '位置不對可再點一次；正確請按下方確認' : '👆 在地圖上點一下事發位置（可放大、拖曳）'}</p>
          <LazyMap picking draft={draft} onTap={setDraft} st={at && { fire: at, marks: {}, face1Deg: 180, widthM: 20, depthM: 20 }} />
          {draft && (
            <div className="loc-confirm">
              <button type="button" className="btn" onClick={() => setDraft(undefined)}>取消</button>
              <button type="button" className="btn go" disabled={busy} onClick={async () => {
                setBusy(true);
                const address = await addressOf(draft);
                await onPick({ ...draft, label: address || `${draft.lat.toFixed(4)}, ${draft.lng.toFixed(4)}`, address: address || undefined });
                setBusy(false);
                setDraft(undefined);
              }}>{busy ? '查地址中' : '✔ 設為事發地點'}</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
