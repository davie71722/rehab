/** 分隊清單【待消防局確認】，REHAB_SPEC §9 */
export const UNITS = [
  '竹北', '光明', '六家', '高鐵', '新豐', '山崎', '湖口', '新工（工業）', '新埔', '關西',
  '竹東', '二重', '芎林', '橫山', '寶山', '北埔', '峨眉', '尖石', '五峰',
  '義消', '外縣市支援',
] as const;

/** 人員類別，REHAB_SPEC §3.1 */
export const ENTRY_ROLE = '入室人員';
/** 會進火場的類別，列入連續評估；其他類別要進場時再個別評估 */
export const FRONTLINE_ROLES: readonly string[] = [ENTRY_ROLE, '義消', '支援單位'];
export const ROLES = [
  ENTRY_ROLE, '司機／幫浦操作', '前進指揮所', '幕僚與指揮官', '救護人員', '義消', '支援單位',
] as const;
