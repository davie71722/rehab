import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';
import {
  ATTRIBUTION, BASEMAPS, GEOCODE_HOST, HOME_VIEW, MARKS, TILE_MAX_ZOOM, tileUrl, type Basemap, type MarkKind,
} from '../config/logistics';
import { PROTOCOL as P } from '../config/protocol';
import { updateStation } from '../db/actions';
import { coordText, googleMapsUrl, isShortLink, parseCoords } from '../engine/coords';
import { bearing, COMPASS, FACE_LABEL, facePoint, FACES, norm, outline, siteNotes, ZONE_LABEL, zonePoints } from '../engine/site';
import type { LatLng, Station } from '../engine/types';
import { resolveShortLink, syncUrl } from '../sync/client';
import { useApp } from './context';
import { copyText } from './hooks';
import { Title } from './parts';

type Tool = 'fire' | 'face1' | MarkKind;
const TOOL_LABEL: Record<Tool, string> = {
  fire: '火場中心', face1: '第一面方向', ...(Object.fromEntries(Object.entries(MARKS).map(([k, v]) => [k, v.label])) as Record<MarkKind, string>),
};
const TOOLS: Tool[] = ['fire', 'face1', 'rehab', 'opening', 'ambulance', 'command', 'decon', 'supply', 'forward'];
const LAYER_KEY = 'rehab.basemap';
export const lastBasemap = () => (localStorage.getItem(LAYER_KEY) as Basemap | null) ?? 'EMAP';

const icon = (html: string, size: number) => L.divIcon({ className: '', html, iconSize: [size, size] });

function useLeaflet(st: Station | undefined, layer: Basemap, zones: boolean, onTap: (p: LatLng) => void) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>(null);
  const tiles = useRef<L.TileLayer>(null);
  const overlay = useRef<L.LayerGroup>(null);
  const tap = useRef(onTap);
  tap.current = onTap;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const m = L.map(el.current!, { zoomControl: true, attributionControl: true, maxZoom: TILE_MAX_ZOOM });
    m.attributionControl.setPrefix(false);
    overlay.current = L.layerGroup().addTo(m);
    m.on('click', (e) => tap.current({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.current = m;
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(el.current!);
    return () => { resize.disconnect(); m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    tiles.current?.remove();
    setFailed(false);
    const t = L.tileLayer(tileUrl(layer, '{z}', '{x}', '{y}'), { maxZoom: TILE_MAX_ZOOM, crossOrigin: 'anonymous', attribution: ATTRIBUTION });
    t.on('tileerror', () => setFailed(true));
    t.on('tileload', () => setFailed(false));
    t.addTo(map.current!);
    tiles.current = t;
  }, [layer]);

  /** 第一次有資料時移到火場或 Rehab 站 */
  const centred = useRef(false);
  useEffect(() => {
    if (centred.current) return;
    const p = st?.fire ?? st?.marks.rehab;
    map.current!.setView(p ?? HOME_VIEW, p ? 18 : HOME_VIEW.zoom);
    if (p) centred.current = true;
  }, [st]);

  useEffect(() => {
    const g = overlay.current!;
    g.clearLayers();
    if (st?.fire) {
      const box = { ...st, fire: st.fire };
      L.polygon(outline(box), { color: '#A32638', weight: 4, fillOpacity: 0.18, interactive: false }).addTo(g);
      for (const f of FACES) {
        L.marker(facePoint(box, f, 7), { interactive: false, icon: icon(`<b class="face">${f === 1 ? '第一面 入口' : FACE_LABEL[f]}</b>`, 0) }).addTo(g);
      }
      if (zones) zonePoints(box).forEach((p, i) => L.marker(p, { interactive: false, icon: icon(`<span class="zone">${ZONE_LABEL[i]!.slice(0, 3)}</span>`, 0) }).addTo(g));
    }
    for (const [k, p] of Object.entries(st?.marks ?? {}) as [MarkKind, LatLng][]) {
      L.marker(p, { interactive: false, icon: icon(`<span class="pin" style="background:${MARKS[k].color}">${MARKS[k].short}</span>`, 40) }).addTo(g);
    }
  }, [st, zones]);

  const fitAll = () => {
    const all = [...Object.values(st?.marks ?? {}), ...(st?.fire ? outline({ ...st, fire: st.fire }) : [])];
    if (all.length) map.current?.fitBounds(L.latLngBounds(all), { padding: [50, 50], maxZoom: 19 });
  };
  return { el, failed, fitAll, moveTo: (p: LatLng) => map.current?.setView(p, Math.max(map.current.getZoom(), 17)) };
}

interface Place { name: string; at: LatLng }

export function MapPage() {
  const { snap, back, go, run, notify } = useApp();
  const st = snap.station;
  const [tool, setTool] = useState<Tool>(st?.fire ? 'rehab' : 'fire');
  const [layer, setLayer] = useState<Basemap>(lastBasemap);
  const [zones, setZones] = useState(false);
  const [text, setText] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  const [busy, setBusy] = useState('');

  const save = (action: string, edit: (s: Station) => Partial<Station>) => run(() => updateStation(snap.incident.id, action, edit), action);

  const place = async (p: LatLng) => {
    if (tool === 'face1') {
      if (!st?.fire) return notify('請先設定火場中心');
      await save('設定第一面方向', () => ({ face1Deg: Math.round(bearing(st.fire!, p)) }));
      setTool('rehab');
    } else if (tool === 'fire') {
      await save(`設定火場中心 ${coordText(p)}`, () => ({ fire: p }));
      if (!st?.fire) setTool('face1');
    } else {
      await save(`設定${MARKS[tool].label} ${coordText(p)}`, (s) => ({ marks: { ...s.marks, [tool]: p } }));
    }
  };
  const { el, failed, moveTo, fitAll } = useLeaflet(st, layer, zones, place);
  const put = async (p: LatLng) => { moveTo(p); await place(p); setText(''); setPlaces([]); };

  const submit = async () => {
    const p = parseCoords(text);
    if (p) return put(p);
    if (isShortLink(text) && syncUrl()) {
      setBusy('讀取連結');
      const long = await resolveShortLink(text.match(/https?:\/\/\S+/)![0]).catch(() => '');
      setBusy('');
      const q = parseCoords(long);
      if (q) return put(q);
    }
    if (isShortLink(text)) return notify('短網址讀不到座標。請在 Google 地圖長按該點，複製座標再貼上');
    if (/^https?:/i.test(text.trim())) return notify('這個連結裡找不到座標');
    setBusy('搜尋中');
    try {
      const q = `${GEOCODE_HOST}/search?format=jsonv2&limit=5&countrycodes=tw&accept-language=zh-TW&q=${encodeURIComponent(text.trim())}`;
      const found = (await (await fetch(q)).json()) as { display_name: string; lat: string; lon: string }[];
      setPlaces(found.map((f) => ({ name: f.display_name, at: { lat: +f.lat, lng: +f.lon } })));
      if (!found.length) notify('找不到這個地址，請改貼座標或直接點地圖');
    } catch {
      notify('目前無法搜尋地址，請貼座標或用我的位置');
    } finally {
      setBusy('');
    }
  };
  const locate = () => {
    if (!('geolocation' in navigator)) return notify('此裝置不支援定位');
    setBusy('定位中');
    navigator.geolocation.getCurrentPosition(
      (g) => { setBusy(''); void put({ lat: g.coords.latitude, lng: g.coords.longitude }); notify(`定位誤差約 ${Math.round(g.coords.accuracy)} 公尺，請在地圖上確認`); },
      () => { setBusy(''); notify('無法定位，請允許位置權限，或貼座標'); },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };
  const step = (label: string, value: string, minus: () => void, plus: () => void) => (
    <div className="row">
      <span className="grow">{label} <b className="num">{value}</b></span>
      <button type="button" className="btn" aria-label={`${label}減少`} onClick={minus}>−</button>
      <button type="button" className="btn" aria-label={`${label}增加`} onClick={plus}>＋</button>
    </div>
  );
  const marks = Object.entries(st?.marks ?? {}) as [MarkKind, LatLng][];
  const rows: { key: 'fire' | MarkKind; label: string; at: LatLng }[] = [
    ...(st?.fire ? [{ key: 'fire' as const, label: '火場中心', at: st.fire }] : []),
    ...marks.map(([k, at]) => ({ key: k, label: MARKS[k].label, at })),
  ];
  const decon = snap.incident.type.some((t) => t === '工廠' || t === '化學');

  return (
    <div className="page">
      <Title onBack={back}>地圖設定</Title>
      <div className="scroller" role="group" aria-label="要設定的位置">
        {TOOLS.map((t) => (
          <button key={t} type="button" className="btn quiet" aria-pressed={tool === t} onClick={() => setTool(t)}>{TOOL_LABEL[t]}</button>
        ))}
      </div>
      <p><b>{tool === 'face1' ? '點入口那一側，決定第一面方向' : `點地圖設定${TOOL_LABEL[tool]}`}</b>，或貼座標、用我的位置。</p>
      <div ref={el} className="map" data-testid="map" />
      {failed && <div className="panel warn"><b>底圖無法載入。</b>位置與四面仍可設定，恢復網路後會自動顯示。</div>}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">座標、Google 地圖連結或地址
          <input value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="grid2">
          <button type="submit" className="btn primary" disabled={!text.trim() || Boolean(busy)}>{busy || `設為${TOOL_LABEL[tool]}`}</button>
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={locate}>我的位置</button>
        </div>
      </form>
      {places.map((x) => <button key={x.name} type="button" className="btn quiet" onClick={() => put(x.at)}>{x.name}</button>)}
      <div className="grid2">
        {(Object.keys(BASEMAPS) as Basemap[]).map((k) => (
          <button key={k} type="button" className="btn quiet" aria-pressed={layer === k} onClick={() => { setLayer(k); localStorage.setItem(LAYER_KEY, k); }}>{BASEMAPS[k]}</button>
        ))}
        <button type="button" className="btn quiet" aria-pressed={zones} onClick={() => setZones(!zones)}>顯示五區</button>
        <button type="button" className="btn quiet" onClick={fitAll}>看全部</button>
        <a className="btn quiet wide2" href={googleMapsUrl(st?.marks.rehab ?? st?.fire ?? HOME_VIEW)} target="_blank" rel="noopener noreferrer">開 Google 地圖</a>
      </div>
      <button type="button" className="btn primary block" disabled={!rows.length} onClick={() => go({ v: 'mapImage' })}>產生分享圖片</button>

      {siteNotes(st, decon, P).length > 0 && (
        <section className="card stack">
          <h2>選址檢查</h2>
          {siteNotes(st, decon, P).map((n) => <p key={n.text} className={n.level === 'info' ? '' : `panel ${n.level}`}>{n.text}</p>)}
        </section>
      )}
      <section className="card stack">
        <h2>風從哪裡來</h2>
        <div className="grid4">
          {COMPASS.map((c, i) => (
            <button key={c} type="button" className="btn quiet" aria-pressed={st?.windFromDeg === i * 45} onClick={() => save(`風向：${c}風`, () => ({ windFromDeg: i * 45 }))}>{c}</button>
          ))}
        </div>
      </section>
      <section className="card stack">
        <h2>建物方向與大小</h2>
        {step('第一面朝向', `${st?.face1Deg ?? 180}°`, () => save('調整第一面方向', (s) => ({ face1Deg: norm(s.face1Deg - 10) })), () => save('調整第一面方向', (s) => ({ face1Deg: norm(s.face1Deg + 10) })))}
        {step('第一面寬', `${st?.widthM ?? 20} 公尺`, () => save('調整建物大小', (s) => ({ widthM: Math.max(5, s.widthM - 5) })), () => save('調整建物大小', (s) => ({ widthM: s.widthM + 5 })))}
        {step('第一到第三面', `${st?.depthM ?? 20} 公尺`, () => save('調整建物大小', (s) => ({ depthM: Math.max(5, s.depthM - 5) })), () => save('調整建物大小', (s) => ({ depthM: s.depthM + 5 })))}
      </section>
      {rows.length > 0 && (
        <section className="card stack">
          <h2>座標</h2>
          {rows.map((r) => (
            <div key={r.key} className="stack">
              <span><b>{r.label}</b><br /><span className="num">{coordText(r.at)}</span></span>
              <div className="grid3">
                <a className="btn quiet" href={googleMapsUrl(r.at)} target="_blank" rel="noopener noreferrer">Google</a>
                <button type="button" className="btn quiet" onClick={async () => notify((await copyText(coordText(r.at))) ? '已複製座標' : '無法複製')}>複製</button>
                <button
                  type="button" className="btn quiet"
                  onClick={() => save(`移除${r.label}`, (s) => {
                    if (r.key === 'fire') return { fire: undefined };
                    const { [r.key]: _, ...rest } = s.marks;
                    return { marks: rest };
                  })}
                >移除</button>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
