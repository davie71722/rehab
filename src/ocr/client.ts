import { useSyncExternalStore } from 'react';
import type { Helmet } from './helmet';
import type { Pixels } from './pipeline';
import type { FromWorker, ToWorker } from './worker';

/** 模型與執行環境的總大小，用來顯示下載進度 */
const TOTAL = 46_100_000;
export const OCR_MB = Math.round(TOTAL / 1e6);

export interface OcrState { status: 'idle' | 'loading' | 'ready' | 'failed'; percent: number }
let state: OcrState = { status: 'idle', percent: 0 };
const listeners = new Set<() => void>();
const set = (s: OcrState) => { state = s; listeners.forEach((f) => f()); };
export const useOcr = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => state);

let worker: Worker | undefined;
let next = 0;
const waiting = new Map<number, (h: Helmet | undefined) => void>();
const send = (m: ToWorker, transfer: Transferable[] = []) => worker!.postMessage(m, transfer);

/** 載入辨識功能。第一次需要網路，之後離線可用。 */
export function prepareOcr() {
  if (state.status === 'loading' || state.status === 'ready') return;
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: m }: MessageEvent<FromWorker>) => {
      if (m.type === 'progress') set({ status: 'loading', percent: Math.min(99, Math.round((m.done / TOTAL) * 100)) });
      else if (m.type === 'ready') set({ status: 'ready', percent: 100 });
      else if (m.type === 'failed') set({ status: 'failed', percent: 0 });
      else {
        waiting.get(m.id)?.(m.type === 'result' ? m.helmet : undefined);
        waiting.delete(m.id);
      }
    };
    worker.onerror = () => {
      set({ status: 'failed', percent: 0 });
      waiting.forEach((f) => f(undefined));
      waiting.clear();
      worker = undefined;
    };
  }
  set({ status: 'loading', percent: 0 });
  send({ type: 'load', base: new URL('ocr/', document.baseURI).href });
}

/** 讀不到或功能沒載入時回傳 undefined */
export function readHelmet(pixels: Pixels): Promise<Helmet | undefined> {
  prepareOcr();
  return new Promise((ok) => {
    const id = next++;
    waiting.set(id, ok);
    send({ type: 'read', id, pixels }, [pixels.data.buffer as ArrayBuffer]);
  });
}
