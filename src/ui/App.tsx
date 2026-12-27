import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { collapse, createIncident, expireReady } from '../db/actions';
import { ActionError, undo } from '../db/commit';
import { buildAlerts } from '../engine/alerts';
import { buildPeople } from '../engine/people';
import { logisticsAlerts } from '../engine/logistics';
import { clock, elapsed } from '../engine/time';
import type { Snapshot } from '../engine/types';
import { CorrectPage, ObservePage, RecheckPage, ScreenFlow } from './assess';
import { Watermark } from './consent';
import { Ctx, type AppCtx, type ConfirmOptions } from './context';
import { EmergencyView } from './emergency';
import { EventPage } from './event';
import { CheckPage, GatePage, RephotoPage } from './gate';
import { VitalsGrid } from './grid';
import { Header } from './header';
import { unlockAudio, useAlarm, useNav, useNow, usePhotos, useSnapshot, useWakeLock, type View } from './hooks';
import { AddPeople, Arrive, defaultIncidentName, Dispatch, EnvPage, Log, muteLabel, People, PersonPage, Report, Roster } from './screens';
import { MapImagePage, SitePage } from './station';
import { DemandPage, SupplyPage } from './supplies';
import { StaleBanner, SyncPage } from './sync';
import { JOIN_HASH, joinSync, keepEnded, parseInvite, purgeIncident, resumeSync, useSync, type Invite } from '../sync/client';

interface Toast { text: string; undo?: string[]; until: number }

const EMPTY: Snapshot = {
  incident: { id: '', name: '', location: '', type: [], startedAt: 0, resupplyMin: 0, commander: '', protocolVersion: '' },
  persons: [], rounds: [], assessments: [], coolings: [], emergencies: [], envs: [], moves: [], counts: [], orders: [],
};

const TABS: { view: View; icon: string; label: string }[] = [
  { view: { v: 'event' }, icon: '⚑', label: '事件' },
  { view: { v: 'home' }, icon: '＋', label: '進場' },
  { view: { v: 'people' }, icon: '🚒', label: '進度' },
  { view: { v: 'site' }, icon: '📍', label: '站點物資' },
  { view: { v: 'report' }, icon: '📋', label: '回報' },
];
/** 子頁面所屬的分頁 */
const PARENT: Partial<Record<View['v'], View['v']>> = {
  check: 'home', dispatch: 'home', add: 'home', grid: 'home', roster: 'home', env: 'home',
  arrive: 'people', screen: 'people', person: 'people', recheck: 'people', observe: 'people', correct: 'people', rephoto: 'people',
  supply: 'site', demand: 'site', mapImage: 'site', sync: 'report', log: 'report',
};

const LISTS: readonly View['v'][] = ['home', 'people'];

export function App() {
  const now = useNow();
  const data = useSnapshot();
  const snap = data ?? EMPTY;
  const photos = usePhotos(snap.incident.id);
  const { view, go, back } = useNav();
  const wake = useWakeLock(Boolean(data));
  const sync = useSync();
  const [invite, setInvite] = useState<Invite>();
  const [toast, setToast] = useState<Toast>();
  const [dialog, setDialog] = useState<ConfirmOptions & { resolve: (ok: boolean) => void }>();
  /** 目前開啟的紅色流程（以人員 id 指定）；undefined = 尚未決定，開啟程式時若有進行中者自動展開 */
  const [emPerson, setEmPerson] = useState<string | null | undefined>();
  const main = useRef<HTMLDivElement>(null);
  const lastCollapse = useRef(0);

  const people = useMemo(() => buildPeople(snap, now, P), [snap, now]);
  const alerts = useMemo(
    () => [...buildAlerts(people, snap.emergencies, now, P), ...logisticsAlerts(snap, now, P)].sort((a, b) => a.level - b.level),
    [people, snap, now],
  );
  const alarm = useAlarm(alerts, now);
  const active = snap.emergencies.filter((e) => e.endedAt === undefined).sort((a, b) => a.startedAt - b.startedAt);
  const shown =
    emPerson ? active.find((e) => e.personId === emPerson || e.id === emPerson) : undefined;
  // 開啟程式時若有進行中的熱急症就展開；之後別台新增的只警示，不蓋住正在操作的畫面
  const loaded = data !== undefined;
  const firstActive = active[0]?.personId ?? null;
  useEffect(() => { if (loaded) setEmPerson((v) => (v === undefined ? firstActive : v)); }, [loaded, firstActive]);

  const say = useCallback((text: string, undoIds?: string[]) => {
    setToast({ text, undo: undoIds, until: Date.now() + P.ui.undoSec * 1000 });
  }, []);
  const run = useCallback<AppCtx['run']>(async (fn, undoText) => {
    try {
      const r = await fn();
      if (undoText) say(undoText, Array.isArray(r) ? (r as string[]) : undefined);
      return r;
    } catch (err) {
      say(err instanceof ActionError ? err.message : '儲存失敗，請再試一次');
      if (!(err instanceof ActionError)) console.error(err);
      return undefined;
    }
  }, [say]);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setDialog({ ...o, resolve })), []);

  useEffect(() => { void navigator.storage?.persist?.(); void resumeSync(); }, []);
  // 由加入連結開啟：取出後立刻從網址移除，避免留在瀏覽紀錄
  useEffect(() => {
    const take = () => {
      if (!location.hash.startsWith(JOIN_HASH)) return;
      const found = parseInvite(location.hash);
      history.replaceState(history.state, '', location.pathname + location.search);
      if (found) setInvite(found);
      else say('加入連結不完整');
    };
    take();
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, [say]);
  useEffect(() => {
    if (!invite) return;
    void confirm({
      title: '加入同步案件？', body: '會把此案的站點、物資、人員與健康資料下載到這台裝置。', ok: '加入',
    }).then(async (ok) => {
      setInvite(undefined);
      if (ok && (await run(async () => { await joinSync(invite); return true; }, '已加入同步'))) go({ v: 'home' }, true);
    });
  }, [invite, confirm, run, go]);
  useEffect(() => {
    const id = sync.endedIncident;
    if (!id) return;
    void confirm({ title: '同步已結束', body: '要清除這台裝置上此案的人員與健康資料嗎？', ok: '清除', danger: true })
      .then((ok) => (ok ? run(() => purgeIncident(id)) : keepEnded()));
  }, [sync.endedIncident, confirm, run]);
  useEffect(() => {
    document.addEventListener('pointerdown', unlockAudio);
    return () => document.removeEventListener('pointerdown', unlockAudio);
  }, []);
  // 由子頁回到名單時停在原來的位置，不必從頭找
  const places = useRef<Partial<Record<View['v'], number>>>({});
  const from = useRef<View['v']>(view.v);
  useLayoutEffect(() => {
    const child = PARENT[from.current] !== undefined;
    from.current = view.v;
    main.current?.scrollTo(0, child && LISTS.includes(view.v) ? places.current[view.v] ?? 0 : 0);
  }, [view]);
  // 可入室逾時：畫面已依時間推導，這裡把退回寫進紀錄
  const expired = snap.persons.some((p) => p.status === 'READY' && people.find((i) => i.person.id === p.id)?.status === 'UNASSESSED');
  useEffect(() => { if (expired && sync.role !== 'view') void expireReady(snap.incident.id); }, [expired, snap.incident.id, sync.role]);

  /** 按下當下先取時間，再寫入，最後才補是誰 */
  const onCollapse = async () => {
    const at = Date.now();
    if (at - lastCollapse.current < 1000) return; // 避免連點產生兩筆
    lastCollapse.current = at;
    const id = await run(async () => {
      const incidentId =
        snap.incident.id || (await createIncident({ name: defaultIncidentName(), location: '', type: [], commander: '' }, at));
      return collapse(incidentId, at);
    });
    if (id) setEmPerson(id);
  };

  if (data === undefined) return <div className="app"><p style={{ padding: 16 }}>讀取中</p></div>;

  const ctx: AppCtx = { snap, people, photos, now, wake, go, back, run, notify: say, confirm, openEmergency: setEmPerson };
  const alarmBar = alarm.ringing ? (
    <button type="button" className="btn block" onClick={alarm.silence}>警報靜音 {P.ui.muteMin} 分鐘</button>
  ) : alarm.muted ? <p className="muted">{muteLabel(alarm.muteLeftMs)}</p> : null;

  const page = () => {
    if (!data) return <EventPage key="new" />;
    switch (view.v) {
      case 'event': return <EventPage key={snap.incident.id} />;
      case 'home': return <GatePage alerts={alerts} alarm={alarmBar} />;
      case 'check': return <CheckPage key={view.id ?? (view.queue ? 'queue' : 'new')} id={view.id} queue={view.queue} unit={view.unit} />;
      case 'dispatch': return <Dispatch />;
      case 'people': return <People status={view.status} alerts={alerts} alarm={alarmBar} />;
      case 'arrive': return <Arrive />;
      case 'screen': return <ScreenFlow first={view.first} />;
      case 'person': return <PersonPage key={view.id} id={view.id} />;
      case 'recheck': return <RecheckPage key={view.id} id={view.id} />;
      case 'correct': return <CorrectPage key={view.id} id={view.id} />;
      case 'observe': return <ObservePage key={view.id} id={view.id} />;
      case 'rephoto': return <RephotoPage key={view.id} id={view.id} />;
      case 'add': return <AddPeople />;
      case 'roster': return <Roster />;
      case 'grid': return <VitalsGrid />;
      case 'env': return <EnvPage />;
      case 'site': return <SitePage />;
      case 'mapImage': return <MapImagePage />;
      case 'supply': return <SupplyPage />;
      case 'demand': return <DemandPage />;
      case 'report': return <Report />;
      case 'sync': return <SyncPage />;
      case 'log': return <Log />;
    }
  };

  const showToast = toast && now < toast.until;
  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        <Header onCollapse={onCollapse} />
        <StaleBanner now={now} />
        {active.length > 0 && !shown && !['home', 'people'].includes(view.v) && (
          <button type="button" className="alert crit bar-em num" onClick={() => setEmPerson(active[0]!.personId)}>
            熱急症進行中 {active.length} 人，{clock(elapsed(active[0]!.startedAt, now))}，點這裡開啟
          </button>
        )}
        <div className="stage">
          <main className="main" ref={main} inert={Boolean(shown)} onScroll={(e) => { if (LISTS.includes(view.v)) places.current[view.v] = e.currentTarget.scrollTop; }}>
            {!P.approved && <p className="trial-bar" role="note">草案，未經核定｜判定僅供參考，以指揮體系與醫療指導為準</p>}
            {page()}
          </main>
          {shown && (
            <div className="overlay" role="region" aria-label="熱急症流程">
              <EmergencyView
                key={shown.id} emergency={shown} all={active} alarm={alarmBar}
                onSelect={setEmPerson} onClose={() => setEmPerson(null)}
              />
            </div>
          )}
        </div>
        {showToast && (
          <div className="toast" role="status">
            <span>{toast.text}</span>
            {toast.undo && (
              <button type="button" className="btn" onClick={() => { const ids = toast.undo!; setToast(undefined); void run(() => undo(ids), '已復原'); }}>
                復原
              </button>
            )}
          </div>
        )}
        {data && !shown && (
          <nav className="tabbar" aria-label="主選單">
            {TABS.map((t) => (
              <button key={t.label} type="button" aria-current={(PARENT[view.v] ?? view.v) === t.view.v ? 'page' : undefined} onClick={() => go(t.view)}><span className="ic" aria-hidden>{t.icon}</span>{t.label}</button>
            ))}
          </nav>
        )}
        {data && <Watermark caseName={snap.incident.name} drill={Boolean(snap.incident.drill)} />}
        {dialog && (
          <div className="modal">
            <div className="card" role="alertdialog" aria-modal="true" aria-labelledby="dlg">
              <h2 id="dlg">{dialog.title}</h2>
              {dialog.body && <p>{dialog.body}</p>}
              <button type="button" className={`btn ${dialog.danger ? 'danger' : 'primary'}`} onClick={() => { dialog.resolve(true); setDialog(undefined); }}>{dialog.ok}</button>
              <button type="button" className="btn quiet" autoFocus onClick={() => { dialog.resolve(false); setDialog(undefined); }}>取消</button>
            </div>
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}
