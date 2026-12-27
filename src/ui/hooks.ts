import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { db } from '../db/db';
import type { Alert } from '../engine/alerts';
import { MIN } from '../engine/time';
import type { Snapshot } from '../engine/types';

/** 目前時間。interval 只負責觸發重畫，經過時間一律由時間戳相減。 */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('pageshow', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('pageshow', tick);
    };
  }, []);
  return now;
}

/** 進行中案件的全部資料；undefined = 讀取中，null = 沒有進行中案件 */
export function useSnapshot(): Snapshot | null | undefined {
  return useLiveQuery(async () => {
    const active = (await db.meta.get('active'))?.value;
    const open = (await db.incidents.orderBy('startedAt').reverse().toArray()).filter((i) => i.closedAt === undefined);
    const incident = open.find((i) => i.id === active) ?? open[0];
    if (!incident) return null;
    const of = { incidentId: incident.id };
    const [persons, rounds, assessments, coolings, emergencies, envs, station, moves, counts, orders, claims] = await Promise.all([
      db.persons.where(of).toArray(), db.rounds.where(of).toArray(), db.assessments.where(of).toArray(),
      db.coolings.where(of).toArray(), db.emergencies.where(of).toArray(), db.envs.where(of).sortBy('at'),
      db.stations.get(incident.id), db.moves.where(of).sortBy('at'), db.counts.where(of).toArray(), db.orders.where(of).toArray(),
      db.claims.where(of).toArray(),
    ]);
    return { incident, persons, rounds, assessments, coolings, emergencies, envs, station, moves, counts, orders, claims };
  });
}

/** 頭盔照片。獨立查詢，主資料每次更新時不必重讀 */
export const usePhotos = (incidentId: string): Record<string, string> =>
  useLiveQuery(async () => Object.fromEntries((await db.photos.where({ incidentId }).toArray()).map((x) => [x.id, x.data])), [incidentId]) ?? {};

export type View =
  | { v: 'event' } | { v: 'home' } | { v: 'people'; status?: string } | { v: 'site' } | { v: 'supply' } | { v: 'report' }
  | { v: 'check'; id?: string; queue?: boolean; unit?: string } | { v: 'dispatch' } | { v: 'arrive' } | { v: 'screen'; first?: string }
  | { v: 'person'; id: string } | { v: 'recheck'; id: string } | { v: 'observe'; id: string } | { v: 'correct'; id: string } | { v: 'rephoto'; id: string }
  | { v: 'add' } | { v: 'roster' } | { v: 'grid' } | { v: 'env' } | { v: 'mapImage' } | { v: 'demand' } | { v: 'sync' } | { v: 'log' };

/** 畫面切換放在 history.state，網址不帶任何人員資料（§2） */
export function useNav() {
  const read = () => (history.state as { view?: View } | null)?.view ?? { v: 'home' as const };
  const [view, setView] = useState<View>(read);
  useEffect(() => {
    const pop = () => setView(read());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const go = useCallback((next: View, replace = false) => {
    history[replace ? 'replaceState' : 'pushState']({ view: next }, '');
    setView(next);
  }, []);
  const back = useCallback(() => {
    if (history.state?.view) history.back();
    else go({ v: 'home' }, true);
  }, [go]);
  return { view, go, back };
}

export type WakeState = 'on' | 'off' | 'unsupported';

export function useWakeLock(active: boolean): WakeState {
  const [state, setState] = useState<WakeState>('wakeLock' in navigator ? 'off' : 'unsupported');
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let ended = false;
    const request = async () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (ended) return void lock.release();
        setState('on');
        lock.addEventListener('release', () => setState('off'));
      } catch {
        setState('off');
      }
    };
    void request();
    document.addEventListener('visibilitychange', request);
    document.addEventListener('pointerdown', request);
    return () => {
      ended = true;
      document.removeEventListener('visibilitychange', request);
      document.removeEventListener('pointerdown', request);
      void lock?.release();
    };
  }, [active]);
  return state;
}

let audio: AudioContext | undefined;
/** 瀏覽器要求先有點擊才能出聲 */
export function unlockAudio() {
  if (!('AudioContext' in window)) return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') void audio.resume();
}

export function beep() {
  navigator.vibrate?.([400, 150, 400]);
  if (!audio || audio.state !== 'running') return;
  for (const [i, freq] of [880, 660, 880].entries()) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const t = audio.currentTime + i * 0.28;
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.25, t);
    gain.gain.setValueAtTime(0, t + 0.22);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.24);
  }
}

/** §10 第 1、2 項的聲音與震動。靜音只對當時已存在的警示有效，新的警示仍會響。 */
export function useAlarm(alerts: Alert[], now: number) {
  const [mute, setMute] = useState<{ keys: string[]; until: number }>({ keys: [], until: 0 });
  const last = useRef(0);
  const keys = alerts.filter((a) => a.loud).flatMap((a) => a.personIds.map((id) => `${a.kind}:${id}`));
  const muted = now < mute.until && keys.every((k) => mute.keys.includes(k));
  const ringing = keys.length > 0 && !muted;
  useEffect(() => {
    if (!ringing) {
      last.current = 0;
      return;
    }
    if (now - last.current < P.ui.alarmRepeatSec * 1000) return;
    last.current = now;
    beep();
  }, [ringing, now]);
  return {
    ringing,
    muted: keys.length > 0 && muted,
    muteLeftMs: mute.until - now,
    silence: () => setMute({ keys, until: Date.now() + P.ui.muteMin * MIN }),
  };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    document.body.append(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  }
}
