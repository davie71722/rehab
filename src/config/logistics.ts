/** Rehab 站的人員配置、器材與耗材清單 */

export interface StaffRole { id: string; label: string; duty: string; notCommander?: boolean }
/** REHAB_SPEC §6.1；救護人員、安全官依消防署指引七 */
export const STAFF_ROLES: readonly StaffRole[] = [
  { id: 'measure', label: '登記與量測', duty: '報到、登記進出、量生命徵象' },
  { id: 'cooling', label: '降溫', duty: '灑水、風扇、冰浴器材' },
  { id: 'supply', label: '補給專責', duty: '盤點、叫補、點收', notCommander: true },
  { id: 'medic', label: '救護人員', duty: '健康評估、醫療處置、放行確認' },
  { id: 'safety', label: '事故安全官', duty: '照護區整體運作、與指揮官聯繫' },
];

/** REHAB_SPEC §6.1 開站檢核表，併入消防署指引九、十 */
export const STATION_CHECKS = [
  '位於冷區、上風、陰涼處，遠離車輛廢氣',
  '前置脫裝區與量測區分開',
  '單一入口、單一出口，出口設放行評估',
  '分成量測、休息補水、主動降溫、醫療處置四區',
  '救護車可直接駛離',
  '冰浴器材已架好，不是放在車上',
  '化學或工廠火災：除污站在脫裝區之前',
] as const;

/** 環境與器材。依消防署指引附錄二，加上本計畫的降溫器材 */
export const GEAR: readonly { group: string; items: readonly string[] }[] = [
  { group: '環境', items: ['遮陽棚或帳篷', '開冷氣的救護車', '大風扇', '噴霧降溫設備', '照明燈具', '發電機或電源'] },
  { group: '降溫', items: ['充氣泳池（冰浴）', '冰桶（前臂浸泡）', '手持噴霧器', '冷卻毯'] },
  { group: '醫療', items: ['血壓計', '血氧機', '體溫計', 'AED', '氧氣瓶', '急救包'] },
  { group: '休息', items: ['折疊椅', '桌子', '防水布', '濕紙巾', '垃圾袋'] },
  { group: '管制', items: ['後勤照護區標示牌', '警示帶或交通錐', '無線電'] },
];

export interface SupplyItem { id: string; unit: string; critical?: boolean }
/** REHAB_SPEC §7；critical = §10-5 缺少時列為紅色警示 */
export const SUPPLY_ITEMS: readonly SupplyItem[] = [
  { id: '飲用水', unit: '箱', critical: true },
  { id: '冰塊', unit: '包', critical: true },
  { id: '電解質', unit: '箱' },
  { id: '耳溫套', unit: '盒' },
  { id: '電池', unit: '組' },
  { id: '毛巾', unit: '條' },
];
export const WATER = '飲用水';

export type MarkKind = 'rehab' | 'opening' | 'command' | 'ambulance' | 'decon' | 'supply' | 'forward';
export const MARKS: Record<MarkKind, { label: string; short: string; color: string; icon: string; hint: string }> = {
  rehab: { label: 'Rehab 站', short: 'R', color: '#1E6B3C', icon: '⛺', hint: '冷區、上風、陰涼，遠離廢氣' },
  opening: { label: '進攻開口', short: '攻', color: '#8A4500', icon: '🔥', hint: '人員由這裡進出火場' },
  command: { label: '指揮站', short: '指', color: '#1B2A4A', icon: '🚩', hint: '指揮官位置' },
  ambulance: { label: '救護車', short: '救', color: '#5A3585', icon: '🚑', hint: '待命後送，可直接駛離' },
  decon: { label: '除污區', short: '污', color: '#6B5B00', icon: '🚿', hint: '工廠、化學火災：在脫裝區之前' },
  supply: { label: '補給點', short: '補', color: '#10375C', icon: '📦', hint: '補給車卸貨處' },
  forward: { label: '前進降溫點', short: '降', color: '#0B6470', icon: '🧊', hint: '站點離開口太遠時設置' },
};

/** 國土測繪中心圖磚 */
export const TILE_HOST = 'https://wmts.nlsc.gov.tw';
export const BASEMAPS = {
  EMAP: '電子地圖',
  PHOTO2: '航照',
} as const;
export type Basemap = keyof typeof BASEMAPS;
export const tileUrl = (layer: Basemap, z: number | string, x: number | string, y: number | string) =>
  `${TILE_HOST}/wmts/${layer}/default/GoogleMapsCompatible/${z}/${y}/${x}`;
export const TILE_MAX_ZOOM = 20;
export const ATTRIBUTION = '底圖：內政部國土測繪中心';
export const GEOCODE_HOST = 'https://nominatim.openstreetmap.org';
/** 新竹縣中心，未設定火場時的初始畫面 */
export const HOME_VIEW = { lat: 24.8267, lng: 121.0129, zoom: 12 };

/** 各鄉鎮市中心，與大傷後送小幫手相同。沒有網路時先選概略位置 */
export const TOWNSHIPS: Record<string, [number, number]> = {
  竹北: [24.839, 121.004], 竹東: [24.736, 121.09], 新埔: [24.826, 121.073], 關西: [24.788, 121.177], 湖口: [24.903, 121.044],
  新豐: [24.899, 120.983], 芎林: [24.775, 121.095], 橫山: [24.72, 121.116], 北埔: [24.699, 121.057], 寶山: [24.761, 120.986],
  峨眉: [24.687, 121.015], 尖石: [24.704, 121.198], 五峰: [24.636, 121.12],
};
