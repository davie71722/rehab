/** 從頭盔上的文字挑出分隊與姓名 */
import { UNITS } from '../config/units';
import type { Line } from './pipeline';

export interface Helmet {
  unit?: string;
  name?: string;
  /** 有任一項沒把握，請使用者確認 */
  unsure: boolean;
}

const SURE = 0.9;
/** 職稱與單位字樣，不是姓名 */
const TITLES = /(大隊長|中隊長|分隊長|小隊長|副隊長|隊長|隊員|組長|科長|指揮官|安全官|役男|教官)/g;
const NOISE = /(新竹縣|新竹市|政府|消防局|消防|救護|義勇|義消|特搜|搜救|救助|大隊|中隊|防火|安全|第[一二三四五六]|臺灣|台灣|中華民國)/g;
const short = (u: string) => u.replace(/（.*?）/g, '');
/** 辨識模型同時認得簡體、日文字形；臺灣頭盔上的字一律轉回正體。臺灣本來就有人使用的字（如杰、台、庄）不轉。 */
const VARIANTS = new Map(
  '横橫豊豐関關鉄鐵宝寶东東国國荣榮栄榮伟偉黄黃刘劉张張陈陳郑鄭谢謝吴吳许許赖賴罗羅叶葉苏蘇卢盧邓鄧颜顏简簡锺鍾冯馮萧蕭蒋蔣温溫宽寬广廣広廣圣聖龙龍凤鳳兴興胜勝达達强強铭銘镇鎮泽澤沢澤润潤玮瑋维維纬緯骏駿腾騰轩軒贤賢宾賓宪憲宁寧齐齊庆慶义義仪儀颖穎莹瑩丽麗资資贵貴徳德恵惠户戶队隊隊隊长長员員峯峰鸿鴻鹏鵬诚誠凯凱裕裕绍紹纪紀红紅绮綺赵趙孙孫马馬阎閻韩韓杨楊'
    .match(/../gu)!.map((p) => [[...p][0]!, [...p][1]!]),
);
const han = (t: string) => [...t.replace(/[^\u3400-\u9fff]/g, '')].map((c) => VARIANTS.get(c) ?? c).join('');

/** 只差一個字也接受（例如「芎」讀成形近字），但不能同時像兩個分隊 */
function matchUnit(text: string): { unit: string; exact: boolean } | undefined {
  const names = UNITS.filter((u) => u !== '義消' && u !== '外縣市支援');
  const exact = names.find((u) => text === short(u));
  if (exact) return { unit: exact, exact: true };
  const near = names.filter((u) => short(u).length === text.length && [...short(u)].filter((c, i) => c !== text[i]).length === 1);
  return near.length === 1 ? { unit: near[0]!, exact: false } : undefined;
}

export function parseHelmet(lines: readonly Line[]): Helmet {
  let unit: string | undefined;
  let unitSure = false;
  const names: { text: string; size: number; score: number }[] = [];
  const setUnit = (raw: string, score: number, labelled: boolean) => {
    const body = raw.replace(NOISE, '');
    const m = matchUnit(body);
    if (m && (labelled || m.exact) && (!unit || !unitSure)) { unit = m.unit; unitSure = m.exact && score >= SURE; return true; }
    // 外縣市或名單外的分隊：照讀到的字帶入，請使用者確認
    if (!m && labelled && !unit && body.length >= 2 && body.length <= 4) { unit = body; unitSure = false; return true; }
    return Boolean(m && labelled);
  };
  for (const l of lines) {
    let t = han(l.text);
    const cut = t.match(/^(.*?)分?隊(?!長|員)(.*)$/);
    if (cut) {
      if (cut[1]) setUnit(cut[1]!, l.score, true);
      t = cut[2]!;
    } else if (setUnit(t, l.score, false)) continue;
    // 「湖口王大明」寫在同一行
    const lead = UNITS.map(short).find((u) => t.length >= u.length + 2 && t.startsWith(u));
    if (lead && !unit) { setUnit(lead, l.score, false); t = t.slice(lead.length); }
    t = t.replace(TITLES, '').replace(NOISE, '');
    if (t.length >= 2 && t.length <= 4) names.push({ text: t, size: l.size, score: l.score });
  }
  // 姓名通常字最大；三個字優先於兩個或四個字
  names.sort((a, b) => b.size * (b.text.length === 3 ? 1.3 : 1) - a.size * (a.text.length === 3 ? 1.3 : 1));
  const name = names[0];
  return { unit, name: name?.text, unsure: !unit || !unitSure || !name || name.score < SURE || (names[1] !== undefined && names[1].size > name.size * 0.8) };
}
