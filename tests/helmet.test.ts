import { describe, expect, it } from 'vitest';
import { parseHelmet } from '../src/ocr/helmet';
import type { Line } from '../src/ocr/pipeline';

const L = (text: string, size = 100, score = 0.97): Line => ({ text, size, score, w: 100, x: 0, y: 0 });

describe('從頭盔文字挑出分隊與姓名', () => {
  it.each<[string, Line[], string | undefined, string | undefined, boolean]>([
    ['一般', [L('湖口分隊', 60), L('陳志豪')], '湖口', '陳志豪', false],
    ['只有分隊名', [L('竹東', 60), L('林冠宇')], '竹東', '林冠宇', false],
    ['名單用全名', [L('新工分隊', 60), L('蔡婷翰')], '新工（工業）', '蔡婷翰', false],
    ['異體字、簡體字轉回正體', [L('横山消防分隊', 60), L('张国荣')], '橫山', '張國榮', false],
    ['去掉職稱與機關名', [L('新竹縣政府消防局', 90), L('關西分隊', 60), L('小隊長吳佳穎', 80)], '關西', '吳佳穎', false],
    ['職稱單獨一行', [L('六家分隊', 60), L('分隊長', 90), L('王大明')], '六家', '王大明', false],
    ['同一行', [L('湖口分隊王大明')], '湖口', '王大明', false],
    ['差一個字 → 帶入但請確認', [L('芎休分隊', 60), L('余憲智')], '芎林', '余憲智', true],
    ['外縣市 → 照字帶入但請確認', [L('龜山分隊', 60), L('李宗翰')], '龜山', '李宗翰', true],
    ['信心不足 → 請確認', [L('湖口分隊', 60), L('陳志豪', 100, 0.7)], '湖口', '陳志豪', true],
    ['讀不到姓名', [L('湖口分隊', 60)], '湖口', undefined, true],
    ['什麼都沒有', [L('119', 60), L('3M')], undefined, undefined, true],
    ['兩個字、四個字的姓名', [L('北埔分隊', 60), L('歐陽志明')], '北埔', '歐陽志明', false],
    ['姓與分隊同字不誤判', [L('山崎分隊', 60), L('高鐵生')], '山崎', '高鐵生', false],
  ])('%s', (_, lines, unit, name, unsure) => {
    expect(parseHelmet(lines)).toEqual({ unit, name, unsure });
  });
});
