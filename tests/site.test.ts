import { describe, expect, it } from 'vitest';
import { googleMapsUrl, isShortLink, parseCoords } from '../src/engine/coords';
import { demandText, lineShareUrl, logisticsAlerts, siteText, supplyInfos } from '../src/engine/logistics';
import { angleBetween, bearing, distance, faceBearing, faceOf, move, outline, placeFace, siteNotes, windSide, zonePoints } from '../src/engine/site';
import { supplyStatus } from '../src/engine/supply';
import type { Station } from '../src/engine/types';
import { at, P, person, snap } from './helpers';

const fire = { lat: 24.9, lng: 121.0 };
const station = (o: Partial<Station> = {}): Station => ({
  id: 'i', incidentId: 'i', fire, face1Deg: 180, widthM: 40, depthM: 20, marks: {}, staff: {}, checks: {}, gear: {}, ...o,
});
const S = (o: Partial<Station> = {}) => ({ ...station(o), fire });

describe('四面五區', () => {
  it('第一面在下（南）時：第二面在左（西）、第三面在上（北）、第四面在右（東）', () => {
    expect([1, 2, 3, 4].map((f) => faceBearing(180, f as 1))).toEqual([180, 270, 0, 90]);
  });
  it.each([[180, 1], [270, 2], [0, 3], [90, 4]])('方位 %d 的點在第 %d 面', (b, f) => {
    expect(faceOf(S(), move(fire, b, 60))).toBe(f);
  });
  it('旋轉後仍正確：第一面朝東北 45° → 第二面朝東南', () => {
    expect(faceOf(S({ face1Deg: 45 }), move(fire, 135, 60))).toBe(2);
  });
  it('長方形建物以邊長比例判斷：寬面斜前方仍屬第一面', () => {
    const p = move(move(fire, 180, 15), 90, 25);
    expect(faceOf(S(), p)).toBe(1);
    expect(faceOf(S({ widthM: 20, depthM: 20 }), p)).toBe(4);
  });
  it('分區：一區在一二面角（左下）、二區左上、三區右上、四區右下、五區中央', () => {
    const quad = zonePoints(S()).map((z) => [Math.sign(z.lng - fire.lng), Math.sign(z.lat - fire.lat)]);
    expect(quad).toEqual([[-1, -1], [-1, 1], [1, 1], [1, -1], [0, 0]]);
  });
  it('外框尺寸', () => {
    const [a, b, , d] = outline(S());
    expect(distance(a!, b!)).toBeCloseTo(20, 1);
    expect(distance(a!, d!)).toBeCloseTo(40, 1);
  });
  it('方位與距離互逆', () => {
    const p = move(fire, 200, 120);
    expect(bearing(fire, p)).toBeCloseTo(200, 0);
    expect(distance(fire, p)).toBeCloseTo(120, 0);
    expect([angleBetween(350, 10), angleBetween(0, 180)]).toEqual([20, 180]);
  });
  it('有座標以座標為準，沒有座標用手動指定', () => {
    expect(placeFace(station({ fire: undefined, rehabFace: 4 }), 'rehab')).toBe(4);
    expect(placeFace(station({ rehabFace: 4, marks: { rehab: move(fire, 0, 80) } }), 'rehab')).toBe(3);
  });
});

describe('選址檢查', () => {
  const rehab = move(fire, 0, 80);
  it.each([[0, '上風'], [90, '側風'], [180, '下風']])('風從 %d° 來，站點在北側 → %s', (w, side) => {
    expect(windSide(station({ windFromDeg: w as number }), rehab, P)).toBe(side);
  });
  it('下風、缺救護車、化學火災缺除污區都提醒', () => {
    const warn = siteNotes(station({ windFromDeg: 180, marks: { rehab } }), true, P).filter((n) => n.level === 'warn').map((n) => n.text);
    expect(warn).toEqual(['Rehab 站在下風側，請改設上風處', '尚未標示救護車位置', '工廠或化學火災：尚未標示除污區']);
  });
});

describe('Google 座標', () => {
  const want = { lat: 24.9012, lng: 121.0345 };
  it.each([
    '24.9012, 121.0345', '121.0345,24.9012', '24.9012，121.0345',
    'https://www.google.com/maps/@24.9012,121.0345,17z',
    'https://www.google.com/maps/search/?api=1&query=24.9012%2C121.0345',
    'https://www.google.com/maps/place/X/@24.8,121.1,15z/data=!3d24.9012!4d121.0345',
    '24°54\'4.32"N 121°2\'4.2"E',
  ])('%s', (t) => {
    const p = parseCoords(t)!;
    expect(p.lat).toBeCloseTo(want.lat, 5);
    expect(p.lng).toBeCloseTo(want.lng, 5);
  });
  it('臺灣以外、短網址、無座標 → 不接受', () => {
    expect(parseCoords('35.68, 139.76')).toBeUndefined();
    expect(parseCoords('湖口鄉中正路')).toBeUndefined();
    expect(isShortLink('https://maps.app.goo.gl/abc')).toBe(true);
  });
  it('輸出的連結可以再讀回來', () => expect(parseCoords(googleMapsUrl(want))).toEqual(want));
});

describe('耗材', () => {
  const c = (item: string, m: number, remaining: number) => ({ id: `${item}${m}`, incidentId: 'i', item, at: at(m), remaining });
  const o = (item: string, qty: number, receivedAt?: number) => ({
    id: `o${qty}`, incidentId: 'i', item, qty, unit: '箱', owner: '乙', orderedAt: at(0), etaAt: at(40), receivedAt,
  });
  it('盤點後經過的時間要扣掉', () => {
    const counts = [{ at: at(0), remaining: 6 }, { at: at(30), remaining: 4 }];
    expect(supplyStatus(counts, 40, P, undefined, [], at(30)).minutesLeft).toBe(60);
    expect(supplyStatus(counts, 40, P, undefined, [], at(55))).toMatchObject({ minutesLeft: 35, level: 'RED' });
    expect(supplyStatus(counts, 40, P, undefined, [], at(500)).minutesLeft).toBe(0);
  });
  it('期間點收的量補回，消耗速度不失真', () => {
    const counts = [{ at: at(0), remaining: 4 }, { at: at(30), remaining: 8 }];
    expect(supplyStatus(counts, 40, P, undefined, [{ at: at(10), qty: 6 }], at(30)).minutesLeft).toBeCloseTo(120);
  });
  it('只盤點一次的水以人數估算並標示；其他品項不估', () => {
    const s = snap({ persons: Array.from({ length: 12 }, () => person()), counts: [c('飲用水', 0, 2), c('冰塊', 0, 2)] });
    const [water, ice] = supplyInfos(s, at(0), P);
    expect(water).toMatchObject({ minutesLeft: 60, estimated: true, level: 'ORANGE' });
    expect(ice!.minutesLeft).toBeUndefined();
  });
  it('警示順位：水、冰紅色為 5，開口未評估為 6，其餘為 8', () => {
    const s = snap({
      counts: [c('飲用水', 0, 3), c('飲用水', 30, 1), c('毛巾', 0, 30), c('毛巾', 30, 5)],
      station: station({ openingChangedAt: at(20) }),
    });
    expect(logisticsAlerts(s, at(30), P).map((a) => [a.level, a.kind])).toEqual([[5, 'SUPPLY_RED'], [6, 'STATION_REVIEW'], [8, 'SUPPLY_LOW']]);
  });
  it('LINE 需求文字：含位置與數量，不含人員狀態或姓名', () => {
    const s = snap({
      persons: [person({ name: '王小明', status: 'EMERGENCY' })],
      counts: [c('飲用水', 0, 3), c('飲用水', 30, 1)], orders: [o('冰塊', 2)],
      station: station({ marks: { rehab: move(fire, 0, 80) } }),
    });
    s.incident.name = '廠房火警';
    s.incident.location = '湖口鄉';
    s.incident.drill = true;
    const t = demandText(s, [{ item: '飲用水', qty: 6, unit: '箱' }, { item: '大風扇', qty: 2, unit: '台' }], '乙', at(70), at(30), P, '湖口鄉光復路 12 號');
    expect(t).toContain('地址：湖口鄉光復路 12 號');
    // 真實事件不可標成演練，否則補給單位可能不送
    s.incident.drill = false;
    expect(demandText(s, [{ item: '飲用水', qty: 6, unit: '箱' }], '乙', at(70), at(30), P)).not.toContain('演練');
    for (const x of ['〔演練〕', '湖口鄉 廠房火警', '送達：第三面 Rehab 站', 'https://www.google.com/maps/', '1. 飲用水 6 箱（現有約可撐 15 分鐘）', '2. 大風扇 2 台', '補給負責人：乙']) {
      expect(t).toContain(x);
    }
    for (const x of ['王小明', '熱急症', s.persons[0]!.code]) expect(t + siteText(s, at(30))).not.toContain(x);
    expect(decodeURIComponent(lineShareUrl(t).split('text=')[1]!)).toBe(t);
  });
});
