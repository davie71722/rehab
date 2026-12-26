/** 火場四面、五區與 Rehab 站選址的幾何計算 */
import type { Protocol } from '../config/protocol';
import type { Face, LatLng, Station } from './types';

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
export const norm = (d: number) => ((d % 360) + 360) % 360;
/** 兩方位夾角，0–180 */
export const angleBetween = (a: number, b: number) => Math.abs(((norm(a - b) + 180) % 360) - 180);

export function move(p: LatLng, bearing: number, m: number): LatLng {
  const lat = p.lat + deg((m * Math.cos(rad(bearing))) / R);
  return { lat, lng: p.lng + deg((m * Math.sin(rad(bearing))) / (R * Math.cos(rad(p.lat)))) };
}
/** b 相對於 a 的東、北距離（公尺） */
function delta(a: LatLng, b: LatLng) {
  return { e: rad(b.lng - a.lng) * R * Math.cos(rad((a.lat + b.lat) / 2)), n: rad(b.lat - a.lat) * R };
}
export function distance(a: LatLng, b: LatLng): number {
  const { e, n } = delta(a, b);
  return Math.hypot(e, n);
}
export function bearing(a: LatLng, b: LatLng): number {
  const { e, n } = delta(a, b);
  return norm(deg(Math.atan2(e, n)));
}

export const FACES: readonly Face[] = [1, 2, 3, 4];
export const FACE_LABEL: Record<Face, string> = { 1: '第一面', 2: '第二面', 3: '第三面', 4: '第四面' };
export const ZONE_LABEL = ['第一區（甲）', '第二區（乙）', '第三區（丙）', '第四區（丁）', '第五區（戊）'] as const;

/** 第一面為入口面，俯看順時針依序為第二、三、四面 */
export const faceBearing = (face1Deg: number, f: Face) => norm(face1Deg + (f - 1) * 90);

type Box = Pick<Station, 'face1Deg' | 'widthM' | 'depthM'> & { fire: LatLng };
const half = (s: Box, f: Face) => (f % 2 === 1 ? s.depthM : s.widthM) / 2;

/** 某一面外側 extra 公尺處，用來放標籤 */
export const facePoint = (s: Box, f: Face, extra = 0) => move(s.fire, faceBearing(s.face1Deg, f), half(s, f) + extra);

/** 兩面相交的角；k 為比例，1 = 建物外角 */
const corner = (s: Box, a: Face, b: Face, k = 1) =>
  move(move(s.fire, faceBearing(s.face1Deg, a), half(s, a) * k), faceBearing(s.face1Deg, b), half(s, b) * k);

/** 建物外框：一二角、二三角、三四角、四一角 */
export const outline = (s: Box, k = 1): LatLng[] => [corner(s, 1, 2, k), corner(s, 2, 3, k), corner(s, 3, 4, k), corner(s, 4, 1, k)];

/** 第一至第四區在各角、第五區在中央 */
export const zonePoints = (s: Box): LatLng[] => [...outline(s, 0.68), s.fire];

/** 某點位於火場的哪一面（以建物長寬比例判斷） */
export function faceOf(s: Box, p: LatLng): Face {
  const { e, n } = delta(s.fire, p);
  const along = (f: Face) => {
    const b = rad(faceBearing(s.face1Deg, f));
    return (e * Math.sin(b) + n * Math.cos(b)) / half(s, f);
  };
  return FACES.reduce((best, f) => (along(f) > along(best) ? f : best), 1 as Face);
}

const box = (s?: Station): Box | undefined => (s?.fire ? { ...s, fire: s.fire } : undefined);

/** 有座標以座標為準，否則用手動指定的面 */
export function placeFace(s: Station | undefined, kind: 'rehab' | 'opening'): Face | undefined {
  const b = box(s);
  const mark = s?.marks[kind];
  if (b && mark) return faceOf(b, mark);
  return kind === 'rehab' ? s?.rehabFace : s?.openingFace;
}

export type WindSide = '上風' | '側風' | '下風';
export function windSide(s: Station, p: LatLng, protocol: Protocol): WindSide | undefined {
  if (!s.fire || s.windFromDeg === undefined) return undefined;
  const a = angleBetween(bearing(s.fire, p), s.windFromDeg);
  if (a <= protocol.station.windSectorDeg) return '上風';
  return a >= 180 - protocol.station.windSectorDeg ? '下風' : '側風';
}

export const COMPASS = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'] as const;
export const compass = (d: number) => COMPASS[Math.round(norm(d) / 45) % 8]!;

export interface SiteNote { level: 'ok' | 'warn' | 'info'; text: string }

/** 選址檢查：只列能由地圖判斷的事，其餘由檢核表人工確認 */
export function siteNotes(s: Station | undefined, needsDecon: boolean, p: Protocol): SiteNote[] {
  const notes: SiteNote[] = [];
  const rehab = s?.marks.rehab;
  if (!s?.fire || !rehab) return notes;
  const side = windSide(s, rehab, p);
  if (side === '上風') notes.push({ level: 'ok', text: 'Rehab 站在上風側' });
  else if (side) notes.push({ level: 'warn', text: `Rehab 站在${side}側，請改設上風處` });
  else notes.push({ level: 'info', text: '尚未設定風向，無法判斷上風' });
  const far = (to: LatLng) => `${Math.round(distance(rehab, to))} 公尺`;
  notes.push({ level: 'info', text: `距火場中心 ${far(s.fire)}` });
  if (s.marks.opening) notes.push({ level: 'info', text: `距進攻開口直線 ${far(s.marks.opening)}` });
  if (s.marks.ambulance) notes.push({ level: 'info', text: `距救護車 ${far(s.marks.ambulance)}` });
  else notes.push({ level: 'warn', text: '尚未標示救護車位置' });
  if (needsDecon && !s.marks.decon) notes.push({ level: 'warn', text: '工廠或化學火災：尚未標示除污區' });
  return notes;
}

/** Rehab 站位置的文字，例如「第三面 Rehab 站」 */
export function rehabPlace(s: Station | undefined): string {
  const f = placeFace(s, 'rehab');
  return f ? `${FACE_LABEL[f]} Rehab 站` : 'Rehab 站';
}
