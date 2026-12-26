/** §8 視覺：文字與底色對比至少 4.5:1，明暗兩種模式 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/ui/styles.css', 'utf8');
const vars = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
const blocks = [...css.matchAll(/:root \{([^}]*)\}/g)].map((m) => vars(m[1]!));
const light = blocks[0]!;
const dark = { ...light, ...blocks[1]! };

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
};
const PAIRS = [
  ['text', 'bg'], ['text', 'surface'], ['muted', 'bg'], ['muted', 'surface'], ['muted', 'idle-bg'], ['link', 'surface'], ['on-brand', 'brand'],
  ['on-brand', 'brand-2'], ['on-red', 'red'], ['red-text', 'bg'], ['red-text', 'red-bg'], ['ok', 'ok-bg'], ['warn', 'warn-bg'],
  ['warn', 'surface'], ['med', 'med-bg'], ['info', 'info-bg'], ['idle', 'idle-bg'],
];

describe.each([['淺色', light], ['深色', dark]])('%s', (_, v) => {
  it.each(PAIRS)('%s / %s', (fg, bg) => expect(ratio(v[fg!]!, v[bg!]!)).toBeGreaterThanOrEqual(4.5));
});
