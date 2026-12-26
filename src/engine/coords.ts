/** 位置輸入解析：座標、度分秒、Google 地圖連結。與「竹縣大傷後送小幫手」相同的規則，兩邊可互貼。 */
import type { LatLng } from './types';

const inTaiwan = (lat: number, lng: number) => lat > 21 && lat < 26.5 && lng > 118 && lng < 123;

function check(a: number, b: number): LatLng | undefined {
  if (inTaiwan(a, b)) return { lat: a, lng: b };
  if (inTaiwan(b, a)) return { lat: b, lng: a };
  return undefined;
}

function parseDms(t: string): LatLng | undefined {
  const re = /(\d{1,3})\s*°\s*(\d{1,2})\s*['′]\s*(\d{1,2}(?:\.\d+)?)\s*["″]?\s*([NSEW])/gi;
  const parts = [...t.matchAll(re)].map((m) => ({
    v: (+m[1]! + +m[2]! / 60 + +m[3]! / 3600) * (/[SW]/i.test(m[4]!) ? -1 : 1),
    lat: /[NS]/i.test(m[4]!),
  }));
  const lat = parts.find((p) => p.lat);
  const lng = parts.find((p) => !p.lat);
  return lat && lng ? check(lat.v, lng.v) : undefined;
}

export function parseCoords(text: string): LatLng | undefined {
  let t = text.trim();
  try { t = decodeURIComponent(t); } catch { /* 含有單獨的 %，照原文解析 */ }
  const dms = parseDms(t);
  if (dms) return dms;
  // 網址中的地標座標優先於畫面中心（@）
  const pin = t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (pin) return check(+pin[1]!, +pin[2]!);
  const m = t.match(/(-?\d{2,3}\.\d+)\s*[,，\s]\s*\+?(-?\d{2,3}\.\d+)/);
  return m ? check(+m[1]!, +m[2]!) : undefined;
}

/** Google 短網址本身不含座標，網頁無法展開 */
export const isShortLink = (t: string) => /https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(t);

export const coordText = (p: LatLng) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
export const googleMapsUrl = (p: LatLng) =>
  `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
