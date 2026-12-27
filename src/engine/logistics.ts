/** 耗材狀態、站點警示與需求文字 */
import { MARKS, STAFF_ROLES, SUPPLY_ITEMS, WATER, type SupplyItem } from '../config/logistics';
import type { Protocol } from '../config/protocol';
import type { Alert } from './alerts';
import { coordText, googleMapsUrl } from './coords';
import { byUrgency, dispatchList, type PersonInfo } from './people';
import { codesText } from './scale';
import { rehabPlace } from './site';
import { estimatedWaterPerMin, supplyStatus, type SupplyStatus } from './supply';
import { hhmm } from './time';
import type { Snapshot, Station, SupplyOrder } from './types';

export interface SupplyInfo extends SupplyStatus {
  item: SupplyItem;
  remaining?: number;
  countedAt?: number;
  /** 尚未到達的叫補 */
  pending: SupplyOrder[];
}

export function supplyInfos(s: Snapshot, now: number, p: Protocol): SupplyInfo[] {
  const people = s.persons.filter((x) => !x.mergedInto && x.status !== 'OUT').length;
  return SUPPLY_ITEMS.map((item) => {
    const counts = s.counts.filter((c) => c.item === item.id).sort((a, b) => a.at - b.at);
    const orders = s.orders.filter((o) => o.item === item.id);
    const receipts = orders.filter((o) => o.receivedAt !== undefined).map((o) => ({ at: o.receivedAt!, qty: o.qty }));
    const fallback = item.id === WATER && people ? estimatedWaterPerMin(people, p) : undefined;
    const last = counts.at(-1);
    return {
      item,
      ...supplyStatus(counts, s.incident.resupplyMin, p, fallback, receipts, now),
      remaining: last?.remaining,
      countedAt: last?.at,
      pending: orders.filter((o) => o.receivedAt === undefined),
    };
  });
}

/** §10 第 5、6、8 項 */
export function logisticsAlerts(s: Snapshot, now: number, p: Protocol): Alert[] {
  const infos = supplyInfos(s, now, p);
  const left = (i: SupplyInfo) => `${i.item.id}約剩 ${Math.floor(i.minutesLeft!)} 分`;
  const red = infos.filter((i) => i.level === 'RED' && i.item.critical);
  const rest = infos.filter((i) => i.level && i.level !== 'OK' && !red.includes(i));
  const alerts: Alert[] = [];
  if (red.length) {
    alerts.push({ kind: 'SUPPLY_RED', level: 5, loud: false, text: `${red.map(left).join('、')}，不足補給來回時間`, personIds: [] });
  }
  if (s.station?.openingChangedAt !== undefined) {
    alerts.push({ kind: 'STATION_REVIEW', level: 6, loud: false, text: '進攻開口已變更，Rehab 站尚未重新評估', personIds: [] });
  }
  if (rest.length) alerts.push({ kind: 'SUPPLY_LOW', level: 8, loud: false, text: rest.map(left).join('、'), personIds: [] });
  return alerts;
}

export const missingStaff = (s?: Station) => STAFF_ROLES.filter((r) => !s?.staff[r.id]?.trim());
export const missingGear = (s?: Station) => Object.entries(s?.gear ?? {}).filter(([, v]) => v === '缺').map(([k]) => k);

/** 分享文字開頭：真實事件不標演練，避免補給單位誤會 */
const tag = (s: Snapshot) => (s.incident.drill ? '〔演練〕' : '');

export interface DemandLine { item: string; qty: number; unit: string }

/** 分享到 LINE 的耗材需求。只含案件、位置與物資，不含任何人員狀態。 */
export function demandText(s: Snapshot, lines: readonly DemandLine[], owner: string, etaAt: number, now: number, p: Protocol, address = ''): string {
  const rehab = s.station?.marks.rehab;
  const infos = supplyInfos(s, now, p);
  return [
    `${tag(s)}【Rehab 耗材需求】${hhmm(now)}`,
    `案件：${[s.incident.location, s.incident.name].filter(Boolean).join(' ')}`,
    `送達：${rehabPlace(s.station)}${s.station?.notes?.rehab ? `（${s.station.notes.rehab}）` : ''}`,
    ...(address ? [`地址：${address}`] : []),
    ...(rehab ? [`座標：${coordText(rehab)}`, googleMapsUrl(rehab)] : []),
    '需求：',
    ...lines.map((l, i) => {
      const info = infos.find((x) => x.item.id === l.item);
      const left = info?.minutesLeft === undefined ? '' : `（現有約可撐 ${Math.floor(info.minutesLeft)} 分鐘${info.estimated ? '，估算' : ''}）`;
      return `${i + 1}. ${l.item} ${l.qty} ${l.unit}${left}`;
    }),
    `希望 ${hhmm(etaAt)} 前送到`,
    `補給負責人：${owner}`,
  ].join('\n');
}

/** 給現場指揮官的一鍵回報（§8 格式）。只含代號與人數，不含姓名與生命徵象。 */
export function reportText(s: Snapshot, people: readonly PersonInfo[], now: number, p: Protocol): string {
  const n = (...st: PersonInfo['status'][]) => people.filter((i) => st.includes(i.status)).length;
  const codes = (list: readonly PersonInfo[]) => codesText(list.map((i) => i.person.code));
  const ready = dispatchList(people, now);
  const late = people.filter((i) => i.overdue && i.status !== 'WORKING').sort(byUrgency);
  const over = people.filter((i) => i.overdue && i.status === 'WORKING');
  const infos = supplyInfos(s, now, p).filter((i) => i.minutesLeft !== undefined).sort((a, b) => a.minutesLeft! - b.minutesLeft!);
  const pending = s.orders.filter((o) => o.receivedAt === undefined);
  return [
    `${tag(s)}【Rehab 回報】${hhmm(now)}`,
    `案件：${[s.incident.location, s.incident.name].filter(Boolean).join(' ')}｜站點：${rehabPlace(s.station)}`,
    `可入室 ${ready.length} 人${ready.length ? `：${codes(ready)}` : ''}`,
    `到場 ${people.length} 人｜作業中 ${n('WORKING')}｜待篩檢 ${n('ARRIVED')}｜休息 ${n('RESTING')}｜降溫 ${n('COOLING')}｜醫療 ${n('MEDICAL')}｜熱急症 ${n('EMERGENCY')}`,
    ...(over.length ? [`作業逾時 ${over.length}：${codes(over)}`] : []),
    ...(late.length ? [`逾時未測 ${late.length}：${codes(late)}`] : []),
    ...infos.slice(0, 2).map((i) => {
      const eta = i.pending[0]?.etaAt;
      return `${i.item.id}約可撐 ${Math.floor(i.minutesLeft!)} 分鐘${i.estimated ? '（估算）' : ''}${eta ? `，補給預計 ${hhmm(eta)} 到` : ''}`;
    }),
    ...(pending.length ? [`需求：${pending.map((o) => `${o.item} ${o.qty} ${o.unit}`).join('、')}`] : []),
  ].join('\n');
}

/** 分享位置用的文字 */
export function siteText(s: Snapshot, now: number): string {
  const marks = Object.entries(s.station?.marks ?? {}) as [keyof typeof MARKS, { lat: number; lng: number }][];
  return [
    `${tag(s)}【Rehab 站位置】${hhmm(now)}`,
    `案件：${[s.incident.location, s.incident.name].filter(Boolean).join(' ')}`,
    ...(s.station?.address ? [`Rehab 站地址：${s.station.address}`] : []),
    ...marks.map(([k, at]) => `${k === 'rehab' ? rehabPlace(s.station) : MARKS[k].label}${s.station?.notes?.[k] ? `（${s.station.notes[k]}）` : ''}：${googleMapsUrl(at)}`),
  ].join('\n');
}

export const lineShareUrl = (text: string) => `https://line.me/R/share?text=${encodeURIComponent(text)}`;
