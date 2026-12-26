import { useEffect, useRef, useState } from 'react';
import { BASEMAPS, GEAR, MARKS, STAFF_ROLES, STATION_CHECKS, type Basemap, type MarkKind } from '../config/logistics';
import { PROTOCOL as P } from '../config/protocol';
import { decideStation, setPlace, updateIncident, updateStation } from '../db/actions';
import { coordText, googleMapsUrl } from '../engine/coords';
import { lineShareUrl, missingGear, missingStaff, siteText } from '../engine/logistics';
import { bearing, COMPASS, FACE_LABEL, FACES, norm, placeFace, rehabPlace, siteNotes } from '../engine/site';
import { hhmm } from '../engine/time';
import type { Face, LatLng, Station } from '../engine/types';
import { useApp } from './context';
import { copyText } from './hooks';
import { LazyMap } from './lazyMap';
import { addressOf, LocationInput } from './locate';
import { renderMapImage, type MapImage } from './mapImage';
import { Title } from './parts';

const LAYER_KEY = 'rehab.basemap';

/** 四面示意圖：沒有網路或座標時也能指定位置 */
function FaceDiagram({ st, onPick }: { st?: Station; onPick: (kind: 'opening' | 'rehab', f: Face) => void }) {
  const [kind, setKind] = useState<'opening' | 'rehab'>('rehab');
  const opening = placeFace(st, 'opening');
  const rehab = placeFace(st, 'rehab');
  const byMap = Boolean(st?.fire && st.marks[kind]);
  const side = (f: Face) => (
    <button
      key={f} type="button" className={`btn quiet f${f}`} aria-pressed={(kind === 'rehab' ? rehab : opening) === f} disabled={byMap}
      onClick={() => onPick(kind, f)}
    >
      {FACE_LABEL[f]}
      {opening === f && <span className="tag mini">攻</span>}
      {rehab === f && <span className="tag mini">R</span>}
    </button>
  );
  return (
    <>
      <div className="grid2">
        <button type="button" className="btn quiet" aria-pressed={kind === 'rehab'} onClick={() => setKind('rehab')}>設 Rehab 站（R）</button>
        <button type="button" className="btn quiet" aria-pressed={kind === 'opening'} onClick={() => setKind('opening')}>設進攻開口（攻）</button>
      </div>
      <div className="faces">
        {FACES.map(side)}
        <div className="bldg" aria-hidden>
          <span>二區</span><span>三區</span><b>五區</b><span>一區</span><span>四區</span><i>入口</i>
        </div>
      </div>
      {byMap && <p className="muted">{kind === 'rehab' ? 'Rehab 站' : '進攻開口'}依地圖座標判斷，請用上方地圖修改。</p>}
    </>
  );
}

/** 站點與耗材共用的切換 */
export function SiteTabs({ at }: { at: 'site' | 'supply' }) {
  const { go } = useApp();
  return (
    <div className="grid2" role="group" aria-label="站點或耗材">
      <button type="button" className="btn" aria-pressed={at === 'site'} onClick={() => go({ v: 'site' }, true)}>⛺ 站點</button>
      <button type="button" className="btn" aria-pressed={at === 'supply'} onClick={() => go({ v: 'supply' }, true)}>📦 耗材</button>
    </div>
  );
}

type Tool = 'fire' | 'face1' | MarkKind;
const KINDS = ['rehab', 'opening', 'ambulance', 'command', 'decon', 'supply', 'forward'] as const satisfies readonly MarkKind[];
const TOOL: Record<Tool, { icon: string; label: string }> = { fire: { icon: '🚨', label: '事發地點' }, face1: { icon: '🧭', label: '第一面方向' }, ...MARKS };
type Save = (action: string, edit: (s: Station) => Partial<Station>) => Promise<unknown>;

/** 現場點位：GPS、點地圖或貼座標（操作方式同大傷後送小幫手的救護車動線） */
function ScenePoints({ st, save }: { st?: Station; save: Save }) {
  const { snap, notify, run } = useApp();
  const set = KINDS.filter((k) => st?.marks[k]).length;
  const [open, setOpen] = useState(!set);
  const [tool, setTool] = useState<Tool>();
  const [layer, setLayer] = useState<Basemap>(() => (localStorage.getItem(LAYER_KEY) as Basemap | null) ?? 'EMAP');
  const [zones, setZones] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => { if (tool) wrap.current?.scrollIntoView({ block: 'nearest' }); }, [tool]);
  const choose = (t: Tool) => { setOpen(true); setTool(tool === t ? undefined : t); };

  const put = async (t: Tool, p: LatLng, address?: string) => {
    setTool(undefined);
    if (t === 'fire') {
      const a = address ?? (await addressOf(p));
      return run(() => setPlace(snap.incident.id, { ...p, label: a || coordText(p), address: a || undefined }), '已更新事發地點');
    }
    if (t === 'face1') {
      if (!st?.fire) return notify('請先設定事發地點');
      return save('設定第一面方向', () => ({ face1Deg: Math.round(bearing(st.fire!, p)) }));
    }
    await save(`設定${MARKS[t].label} ${coordText(p)}`, (s) => ({ marks: { ...s.marks, [t]: p }, ...(t === 'rehab' ? { address } : {}) }));
    // Rehab 站地址供耗材送達用
    if (t === 'rehab' && !address) {
      const a = await addressOf(p);
      if (a) await run(() => updateStation(snap.incident.id, `Rehab 站地址：${a}`, () => ({ address: a })));
    }
  };
  const gps = (t: MarkKind) => {
    if (!('geolocation' in navigator)) return notify('此裝置不支援定位');
    notify('定位中');
    navigator.geolocation.getCurrentPosition(
      (g) => { void put(t, { lat: g.coords.latitude, lng: g.coords.longitude }); notify(`GPS 誤差約 ${Math.round(g.coords.accuracy)} 公尺，請在地圖上確認`); },
      () => notify('無法定位，請允許位置權限，或用地圖點選'),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };
  return (
    <section className="card stack">
      <h2>📍 現場點位 <span className="muted small">已設定 {set}/{KINDS.length}</span>
        <button type="button" className="btn sm end" aria-expanded={open} aria-pressed={open} onClick={() => setOpen(!open)}>🗺 地圖 {open ? '▲' : '▼'}</button>
      </h2>
      {open && (
        <div className="stack" ref={wrap}>
          <div className="pick-bar" role="group" aria-label="要設定的位置">
            {(['rehab', 'opening', 'face1', 'ambulance', 'command', 'decon', 'supply', 'forward', 'fire'] as const).map((t) => (
              <button key={t} type="button" className="btn sm" aria-pressed={tool === t} onClick={() => choose(t)}>{TOOL[t].icon} {TOOL[t].label}</button>
            ))}
          </div>
          <p className="pick-hint">{!tool ? '先選要設定的位置，再點地圖' : tool === 'face1' ? '👆 點入口那一側，決定第一面方向' : `👆 在地圖上點一下，設定「${TOOL[tool].label}」`}</p>
          <LazyMap st={st} picking={Boolean(tool)} layer={layer} zones={zones} onTap={(p) => tool && void put(tool, p)} />
          {tool && <LocationInput key={tool} target={TOOL[tool].label} onPick={(p) => put(tool, { lat: p.lat, lng: p.lng }, p.address)} />}
          <div className="grid3">
            {(Object.keys(BASEMAPS) as Basemap[]).map((k) => <button key={k} type="button" className="btn sm" aria-pressed={layer === k} onClick={() => { setLayer(k); localStorage.setItem(LAYER_KEY, k); }}>{BASEMAPS[k]}</button>)}
            <button type="button" className="btn sm" aria-pressed={zones} onClick={() => setZones(!zones)}>五區</button>
          </div>
        </div>
      )}
      {KINDS.map((k) => {
        const p = st?.marks[k];
        return (
          <div key={k} className={`point-row ${p ? 'set' : ''}`} data-point={k}>
            <div>{MARKS[k].icon} <b>{MARKS[k].label}</b>{!p && <span className="muted small"> {MARKS[k].hint}</span>}{p && <span className="muted small num"> {coordText(p)}</span>}</div>
            {p ? (
              <div className="pt-set">
                <Note value={st?.notes?.[k] ?? ''} label={MARKS[k].label} onSave={(v) => save(`${MARKS[k].label}說明：${v || '清除'}`, (s) => ({ notes: { ...s.notes, [k]: v } }))} />
                <a className="btn sm" href={googleMapsUrl(p)} target="_blank" rel="noopener noreferrer">導航</a>
                <DoubleTap className="sm" armed="再按清除" onConfirm={() => save(`清除${MARKS[k].label}`, (s) => {
                  const { [k]: _, ...rest } = s.marks;
                  return { marks: rest, ...(k === 'rehab' ? { address: undefined } : {}) };
                })}>清除</DoubleTap>
              </div>
            ) : (
              <div className="pt-actions">
                <button type="button" className="btn sm" onClick={() => gps(k)}>📍 設在這裡（GPS）</button>
                <button type="button" className="btn sm" onClick={() => { setOpen(true); setTool(k); }}>🗺 地圖點選</button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Note({ value, label, onSave }: { value: string; label: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input value={text} placeholder="位置說明（例：側門車棚下）" aria-label={`${label}位置說明`} maxLength={30} autoComplete="off" onChange={(e) => setText(e.target.value)} onBlur={() => { if (text.trim() !== value) onSave(text.trim()); }} />;
}

/** 重要操作按兩下才執行 */
export function DoubleTap({ children, armed: word, className = '', onConfirm }: { children: React.ReactNode; armed: string; className?: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(t);
  }, [armed]);
  return <button type="button" className={`btn danger soft ${armed ? 'armed' : ''} ${className}`} onClick={() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}>{armed ? word : children}</button>;
}

export function SitePage() {
  const { snap, people, go, run } = useApp();
  const st = snap.station;
  const id = snap.incident.id;
  const { commander } = snap.incident;
  const [reason, setReason] = useState('');
  const save: Save = (action, edit) => run(() => updateStation(id, action, edit), action);
  const walk = st?.walkMin ?? 0;
  const opening = placeFace(st, 'opening');
  const openingText = [opening && FACE_LABEL[opening], st?.openingNote].filter(Boolean).join(' ') || '未指定';
  const decon = snap.incident.type.some((t) => t === '工廠' || t === '化學');
  const decide = async (decision: string, why?: string) => {
    const r = await run(() => decideStation(id, { opening: openingText, station: rehabPlace(st), walkMin: walk, decision, reason: why }), `已記錄：${decision}`);
    if (r) setReason('');
  };
  const lack = missingStaff(st);
  const gearLack = missingGear(st);
  const medics = people.filter((i) => i.person.role === '救護人員').map((i) => i.person.code);
  const notes = siteNotes(st, decon, P);
  const step = (label: string, value: string, minus: () => void, plus: () => void) => (
    <div className="setrow">
      <span>{label} <b className="num">{value}</b></span>
      <div className="seg">
        <button type="button" className="btn sm" aria-label={`${label}減少`} onClick={minus}>−</button>
        <button type="button" className="btn sm" aria-label={`${label}增加`} onClick={plus}>＋</button>
      </div>
    </div>
  );

  return (
    <div className="page">
      <SiteTabs at="site" />
      {st?.openingChangedAt !== undefined && (
        <section className="panel warn stack" data-testid="station-review">
          <b>進攻開口已於 {hhmm(st.openingChangedAt)} 變更為「{openingText}」。Rehab 站怎麼處理？</b>
          <button type="button" className="btn" onClick={() => decide('遷站')}>遷站，重新設定位置</button>
          <button type="button" className="btn" onClick={() => decide('在新開口設前進降溫點')}>在新開口設前進降溫點</button>
          <label className="field">維持原位的理由
            <input value={reason} maxLength={60} autoComplete="off" onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="button" className="btn" disabled={!reason.trim()} onClick={() => decide('維持原位', reason.trim())}>
            {reason.trim() ? '維持原位' : '維持原位（請先填理由）'}
          </button>
        </section>
      )}
      <ScenePoints st={st} save={save} />
      <section className="card stack">
        <h2 data-testid="site-name">{rehabPlace(st)}</h2>
        {st?.address && <p>{st.address}</p>}
        {notes.map((n) => <p key={n.text} className={n.level === 'info' ? 'muted' : `panel ${n.level}`}>{n.text}</p>)}
        <h3>風從哪裡來</h3>
        <div className="grid4">
          {COMPASS.map((c, i) => (
            <button key={c} type="button" className="btn sm" aria-pressed={st?.windFromDeg === i * 45} onClick={() => save(`風向：${c}風`, () => ({ windFromDeg: i * 45 }))}>{c}</button>
          ))}
        </div>
        <button type="button" className="btn primary block" disabled={!st?.fire && !Object.keys(st?.marks ?? {}).length} onClick={() => go({ v: 'mapImage' })}>🖼 分享位置圖</button>
      </section>
      <details className="card">
        <summary>火場四面、建物大小</summary>
        <div className="stack">
          <p className="muted">第一面是入口面，由上往下看順時針。沒有座標時，直接點哪一面。</p>
          <FaceDiagram st={st} onPick={(k, f) => save(`${k === 'rehab' ? 'Rehab 站' : '進攻開口'}設於${FACE_LABEL[f]}`, () => (k === 'rehab' ? { rehabFace: f } : { openingFace: f }))} />
          {step('第一面朝向', `${st?.face1Deg ?? 180}°`, () => save('調整第一面方向', (s) => ({ face1Deg: norm(s.face1Deg - 10) })), () => save('調整第一面方向', (s) => ({ face1Deg: norm(s.face1Deg + 10) })))}
          {step('第一面寬', `${st?.widthM ?? 20} 公尺`, () => save('調整建物大小', (s) => ({ widthM: Math.max(5, s.widthM - 5) })), () => save('調整建物大小', (s) => ({ widthM: s.widthM + 5 })))}
          {step('第一到第三面', `${st?.depthM ?? 20} 公尺`, () => save('調整建物大小', (s) => ({ depthM: Math.max(5, s.depthM - 5) })), () => save('調整建物大小', (s) => ({ depthM: s.depthM + 5 })))}
          {step('走到進攻開口', st?.walkMin === undefined ? '— 分' : `${walk} 分`, () => save('步行時間', () => ({ walkMin: Math.max(0, walk - 1) })), () => save('步行時間', () => ({ walkMin: walk + 1 })))}
          {walk > P.station.walkWarnMin && (
            <div className="panel warn"><b>超過 {P.station.walkWarnMin} 分鐘：在開口預置擔架、水、灑水與冰浴器材。</b></div>
          )}
        </div>
      </details>
      <details className="card">
        <summary>人員配置　{lack.length ? `缺 ${lack.length} 項` : '已齊'}</summary>
        <div className="stack">
          <CommanderField value={commander} onSave={(v) => run(() => updateIncident(id, { commander: v }), `Rehab 指揮官：${v || '清除'}`)} />
          <datalist id="medics">{medics.map((m) => <option key={m} value={m} />)}</datalist>
          {STAFF_ROLES.map((r) => <StaffField key={r.id} role={r} value={st?.staff[r.id] ?? ''} commander={commander} onSave={(v) => save(`${r.label}：${v || '清除'}`, (s) => ({ staff: { ...s.staff, [r.id]: v } }))} />)}
        </div>
      </details>
      <details className="card">
        <summary>開站檢核　{Object.keys(st?.checks ?? {}).length}/{STATION_CHECKS.length}</summary>
        <div className="stack">
          {STATION_CHECKS.map((c) => {
            const at = st?.checks[c];
            return (
              <button
                key={c} type="button" className="btn pick" aria-pressed={Boolean(at)}
                onClick={() => save(`檢核${at ? '取消' : '完成'}：${c}`, (s) => {
                  const { [c]: done, ...rest } = s.checks;
                  return { checks: done ? rest : { ...s.checks, [c]: Date.now() } };
                })}
              ><span className="box" aria-hidden>{at ? '✓' : ''}</span><span>{c}</span></button>
            );
          })}
        </div>
      </details>
      <details className="card">
        <summary>環境與器材{gearLack.length > 0 && `　缺 ${gearLack.length} 項`}</summary>
        <div className="stack">
          {gearLack.length > 0 && <button type="button" className="btn primary" onClick={() => go({ v: 'demand' })}>把缺的器材列入需求</button>}
          {GEAR.map((g) => (
            <div key={g.group} className="stack">
              <h3>{g.group}　{g.items.filter((x) => st?.gear[x]).length}/{g.items.length}</h3>
              {g.items.map((x) => (
                <div key={x} className="gear" role="group" aria-label={x}>
                  <span>{x}</span>
                  {(['有', '缺', '不適用'] as const).map((v) => (
                    <button key={v} type="button" className="btn sm" aria-pressed={st?.gear[x] === v} onClick={() => save(`${x}：${v}`, (s) => ({ gear: { ...s.gear, [x]: v } }))}>{v}</button>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

function CommanderField({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <label className="field"><b>Rehab 指揮官</b>
      <input value={text} maxLength={30} autoComplete="off" onChange={(e) => setText(e.target.value)} onBlur={() => { if (text.trim() !== value) onSave(text.trim()); }} />
    </label>
  );
}

function StaffField({ role, value, commander, onSave }: {
  role: (typeof STAFF_ROLES)[number]; value: string; commander: string; onSave: (v: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const clash = Boolean(role.notCommander && text.trim() && text.trim() === commander.trim());
  const dirty = text.trim() !== value;
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!clash) onSave(text.trim()); }}>
      <label className="field"><span><b>{role.label}</b>{!value && <span className="tag mini">缺</span>}<br /><span className="muted">{role.duty}</span></span>
        <input value={text} maxLength={30} list={role.id === 'medic' ? 'medics' : undefined} autoComplete="off" onChange={(e) => setText(e.target.value)} />
      </label>
      {clash && <div className="panel warn"><b>Rehab 指揮官不可兼補給</b></div>}
      {dirty && !clash && <button type="submit" className="btn">儲存{role.label}</button>}
    </form>
  );
}

export function MapImagePage() {
  const { snap, now, back, notify } = useApp();
  const [layer, setLayer] = useState<Basemap>(() => (localStorage.getItem(LAYER_KEY) as Basemap | null) ?? 'EMAP');
  const [zones, setZones] = useState(false);
  const [image, setImage] = useState<MapImage & { url: string }>();
  const [error, setError] = useState('');
  useEffect(() => {
    let url = '';
    let stale = false;
    setImage(undefined);
    setError('');
    renderMapImage(snap, layer, zones, Date.now(), P).then(
      (r) => { if (stale) return; url = URL.createObjectURL(r.blob); setImage({ ...r, url }); },
      (e: Error) => { if (!stale) setError(e.message); },
    );
    return () => { stale = true; if (url) URL.revokeObjectURL(url); };
  }, [snap, layer, zones]);

  const name = `rehab-map-${hhmm(now).replace(':', '')}.png`;
  const file = image && new File([image.blob], name, { type: 'image/png' });
  const canShare = Boolean(file && navigator.canShare?.({ files: [file] }));
  const share = async () => {
    try { await navigator.share({ files: [file!] }); } catch (e) { if ((e as Error).name !== 'AbortError') notify('無法分享，請改用儲存圖片'); }
  };
  const text = siteText(snap, now);
  return (
    <div className="page">
      <Title onBack={back}>分享位置圖</Title>
      <div className="grid3">
        {(Object.keys(BASEMAPS) as Basemap[]).map((k) => <button key={k} type="button" className="btn quiet" aria-pressed={layer === k} onClick={() => setLayer(k)}>{BASEMAPS[k]}</button>)}
        <button type="button" className="btn quiet" aria-pressed={zones} onClick={() => setZones(!zones)}>五區</button>
      </div>
      {error && <div className="panel warn"><b>{error}</b></div>}
      {!image && !error && <p>圖片產生中</p>}
      {image && (
        <>
          {image.missingTiles > 0 && <div className="panel warn"><b>有 {image.missingTiles}/{image.totalTiles} 塊底圖沒有載入，位置與座標仍正確。</b></div>}
          <img className="shot" src={image.url} alt="Rehab 站位置圖預覽" data-testid="map-image" />
          <div className="foot">
            {canShare && <button type="button" className="btn primary block" onClick={share}>分享圖片（選 LINE）</button>}
            <div className="grid3">
              <a className={`btn ${canShare ? '' : 'primary'}`} href={image.url} download={name}>儲存圖片</a>
              <a className="btn" href={lineShareUrl(text)} target="_blank" rel="noopener noreferrer">LINE 傳座標</a>
              <button type="button" className="btn" onClick={async () => notify((await copyText(text)) ? '已複製位置文字' : '無法複製')}>複製文字</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
