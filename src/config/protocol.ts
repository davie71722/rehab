/**
 * 所有【待核定】切點的唯一來源。規則引擎與畫面文字都從這裡取值，
 * 其他檔案不得寫死切點（tests/no-hardcoded-cutoffs.test.ts 會檢查）。
 *
 * 註解中的 § 是 REHAB_SPEC.md 的章節。數值皆為草案，未經醫療指導委員會核定。
 * 【指引】＝內政部消防署消防人員後勤照護指引（114.12.4 內授消字第 11416063283 號函）。
 * 【月刊】＝消防月刊 115 年 1 月號「救災戰力之續航核心」（引 NFPA 1584）。
 */
export const PROTOCOL: Protocol = {
  version: '0.6-draft',
  /** false 時頁首固定顯示「草案：未經核定，僅供演練」。 */
  approved: false,

  /** §4.1 出場快篩 */
  screen: {
    redTempC: 40.0,
    orangeTempC: 38.0,
  },

  /** §4.2 放行評估 */
  release: {
    /** 休息分鐘，依「已完成輪次」索引，最後一個值沿用到之後各輪。2026-12-26 指示：一律 30（規格原為 20、30）。 */
    restMinByRound: [30],
    tempBelowC: 38.0,
    hrMax: 100,
    /** 2026-12-26 指示：初次進場前放寬（著裝、到場時心率本來就較快）；回場仍用 hrMax */
    hrMaxFirstEntry: 110,
    sbpMax: 160,
    dbpMax: 100,
    /** 2026-12-26 指示：收縮壓下限 100，與【指引】一致。null = 未訂，不判斷，畫面須提醒。 */
    sbpMin: 100,
    dbpMin: null,
    spo2Min: 95,
    rrMin: 12,
    rrMax: 20,
    /** 不符合時，下次重測間隔。2026-12-26 指示：不要太頻繁，取【指引】15–20 分鐘的上限（規格原為 10） */
    recheckMin: 20,
    /** 休息滿這個時間後評估不符合 → 先降溫再重測；重測仍不符合 → MEDICAL */
    toMedicalAfterRestMin: 30,
    /** 2026-12-26 指示：評估時體溫達此值，強制轉主動降溫，不需填完其他項目 */
    forceCoolingTempC: 38.5,
    /** 【月刊】SpCO > 5% 不能離開 REHAB 區。有儀器才量，未量不擋。 */
    spcoMax: 5,
    /** 【指引】十五(三) 照護區內至少補充 450–900 mL */
    hydrationMl: [450, 900],
  },

  /** 須留置醫療處置區的條件與監測頻率 */
  medical: {
    /** 【指引】十三(二) 收縮壓 > 160 或 < 100；心率「持續」> 110（本 App 以連續兩次量測認定） */
    sbpAbove: 160,
    sbpBelow: 100,
    hrAbove: 110,
    /** 【月刊】收縮壓 < 80 需緊急救護；SpCO > 15% 須給高濃度氧氣 */
    sbpUrgentBelow: 80,
    spcoAbove: 15,
    /** 【指引】十四(一) 每 15 至 20 分鐘監測一次。滿上限才提醒 */
    monitorMin: 15,
    monitorMaxMin: 20,
  },

  /** §3.2 時效 */
  timing: {
    readyValidMin: 60,
    /** 2026-12-26 指示：不進火場就不用量，不提醒（規格原為 60）。要進場仍須完整評估。 */
    nonEntryAssessEveryMin: null,
    /** §10-3 */
    arrivedOverdueMin: 5,
  },

  /** §4.3 作業時間，依輪次索引，最後一個值沿用到之後各輪 */
  work: {
    limitMinByRound: [30, 20, 15],
    considerSwapFromRound: 3,
  },

  /** §5.1 紅色流程 */
  emergency: {
    goalMin: 30,
    recordEveryMin: 5,
    rectalPrepareStopC: 39.0,
    rectalStopC: 38.6,
    /** 沒有肛溫時，冰浴多久後提示與醫療指導醫師討論送醫 */
    noRectalDiscussMin: 10,
    noRectalDiscussMax: 15,
  },

  /** §5.2 橙色：主動降溫 */
  cooling: {
    /** 重測間隔，同上取 20（規格原為 15） */
    roundMin: 20,
    /** §5.2 前臂浸泡時間 */
    forearmMin: 15,
    maxFailedRounds: 2,
    /** 【指引】十八(一)3 體溫超過 39°C 可考慮冷水浸泡或冷卻毯 */
    immersionAboveC: 39.0,
  },

  /** §4.4 環境熱負荷 */
  heat: {
    minAirTempC: 27,
    gearCorrectionC: 5.6,
    /** 【指引】表一註：陽光直射下再加 5.6°C */
    sunCorrectionC: 5.6,
    /** 【指引】附錄一：每 30 分鐘更新一次 */
    refreshMin: 30,
    /** 【指引】表一分級與四(二)1 的對應措施，由低到高 */
    levels: [
      { minC: -Infinity, label: '第一級' },
      { minC: 32.2, label: '第二級', action: '應實施危害預防措施' },
      { minC: 40.6, label: '第三級（危險）', action: '應啟動後勤照護作業' },
      { minC: 54.4, label: '第四級', action: '應啟動後勤照護作業' },
    ],
  },

  /** §7 物資 */
  supply: {
    orangeBufferMin: 30,
    resupplyFlatMin: 40,
    resupplyMountainMin: 90,
    /** 尚無盤點時的估算：每 waterPersons 人每 waterMinutes 分鐘 1 箱（台北單一案例） */
    waterPersons: 12,
    waterMinutes: 30,
  },

  /** §6.2 站點 */
  station: {
    /** 步行超過此分鐘數，建議在開口預置器材 */
    walkWarnMin: 2,
    /** 與風的來向夾角在此度數內算上風，(180 − 此值) 以上算下風 */
    windSectorDeg: 60,
  },

  /** §8、§10 操作（非臨床切點） */
  ui: {
    undoSec: 10,
    muteMin: 5,
    alarmRepeatSec: 15,
    /** 超過此秒數沒有同步成功，提醒畫面可能不是最新 */
    syncStaleSec: 60,
    /** 表格填到一半被打斷時，內容保留多久；超過就要重量 */
    draftKeepMin: 10,
    /** 可入室資格剩這麼久時提醒 */
    expireSoonMin: 10,
    /** 估計量測速度時，看最近多久的紀錄 */
    paceWindowMin: 15,
    /** 別台開始量測某人後，多久內其他裝置先跳過他 */
    claimMin: 3,
    /** 血壓與這段時間內量的另一人完全相同時，要求確認不是殘留的數字 */
    sameBpMin: 15,
    /** 名單超過此人數時，顯示搜尋與分隊篩選，各組先列出前幾位 */
    longList: 8,
  },

  /** 防誤鍵的可輸入範圍，不是臨床切點。超出範圍視為未填。 */
  inputLimits: {
    temp: [25, 45],
    hr: [20, 250],
    sbp: [40, 300],
    dbp: [20, 200],
    rr: [4, 80],
    spo2: [50, 100],
    spco: [0, 99],
    airC: [0, 50],
    rh: [1, 100],
  },
};

type Range = readonly [number, number];
export interface Protocol {
  version: string;
  approved: boolean;
  screen: { redTempC: number; orangeTempC: number };
  release: {
    restMinByRound: readonly number[];
    tempBelowC: number;
    hrMax: number;
    hrMaxFirstEntry: number;
    sbpMax: number;
    dbpMax: number;
    sbpMin: number | null;
    dbpMin: number | null;
    spo2Min: number;
    rrMin: number;
    rrMax: number;
    recheckMin: number;
    toMedicalAfterRestMin: number;
    forceCoolingTempC: number;
    spcoMax: number;
    hydrationMl: Range;
  };
  medical: {
    sbpAbove: number;
    sbpBelow: number;
    hrAbove: number;
    sbpUrgentBelow: number;
    spcoAbove: number;
    monitorMin: number;
    monitorMaxMin: number;
  };
  timing: { readyValidMin: number; nonEntryAssessEveryMin: number | null; arrivedOverdueMin: number };
  work: { limitMinByRound: readonly number[]; considerSwapFromRound: number };
  emergency: {
    goalMin: number;
    recordEveryMin: number;
    rectalPrepareStopC: number;
    rectalStopC: number;
    noRectalDiscussMin: number;
    noRectalDiscussMax: number;
  };
  cooling: { roundMin: number; forearmMin: number; maxFailedRounds: number; immersionAboveC: number };
  heat: {
    minAirTempC: number;
    gearCorrectionC: number;
    sunCorrectionC: number;
    refreshMin: number;
    levels: readonly { minC: number; label: string; action?: string }[];
  };
  supply: {
    orangeBufferMin: number;
    resupplyFlatMin: number;
    resupplyMountainMin: number;
    waterPersons: number;
    waterMinutes: number;
  };
  station: { walkWarnMin: number; windSectorDeg: number };
  ui: { undoSec: number; muteMin: number; alarmRepeatSec: number; syncStaleSec: number; draftKeepMin: number; expireSoonMin: number; paceWindowMin: number; claimMin: number; sameBpMin: number; longList: number };
  inputLimits: { temp: Range; hr: Range; sbp: Range; dbp: Range; rr: Range; spo2: Range; spco: Range; airC: Range; rh: Range };
}
