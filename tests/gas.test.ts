import { expect, it } from 'vitest';
import { gasBackend } from './gasBackend';

const setup = () => {
  const b = gasBackend();
  const call = (o: object) => JSON.parse(b.api(JSON.stringify(o)));
  const r = call({ sync: 'create', state: { n: 1 } });
  return { ...b, call, r, edit: { room: r.room, key: r.editKey }, view: { room: r.room, key: r.viewKey } };
};

it('版本不符回傳衝突與最新內容；唯讀不能寫；金鑰錯誤拒絕', () => {
  const { call, r, edit, view } = setup();
  const v = { rev: r.rev, epoch: r.epoch };
  expect(call({ sync: 'get', ...edit, ...v })).not.toHaveProperty('state');
  expect(call({ sync: 'put', ...edit, ...v, state: { n: 2 } }).rev).toBe(2);
  expect(call({ sync: 'put', ...edit, ...v, state: { n: 3 } })).toMatchObject({ conflict: true, rev: 2, state: { n: 2 } });
  expect(call({ sync: 'put', ...view, ...v, rev: 2, state: {} }).error).toBe('read_only');
  expect(call({ sync: 'get', ...view, ...v })).toMatchObject({ role: 'view', keys: {}, state: { n: 2 } });
  expect(call({ sync: 'get', room: r.room, key: 'x' }).error).toBe('bad_key');
});

it('大量資料分段保存、讀回一致；超過上限拒絕', () => {
  const { call, r, edit } = setup();
  const big = 'a'.repeat(250_000);
  const w = call({ sync: 'put', ...edit, rev: r.rev, epoch: r.epoch, state: { big } });
  expect(call({ sync: 'get', ...edit, rev: 0 }).state.big).toBe(big);
  expect(call({ sync: 'put', ...edit, rev: w.rev, epoch: w.epoch, state: { big: 'a'.repeat(1_000_000) } }).error).toBe('too_large');
});

it('快取消失後可用原金鑰重建；房間還在時不能被重建覆蓋', () => {
  const { call, r, edit, store } = setup();
  const again = { sync: 'restore', room: r.room, editKey: r.editKey, viewKey: r.viewKey, state: { n: 9 } };
  expect(call(again).error).toBe('bad_key');
  store.clear();
  expect(call({ sync: 'get', ...edit }).error).toBe('room_not_found');
  const w = call(again);
  expect(w.epoch).not.toBe(r.epoch);
  // 版本號相同但已重建，仍要送出內容
  expect(call({ sync: 'get', ...edit, rev: 1, epoch: r.epoch }).state).toEqual({ n: 9 });
});

it('短網址只接受 Google 地圖', () => {
  const { call } = setup();
  expect(call({ resolve: 'https://maps.app.goo.gl/abc' }).url).toContain('!3d24.9012');
  expect(call({ resolve: 'https://example.com/' }).error).toBe('bad_url');
});
