import Dexie, { type Table } from 'dexie';
import { CHEST_PAIN } from '../engine/triage';
import type {
  Assessment, Claim, Cooling, Emergency, EnvReading, EventLog, Incident, Person, Photo, PhotoRef, Station, StationMove, SupplyCount, SupplyOrder, WorkRound,
} from '../engine/types';

export class RehabDB extends Dexie {
  incidents!: Table<Incident, string>;
  persons!: Table<Person, string>;
  rounds!: Table<WorkRound, string>;
  assessments!: Table<Assessment, string>;
  coolings!: Table<Cooling, string>;
  emergencies!: Table<Emergency, string>;
  envs!: Table<EnvReading, string>;
  stations!: Table<Station, string>;
  moves!: Table<StationMove, string>;
  counts!: Table<SupplyCount, string>;
  orders!: Table<SupplyOrder, string>;
  photos!: Table<Photo, string>;
  photoRefs!: Table<PhotoRef, string>;
  claims!: Table<Claim, string>;
  /** 同步工作階段等裝置設定，不屬於案件資料 */
  meta!: Table<{ key: string; value: unknown }, string>;
  events!: Table<EventLog, string>;
  /** 只有「清除這台裝置上的案件」會打開 */
  purging = false;

  constructor(name = 'hsinchu-rehab') {
    // 按下即落盤，裝置突然沒電也不遺失已確認的操作
    super(name, { chromeTransactionDurability: 'strict' });
    this.version(1).stores({
      incidents: 'id, startedAt',
      persons: 'id, incidentId',
      rounds: 'id, incidentId, personId',
      assessments: 'id, incidentId, personId',
      coolings: 'id, incidentId, personId',
      emergencies: 'id, incidentId, personId',
      events: 'id, incidentId, at',
    });
    this.version(2)
      .stores({ envs: 'id, incidentId' })
      .upgrade((t) =>
        // 症狀「胸痛」改為「胸悶、胸痛」，舊紀錄一併換名，更正時才判讀得到
        t.table<Assessment>('assessments').toCollection().modify((a) => {
          if (a.symptoms) a.symptoms = a.symptoms.map((s) => (s === '胸痛' ? CHEST_PAIN : s));
        }),
      );
    this.version(3).stores({
      stations: 'id, incidentId', moves: 'id, incidentId', counts: 'id, incidentId', orders: 'id, incidentId',
    });
    this.version(4).stores({ meta: 'key' });
    this.version(5).stores({ photos: 'id, incidentId', photoRefs: 'id, incidentId' });
    this.version(6).stores({ claims: 'id, incidentId' });
    // §9：EventLog 只新增、不修改、不刪除
    this.events.hook('updating', () => {
      throw new Error('事件紀錄不可修改');
    });
    this.events.hook('deleting', () => {
      if (!this.purging) throw new Error('事件紀錄不可刪除');
    });
  }
}

export const db = new RehabDB();
