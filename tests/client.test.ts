import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import * as A from '../src/db/actions';
import { db } from '../src/db/db';
import { open, type Sealed } from '../src/sync/crypto';
import { gasBackend } from './gasBackend';

it('預設後端免設定；結束同步會寫兩次結束標記，蓋掉備份裡的最後一版', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  vi.stubGlobal('location', { origin: 'https://x', pathname: '/rehab/' });
  const b = gasBackend();
  const puts: Sealed[] = [];
  let url = '';
  vi.stubGlobal('fetch', async (u: string, o: { body: string }) => {
    url = u;
    const req = JSON.parse(o.body);
    if (req.sync === 'put') puts.push(req.state);
    return new Response(b.api(o.body));
  });
  const C = await import('../src/sync/client');
  const id = await A.createIncident({ name: '測試', location: '', type: [], commander: '' }, Date.now());
  await C.startSync(id);
  expect(url).toMatch(/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/);
  const secret = C.parseInvite(C.shareLink('view'))!.secret;
  await C.endSync();
  expect(await open(puts.at(-1)!, secret)).toEqual({ ended: true });
  const n = puts.length;
  expect(await db.meta.get('ending')).toBeDefined();
  await C.resumeSync(); // 關掉再開也會補寫
  await vi.waitFor(async () => expect(await db.meta.get('ending')).toBeUndefined());
  expect(puts).toHaveLength(n + 1);
  expect(await open(puts.at(-1)!, secret)).toEqual({ ended: true });
  vi.unstubAllGlobals();
});
