import { useState, type ReactNode } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { FRONTLINE_ROLES, ROLES, UNITS } from '../config/units';
import { workLimitMin, readyExpiresAt, type PersonInfo } from '../engine/people';
import { heatLoad } from '../engine/heat';
import { requiredRestMin, restRounds } from '../engine/release';
import { STATUS_LABEL } from '../engine/text';
import { clock, elapsed, hhmm } from '../engine/time';
import { TEMP_METHODS, type EnvReading, type Status, type TempMethod } from '../engine/types';
import { useApp } from './context';
import { display, maxDigits, type NumField } from './form';

/** 不使用 emoji 的狀態符號 */
export const SYMBOL: Record<Status, string> = {
  UNASSESSED: '○', READY: '✓', WORKING: '◆', ARRIVED: '▽', RESTING: '◎',
  COOLING: '≋', EMERGENCY: '!!', MEDICAL: '✚', OUT: '✕',
};

export const StatusChip = ({ status }: { status: Status }) => (
  <span className={`chip s-${status}`}>
    <span aria-hidden>{SYMBOL[status]}</span>
    {STATUS_LABEL[status]}
  </span>
);

export function timerOf(i: PersonInfo, now: number): { label: string; value: string } {
  const { person: x, status } = i;
  const since = (t: number) => clock(elapsed(t, now));
  switch (status) {
    case 'WORKING':
      return i.openRound
        ? { label: `第 ${i.openRound.no} 輪，提醒 ${workLimitMin(i.openRound.no, P)} 分`, value: since(i.openRound.inAt) }
        : { label: '作業', value: since(x.statusSince) };
    case 'ARRIVED': return { label: '等待快篩', value: since(x.statusSince) };
    case 'COOLING': return { label: `降溫，滿 ${P.cooling.roundMin} 分重測`, value: since(x.coolingRoundStartAt ?? x.statusSince) };
    case 'RESTING':
      return {
        label: x.recheckAt ? `休息，${hhmm(x.recheckAt)} 重測` : `休息，須滿 ${requiredRestMin(restRounds(i.completedRounds, x.restStartedAt), P)} 分`,
        value: since(x.restStartedAt ?? x.statusSince),
      };
    case 'READY': return { label: '可入室剩餘', value: clock(readyExpiresAt(x, P) - now) };
    case 'UNASSESSED':
      if (!FRONTLINE_ROLES.includes(x.role) && !x.recheckAt) return { label: '到場，不進火場免量測', value: since(x.arrivedSceneAt) };
      return x.recheckAt ? { label: `${hhmm(x.recheckAt)} 重測`, value: since(x.statusSince) } : { label: '到場', value: since(x.arrivedSceneAt) };
    case 'MEDICAL':
      return {
        label: `未監測，每 ${P.medical.monitorMin}–${P.medical.monitorMaxMin} 分一次`,
        value: since(Math.max(x.statusSince, i.lastAssessedAt ?? 0)),
      };
    default: return { label: STATUS_LABEL[status], value: since(x.statusSince) };
  }
}

export function Keypad({ value, onChange, onNext, onPrev, nextLabel = '下一項', nextDisabled, danger, replace }: {
  value: string; onChange: (v: string) => void; onNext: () => void; onPrev?: () => void;
  nextLabel?: string; nextDisabled?: boolean; danger?: boolean;
  /** 下一個數字取代目前的值 */
  replace?: boolean;
}) {
  const press = (d: string) => (replace ? onChange(d) : value.length < maxDigits && onChange(value + d));
  return (
    <div className="keys" role="group" aria-label="數字鍵盤">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
        <button key={d} type="button" onClick={() => press(d)}>{d}</button>
      ))}
      <button type="button" className="word" onClick={() => (value ? onChange(value.slice(0, -1)) : onPrev?.())}>退格</button>
      <button type="button" onClick={() => press('0')}>0</button>
      <button type="button" className={`word ${danger ? 'danger' : 'next'}`} disabled={nextDisabled} onClick={onNext}>{nextLabel}</button>
    </div>
  );
}

export const Readout = ({ field, digits }: { field: NumField; digits?: string }) => (
  <div className="readout" aria-live="polite">{display(field, digits)}{field === 'temp' && ' °C'}</div>
);

export const MethodPicker = ({ value, onChange }: { value?: TempMethod; onChange: (m: TempMethod) => void }) => (
  <div className="grid3" role="group" aria-label="量測方式">
    {TEMP_METHODS.map((m) => (
      <button key={m} type="button" className="btn quiet" aria-pressed={value === m} onClick={() => onChange(m)}>{m}</button>
    ))}
  </div>
);

export function SymptomPicker({ groups, value, onChange }: {
  groups: { title: string; items: readonly string[] }[]; value: string[]; onChange: (v: string[]) => void;
}) {
  return (
    <>
      {groups.map((g) => (
        <div className="stack" key={g.title}>
          <h3 className="muted">{g.title}</h3>
          <div className="grid3">
            {g.items.map((s) => (
              <button
                key={s} type="button" className={`btn quiet ${s.length > 11 ? 'span2' : s.length > 6 ? 'wide' : ''}`} aria-pressed={value.includes(s)}
                onClick={() => onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s])}
              >{s}</button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

const CUSTOM = '自訂';

export function UnitPicker({ value, onChange }: { value: string; onChange: (u: string) => void }) {
  const [custom, setCustom] = useState(false);
  return (
    <div className="stack">
      <div className="grid3" role="group" aria-label="分隊">
        {[...UNITS, CUSTOM].map((u) => (
          <button
            key={u} type="button" className="btn quiet" aria-pressed={u === CUSTOM ? custom : !custom && value === u}
            onClick={() => { setCustom(u === CUSTOM); onChange(u === CUSTOM ? '' : u); }}
          >{u}</button>
        ))}
      </div>
      {custom && (
        <label className="field">自訂單位名稱
          <input value={value} maxLength={12} onChange={(e) => onChange(e.target.value.trim())} />
        </label>
      )}
    </div>
  );
}

export const RolePicker = ({ value, onChange }: { value: string; onChange: (r: string) => void }) => (
  <div className="grid2" role="group" aria-label="類別">
    {ROLES.map((r) => (
      <button key={r} type="button" className="btn quiet" aria-pressed={value === r} onClick={() => onChange(r)}>{r}</button>
    ))}
  </div>
);

/** 曾熱急症標示：解除後仍一直保留 */
export const HeatTag = ({ show }: { show: boolean }) => (show ? <span className="tag heat">曾熱急症</span> : null);

/** 環境不適程度，一行摘要 */
export function envText(e: EnvReading): string {
  const h = heatLoad(e.airC, e.rh, P, e.sun);
  const base = `氣溫 ${e.airC.toFixed(1)}°C、濕度 ${e.rh}%${e.sun ? '、陽光直射' : ''}`;
  return h.applicable
    ? `${base}：不適程度${h.level}，修正後熱指數 ${h.withGearC!.toFixed(1)}°C${h.action ? `。${h.action}` : ''}`
    : `${base}：熱指數不適用。密閉空間與消防衣內仍可能過熱`;
}

export const Title = ({ children, onBack }: { children: ReactNode; onBack?: () => void }) => (
  <div className="row">
    {onBack && <button type="button" className="btn quiet" onClick={onBack}>返回</button>}
    <h1 className="grow">{children}</h1>
  </div>
);

/** 代號或姓名搜尋；只打數字也找得到，例如 7 → 湖口-07 */
export function matches(i: PersonInfo, q: string): boolean {
  const t = q.trim();
  if (!t) return true;
  if (/^\d+$/.test(t)) return Number(i.person.code.split('-').at(-1)) === Number(t);
  return i.person.code.includes(t) || Boolean(i.person.name?.includes(t));
}
export const SearchBox = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <label className="field">搜尋代號或姓名
    <input type="search" value={value} autoComplete="off" placeholder="例如 7、湖口-07" onChange={(e) => onChange(e.target.value)} />
  </label>
);

/** 以頭盔照片認人；沒有照片時顯示代號 */
export function Face({ id, code, large }: { id: string; code: string; large?: boolean }) {
  const { photos } = useApp();
  const src = photos[id];
  const size = large ? 'face-l' : 'face-s';
  return src ? <img className={`helmet ${size}`} src={src} alt={`${code} 的頭盔`} /> : <span className={`helmet none ${size}`} aria-hidden>{code.split('-').at(-1)}</span>;
}

/** 長名單先列前幾位，其餘按了才展開 */
export function More<T>({ list, first, children }: { list: readonly T[]; first: number; children: (x: T) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const shown = open || list.length <= first + 2 ? list : list.slice(0, first);
  return (
    <>
      {shown.map(children)}
      {shown.length < list.length && <button type="button" className="btn sm block" onClick={() => setOpen(true)}>顯示其餘 {list.length - shown.length} 人 ▼</button>}
    </>
  );
}

/** 分隊依固定順序排列，位置不會跳動 */
const byUnit = (a: string, b: string) => {
  const at = (u: string) => { const n = (UNITS as readonly string[]).indexOf(u); return n < 0 ? UNITS.length : n; };
  return at(a) - at(b) || a.localeCompare(b, 'zh-Hant');
};
export const UnitFilter = ({ units, value, onChange, count }: { units: readonly string[]; value: string; onChange: (u: string) => void; count: (u: string) => number }) => (units.length > 1 ? (
  <div className="scroller" role="group" aria-label="分隊篩選">
    <button type="button" className="btn sm" aria-pressed={!units.includes(value)} onClick={() => onChange('')}>全部分隊</button>
    {[...units].sort(byUnit).map((u) => <button key={u} type="button" className="btn sm" aria-pressed={value === u} onClick={() => onChange(u)}>{u} {count(u)}</button>)}
  </div>
) : null);
