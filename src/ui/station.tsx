import { useEffect, useState } from 'react';
import { BASEMAPS, GEAR, STAFF_ROLES, STATION_CHECKS, type Basemap } from '../config/logistics';
import { PROTOCOL as P } from '../config/protocol';
import { decideStation, updateStation } from '../db/actions';
import { lineShareUrl, missingGear, missingStaff, siteText } from '../engine/logistics';
import { FACE_LABEL, FACES, placeFace, rehabPlace, siteNotes } from '../engine/site';
import { hhmm } from '../engine/time';
import type { Face, Station } from '../engine/types';
import { useApp } from './context';
import { copyText } from './hooks';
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
      {byMap && <p className="muted">{kind === 'rehab' ? 'Rehab 站' : '進攻開口'}依地圖座標判斷，請到地圖設定修改。</p>}
    </>
  );
}

export function SitePage() {
  const { snap, people, go, run } = useApp();
  const st = snap.station;
  const id = snap.incident.id;
  const [reason, setReason] = useState('');
  const save = (action: string, edit: (s: Station) => Partial<Station>) => run(() => updateStation(id, action, edit), action);
  const walk = st?.walkMin ?? 0;
  const opening = placeFace(st, 'opening');
  const openingText = [opening && FACE_LABEL[opening], st?.openingNote].filter(Boolean).join(' ') || '未指定';
  const decon = snap.incident.type.some((t) => t === '工廠' || t === '化學');
  const decide = async (decision: string, why?: string) => {
    const r = await run(() => decideStation(id, { opening: openingText, station: rehabPlace(st), walkMin: walk, decision, reason: why }), `已記錄：${decision}`);
    if (r) setReason('');
    return Boolean(r);
  };
  const lack = missingStaff(st);
  const gearLack = missingGear(st);
  const medics = people.filter((i) => i.person.role === '救護人員').map((i) => i.person.code);

  return (
    <div className="page">
      <h1>{rehabPlace(st)}</h1>
      {st?.openingChangedAt !== undefined && (
        <section className="panel warn stack" data-testid="station-review">
          <b>進攻開口已於 {hhmm(st.openingChangedAt)} 變更為「{openingText}」。Rehab 站怎麼處理？</b>
          <button type="button" className="btn" onClick={async () => { if (await decide('遷站')) go({ v: 'map' }); }}>遷站，重新設定位置</button>
          <button type="button" className="btn" onClick={() => decide('在新開口設前進降溫點')}>在新開口設前進降溫點</button>
          <label className="field">維持原位的理由
            <input value={reason} maxLength={60} autoComplete="off" onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="button" className="btn" disabled={!reason.trim()} onClick={() => decide('維持原位', reason.trim())}>
            {reason.trim() ? '維持原位' : '維持原位（請先填理由）'}
          </button>
        </section>
      )}
      <div className="cols">
        <div className="stack">
          <section className="card stack">
            <h2>火場四面</h2>
            <FaceDiagram st={st} onPick={(k, f) => save(`${k === 'rehab' ? 'Rehab 站' : '進攻開口'}設於${FACE_LABEL[f]}`, () => (k === 'rehab' ? { rehabFace: f } : { openingFace: f }))} />
            <div className="grid2">
              <button type="button" className="btn primary" onClick={() => go({ v: 'map' })}>地圖設定</button>
              <button type="button" className="btn" disabled={!st?.fire && !Object.keys(st?.marks ?? {}).length} onClick={() => go({ v: 'mapImage' })}>分享位置圖</button>
            </div>
            {siteNotes(st, decon, P).filter((n) => n.level !== 'info').map((n) => <div key={n.text} className={`panel ${n.level}`}><b>{n.text}</b></div>)}
          </section>
          <section className="card stack">
            <h2>走到進攻開口</h2>
            <div className="row">
              <button type="button" className="btn" aria-label="步行減 1 分" onClick={() => save('步行時間', () => ({ walkMin: Math.max(0, walk - 1) }))}>−</button>
              <b className="big grow" style={{ textAlign: 'center' }}>{st?.walkMin === undefined ? '—' : walk} 分</b>
              <button type="button" className="btn" aria-label="步行加 1 分" onClick={() => save('步行時間', () => ({ walkMin: walk + 1 }))}>＋</button>
            </div>
            {walk > P.station.walkWarnMin && (
              <div className="panel warn"><b>超過 {P.station.walkWarnMin} 分鐘：在開口預置擔架、水、灑水與冰浴器材。</b></div>
            )}
          </section>
          <section className="card stack">
            <h2>人員配置 {lack.length ? `（缺 ${lack.length} 項）` : '（已齊）'}</h2>
            <p className="muted">Rehab 指揮官：{snap.incident.commander || '未填'}</p>
            <datalist id="medics">{medics.map((m) => <option key={m} value={m} />)}</datalist>
            {STAFF_ROLES.map((r) => <StaffField key={r.id} role={r} value={st?.staff[r.id] ?? ''} commander={snap.incident.commander} onSave={(v) => save(`${r.label}：${v || '清除'}`, (s) => ({ staff: { ...s.staff, [r.id]: v } }))} />)}
          </section>
        </div>
        <div className="stack">
          <section className="card stack">
            <h2>開站檢核 {Object.keys(st?.checks ?? {}).length}/{STATION_CHECKS.length}</h2>
            {STATION_CHECKS.map((c) => {
              const at = st?.checks[c];
              return (
                <button
                  key={c} type="button" className="btn quiet pick" aria-pressed={Boolean(at)}
                  onClick={() => save(`檢核${at ? '取消' : '完成'}：${c}`, (s) => {
                    const { [c]: done, ...rest } = s.checks;
                    return { checks: done ? rest : { ...s.checks, [c]: Date.now() } };
                  })}
                ><span className="box" aria-hidden>{at ? '✓' : ''}</span><span>{c}</span></button>
              );
            })}
          </section>
          <section className="card stack">
            <h2>環境與器材 {gearLack.length > 0 && `（缺 ${gearLack.length} 項）`}</h2>
            {gearLack.length > 0 && <button type="button" className="btn primary" onClick={() => go({ v: 'demand' })}>把缺的器材列入需求</button>}
            {GEAR.map((g) => (
              <details key={g.group}>
                <summary>{g.group}　{g.items.filter((x) => st?.gear[x]).length}/{g.items.length}</summary>
                <div className="stack">
                  {g.items.map((x) => (
                    <div key={x} className="gear" role="group" aria-label={x}>
                      <span>{x}</span>
                      {(['有', '缺', '不適用'] as const).map((v) => (
                        <button key={v} type="button" className="btn quiet" aria-pressed={st?.gear[x] === v} onClick={() => save(`${x}：${v}`, (s) => ({ gear: { ...s.gear, [x]: v } }))}>{v}</button>
                      ))}
                    </div>
                  ))}
                </div>
              </details>
            ))}
          </section>
        </div>
      </div>
    </div>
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
