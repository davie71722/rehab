/** 從生理監視器、血壓計、血氧機、體溫計的畫面挑出生命徵象 */
import type { Line } from './pipeline';

export type Field = 'temp' | 'hr' | 'sbp' | 'dbp' | 'spo2' | 'rr';
export interface Reading {
  values: Partial<Record<Field, number>>;
  /** 沒有把握的欄位，請使用者核對 */
  unsure: Field[];
}

const SURE = 0.9;
/** 判讀時可接受的範圍，用來排除時間、床號、警報上下限等數字；不是臨床切點 */
const RANGE: Record<Field, [number, number]> = { temp: [30, 44], hr: [30, 230], sbp: [60, 260], dbp: [30, 160], spo2: [60, 100], rr: [4, 60] };
const ok = (f: Field, v: number) => v >= RANGE[f][0] && v <= RANGE[f][1];

const LABELS: [Field | 'bp', RegExp][] = [
  ['spo2', /S[PA][O0]2|S[PN][O0]|SAT|血氧|^[%％]$/],
  ['sbp', /^SYS|收縮|收缩|最高|高壓|高压/],
  ['dbp', /^D[I1]A|舒張|舒张|最低|低壓|低压/],
  ['bp', /N[I1]BP|^BP|^ABP|^ART|血壓|血压/],
  ['rr', /^RR|RESP|^RES|呼吸/],
  ['temp', /TE?M?P$|^T[12]?$|體溫|体温|[°℃]C?/],
  ['hr', /^HR|^PR|[EB]CG|PULSE|PUL|脈|脉|心率|心跳|BPM/],
];

interface Num { v: number; l: Line; weak: boolean }

export function parseMonitor(lines: readonly Line[]): Reading {
  const values: Reading['values'] = {};
  const unsure = new Set<Field>();
  const set = (f: Field, v: number, sure: boolean) => {
    if (values[f] !== undefined || !ok(f, v)) return false;
    values[f] = v;
    if (!sure) unsure.add(f);
    return true;
  };
  const labels: { f: Field | 'bp'; l: Line }[] = [];
  const nums: Num[] = [];
  const pairs: { s: number; d: number; sure: boolean; size: number }[] = [];

  for (const l of lines) {
    const t = l.text.toUpperCase().replace(/[\s　]/g, '');
    const sure = l.score >= SURE;
    const label = LABELS.find(([, re]) => re.test(t));
    if (label) labels.push({ f: label[0], l });
    if (/\d{1,2}:\d{2}/.test(t)) continue; // 時間
    const bare = t.replace(/[（(][^）)]*[）)]?/g, ''); // 括號內是平均壓
    const pair = bare.match(/(\d{2,3})[/\\|丿](\d{2,3})/);
    if (pair) { pairs.push({ s: +pair[1]!, d: +pair[2]!, sure, size: l.size }); continue; }
    // 斜線被讀成 1：137154 → 137/54
    const glued = bare.match(/^(\d{2,3})1(\d{2,3})$/);
    if (glued && bare.length >= 5 && ok('sbp', +glued[1]!) && ok('dbp', +glued[2]!)) { pairs.push({ s: +glued[1]!, d: +glued[2]!, sure: false, size: l.size }); continue; }
    const deg = bare.match(/(3\d|4[0-3])[.,。·](\d)/);
    if (deg) { set('temp', Number(`${deg[1]}.${deg[2]}`), sure); continue; }
    const int = bare.match(/^\D{0,6}(\d{2,3})\D{0,4}$/);
    if (!int || /[（(]/.test(t[0] ?? '')) continue;
    // 標籤與數字在同一行，例如「HR 88」
    const v = +int[1]!;
    if (label && label[0] !== 'bp' && /[A-Z\u4e00-\u9fff]/.test(bare.replace(/BPM|MMHG|MIN/g, '')) && set(label[0], v, sure)) continue;
    nums.push({ v, l, weak: !sure });
  }

  pairs.sort((a, b) => b.size - a.size);
  const p = pairs[0];
  if (p && p.s > p.d && ok('sbp', p.s) && ok('dbp', p.d)) { set('sbp', p.s, p.sure); set('dbp', p.d, p.sure); }

  // 數字找最近的標籤：標籤通常在上方或左方。字太小的（警報上下限）不列入。
  const biggest = Math.max(0, ...nums.map((n) => n.l.size));
  const big = nums.filter((n) => n.l.size >= biggest * 0.38);
  const cands = big.flatMap((n) => labels.flatMap(({ f, l }) => {
    if (f === 'bp') return [];
    const h = n.l.size;
    const dx = (n.l.x - n.l.w / 2 - (l.x - l.w / 2)) / h;
    const dy = (n.l.y - l.y) / h;
    // 上方：垂直 0–2.2 個字高、左緣相近；左方：同一列；單位（右側的 % 、bpm）也算
    const above = dy > 0.2 && dy < 2.4 && Math.abs(dx) < 2 ? dy + Math.abs(dx) * 0.6 : Infinity;
    const gap = (n.l.x - n.l.w / 2 - (l.x + l.w / 2)) / h;
    const left = Math.abs(dy) < 0.75 && gap > -0.4 && gap < 6 ? 0.5 + Math.max(0, gap) * 0.45 + Math.abs(dy) : Infinity;
    const after = (l.x - l.w / 2 - (n.l.x + n.l.w / 2)) / h;
    const right = Math.abs(dy) < 1.1 && after > -0.3 && after < 1.6 ? 1.6 + after + Math.abs(dy) : Infinity;
    const cost = Math.min(above, left, right);
    return Number.isFinite(cost) && ok(f, n.v) && f !== 'temp' ? [{ n, f, cost }] : [];
  })).sort((a, b) => a.cost - b.cost);
  const used = new Set<Num>();
  for (const c of cands) {
    if (used.has(c.n) || values[c.f] !== undefined) continue;
    // 有第二個欄位也幾乎一樣近時，標成沒把握
    const rival = cands.some((o) => o.n === c.n && o.f !== c.f && values[o.f] === undefined && o.cost < c.cost + 0.25);
    if (set(c.f, c.n.v, !c.n.weak && !rival)) used.add(c.n);
  }

  // 沒有標籤的血壓計：三個數字由上而下為收縮壓、舒張壓、脈搏
  const rest = big.filter((n) => !used.has(n));
  if (values.sbp === undefined && values.dbp === undefined && rest.length >= 2 && !values.spo2) {
    const col = [...rest].sort((a, b) => a.l.y - b.l.y);
    const [a, b, c] = col;
    if (a && b && a.v > b.v && ok('sbp', a.v) && ok('dbp', b.v) && b.l.y - a.l.y > a.l.size * 0.6) {
      set('sbp', a.v, false);
      set('dbp', b.v, false);
      if (c) set('hr', c.v, false);
    }
  }
  if (values.sbp !== undefined && values.dbp !== undefined && values.sbp <= values.dbp) { unsure.add('sbp'); unsure.add('dbp'); }
  return { values, unsure: [...unsure] };
}
