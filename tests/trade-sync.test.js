import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const context = { crypto: webcrypto };
vm.runInNewContext(await readFile(new URL('../public/trade-sync.js', import.meta.url), 'utf8'), context);
const S = context.ETTradeSync;
const plain = v => JSON.parse(JSON.stringify(v));
const trade = (id, extra = {}) => ({ id, symbol: 'NQ', date: '2026-01-01', time: '09:30', pnl: 10, ...extra });

test('a trade deleted on another device is neither shown nor uploaded', () => {
  const local = [trade(1, { _uuid: 'a' })];
  assert.equal(S.reconcile([], local, []).visible.length, 0);
  assert.equal(S.planPush(local, []).inserts.length, 0);
});

test('an unsaved new trade with a UUID stays visible and is uploaded', () => {
  const next = [trade(1)];
  S.prepare([], next, []);
  assert.ok(next[0]._uuid && next[0]._neverSynced);
  assert.equal(S.reconcile([], next, []).visible.length, 1);
  assert.equal(S.planPush(next, []).inserts.length, 1);
});

test('two devices using the same number keep both trades, and reload is stable', () => {
  const cloud = [trade(1, { _uuid: 'a', symbol: 'ES' })];
  const local = [trade(1, { _uuid: 'b', _neverSynced: true })];
  const once = S.reconcile(cloud, local, []).visible;
  const twice = S.reconcile(cloud, once, []).visible;
  assert.deepEqual(plain(twice), plain(once));
  assert.deepEqual(once.map(t => t.id), [1, 2]);
  assert.equal(S.planPush(local, cloud).inserts[0].id, 2);
});

test('an old record without a UUID matches its cloud copy despite formatting', () => {
  const out = S.reconcile([trade(1, { _uuid: 'a', time: '09:30:00', sl: null, comm: 0 })], [trade(1, { sl: '' })], []);
  assert.equal(out.visible.length, 1);
});

test('an unknown old record is kept for review and not uploaded', () => {
  const out = S.reconcile([], [trade(7)], []).visible;
  assert.equal(out[0]._needsReview, true);
  assert.equal(S.planPush(out, []).inserts.length, 0);
});

test('delete, then undo', () => {
  const previous = [trade(1, { _uuid: 'a' })];
  const removed = S.prepare(previous, [], []).removed;
  assert.deepEqual(plain(removed), ['a']);
  assert.equal(S.reconcile(previous, previous, removed).visible.length, 0);
  const restored = [trade(1, { _uuid: 'a' })];
  assert.deepEqual(plain(S.prepare([], restored, removed).deletes), []);
  assert.equal(S.planPush(restored, []).inserts.length, 1);
});

test('an offline edit wins over the cloud copy and is sent as an update', () => {
  const previous = [trade(1, { _uuid: 'a' })];
  const next = [trade(1, { _uuid: 'a', pnl: 99 })];
  S.prepare(previous, next, []);
  assert.equal(S.reconcile(previous, next, []).visible[0].pnl, 99);
  assert.equal(S.planPush(next, previous).updates.length, 1);
  assert.equal(S.planPush(previous, previous).updates.length, 0);
});

test('user text is escaped for HTML and for inline handlers', () => {
  assert.equal(context.etEsc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.ok(!context.etJs("a'); alert(1);//").includes("a&#39;)"));
});

const row = (id, _uuid, symbol = 'NQ') => ({ id, _uuid, date: '2026-12-01', symbol, entry: 1, exit: 2, size: 1 });
const tabWith = (...uids) => ({ known: new Set(uids), removed: new Set() });

test('undo after the cloud delete finished uploads the trade again', () => {
  const tab = tabWith('u1'), trade = row(1, 'u1');
  assert.deepEqual(plain(S.prepare([trade], [], [], tab).removed), ['u1']);
  const restored = [trade];
  S.prepare([], restored, [], tab);
  assert.equal(S.planPush(restored, []).inserts.length, 1);
});

test('a stale tab does not delete trades added in another tab', () => {
  const tab = tabWith('u1'), mine = row(1, 'u1'), next = [mine];
  const change = S.prepare([mine, row(2, 'u2')], next, [], tab);
  assert.deepEqual(plain(change.removed), []);
  assert.deepEqual(plain(next.map(t => t._uuid)), ['u1', 'u2']);
});

test('a restored file that reuses a trade number is still uploaded', () => {
  const tab = tabWith('u1');
  const next = [{ ...row(1, undefined, 'ES') }];
  assert.deepEqual(plain(S.prepare([row(1, 'u1')], next, [], tab).removed), ['u1']);
  assert.equal(S.planPush(next, []).inserts.length, 1);
});

test('a restored file with identical content keeps the cloud identity', () => {
  const next = [row(1, undefined)];
  const change = S.prepare([row(1, 'u1')], next, [], tabWith('u1'));
  assert.equal(next[0]._uuid, 'u1');
  assert.deepEqual(plain(change.removed), []);
});
