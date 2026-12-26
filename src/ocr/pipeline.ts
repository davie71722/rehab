/**
 * 在裝置上執行的文字辨識：PP-OCRv6（文字偵測 → 裁切轉正 → 文字辨識）。
 * 純運算、不碰畫面，前後處理參數與 RapidOCR 相同。
 */
export interface Pixels { data: Uint8ClampedArray | Uint8Array; width: number; height: number }
export interface Tensor { data: Float32Array; dims: readonly number[] }
export type Run = (input: Tensor) => Promise<Tensor>;
export interface Models { det: Run; rec: Run; dict: readonly string[] }
export interface Line { text: string; score: number; /** 字高（像素） */ size: number; x: number; y: number }

const DET_SIDE = 736;
const DET_THRESH = 0.3;
const BOX_THRESH = 0.5;
const UNCLIP = 1.6;
const REC_H = 48;
const REC_MAX_W = 640;
/** 直書的框：高寬比超過此值，逐字切開橫排後再辨識 */
const VERTICAL = 1.5;
const MIN_TEXT = 0.5;

type Pt = [number, number];
interface Box { c: Pt; ux: Pt; w: number; h: number }

/** 雙線性取樣，結果寫成 [-1, 1]、BGR、CHW */
function sample(src: Pixels, w: number, h: number, map: (x: number, y: number) => Pt, padW = w, gain = 1): Float32Array {
  const out = new Float32Array(3 * h * padW);
  const { data, width, height } = src;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [sx, sy] = map(x + 0.5, y + 0.5);
      const fx = Math.min(Math.max(sx - 0.5, 0), width - 1);
      const fy = Math.min(Math.max(sy - 0.5, 0), height - 1);
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(x0 + 1, width - 1);
      const y1 = Math.min(y0 + 1, height - 1);
      const ax = fx - x0;
      const ay = fy - y0;
      for (let c = 0; c < 3; c++) {
        const k = 2 - c;
        const top = data[(y0 * width + x0) * 4 + k]! * (1 - ax) + data[(y0 * width + x1) * 4 + k]! * ax;
        const bot = data[(y1 * width + x0) * 4 + k]! * (1 - ax) + data[(y1 * width + x1) * 4 + k]! * ax;
        out[c * h * padW + y * padW + x] = Math.min(255, (top * (1 - ay) + bot * ay) * gain) / 127.5 - 1;
      }
    }
  }
  return out;
}

/** 夜間照片先提亮 */
function gainOf(p: Pixels): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < p.data.length; i += 4 * 97) { sum += (p.data[i]! + p.data[i + 1]! + p.data[i + 2]!) / 3; n++; }
  const mean = sum / Math.max(1, n);
  return mean < 60 ? Math.min(5, 100 / Math.max(mean, 1)) : 1;
}

/** 凸包 → 面積最小的外接矩形 */
function minRect(pts: Pt[]): Box | undefined {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Pt[]) => {
    const s: Pt[] = [];
    for (const p of list) {
      while (s.length > 1) {
        const [a, b] = [s[s.length - 2]!, s[s.length - 1]!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        s.pop();
      }
      s.push(p);
    }
    s.pop();
    return s;
  };
  const hull = [...half(pts), ...half([...pts].reverse())];
  if (hull.length < 3) return undefined;
  let best: Box | undefined;
  let area = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i]!, hull[(i + 1) % hull.length]!];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const u: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of hull) {
      const s = p[0] * u[0] + p[1] * u[1];
      const t = -p[0] * u[1] + p[1] * u[0];
      x0 = Math.min(x0, s); x1 = Math.max(x1, s); y0 = Math.min(y0, t); y1 = Math.max(y1, t);
    }
    if ((x1 - x0) * (y1 - y0) < area) {
      area = (x1 - x0) * (y1 - y0);
      const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
      best = { c: [mx * u[0] - my * u[1], mx * u[1] + my * u[0]], ux: u, w: x1 - x0, h: y1 - y0 };
    }
  }
  if (!best) return undefined;
  // 讓 ux 盡量朝右：拍照時文字大致水平
  let { ux, w, h } = best;
  if (Math.abs(ux[0]) < Math.abs(ux[1])) { ux = [ux[1], -ux[0]]; [w, h] = [h, w]; }
  if (ux[0] < 0) ux = [-ux[0], -ux[1]];
  return { c: best.c, ux, w, h };
}

/** 機率圖 → 文字框（座標為機率圖像素） */
function boxesFrom(prob: Float32Array, W: number, H: number): Box[] {
  const seen = new Uint8Array(W * H);
  // 2×2 膨脹，接回斷開的筆畫
  const on = (x: number, y: number) =>
    prob[y * W + x]! > DET_THRESH || (x > 0 && prob[y * W + x - 1]! > DET_THRESH) ||
    (y > 0 && prob[(y - 1) * W + x]! > DET_THRESH) || (x > 0 && y > 0 && prob[(y - 1) * W + x - 1]! > DET_THRESH);
  const boxes: Box[] = [];
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (seen[i] || !on(i % W, (i / W) | 0)) continue;
    seen[i] = 1;
    stack.push(i);
    let sum = 0;
    let n = 0;
    const edge = new Map<number, [number, number]>();
    while (stack.length) {
      const k = stack.pop()!;
      const x = k % W;
      const y = (k / W) | 0;
      sum += prob[k]!;
      n++;
      const e = edge.get(y);
      if (!e) edge.set(y, [x, x]);
      else { if (x < e[0]) e[0] = x; if (x > e[1]) e[1] = x; }
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const [nx, ny] = [x + dx, y + dy];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (!seen[j] && on(nx, ny)) { seen[j] = 1; stack.push(j); }
      }
    }
    if (n < 12 || sum / n < BOX_THRESH) continue;
    const pts: Pt[] = [];
    for (const [y, [a, b]] of edge) pts.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
    const r = minRect(pts);
    if (!r || Math.min(r.w, r.h) < 3) continue;
    const d = (r.w * r.h * UNCLIP) / (2 * (r.w + r.h));
    boxes.push({ ...r, w: r.w + 2 * d, h: r.h + 2 * d });
  }
  return boxes;
}

const INK_ROWS = 240;
/** 直書欄位逐列的筆畫量（0–1），以及文字實際的上下緣 */
function rowInk(px: Float32Array): { top: number; bottom: number; ink: number[] } {
  const W = 24;
  const raw: number[] = [];
  for (let y = 0; y < INK_ROWS; y++) {
    let d = 0;
    for (let x = 1; x < W; x++) d += Math.abs(px[y * W + x]! - px[y * W + x - 1]!);
    raw.push(d);
  }
  const sorted = [...raw].sort((a, b) => a - b);
  const [lo, hi] = [sorted[Math.floor(INK_ROWS * 0.04)]!, sorted[Math.floor(INK_ROWS * 0.85)]!];
  const ink = raw.map((v) => Math.min(1, Math.max(0, (v - lo) / Math.max(1e-6, hi - lo))));
  const on = (v: number) => v > 0.2;
  return { top: Math.max(0, ink.findIndex(on)), bottom: Math.min(INK_ROWS, ink.findLastIndex(on) + 1), ink };
}

async function recognise(m: Models, src: Pixels, w: number, map: (x: number, y: number) => Pt, gain: number) {
  const width = Math.max(48, Math.min(REC_MAX_W, Math.ceil(w)));
  const pad = Math.max(320, Math.ceil(width / 32) * 32);
  const k = w / width;
  const { data, dims } = await m.rec({ data: sample(src, width, REC_H, (x, y) => map(x * k, y), pad, gain), dims: [1, 3, REC_H, pad] });
  const [, T, C] = dims as [number, number, number];
  let text = '';
  let sum = 0;
  let n = 0;
  let last = 0;
  for (let t = 0; t < T; t++) {
    let best = 0;
    let p = -1;
    for (let c = 0; c < C; c++) { const v = data[t * C + c]!; if (v > p) { p = v; best = c; } }
    if (best && best !== last) { text += m.dict[best - 1] ?? ' '; sum += p; n++; }
    last = best;
  }
  return { text: text.trim(), score: n ? sum / n : 0 };
}

export async function readText(img: Pixels, m: Models): Promise<Line[]> {
  const gain = gainOf(img);
  const scale = Math.min(1, DET_SIDE / Math.min(img.width, img.height));
  const W = Math.max(32, Math.round((img.width * scale) / 32) * 32);
  const H = Math.max(32, Math.round((img.height * scale) / 32) * 32);
  const [fx, fy] = [img.width / W, img.height / H];
  const prob = await m.det({ data: sample(img, W, H, (x, y) => [x * fx, y * fy], W, gain), dims: [1, 3, H, W] });
  const lines: Line[] = [];
  for (const b of boxesFrom(prob.data, W, H)) {
    const c: Pt = [b.c[0] * fx, b.c[1] * fy];
    const [w, h] = [b.w * fx, b.h * fy];
    const [u, v]: [Pt, Pt] = [b.ux, [-b.ux[1], b.ux[0]]];
    const at = (s: number, t: number): Pt => [c[0] + (s - w / 2) * u[0] + (t - h / 2) * v[0], c[1] + (s - w / 2) * u[1] + (t - h / 2) * v[1]];
    const vertical = h / w >= VERTICAL;
    let r: { text: string; score: number };
    if (vertical) {
      r = { text: '', score: 0 };
      const { top, bottom, ink } = rowInk(sample(img, 24, INK_ROWS, (x, y) => at((x * w) / 24, (y * h) / INK_ROWS), 24, gain));
      const [y0, len] = [(top / INK_ROWS) * h, ((bottom - top) / INK_ROWS) * h];
      for (let n = 2; n <= 6; n++) {
        const step = len / n;
        // 一個字的高度應與欄寬相近
        if (step < w * 0.55 || step > w * 1.35) continue;
        const cell = Math.max(step, w * 0.8);
        const s = cell / REC_H;
        const got = await recognise(m, img, n * REC_H, (x, y) => {
          const i = Math.min(n - 1, Math.floor(x / REC_H));
          return at((x - i * REC_H) * s + (w - cell) / 2, y0 + (i + 0.5) * step - cell / 2 + y * s);
        }, gain);
        // 切線落在字與字的空隙、每格剛好一個字，才算切對
        let cut = 0;
        for (let i = 1; i < n; i++) {
          const mid = top + ((bottom - top) * i) / n;
          const slack = ((bottom - top) / n) * 0.1;
          let low = 1;
          for (let y = Math.round(mid - slack); y <= mid + slack; y++) low = Math.min(low, ink[y] ?? 0);
          cut += low;
        }
        const score = got.score * (got.text.length === n ? 1 : 0.6) * (1 - 0.6 * (cut / (n - 1)));
        if (score > r.score) r = { text: got.text, score };
      }
    } else {
      const s = h / REC_H;
      r = await recognise(m, img, w / s, (x, y) => at(x * s, y * s), gain);
    }
    if (r.text && r.score >= MIN_TEXT) lines.push({ ...r, size: vertical ? w : h, x: c[0], y: c[1] });
  }
  return lines.sort((a, b) => a.y - b.y || a.x - b.x);
}
