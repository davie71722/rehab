import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';
import { ATTRIBUTION, HOME_VIEW, MARKS, TILE_MAX_ZOOM, tileUrl, type Basemap, type MarkKind } from '../config/logistics';
import { FACE_LABEL, facePoint, FACES, outline, ZONE_LABEL, zonePoints } from '../engine/site';
import type { LatLng, Station } from '../engine/types';

const html = (body: string, size: number) => L.divIcon({ className: '', html: body, iconSize: [size, size] });
const pin = (icon: string, label: string, cls: string) =>
  L.divIcon({ className: `map-pin ${cls}`, html: `<span class="mp-ic">${icon}</span><span class="mp-lb">${label}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
/** 標記不攔截點擊：點在圖示上也能設定位置 */
const mark = (p: LatLng, icon: L.DivIcon, z = 0) => L.marker(p, { icon, interactive: false, keyboard: false, zIndexOffset: z });

const DIRS = ['b', 'r', 'l', 't', 'br', 'bl', 'tr', 'tl'] as const;
/** 標籤自動避開其他標籤與圖示：重要的先挑位置（做法同大傷後送小幫手） */
function layoutLabels(m: L.Map, marks: L.Marker[], fixed: L.Marker[]) {
  const size = m.getSize();
  const items = marks
    .map((k) => ({ c: m.latLngToContainerPoint(k.getLatLng()), lb: k.getElement()?.querySelector<HTMLElement>('.mp-lb') }))
    .filter((i) => i.lb && i.c.x > -60 && i.c.y > -60 && i.c.x < size.x + 60 && i.c.y < size.y + 60);
  const used = items.map((i) => ({ x: i.c.x - 13, y: i.c.y - 13, w: 26, h: 26 }));
  // 四面的字不移動，其他標籤避開它們
  for (const k of fixed) {
    const [c, e] = [m.latLngToContainerPoint(k.getLatLng()), k.getElement()?.firstElementChild as HTMLElement | null];
    if (e) used.push({ x: c.x - e.offsetWidth / 2, y: c.y - e.offsetHeight / 2, w: e.offsetWidth, h: e.offsetHeight });
  }
  for (const { c, lb } of items) {
    const [w, h] = [lb!.offsetWidth, lb!.offsetHeight];
    let best = { cost: Infinity, x: 0, y: 0 };
    for (const [d, far] of [0, h + 2].flatMap((f) => DIRS.map((x) => [x, f] as const))) {
      const x = d.includes('r') ? 14 : d.includes('l') ? -14 - w : -w / 2;
      const y = d.includes('b') ? 14 + far : d.includes('t') ? -14 - h - far : -h / 2;
      const r = { x: c.x + x, y: c.y + y };
      let cost = 0;
      for (const u of used) cost += Math.max(0, Math.min(r.x + w, u.x + u.w) - Math.max(r.x, u.x)) * Math.max(0, Math.min(r.y + h, u.y + u.h) - Math.max(r.y, u.y));
      cost += (Math.max(0, -r.x) + Math.max(0, r.x + w - size.x)) * h + (Math.max(0, -r.y) + Math.max(0, r.y + h - size.y)) * w;
      if (cost < best.cost) best = { cost, x, y };
      if (!cost) break;
    }
    lb!.style.left = `${14 + best.x}px`;
    lb!.style.top = `${14 + best.y}px`;
    used.push({ x: c.x + best.x, y: c.y + best.y, w, h });
  }
}

export default function SceneMap({ st, draft, picking, layer = 'EMAP', zones, onTap }: {
  st?: Pick<Station, 'marks' | 'fire' | 'face1Deg' | 'widthM' | 'depthM'>;
  /** 尚未確認的新位置 */
  draft?: LatLng;
  picking: boolean; layer?: Basemap; zones?: boolean; onTap: (p: LatLng) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map>(null);
  const tiles = useRef<L.TileLayer>(null);
  const overlay = useRef<L.LayerGroup>(null);
  const marks = useRef<L.Marker[]>([]);
  const fixed = useRef<L.Marker[]>([]);
  const tap = useRef({ picking, onTap });
  tap.current = { picking, onTap };
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const m = L.map(el.current!, { maxZoom: TILE_MAX_ZOOM });
    m.attributionControl.setPrefix(false);
    overlay.current = L.layerGroup().addTo(m);
    m.on('click', (e) => { if (tap.current.picking) tap.current.onTap({ lat: e.latlng.lat, lng: e.latlng.lng }); });
    m.on('zoomend moveend resize', () => layoutLabels(m, marks.current, fixed.current));
    map.current = m;
    const resize = new ResizeObserver(() => m.invalidateSize({ pan: false }));
    resize.observe(el.current!);
    return () => {
      resize.disconnect();
      // 縮放動畫中離開頁面時，Leaflet 的計時器仍會執行而出錯，先標記動畫已結束
      (m as unknown as { _animatingZoom: boolean })._animatingZoom = false;
      m.remove();
      map.current = null;
    };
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

  // 地點改變時移過去
  const focus = st?.fire ?? st?.marks.rehab;
  const [lat, lng] = [focus?.lat, focus?.lng];
  useEffect(() => {
    const has = lat !== undefined && lng !== undefined;
    map.current!.setView(has ? [lat, lng] : HOME_VIEW, has ? 18 : HOME_VIEW.zoom, { animate: false });
  }, [lat, lng]);

  useEffect(() => {
    const g = overlay.current!;
    g.clearLayers();
    const list: L.Marker[] = [];
    const words: L.Marker[] = [];
    if (draft) list.push(mark(draft, pin('📍', '新位置', 'mp-draft'), 900));
    if (st?.fire) {
      const box = { ...st, fire: st.fire };
      L.polygon(outline(box), { color: '#d61f1f', weight: 4, fillOpacity: 0.16, interactive: false }).addTo(g);
      for (const f of FACES) words.push(mark(facePoint(box, f, 7), html(`<b class="face">${f === 1 ? '第一面 入口' : FACE_LABEL[f]}</b>`, 0)).addTo(g));
      if (zones) zonePoints(box).forEach((p, i) => mark(p, html(`<span class="zone">${ZONE_LABEL[i]!.slice(0, 3)}</span>`, 0)).addTo(g));
      list.push(mark(st.fire, pin('🚨', '事發地點', 'mp-incident'), 500));
    }
    for (const [k, p] of Object.entries(st?.marks ?? {}) as [MarkKind, LatLng][]) list.push(mark(p, pin(MARKS[k].icon, MARKS[k].label, 'mp-point'), k === 'rehab' ? 700 : 600));
    list.forEach((k) => k.addTo(g));
    marks.current = list;
    fixed.current = words;
    layoutLabels(map.current!, list, words);
  }, [st, zones, draft]);

  return (
    <div className={`map-wrap ${picking ? 'picking' : ''}`}>
      <div ref={el} className="map" data-testid="map" />
      {failed && <p className="map-note why">底圖無法載入（可能離線）。仍可用 GPS、座標設定，恢復網路後會自動顯示。</p>}
    </div>
  );
}
