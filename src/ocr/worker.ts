/** 在背景執行緒辨識，拍照不必等待。模型只下載一次，存在裝置上，之後離線可用。 */
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { parseHelmet } from './helmet';
import { parseMonitor } from './monitor';
import { readText, type Models, type Pixels, type Run } from './pipeline';

const CACHE = 'rehab-ocr-ppocrv6';
export type ToWorker = { type: 'load'; base: string } | { type: 'read'; id: number; pixels: Pixels; what: 'helmet' | 'monitor' };
export type FromWorker =
  | { type: 'progress'; done: number }
  | { type: 'ready' }
  | { type: 'failed' }
  | { type: 'result'; id: number; found: ReturnType<typeof parseHelmet> | ReturnType<typeof parseMonitor> }
  | { type: 'error'; id: number };

const post = (m: FromWorker) => self.postMessage(m);
let models: Promise<Models> | undefined;
let done = 0;

async function fetchCached(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const cache = typeof caches === 'undefined' ? undefined : await caches.open(CACHE).catch(() => undefined);
  const hit = await cache?.match(url);
  if (hit) {
    const body = new Uint8Array(await hit.arrayBuffer());
    done += body.length;
    post({ type: 'progress', done });
    return body;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`下載失敗 ${res.status}`);
  const parts: Uint8Array[] = [];
  const reader = res.body.getReader();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    parts.push(value);
    done += value.length;
    post({ type: 'progress', done });
  }
  const body = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
  await cache?.put(url, new Response(body)).catch(() => undefined);
  return body;
}

async function load(base: string): Promise<Models> {
  done = 0;
  const [wasm, det, rec, dict] = await Promise.all(
    [new URL(wasmUrl, self.location.href).href, `${base}det.onnx`, `${base}rec.onnx`, `${base}dict.txt`].map(fetchCached),
  );
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm!.buffer;
  const make = async (bytes: Uint8Array): Promise<Run> => {
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    return async (t) => {
      const out = Object.values(await s.run({ x: new ort.Tensor('float32', t.data, t.dims as number[]) }))[0]!;
      return { data: out.data as Float32Array, dims: out.dims };
    };
  };
  return { det: await make(det!), rec: await make(rec!), dict: new TextDecoder().decode(dict).split('\n') };
}

/** 監視器先讀：量測的人在等；頭盔可以慢慢來 */
const jobs: Extract<ToWorker, { type: 'read' }>[] = [];
let busy = false;
self.onmessage = ({ data: m }: MessageEvent<ToWorker>) => {
  if (m.type === 'load') {
    models ??= load(m.base);
    models.then(() => post({ type: 'ready' }), () => { models = undefined; post({ type: 'failed' }); });
    return;
  }
  // 一張一張來，避免同時佔用記憶體
  jobs.push(m);
  void work();
};

async function work() {
  if (busy) return;
  busy = true;
  while (jobs.length) {
    const urgent = jobs.findIndex((j) => j.what === 'monitor');
    const m = jobs.splice(Math.max(0, urgent), 1)[0]!;
    try {
      if (!models) throw new Error('尚未載入');
      const device = m.what === 'monitor';
      const lines = await readText(m.pixels, await models, device);
      post({ type: 'result', id: m.id, found: device ? parseMonitor(lines) : parseHelmet(lines) });
    } catch {
      post({ type: 'error', id: m.id });
    }
    // 讓出執行緒，才收得到剛送來的監視器照片
    await new Promise((ok) => setTimeout(ok, 0));
  }
  busy = false;
}
