import { useEffect, useState } from 'react';
import { SUPPLY_ITEMS } from '../config/logistics';
import { PROTOCOL as P } from '../config/protocol';
import { countSupply, orderSupplies, ownerError, receiveOrder, setResupply, updateStation } from '../db/actions';
import { demandText, lineShareUrl, missingGear, supplyInfos, type DemandLine, type SupplyInfo } from '../engine/logistics';
import { rehabPlace } from '../engine/site';
import { hhmm, MIN } from '../engine/time';
import { useApp } from './context';
import { copyText } from './hooks';
import { addressOf } from './locate';
import { Title } from './parts';
import { SiteTabs } from './station';

const Stepper = ({ label, value, onChange, step = 1, min = 0 }: {
  label: string; value: number; onChange: (n: number) => void; step?: number; min?: number;
}) => (
  <div className="stepper">
    <button type="button" className="btn" aria-label={`${label}減少`} onClick={() => onChange(Math.max(min, value - step))}>−</button>
    <b className="num">{value}</b>
    <button type="button" className="btn" aria-label={`${label}增加`} onClick={() => onChange(value + step)}>＋</button>
  </div>
);

function SupplyRow({ i }: { i: SupplyInfo }) {
  const { snap, run } = useApp();
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(0);
  const { id, unit } = i.item;
  const tone = i.level === 'RED' ? (i.item.critical ? 's-EMERGENCY' : 's-ARRIVED') : i.level === 'ORANGE' ? 's-ARRIVED' : 's-READY';
  const word = { RED: '!! 不足', ORANGE: '▽ 偏低', OK: '✓ 足夠' } as const;
  return (
    <section className="card stack" data-supply={id}>
      <div className="row">
        <span className="grow">
          <b style={{ fontSize: '1.3125rem' }}>{id}</b> {i.level && <span className={`chip ${tone}`}>{word[i.level]}</span>}<br />
          {i.minutesLeft !== undefined && <><b className="num" style={{ fontSize: '1.5rem' }}>約可撐 {Math.floor(i.minutesLeft)} 分</b>{i.estimated && ' 估算'}<br /></>}
          <span className="muted">
            {i.remaining === undefined ? '尚未盤點' : `${hhmm(i.countedAt!)} 剩 ${i.remaining} ${unit}`}
            {i.remaining !== undefined && i.minutesLeft === undefined && '，再盤點一次才能算消耗'}
          </span>
        </span>
        <button type="button" className={`btn ${open ? '' : 'primary'}`} onClick={() => { setN(i.remaining ?? 0); setOpen(!open); }}>{open ? '取消' : '盤點'}</button>
      </div>
      {open && (
        <>
          <Stepper label={id} value={n} onChange={setN} />
          <button type="button" className="btn primary" onClick={async () => { if (await run(() => countSupply(snap.incident.id, id, unit, n), `${id}剩 ${n} ${unit}`)) setOpen(false); }}>
            記錄剩 {n} {unit}
          </button>
        </>
      )}
      {i.pending.map((o) => <span key={o.id} className="muted">已叫 {o.qty} {o.unit}，預計 {hhmm(o.etaAt)} 到</span>)}
    </section>
  );
}

export function SupplyPage() {
  const { snap, now, go, run } = useApp();
  const infos = supplyInfos(snap, now, P);
  const pending = snap.orders.filter((o) => o.receivedAt === undefined).sort((a, b) => a.etaAt - b.etaAt);
  const id = snap.incident.id;
  return (
    <div className="page">
      <SiteTabs at="supply" />
      <button type="button" className="btn primary block tall" onClick={() => go({ v: 'demand' })}>📣 發布耗材需求到 LINE</button>
      {pending.length > 0 && (
        <section className="card stack">
          <h2>叫補中 {pending.length} 筆</h2>
          {pending.map((o) => (
            <div key={o.id} className="row">
              <span className="grow">
                <b>{o.item} {o.qty} {o.unit}</b>{now > o.etaAt && <span className="tag mini">逾時未到</span>}<br />
                <span className="muted">預計 {hhmm(o.etaAt)}，{o.owner}</span>
              </span>
              <button type="button" className="btn" onClick={() => run(() => receiveOrder(o.id), `${o.item} 已到達`)}>到達</button>
            </div>
          ))}
        </section>
      )}
      <div className="people">{infos.map((i) => <SupplyRow key={i.item.id} i={i} />)}</div>
      <section className="card stack">
        <h2>補給來回時間（分）</h2>
        <Stepper label="補給時間" value={snap.incident.resupplyMin} step={5} min={5} onChange={(n) => run(() => setResupply(id, n), `補給來回時間 ${n} 分`)} />
        <p className="muted">可撐時間短於來回時間列為不足；再加 {P.supply.orangeBufferMin} 分以內為偏低。飲用水只盤點一次時，以每 {P.supply.waterPersons} 人每 {P.supply.waterMinutes} 分 1 箱估算（單一案例）。</p>
      </section>
    </div>
  );
}

const ETA_STEP = 5;

export function DemandPage() {
  const { snap, now, back, run, notify } = useApp();
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(missingGear(snap.station).map((g) => [g, 1])));
  const [extra, setExtra] = useState<DemandLine[]>([]);
  const [custom, setCustom] = useState('');
  const [owner, setOwner] = useState(snap.station?.staff.supply ?? '');
  const [eta, setEta] = useState(snap.incident.resupplyMin);
  const st = snap.station;
  const target = st?.marks.rehab ?? st?.fire;
  const saved = st?.address ?? (st?.marks.rehab ? '' : snap.incident.address ?? '');
  const [address, setAddress] = useState(saved);
  const [finding, setFinding] = useState(false);
  const [lat, lng] = [target?.lat, target?.lng];
  const lookup = async () => {
    if (lat === undefined || lng === undefined) return;
    setFinding(true);
    const a = await addressOf({ lat, lng });
    setFinding(false);
    if (a) setAddress(a);
  };
  // 有座標、還沒有地址時自動查一次
  useEffect(() => {
    if (saved || lat === undefined || lng === undefined) return;
    let stale = false;
    setFinding(true);
    void addressOf({ lat, lng }).then((a) => { if (stale) return; setFinding(false); if (a) setAddress((old) => old || a); });
    return () => { stale = true; };
  }, [saved, lat, lng]);
  /** 已記錄過的內容，避免同一份需求用兩種方式分享時重複叫補 */
  const [recorded, setRecorded] = useState('');
  const gear = missingGear(snap.station);
  const items: DemandLine[] = [
    ...SUPPLY_ITEMS.map((i) => ({ item: i.id, unit: i.unit, qty: qty[i.id] ?? 0 })),
    ...gear.map((g) => ({ item: g, unit: '組', qty: qty[g] ?? 0 })),
    ...extra.map((x) => ({ ...x, qty: qty[x.item] ?? 1 })),
  ];
  const lines = items.filter((l) => l.qty > 0);
  const etaAt = now + eta * MIN;
  const text = demandText(snap, lines, owner.trim(), etaAt, now, P, address.trim());
  const error = !lines.length ? '請選擇品項與數量' : !address.trim() ? '請填送達地址' : ownerError(owner, snap.incident.commander);
  const signature = JSON.stringify([lines, owner.trim(), eta, address.trim()]);

  const record = async () => {
    if (recorded === signature) return;
    setRecorded(signature);
    const r = await run(() => orderSupplies(snap.incident.id, lines, owner, etaAt), '已記錄叫補');
    if (!r) return setRecorded('');
    if (address.trim() !== st?.address) await updateStation(snap.incident.id, `Rehab 站地址：${address.trim()}`, () => ({ address: address.trim() })).catch(() => undefined);
  };
  const row = (l: DemandLine) => (
    <div key={l.item} className="row">
      <span className="grow"><b>{l.item}</b>（{l.unit}）</span>
      <Stepper label={l.item} value={l.qty} onChange={(n) => setQty({ ...qty, [l.item]: n })} />
    </div>
  );
  return (
    <div className="page">
      <Title onBack={back}>耗材需求</Title>
      <section className="card stack">
        <h2>📍 送達：{rehabPlace(st)}</h2>
        <label className="field">送達地址
          <input value={address} placeholder={finding ? '由座標查詢中' : '例：湖口鄉光復路 12 號，側門'} maxLength={80} autoComplete="off" onChange={(e) => setAddress(e.target.value)} />
        </label>
        {target
          ? <button type="button" className="btn sm" disabled={finding} onClick={lookup}>{finding ? '查詢中' : `用${st?.marks.rehab ? ' Rehab 站' : '事發地點'}座標查地址`}</button>
          : <p className="muted">尚未設定座標，訊息不會附位置連結。</p>}
        <p className="muted">地址由座標推算，可能是隔壁門牌，送出前請確認。</p>
      </section>
      <section className="card stack">
        <h2>耗材</h2>
        {items.slice(0, SUPPLY_ITEMS.length).map(row)}
      </section>
      <section className="card stack">
        <h2>器材與其他</h2>
        {gear.length === 0 && <p className="muted">站點頁標示「缺」的器材會列在這裡。</p>}
        {items.slice(SUPPLY_ITEMS.length).map(row)}
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const item = custom.trim();
            if (!item || items.some((x) => x.item === item)) return;
            setExtra([...extra, { item, unit: '份', qty: 1 }]);
            setQty({ ...qty, [item]: 1 });
            setCustom('');
          }}
        >
          <label className="field">其他品項
            <input value={custom} maxLength={20} autoComplete="off" onChange={(e) => setCustom(e.target.value)} />
          </label>
          <button type="submit" className="btn" disabled={!custom.trim()}>加入</button>
        </form>
      </section>
      <section className="card stack">
        <label className="field"><b>補給負責人（不可為 Rehab 指揮官）</b>
          <input value={owner} maxLength={30} autoComplete="off" onChange={(e) => setOwner(e.target.value)} />
        </label>
        <div className="row"><span className="grow"><b>希望送到</b> {hhmm(etaAt)}（{eta} 分後）</span><Stepper label="送達時間" value={eta} step={ETA_STEP} min={ETA_STEP} onChange={setEta} /></div>
      </section>
      <section className="card stack">
        <h2>訊息預覽</h2>
        <pre data-testid="demand-text">{text}</pre>
      </section>
      <div className="foot">
        {error ? <button type="button" className="btn primary block" disabled>{error}</button> : (
          <>
            <a className="btn primary block" href={lineShareUrl(text)} target="_blank" rel="noopener noreferrer" onClick={() => void record()}>用 LINE 分享並記錄叫補</a>
            <button type="button" className="btn block" onClick={async () => { const ok = await copyText(text); await record(); notify(ok ? '已複製，並記錄叫補' : '無法複製'); }}>複製文字並記錄叫補</button>
          </>
        )}
      </div>
    </div>
  );
}
