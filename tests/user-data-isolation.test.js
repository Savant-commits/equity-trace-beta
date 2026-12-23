import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const helperSource = await readFile(new URL('public/user-storage.js', root), 'utf8');
const journalSource = await readFile(new URL('journal.html', root), 'utf8');
const supabaseSource = await readFile(new URL('supabase.js', root), 'utf8');
const reloadModule = await import(new URL('public/cloud-reload.js', root));

class MockStorage {
  constructor(entries = []) { this.data = new Map(entries); }
  getItem(key) { return this.data.has(String(key)) ? this.data.get(String(key)) : null; }
  setItem(key, value) { this.data.set(String(key), String(value)); }
  removeItem(key) { this.data.delete(String(key)); }
  key(index) { return [...this.data.keys()][index] ?? null; }
  get length() { return this.data.size; }
}

function makeStorageContext(entries = [], options = {}) {
  const StorageClass = options.StorageClass || class LocalStorage extends MockStorage {};
  const localStorage = new StorageClass(entries);
  const window = { localStorage };
  const context = vm.createContext({
    Storage: StorageClass,
    window,
    encodeURIComponent,
    Date: options.DateImpl || Date,
    console,
  });
  vm.runInContext(helperSource, context);
  return { context, window, localStorage };
}

function migrationSource() {
  const start = supabaseSource.indexOf('async function migrateLocalStorageToSupabase() {');
  const convenience = supabaseSource.indexOf('//  CONVENIENCE: expose on window', start);
  const end = supabaseSource.lastIndexOf('}', convenience);
  assert.ok(start >= 0 && end > start);
  return supabaseSource.slice(start, end + 1);
}

function normalizedTradeForTest(trade) {
  const normalized = {};
  Object.keys(trade || {}).sort().forEach(key => {
    if (['_uuid', '_neverSynced', 'neverSynced', '_syncStatus', '_client_uuid', '_collision_resolved', '_original_id'].includes(key)) return;
    normalized[key] = trade[key];
  });
  return normalized;
}

test('two users on one browser see only their own scoped cache', () => {
  const { window, localStorage } = makeStorageContext();
  const store = window.ETUserStorage;
  store.claimUnownedData('user-a');
  store.activate('user-a');
  localStorage.setItem('tradingJournalTrades', '[{"id":"a"}]');
  store.activate('user-b');
  assert.equal(localStorage.getItem('tradingJournalTrades'), null);
  localStorage.setItem('tradingJournalTrades', '[{"id":"b"}]');
  store.activate('user-a');
  assert.equal(localStorage.getItem('tradingJournalTrades'), '[{"id":"a"}]');
  store.activate('user-b');
  assert.equal(localStorage.getItem('tradingJournalTrades'), '[{"id":"b"}]');
});

test('first local-only activation keeps legacy data and copies it into local scope', () => {
  const legacyTrades = '[{"id":"legacy"}]';
  const { window, localStorage } = makeStorageContext([['tradingJournalTrades', legacyTrades]]);
  window.ETUserStorage.activateLocal();
  assert.equal(localStorage.getItem('tradingJournalTrades'), legacyTrades);
  assert.equal(localStorage.getItem('et:user-data-owner'), null);
  assert.equal(localStorage.getItem('et:user:local:tradingJournalTrades'), legacyTrades);
  assert.ok(localStorage.getItem('et:unowned-user-data-backup:v1'));
  const latestTrades = '[{"id":"new-local-edit"}]';
  localStorage.setItem('tradingJournalTrades', latestTrades);
  const refreshedBackup = window.ETUserStorage.getUnownedData('user-a');
  assert.equal(refreshedBackup.local.tradingJournalTrades, latestTrades);
  assert.ok([...localStorage.data.keys()].some(key => key.startsWith('et:unowned-user-data-backup:v1:archive:')));
});

test('accepting legacy upload after a decline still uploads old records over an empty user cache', async () => {
  const oldTrades = '[{"id":"old-unsynced"}]';
  const { context, window, localStorage } = makeStorageContext([['tradingJournalTrades', oldTrades]]);
  window.ETUserStorage.activate('user-a');
  localStorage.setItem('tradingJournalTrades', '[]');
  const confirmations = [false, true];
  const uploaded = [];
  Object.assign(window, { confirm: () => confirmations.shift() });
  Object.assign(context, {
    localStorage,
    sbGetUser: async () => ({ id: 'user-a' }),
    sbSaveAllAccounts: async () => {},
    sbSaveAllTrades: async trades => uploaded.push(...trades),
    sbSavePlaybooks: async () => {},
    sbSetSetting: async () => {},
    JSON,
  });
  vm.runInContext(migrationSource(), context);
  await vm.runInContext('migrateLocalStorageToSupabase()', context);
  assert.deepEqual(uploaded, []);
  localStorage.setItem('tradingJournalTrades', '[]');
  await vm.runInContext('migrateLocalStorageToSupabase()', context);
  assert.deepEqual(uploaded.map(trade => trade.id), ['old-unsynced']);
});

test('theme, accent, and PWA dismissal remain device-scoped even when signed out', () => {
  const { window, localStorage } = makeStorageContext();
  for (const [key, value] of [['et-theme', 'light'], ['et-accent', 'blue'], ['pwa-dismissed', '1']]) {
    localStorage.setItem(key, value);
    assert.equal(localStorage.getItem(key), value);
    assert.equal(localStorage.getItem(`et:user:user-a:${key}`), null);
  }
  window.ETUserStorage.activate('user-a');
  assert.equal(localStorage.getItem('et-theme'), 'light');
  assert.equal(localStorage.getItem('et-accent'), 'blue');
  assert.equal(localStorage.getItem('pwa-dismissed'), '1');
});

test('cache backups stay bounded and backup quota failures do not block cloud loads or erase local trades', async () => {
  let now = 1;
  const DateImpl = class extends Date { static now() { return now++; } };
  class QuotaStorage extends MockStorage {
    setItem(key, value) {
      if (String(key).includes(':cache-backup:')) throw new Error('QuotaExceededError');
      super.setItem(key, value);
    }
  }
  const bounded = makeStorageContext([], { DateImpl });
  bounded.window.ETUserStorage.activate('user-a');
  for (let i = 0; i < 8; i++) {
    bounded.localStorage.setItem('tradingJournalTrades', JSON.stringify([{ id: i }]));
    bounded.window.ETUserStorage.preserveCurrentCache();
  }
  const backups = [...bounded.localStorage.data.keys()].filter(key => key.startsWith('et:user:user-a:cache-backup:'));
  assert.ok(backups.length <= 3, `expected at most 3 cache backups, found ${backups.length}`);

  const localTrade = { id: 'only-copy', symbol: 'ES' };
  const quota = makeStorageContext([], { StorageClass: QuotaStorage });
  quota.window.ETUserStorage.activate('user-a');
  quota.localStorage.setItem('tradingJournalTrades', JSON.stringify([localTrade]));
  let loadCalls = 0;
  quota.window.SB = {
    getUser: async () => ({ id: 'user-a' }),
    loadTrades: async () => { loadCalls++; return []; },
    loadAccounts: async () => [],
    loadPlaybooks: async () => [],
  };
  quota.window.TRADES = [localTrade];
  quota.window.filteredTrades = [localTrade];
  quota.window.ACCOUNTS = [];
  quota.context.localStorage = quota.localStorage;
  quota.context.Promise = Promise;
  quota.context.console = { error() {}, warn() {} };
  quota.context.renderTrades = () => {};
  quota.context.populateDashboard = () => {};
  quota.context.renderAccountsPage = () => {};
  quota.context.refreshAdvAnalytics = () => {};
  quota.context.saveTradesToStorage = () => quota.localStorage.setItem('tradingJournalTrades', JSON.stringify(quota.window.TRADES));
  quota.context.saveAccounts = () => {};
  quota.context.setPbList = () => {};
  vm.runInContext(journalSource.slice(journalSource.indexOf('async function reloadAppDataFromSupabase() {'), journalSource.indexOf('/*', journalSource.indexOf('async function reloadAppDataFromSupabase() {'))), quota.context);
  await vm.runInContext('reloadAppDataFromSupabase()', quota.context);
  assert.equal(loadCalls, 1);
  const retainedTrades = JSON.parse(quota.localStorage.getItem('tradingJournalTrades'));
  assert.equal(retainedTrades[0].id, localTrade.id);
  assert.equal(retainedTrades[0]._syncStatus, 'unsynced');
});

test('failed cloud load retains the active user cache instead of replacing it with empty data', async () => {
  const start = journalSource.indexOf('async function reloadAppDataFromSupabase() {');
  const end = journalSource.indexOf('/*', start);
  assert.ok(start >= 0 && end > start);
  const source = journalSource.slice(start, end);
  const toastMessages = [];
  const state = { trades: [{ id: 'cached' }], accounts: [{ id: 'cached-account' }] };
  const context = vm.createContext({
    window: {
      SB: {
        getUser: async () => ({ id: 'user-a' }),
        loadTrades: async () => { throw new Error('network down'); },
        loadAccounts: async () => [],
        loadPlaybooks: async () => [],
      },
      ETUserStorage: { getScope: () => 'user-a', preserveCurrentCache() {} },
      TRADES: state.trades,
      filteredTrades: [...state.trades],
      ACCOUNTS: state.accounts,
    },
    localStorage: new MockStorage(),
    Promise,
    console: { error() {} },
    showToast: message => toastMessages.push(message),
    renderTrades() {}, populateDashboard() {}, renderAccountsPage() {}, refreshAdvAnalytics() {},
    saveTradesToStorage() { throw new Error('must not save on failure'); },
    saveAccounts() { throw new Error('must not save on failure'); },
    setPbList() { throw new Error('must not save on failure'); },
  });
  vm.runInContext(source, context);
  await vm.runInContext('reloadAppDataFromSupabase()', context);
  assert.deepEqual(Array.from(context.window.TRADES), state.trades);
  assert.deepEqual(Array.from(context.window.ACCOUNTS), state.accounts);
  assert.match(toastMessages[0], /local copy is unchanged/);
});

test('successful empty cloud result replaces cached collections with empty collections', async () => {
  const start = journalSource.indexOf('async function reloadAppDataFromSupabase() {');
  const end = journalSource.indexOf('/*', start);
  const source = journalSource.slice(start, end);
  const context = vm.createContext({
    window: {
      SB: {
        getUser: async () => ({ id: 'user-a' }),
        loadTrades: async () => [],
        loadAccounts: async () => [],
        loadPlaybooks: async () => [],
      },
      ETUserStorage: { getScope: () => 'user-a', preserveCurrentCache() {} },
      TRADES: [],
      filteredTrades: [],
      ACCOUNTS: [{ id: 'cached-account' }],
    },
    localStorage: new MockStorage(),
    Promise,
    console,
    renderTrades() {}, populateDashboard() {}, renderAccountsPage() {}, refreshAdvAnalytics() {},
    saveTradesToStorage() {}, saveAccounts() {}, setPbList() {},
  });
  vm.runInContext(source, context);
  await vm.runInContext('reloadAppDataFromSupabase()', context);
  assert.deepEqual(Array.from(context.window.TRADES), []);
  assert.deepEqual(Array.from(context.window.ACCOUNTS), []);
});

test('cloud refresh keeps local trades missing from the cloud and marks them unsynced', async () => {
  const start = journalSource.indexOf('async function reloadAppDataFromSupabase() {');
  const end = journalSource.indexOf('/*', start);
  const source = journalSource.slice(start, end);
  const localTrade = { id: 'local-only', symbol: 'NQ' };
  const cloudTrade = { id: 'remote', _uuid: 'uuid-remote', symbol: 'ES' };
  const context = vm.createContext({
    window: {
      SB: {
        getUser: async () => ({ id: 'user-a' }),
        loadTrades: async () => [cloudTrade],
        loadAccounts: async () => [],
        loadPlaybooks: async () => [],
      },
      ETUserStorage: { getScope: () => 'user-a', preserveCurrentCache() {} },
      TRADES: [localTrade],
      filteredTrades: [localTrade],
      ACCOUNTS: [],
    },
    localStorage: new MockStorage(),
    Promise,
    console,
    renderTrades() {}, populateDashboard() {}, renderAccountsPage() {}, refreshAdvAnalytics() {},
    saveTradesToStorage() {}, saveAccounts() {}, setPbList() {},
  });
  vm.runInContext(source, context);
  await vm.runInContext('reloadAppDataFromSupabase()', context);
  assert.deepEqual(Array.from(context.window.TRADES, trade => trade.id), ['remote', 'local-only']);
  assert.equal(context.window.TRADES.find(trade => trade.id === 'local-only')._syncStatus, 'unsynced');
});

test('failed sign-out reports the error and clears in-memory user state', async () => {
  const start = journalSource.indexOf('async function authDoSignOut() {');
  const nextFunction = journalSource.indexOf('function clearUserDataInMemory()', start);
  const end = journalSource.lastIndexOf('}', nextFunction);
  assert.ok(start >= 0 && end > start);
  const source = journalSource.slice(start, end + 1);
  let cleared = false;
  let errorShown = '';
  const toastMessages = [];
  const context = vm.createContext({
    window: { SB: { signOut: async () => { throw new Error('offline'); } } },
    document: { getElementById: () => ({ style: {} }) },
    setAuthOverlayVisible() {},
    authShowError(message) { errorShown = message; },
    clearUserDataInMemory() { cleared = true; },
    showToast(message) { toastMessages.push(message); },
  });
  vm.runInContext(source, context);
  await vm.runInContext('authDoSignOut()', context);
  assert.equal(errorShown, 'offline');
  assert.equal(cleared, true);
  assert.match(toastMessages[0], /Sign out failed: offline/);
});

test('migration keeps colliding trades distinct and preserves image linkage across reruns', () => {
  const legacy = { id: 7, symbol: 'ES', pnl: 100 };
  const cache = { id: 7, symbol: 'NQ', pnl: -50 };
  const { window, localStorage } = makeStorageContext([
    ['tradingJournalTrades', JSON.stringify([legacy])],
  ]);
  window.ETUserStorage.activate('user-a');
  localStorage.setItem('tradingJournalTrades', JSON.stringify([cache]));
  localStorage.setItem('et-trade-images', JSON.stringify({ '7': [{ id: 'cache-image', data: 'cache' }] }));

  const first = JSON.parse(window.ETUserStorage.getMigrationData('user-a').tradingJournalTrades);
  const second = JSON.parse(window.ETUserStorage.getMigrationData('user-a').tradingJournalTrades);
  assert.equal(first.length, 2);
  assert.equal(new Set(first.map(trade => trade.id)).size, 2);
  assert.equal(second.length, 2);
  assert.deepEqual(second.map(trade => trade.id).sort((a, b) => a - b), first.map(trade => trade.id).sort((a, b) => a - b));

  const images = JSON.parse(localStorage.getItem('et-trade-images'));
  const cacheRecord = first.find(trade => trade.symbol === 'NQ');
  assert.ok(cacheRecord.id !== 7);
  assert.deepEqual(images[String(cacheRecord.id)].map(image => image.id), ['cache-image']);
});

test('migration merges only stable UUID or identical content', () => {
  const { window, localStorage } = makeStorageContext([
    ['tradingJournalTrades', JSON.stringify([{ id: 4, _uuid: 'uuid-a', symbol: 'ES', pnl: 10 }])],
  ]);
  window.ETUserStorage.activate('user-a');
  localStorage.setItem('tradingJournalTrades', JSON.stringify([
    { id: 4, _uuid: 'uuid-a', symbol: 'ES', pnl: 10 },
    { id: 4, symbol: 'NQ', pnl: -20 },
  ]));

  const merged = JSON.parse(window.ETUserStorage.getMigrationData('user-a').tradingJournalTrades);
  assert.equal(merged.filter(trade => trade._uuid === 'uuid-a').length, 1);
  assert.equal(merged.filter(trade => trade.symbol === 'NQ').length, 1);
  assert.equal(new Set(merged.map(trade => trade.id)).size, merged.length);
});

test('cloud reload keeps colliding local trade distinct and stable across reruns', async () => {
  const start = journalSource.indexOf('async function reloadAppDataFromSupabase() {');
  const end = journalSource.indexOf('/*', start);
  const source = journalSource.slice(start, end);
  const localTrade = { id: 7, symbol: 'NQ', pnl: -25 };
  const cloudTrade = { id: 7, _uuid: 'uuid-cloud', symbol: 'ES', pnl: 40 };
  const context = vm.createContext({
    window: {
      SB: {
        getUser: async () => ({ id: 'user-a' }),
        loadTrades: async () => [cloudTrade],
        loadAccounts: async () => [],
        loadPlaybooks: async () => [],
      },
      ETUserStorage: {
        getScope: () => 'user-a',
        preserveCurrentCache() {},
      },
      TRADES: [localTrade],
      filteredTrades: [localTrade],
      ACCOUNTS: [],
    },
    localStorage: new MockStorage([
      ['et-trade-images', JSON.stringify({ '7': [{ id: 'local-image', data: 'local' }] })],
    ]),
    Promise,
    console,
    renderTrades() {}, populateDashboard() {}, renderAccountsPage() {}, refreshAdvAnalytics() {},
    saveTradesToStorage() {}, saveAccounts() {}, setPbList() {},
  });
  vm.runInContext(source, context);
  await vm.runInContext('reloadAppDataFromSupabase()', context);
  const firstIds = context.window.TRADES.map(trade => trade.id);
  assert.equal(context.window.TRADES.length, 2);
  assert.equal(new Set(firstIds).size, 2);

  await vm.runInContext('reloadAppDataFromSupabase()', context);
  assert.equal(context.window.TRADES.length, 2);
  assert.deepEqual(context.window.TRADES.map(trade => trade.id).sort((a, b) => a - b), firstIds.sort((a, b) => a - b));

  const localResult = context.window.TRADES.find(trade => trade._syncStatus === 'unsynced');
  assert.ok(localResult);
  const images = JSON.parse(context.localStorage.getItem('et-trade-images'));
  assert.deepEqual(images[String(localResult.id)].map(image => image.id), ['local-image']);
});

test('real reload: local trade with UUID missing from cloud is deleted and not uploaded', async () => {
  const localTrade = { id: 12, _uuid: 'deleted-uuid', symbol: 'ES', pnl: 25, neverSynced: false };
  const saveCalls = [];
  const result = await reloadModule.reloadAppDataFromSupabase({
    getUser: async () => ({ id: 'user-a' }),
    loadTrades: async () => [],
    loadAccounts: async () => [],
    loadPlaybooks: async () => [],
    saveAllTrades: async trades => saveCalls.push(trades),
  }, {
    getScope: () => 'user-a',
    preserveCurrentCache() { return true; },
  }, [localTrade], [], [], { warn() {}, log() {}, error() {} });
  assert.deepEqual(result.visibleTrades, []);
  assert.equal(saveCalls.length, 0);
});

test('real reload: no-UUID local trade matching cloud id and content shows once', async () => {
  const localTrade = { id: 12, symbol: 'ES', pnl: 25, date: '2026-12-23', neverSynced: false };
  const cloudTrade = { id: 12, _uuid: 'cloud-uuid', symbol: 'ES', pnl: 25, date: '2026-12-23' };
  const saveCalls = [];
  const result = await reloadModule.reloadAppDataFromSupabase({
    getUser: async () => ({ id: 'user-a' }),
    loadTrades: async () => [cloudTrade],
    loadAccounts: async () => [],
    loadPlaybooks: async () => [],
    saveAllTrades: async trades => saveCalls.push(trades),
  }, {
    getScope: () => 'user-a',
    preserveCurrentCache() { return true; },
  }, [localTrade], [], [], { warn() {}, log() {}, error() {} });
  assert.equal(result.visibleTrades.length, 1);
  assert.equal(result.visibleTrades[0]._uuid, 'cloud-uuid');
  assert.equal(saveCalls.length, 0);
  assert.deepEqual(normalizedTradeForTest(result.visibleTrades[0]), normalizedTradeForTest(cloudTrade));
});

test('real reload twice is deterministic for colliding unsynced trade', async () => {
  const sb = {
    getUser: async () => ({ id: 'user-a' }),
    loadTrades: async () => [{ id: 7, _uuid: 'cloud-7', symbol: 'ES', pnl: 40 }],
    loadAccounts: async () => [],
    loadPlaybooks: async () => [],
  };
  const storage = {
    getScope: () => 'user-a',
    preserveCurrentCache() { return true; },
    remapTradeImages() {},
  };
  const localTrade = { id: 7, symbol: 'NQ', pnl: -25, neverSynced: true };
  const first = await reloadModule.reloadAppDataFromSupabase(sb, storage, [localTrade], [], [], { warn() {}, log() {}, error() {} });
  const second = await reloadModule.reloadAppDataFromSupabase(sb, storage, first.visibleTrades, [], [], { warn() {}, log() {}, error() {} });
  assert.equal(first.visibleTrades.length, 2);
  assert.equal(second.visibleTrades.length, 2);
  assert.deepEqual(second.visibleTrades.map(trade => trade.id).sort((a, b) => a - b), first.visibleTrades.map(trade => trade.id).sort((a, b) => a - b));
});

