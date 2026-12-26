/** 地點輸入：座標、地標、地圖連結、GPS。與大傷後送小幫手相同的做法與搜尋服務。 */
import { useState } from 'react';
import { GEOCODE_HOST, HOME_VIEW, TOWNSHIPS } from '../config/logistics';
import type { PlaceInput } from '../db/actions';
import { coordText, googleMapsUrl, isShortLink, parseCoords } from '../engine/coords';
import type { LatLng } from '../engine/types';
import { resolveShortLink, searchPlaces, syncUrl, type PlaceHit } from '../sync/client';

const shorten = (a: string) => a.replace(/^\d{3,6}\s*/, '').replace(/^(台灣|臺灣)/, '').trim();
const shareName = (t: string) => t.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();

async function search(q: string): Promise<PlaceHit[]> {
  if (syncUrl()) {
    try { return await searchPlaces(q); } catch { /* 改用備援 */ }
  }
  const r = await fetch(`${GEOCODE_HOST}/search?format=jsonv2&limit=5&countrycodes=tw&accept-language=zh-TW&q=${encodeURIComponent(q)}`);
  const found = (await r.json()) as { name?: string; display_name: string; lat: string; lon: string }[];
  return found.map((f) => ({ name: f.name || q, address: f.display_name, lat: +f.lat, lng: +f.lon }));
}

/** 由座標查地址；離線或查不到時回傳空字串，不擋操作 */
export async function addressOf(p: LatLng, waitMs = 6000): Promise<string> {
  if (!navigator.onLine) return '';
  const give = new Promise<string>((ok) => { setTimeout(() => ok(''), waitMs); });
  const ask = search(`${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`).then((h) => shorten(h[0]?.address ?? ''), () => '');
  return Promise.race([ask, give]);
}

export function LocationInput({ target, onPick }: {
  /** 按鈕上的對象，例如「Rehab 站」 */
  target: string; onPick: (p: PlaceInput) => void | Promise<unknown>;
}) {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<PlaceHit[]>([]);

  const done = async (p: LatLng, label?: string, address?: string) => {
    setHits([]);
    setMsg('');
    const found = address ?? (await addressOf(p));
    await onPick({ lat: p.lat, lng: p.lng, label: label || found || coordText(p), address: found || undefined });
    setText('');
  };
  const wrap = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch { setMsg('查詢失敗，請貼座標或用 GPS'); } finally { setBusy(false); } };
  const submit = () => wrap(async () => {
    const t = text.trim();
    if (!t) return;
    setHits([]);
    const name = shareName(t);
    const c = parseCoords(t);
    if (c) return done(c, name && !parseCoords(name) ? name : undefined);
    if (!navigator.onLine) return setMsg('離線：請貼座標或用 GPS');
    if (isShortLink(t) && syncUrl()) {
      const at = parseCoords(await resolveShortLink(t.match(/https?:\/\/\S+/)![0]).catch(() => ''));
      if (at) return done(at, name || undefined);
    }
    if (/https?:/i.test(t) && !name) return setMsg('連結中找不到座標');
    const found = await search(name || t);
    if (!found.length) return setMsg('找不到地點');
    if (found.length === 1 && !found[0]!.approximate) return done(found[0]!, found[0]!.name, shorten(found[0]!.address));
    setHits(found);
  });
  const gps = () => {
    if (!('geolocation' in navigator)) return setMsg('此裝置不支援定位');
    setMsg('定位中');
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (g) => void wrap(async () => { await done({ lat: g.coords.latitude, lng: g.coords.longitude }); setMsg(`GPS 誤差約 ${Math.round(g.coords.accuracy)} 公尺，請在地圖上確認`); }),
      () => { setBusy(false); setMsg('無法定位，請允許位置權限，或貼座標'); },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };
  return (
    <div className="stack">
      <form className="loc-input" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="座標・地標・地圖連結" aria-label={`${target}的座標、地標或地圖連結`} enterKeyHint="go" autoComplete="off" />
        <button className="btn primary" disabled={busy || !text.trim()}>{busy ? '…' : '定位'}</button>
      </form>
      <div className="grid2">
        <button type="button" className="btn sm" disabled={busy} onClick={gps}>📍 GPS</button>
        <a className="btn sm" href={googleMapsUrl(HOME_VIEW)} target="_blank" rel="noopener noreferrer">🗺 Google 地圖</a>
      </div>
      {hits.map((h) => (
        <button key={`${h.lat},${h.lng}`} type="button" className="btn hit" onClick={() => wrap(() => done(h, h.name, shorten(h.address)))}>
          <b>{h.name}</b><span className="muted">{shorten(h.address)}</span>
          {h.approximate && <span className="why">概略位置：建議在 Google 地圖長按取座標</span>}
        </button>
      ))}
      {msg && <p className="why" role="status">{msg}</p>}
    </div>
  );
}

/** 沒有網路也沒有座標時，先選鄉鎮市 */
export const TownPicker = ({ value, onPick }: { value?: string; onPick: (p: PlaceInput) => void }) => (
  <details>
    <summary>鄉鎮市（概略位置）</summary>
    <div className="grid3">
      {Object.entries(TOWNSHIPS).map(([name, [lat, lng]]) => (
        <button key={name} type="button" className="btn sm" aria-pressed={value === name} onClick={() => onPick({ label: name, lat, lng })}>{name}</button>
      ))}
    </div>
  </details>
);
