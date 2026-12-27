import type { MarkKind } from '../config/logistics';

/** 資料模型，REHAB_SPEC §9。標「＋」者為實作 Phase 1 規則所需而增加的欄位。 */
export type Status =
  | 'UNASSESSED' | 'READY' | 'WORKING' | 'ARRIVED' | 'RESTING'
  | 'COOLING' | 'EMERGENCY' | 'MEDICAL' | 'OUT';

export const INCIDENT_TYPES = ['一般建物', '工廠', '化學', '地下室', '高樓', '山區', '林野'] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

export interface Incident {
  id: string;
  name: string;
  location: string;
  type: IncidentType[];
  startedAt: number;
  closedAt?: number;
  resupplyMin: number;
  commander: string;
  protocolVersion: string;
  /** ＋演練為 true、真實事件為 false；undefined = 還沒選（例如先按了「有人倒下」） */
  drill?: boolean;
  /** ＋案件日期 YYYY-MM-DD */
  date?: string;
  /** ＋事發地址 */
  address?: string;
}

export interface Person {
  id: string;
  incidentId: string;
  code: string;
  unit: string;
  name?: string;
  /** ＋姓名或分隊由照片辨識、沒有把握，等使用者確認 */
  unsure?: boolean;
  /** ＋小組編號，同分隊內由 1 起算 */
  team?: number;
  role: string;
  status: Status;
  statusSince: number;
  arrivedSceneAt: number;
  readyAt?: number;
  /** 曾有熱急症。一旦為 true 就不再改回，解除後仍用來標示。 */
  hadEmergency: boolean;
  /** ＋熱急症解除時間；再次進入熱急症時清除 */
  emergencyClearedAt?: number;
  /** ＋休息起算時間（進入 RESTING 時） */
  restStartedAt?: number;
  /** ＋本次主動降溫起算時間 */
  coolingRoundStartAt?: number;
  /** ＋連續未達標的降溫輪數 */
  coolingFails: number;
  /** ＋放行評估不符合後的下次重測時間 */
  recheckAt?: number;
  /** ＋「有人倒下」的暫代人員，指認後併入的對象 */
  mergedInto?: string;
}

export interface WorkRound {
  id: string;
  incidentId: string;
  personId: string;
  no: number;
  inAt: number;
  outAt?: number;
  earlyLowAirAlarm?: boolean;
  /** ＋開站前已在火場內，補登的輪次（未經進場前評估） */
  backfilled?: boolean;
}

export type TempMethod = '耳溫' | '額溫' | '肛溫';
export const TEMP_METHODS: readonly TempMethod[] = ['耳溫', '額溫', '肛溫'];

export type AssessmentKind = 'ENTRY' | 'SCREEN' | 'RELEASE' | 'RECHECK';

/** ＋指揮官改判：暫緩、不可入室 */
export type CommanderDecision = 'HOLD' | 'NO';

/** 一次量測的輸入；undefined = 未填 */
export interface Vitals {
  mentalNormal?: boolean;
  symptoms?: string[];
  temp?: number;
  tempMethod?: TempMethod;
  hr?: number;
  sbp?: number;
  dbp?: number;
  rr?: number;
  spo2?: number;
  hydrated?: boolean;
  /** ＋一氧化碳血紅素 %，有儀器才量 */
  spco?: number;
  /** ＋救護人員評估確認體能已恢復（消防署指引十四(二)3） */
  medicOk?: boolean;
}

/** ＋評估前的人員狀態，更正輸入時據此重算 */
export type PriorState = Pick<
  Person,
  'status' | 'statusSince' | 'readyAt' | 'restStartedAt' | 'coolingRoundStartAt' | 'coolingFails' | 'recheckAt'
>;

export interface Assessment extends Vitals {
  id: string;
  incidentId: string;
  personId: string;
  at: number;
  kind: AssessmentKind;
  result: string;
  reasons: string[];
  /** ＋指揮官改判得比系統更嚴 */
  decision?: CommanderDecision;
  /** 被更正的那一筆評估的 id */
  correctedFrom?: string;
  prior: PriorState;
  /** ＋評估後的狀態 */
  toStatus: Status;
}

export type CoolingMethod = '冰浴' | '灑水吹風' | '大風扇' | '冷氣救護車' | '前臂浸泡' | '冰敷';

export interface Cooling {
  id: string;
  incidentId: string;
  personId: string;
  slot?: string;
  method: CoolingMethod;
  startAt: number;
  endAt?: number;
}

/** ＋紅色流程（規格 §5.1 需要倒下時間與步驟紀錄，§9 未列） */
export interface Emergency {
  id: string;
  incidentId: string;
  personId: string;
  /** 倒下時間 */
  startedAt: number;
  /** 步驟編號 → 完成時間 */
  steps: Record<string, number>;
  dangerSigns: { sign: string; at: number }[];
  endedAt?: number;
  outcome?: '送醫' | '誤觸' | '解除';
}

/** ＋現場氣溫與濕度（§4.4） */
export interface EnvReading {
  id: string;
  incidentId: string;
  at: number;
  airC: number;
  rh: number;
  /** 陽光直射 */
  sun?: boolean;
}

export interface EventLog {
  id: string;
  incidentId: string;
  at: number;
  action: string;
  /** ＋操作者姓名（進入系統時填寫） */
  by?: string;
  personId?: string;
  before?: unknown;
  after?: unknown;
}

/** ＋頭盔照片，每人一張。只存縮圖；不寫入事件紀錄、不進回報文字。 */
export interface Photo { id: string; incidentId: string; at: number; data: string }
/** ＋照片在同步後端的位置：分批上傳、內容不再變動，主資料只帶這一小筆 */
export interface PhotoRef { id: string; incidentId: string; at: number; room: string; key: string }

export interface LatLng { lat: number; lng: number }
export type Face = 1 | 2 | 3 | 4;

/** ＋Rehab 站與火場設定，每案一筆 */
export interface Station {
  id: string;
  incidentId: string;
  fire?: LatLng;
  /** 第一面（入口面）朝向，正北為 0、順時針 */
  face1Deg: number;
  /** 建物尺寸（公尺）：第一面寬、第一面到第三面深 */
  widthM: number;
  depthM: number;
  /** 風的來向 */
  windFromDeg?: number;
  marks: Partial<Record<MarkKind, LatLng>>;
  /** ＋各點位的位置說明 */
  notes?: Partial<Record<MarkKind, string>>;
  /** ＋Rehab 站地址，耗材送達用 */
  address?: string;
  /** 沒有地圖座標時，直接指定在哪一面 */
  openingFace?: Face;
  rehabFace?: Face;
  openingNote?: string;
  walkMin?: number;
  /** 開口變更後尚未重新評估站點 */
  openingChangedAt?: number;
  staff: Record<string, string>;
  checks: Record<string, number>;
  gear: Record<string, '有' | '缺' | '不適用'>;
}

export interface StationMove {
  id: string;
  incidentId: string;
  at: number;
  opening: string;
  station: string;
  walkMin: number;
  decision: string;
  reason?: string;
}

export interface SupplyCount { id: string; incidentId: string; item: string; at: number; remaining: number }

export interface SupplyOrder {
  id: string;
  incidentId: string;
  item: string;
  qty: number;
  unit: string;
  owner: string;
  orderedAt: number;
  etaAt: number;
  receivedAt?: number;
}

/** ＋某台裝置正在量測某人，避免兩台重複量。id 為人員 id */
export interface Claim { id: string; incidentId: string; dev: string; by: string; at: number }

/** 某案件目前的全部資料 */
export interface Snapshot {
  incident: Incident;
  persons: Person[];
  rounds: WorkRound[];
  assessments: Assessment[];
  coolings: Cooling[];
  emergencies: Emergency[];
  envs: EnvReading[];
  station?: Station;
  moves: StationMove[];
  counts: SupplyCount[];
  orders: SupplyOrder[];
  claims?: Claim[];
}
