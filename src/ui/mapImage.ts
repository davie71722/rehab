/** 把底圖、四面、站點標示合成一張可分享的圖片 */
import { ATTRIBUTION, MARKS, TILE_MAX_ZOOM, tileUrl, type Basemap, type MarkKind } from '../config/logistics';
import type { Protocol } from '../config/protocol';
import { coordText } from '../engine/coords';
import { compass, FACE_LABEL, facePoint, FACES, move, norm, outline, rehabPlace, ZONE_LABEL, zonePoints } from '../engine/site';
import { hhmm } from '../engine/time';
import type { LatLng, Snapshot } from '../engine/types';

const W = 1080;
const HEAD = 170;
const MAP = 1000;
const TILE = 256;
const FONT = '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif';
const TILE_TIMEOUT = 8000;

const world = (p: LatLng, z: number) => {
  const n = TILE * 2 ** z;
  const r = (p.lat * Math.PI) / 180;
  return { x: ((p.lng + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n };
};

const loadTile = (url: string) =>
  new Promise<HTMLImageElement | undefined>((ok) => {
    const img = new Image();
    const t = setTimeout(() => ok(undefined), TILE_TIMEOUT);
    img.crossOrigin = 'anonymous';
    img.onload = () => { clearTimeout(t); ok(img); };
    img.onerror = () => { clearTimeout(t); ok(undefined); };
    img.src = url;
  });

export interface MapImage { blob: Blob; missingTiles: number; totalTiles: number }

export async function renderMapImage(s: Snapshot, layer: Basemap, showZones: boolean, now: number, p: Protocol): Promise<MapImage> {
  const st = s.station;
  const marks = Object.entries(st?.marks ?? {}) as [MarkKind, LatLng][];
  const box = st?.fire ? { ...st, fire: st.fire } : undefined;
  const points = [...marks.map(([, q]) => q), ...(box ? [...outline(box), ...FACES.map((f) => facePoint(box, f, 12))] : [])];
  if (!points.length) throw new Error('尚未設定火場或 Rehab 站位置');

  // 選出能放進全部標示的最大縮放
  const PAD = 130;
  let z = TILE_MAX_ZOOM - 1;
  const span = (k: 'x' | 'y') => {
    const v = points.map((q) => world(q, z)[k]);
    return { min: Math.min(...v), max: Math.max(...v) };
  };
  while (z > 8 && (span('x').max - span('x').min > W - PAD * 2 || span('y').max - span('y').min > MAP - PAD * 2)) z--;
  const [sx, sy] = [span('x'), span('y')];
  const ox = (sx.min + sx.max) / 2 - W / 2;
  const oy = (sy.min + sy.max) / 2 - MAP / 2;
  const at = (q: LatLng) => ({ x: world(q, z).x - ox, y: world(q, z).y - oy + HEAD });

  const rows = marks.length + (box ? 1 : 0) + (st?.windFromDeg === undefined ? 0 : 1);
  const H = HEAD + MAP + 40 + rows * 46 + 60;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, W, H);

  // 底圖
  c.save();
  c.beginPath();
  c.rect(0, HEAD, W, MAP);
  c.clip();
  c.fillStyle = '#e6ebef';
  c.fillRect(0, HEAD, W, MAP);
  const jobs: Promise<boolean>[] = [];
  for (let x = Math.floor(ox / TILE); x * TILE < ox + W; x++) {
    for (let y = Math.floor(oy / TILE); y * TILE < oy + MAP; y++) {
      jobs.push(loadTile(tileUrl(layer, z, x, y)).then((img) => {
        if (img) c.drawImage(img, Math.round(x * TILE - ox), Math.round(y * TILE - oy + HEAD), TILE, TILE);
        return Boolean(img);
      }));
    }
  }
  const missingTiles = (await Promise.all(jobs)).filter((ok) => !ok).length;

  const text = (t: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left', bold = true) => {
    c.font = `${bold ? 700 : 400} ${size}px ${FONT}`;
    c.textAlign = align;
    c.textBaseline = 'middle';
    c.fillStyle = color;
    c.fillText(t, x, y);
  };
  /** 白底標籤，底圖再雜也看得清楚 */
  const tag = (t: string, x: number, y: number, size: number, color: string) => {
    c.font = `700 ${size}px ${FONT}`;
    const w = c.measureText(t).width + 16;
    c.fillStyle = 'rgba(255,255,255,0.92)';
    c.fillRect(x - w / 2, y - size * 0.75, w, size * 1.5);
    text(t, x, y, size, color, 'center');
  };

  if (box) {
    const path = outline(box).map(at);
    c.beginPath();
    path.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y)));
    c.closePath();
    c.fillStyle = 'rgba(163,38,56,0.22)';
    c.fill();
    c.strokeStyle = '#a32638';
    c.lineWidth = 6;
    c.stroke();
    if (showZones) zonePoints(box).forEach((q, i) => { const v = at(q); tag(ZONE_LABEL[i]!.slice(0, 3), v.x, v.y, 20, '#2e3b45'); });
    const mid = at(box.fire);
    for (const f of FACES) {
      const edge = at(facePoint(box, f));
      const len = Math.hypot(edge.x - mid.x, edge.y - mid.y) || 1;
      const [ux, uy] = [(edge.x - mid.x) / len, (edge.y - mid.y) / len];
      // 被標示擋住時往外推，直到露出來
      let out = 48;
      const blocked = () => marks.some(([, q]) => {
        const v = at(q);
        return Math.abs(v.x - (edge.x + ux * out)) < 130 && edge.y + uy * out > v.y - 60 && edge.y + uy * out < v.y + 95;
      });
      while (blocked() && out < 400) out += 20;
      tag(f === 1 ? `${FACE_LABEL[f]}（入口）` : FACE_LABEL[f], edge.x + ux * out, edge.y + uy * out, 28, '#a32638');
    }
  }
  for (const [k, q] of marks) {
    const v = at(q);
    c.beginPath();
    c.arc(v.x, v.y, k === 'rehab' ? 34 : 26, 0, Math.PI * 2);
    c.fillStyle = MARKS[k].color;
    c.fill();
    c.strokeStyle = '#fff';
    c.lineWidth = 5;
    c.stroke();
    text(MARKS[k].short, v.x, v.y, k === 'rehab' ? 36 : 26, '#fff', 'center');
    tag(k === 'rehab' ? rehabPlace(st) : MARKS[k].label, v.x, v.y + (k === 'rehab' ? 60 : 50), 26, MARKS[k].color);
  }

  // 指北與風向
  const arrow = (cx: number, cy: number, toward: number, color: string, label: string) => {
    c.beginPath();
    c.arc(cx, cy, 52, 0, Math.PI * 2);
    c.fillStyle = 'rgba(255,255,255,0.92)';
    c.fill();
    c.save();
    c.translate(cx, cy);
    c.rotate((toward * Math.PI) / 180);
    c.beginPath();
    c.moveTo(0, -42);
    c.lineTo(16, 4);
    c.lineTo(6, 4);
    c.lineTo(6, 38);
    c.lineTo(-6, 38);
    c.lineTo(-6, 4);
    c.lineTo(-16, 4);
    c.closePath();
    c.fillStyle = color;
    c.fill();
    c.restore();
    tag(label, cx, cy + 76, 24, color);
  };
  arrow(W - 80, HEAD + 80, 0, '#2e3b45', '北');
  if (st?.windFromDeg !== undefined) arrow(W - 210, HEAD + 80, norm(st.windFromDeg + 180), '#10375c', `${compass(st.windFromDeg)}風`);

  // 比例尺
  const origin = { lat: points[0]!.lat, lng: points[0]!.lng };
  const px = (m: number) => world(move(origin, 90, m), z).x - world(origin, z).x;
  const bar = [500, 200, 100, 50, 20, 10].find((m) => px(m) < 260) ?? 10;
  c.fillStyle = 'rgba(255,255,255,0.92)';
  c.fillRect(20, HEAD + MAP - 74, px(bar) + 32, 60);
  c.fillStyle = '#2e3b45';
  c.fillRect(36, HEAD + MAP - 30, px(bar), 6);
  text(`${bar} 公尺`, 36, HEAD + MAP - 52, 22, '#2e3b45');
  c.restore();

  // 標題
  c.fillStyle = '#1b2a4a';
  c.fillRect(0, 0, W, HEAD);
  text(`${rehabPlace(st)}位置圖`, 32, 52, 44, '#fff');
  text(`${[s.incident.location, s.incident.name].filter(Boolean).join(' ')}　${hhmm(now)}`, 32, 112, 30, '#fff', 'left', false);
  if (!p.approved) text('演練用', W - 32, 52, 34, '#ffd9a8', 'right');

  // 座標表
  let y = HEAD + MAP + 44;
  if (box) { text(`火場中心　${coordText(box.fire)}`, 32, y, 28, '#a32638', 'left', false); y += 46; }
  for (const [k, q] of marks) {
    text(`${k === 'rehab' ? rehabPlace(st) : MARKS[k].label}　${coordText(q)}`, 32, y, 28, '#2e3b45', 'left', k === 'rehab');
    y += 46;
  }
  if (st?.windFromDeg !== undefined) text(`風向：${compass(st.windFromDeg)}風（由${compass(st.windFromDeg)}方吹來）`, 32, y, 28, '#2e3b45', 'left', false);
  text(ATTRIBUTION, W - 32, H - 34, 24, '#55636f', 'right', false);

  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png'));
  if (!blob) throw new Error('無法產生圖片');
  return { blob, missingTiles, totalTiles: jobs.length };
}
