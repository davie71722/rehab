/** 含切點的畫面文字，全部由 protocol 產生，改 protocol.ts 後文字與規則同步。 */
import type { Protocol } from '../config/protocol';
import { byRound } from './time';
import type { ReleaseKey } from './release';
import { CHEST_PAIN } from './triage';
import type { Status } from './types';

export const t1 = (n: number) => n.toFixed(1);

export const STATUS_LABEL: Record<Status, string> = {
  UNASSESSED: '待量測',
  READY: '可入室',
  WORKING: '作業中',
  ARRIVED: '待篩檢',
  RESTING: '休息補水',
  COOLING: '主動降溫',
  EMERGENCY: '熱急症',
  MEDICAL: '醫療評估',
  OUT: '停止出勤',
};

export function bpCriterion(p: Protocol): string {
  const { sbpMin, sbpMax, dbpMin, dbpMax } = p.release;
  const s = sbpMin === null ? `收縮壓 ≤ ${sbpMax}` : `收縮壓 ${sbpMin}–${sbpMax}`;
  const d = dbpMin === null ? `舒張壓 ≤ ${dbpMax}` : `舒張壓 ${dbpMin}–${dbpMax}`;
  return `${s} 且${d}`;
}

export function releaseCriteria(
  p: Protocol,
  rounds: number,
): Record<ReleaseKey, { label: string; criterion: string }> {
  const r = p.release;
  return {
    rest: {
      label: '休息時間',
      criterion: rounds <= 0 ? '首次進場免計' : `≥ ${byRound(r.restMinByRound, rounds)} 分鐘`,
    },
    mental: { label: '意識與步態', criterion: '清楚、步態正常' },
    symptoms: { label: '症狀', criterion: '無症狀' },
    temp: { label: '體溫', criterion: `< ${t1(r.tempBelowC)}°C` },
    hr: { label: '心率', criterion: `≤ ${rounds <= 0 ? r.hrMaxFirstEntry : r.hrMax}／分` },
    bp: { label: '血壓', criterion: bpCriterion(p) },
    spo2: { label: 'SpO₂', criterion: `≥ ${r.spo2Min}%` },
    rr: { label: '呼吸', criterion: `${r.rrMin}–${r.rrMax}／分` },
    spco: { label: 'SpCO', criterion: `≤ ${r.spcoMax}%，有儀器才量` },
    hydrated: { label: '補水', criterion: rounds <= 0 ? '已補水' : `已補水至少 ${r.hydrationMl.join('–')} mL` },
    medic: { label: '救護人員評估', criterion: rounds <= 0 ? '首次進場免' : '確認體能已恢復' },
  };
}

/** 評估不符合時的降溫建議（2026-12-26 指示） */
export const COOL_DOWN_TIP = '先到開冷氣的救護車或大風扇前降溫，時間到再重測。';

/** 照護區補水提醒（消防署指引十五、十六） */
export const hydrationText = (p: Protocol) =>
  `補水至少 ${p.release.hydrationMl.join('–')} mL，小口頻繁。水或電解質飲料；避免含咖啡因高糖飲料、能量飲料、碳酸飲料，禁酒。`;

/** 尚未訂下限的血壓項目；空陣列 = 都已訂 */
export const bpLowerPending = (p: Protocol): string[] => [
  ...(p.release.sbpMin === null ? ['收縮壓'] : []),
  ...(p.release.dbpMin === null ? ['舒張壓'] : []),
];

const roundRows = (values: readonly number[]) =>
  values.map((v, i) => `第 ${i + 1} 輪${i === values.length - 1 ? '起' : ''} ${v} 分鐘`).join('；');

/** 設定頁的切點總表 */
export function protocolTable(p: Protocol): { group: string; rows: [string, string][] }[] {
  return [
    {
      group: '出場快篩',
      rows: [
        ['紅：熱急症', `意識或步態異常，或體溫 ≥ ${t1(p.screen.redTempC)}°C`],
        ['橙：主動降溫', `體溫 ≥ ${t1(p.screen.orangeTempC)}°C，或有症狀`],
        ['待篩檢逾時', `${p.timing.arrivedOverdueMin} 分鐘`],
      ],
    },
    {
      group: '放行評估',
      rows: [
        ...Object.entries(releaseCriteria(p, 1))
          .filter(([k]) => k !== 'rest')
          .map(([, c]): [string, string] => [c.label, c.criterion]),
        ['作業後休息', roundRows(p.release.restMinByRound)],
        ...bpLowerPending(p).map((x): [string, string] => [`${x}下限`, '未訂，App 不會攔下過低的值']),
        [
          '強制轉醫療評估',
          `${CHEST_PAIN}；收縮壓 < ${p.medical.sbpBelow} 或 > ${p.medical.sbpAbove}；連續兩次心率 > ${p.medical.hrAbove}；SpCO > ${p.medical.spcoAbove}%`,
        ],
        ['醫療評估中監測', `每 ${p.medical.monitorMin}–${p.medical.monitorMaxMin} 分鐘`],
        ['強制轉主動降溫', `體溫 ≥ ${t1(p.release.forceCoolingTempC)}°C`],
        ['不符合後重測', `${p.release.recheckMin} 分鐘`],
        ['轉醫療評估', `休息滿 ${p.release.toMedicalAfterRestMin} 分鐘後不符合，降溫後重測仍不符合`],
        ['可入室有效時間', `${p.timing.readyValidMin} 分鐘`],
        ['初次進場前心率', releaseCriteria(p, 0).hr.criterion],
        ['不進火場的人員', p.timing.nonEntryAssessEveryMin === null ? '免量測；要進場須先完整評估' : `每 ${p.timing.nonEntryAssessEveryMin} 分鐘評估`],
      ],
    },
    {
      group: '作業時間提醒',
      rows: [
        ['依輪次', roundRows(p.work.limitMinByRound)],
        ['考慮換人', `第 ${p.work.considerSwapFromRound} 輪起`],
      ],
    },
    {
      group: '環境不適程度（修正後熱指數）',
      rows: p.heat.levels.map((l, i): [string, string] => {
        const next = p.heat.levels[i + 1];
        return [l.label, `${i === 0 ? `< ${t1(next!.minC)}` : `≥ ${t1(l.minC)}`}°C${l.action ? `，${l.action}` : ''}`];
      }),
    },
    {
      group: '降溫',
      rows: [
        ['主動降溫重測', `每 ${p.cooling.roundMin} 分鐘；連續 ${p.cooling.maxFailedRounds} 輪未達標轉醫療評估`],
        ['熱急症降溫目標', `${p.emergency.goalMin} 分鐘內`],
        ['準備停止冰浴', `肛溫 ≤ ${t1(p.emergency.rectalPrepareStopC)}°C`],
        ['停止冰浴', `肛溫 ≤ ${t1(p.emergency.rectalStopC)}°C`],
        ['沒有肛溫時', `冰浴 ${p.emergency.noRectalDiscussMin}–${p.emergency.noRectalDiscussMax} 分鐘後，與醫療指導醫師討論送醫`],
      ],
    },
  ];
}
