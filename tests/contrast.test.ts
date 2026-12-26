/** §8 視覺：文字與底色對比至少 4.5:1，明暗兩種模式 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/ui/styles.css', 'utf8');
const vars = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
const night = vars(css.match(/:root \{([^}]*)\}/)![1]!);
const day = { ...night, ...vars(css.match(/:root\[data-theme='day'\] \{([^}]*)\}/)![1]!) };

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
};
const PAIRS = [
  ['text', 'bg'], ['text', 'panel'], ['text', 'panel2'], ['text', 'blue-d'], ['muted', 'bg'], ['muted', 'panel'], ['muted', 'panel2'], ['muted', 'bar'],
  ['on', 'green'], ['on', 'blue'], ['green-t', 'green-d'], ['yellow-t', 'yellow-d'], ['red-t', 'red-d'], ['red-t', 'bg'], ['blue-t', 'blue-d'],
  ['orange', 'warn-bg'], ['orange', 'panel'], ['purple', 'purple-bg'], ['blue', 'panel'],
];

describe.each([['夜間', night], ['日間', day]])('%s', (_, v) => {
  it.each(PAIRS)('%s / %s', (fg, bg) => expect(ratio(v[fg!]!, v[bg!]!)).toBeGreaterThanOrEqual(4.5));
  it('紅底白字', () => expect(ratio('#ffffff', v.danger!)).toBeGreaterThanOrEqual(4.5));
});
