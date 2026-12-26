/** 切點不可散落在 protocol.ts 以外。掃描原始碼中的切點數字與單位寫法。 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]));

const PATTERNS = [
  /(?<![\d.#])(3[6-9]|4[01])\.\d(?!\d)/, // 體溫切點
  /[<>]=?\s*(100|160|95|38|39|40|60|30|20|15|12)\b(?!%)/, // 比較式直接寫數字
  /(?<!\d)\d+ ?(分鐘|°C)/, // 文字直接寫時間、溫度
  /第 ?\d ?輪/,
];

// src/ocr 是影像處理參數，與臨床切點無關
it('src 內除 config 外沒有寫死的切點', () => {
  const hits = files('src')
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('config') && !f.includes('ocr'))
    .flatMap((f) =>
      readFileSync(f, 'utf8').split('\n').flatMap((line, i) => {
        const code = line.replace(/\/\*.*?\*\/|\/\/.*$/g, '').replace(/^\s*\/?\*.*$/, '');
        return PATTERNS.some((re) => re.test(code)) ? [`${f}:${i + 1} ${line.trim()}`] : [];
      }),
    );
  expect(hits).toEqual([]);
});
