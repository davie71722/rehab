/** 背景辨識頭盔。離開頁面仍會繼續；App 中途被關掉，下次開啟時用保存的照片補讀 */
import { useSyncExternalStore } from 'react';
import { applyHelmet } from '../db/actions';
import { db } from '../db/db';
import { readHelmet } from '../ocr/client';
import type { Pixels } from '../ocr/pipeline';
import { fromDataUrl } from './photo';

const KEY = 'rehab.toRead';
const load = (): string[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]; } catch { return []; } };
let pending = new Set<string>();
const listeners = new Set<() => void>();
function save(next: Set<string>) { pending = next; localStorage.setItem(KEY, JSON.stringify([...next])); listeners.forEach((f) => f()); }
export const usePending = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => pending);

export async function recognise(id: string, pixels: Pixels) {
  save(new Set(pending).add(id));
  try {
    const h = await readHelmet(pixels);
    if (h) await applyHelmet(id, h);
  } catch { /* 讀不到就由使用者填 */ } finally {
    const next = new Set(pending);
    next.delete(id);
    save(next);
  }
}
/** 用保存的縮圖再讀一次 */
export async function recogniseAgain(id: string) {
  const photo = await db.photos.get(id);
  if (photo) await recognise(id, await fromDataUrl(photo.data));
}
let resumed = false;
export function resumeHelmets() {
  if (resumed) return;
  resumed = true;
  const left = load();
  if (left.length) void (async () => { save(new Set()); for (const id of left) await recogniseAgain(id); })();
}
