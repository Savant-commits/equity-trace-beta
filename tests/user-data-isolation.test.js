import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const helperSource = await readFile(new URL('public/user-storage.js', root), 'utf8');
const journalSource = await readFile(new URL('journal.html', root), 'utf8');

class MockStorage {
  constructor(entries = []) { this.data = new Map(entries); }
  getItem(key) { return this.data.has(String(key)) ? this.data.get(String(key)) : null; }
  setItem(key, value) { this.data.set(String(key), String(value)); }
  removeItem(key) { this.data.delete(String(key)); }
  key(index) { return [...this.data.keys()][index] ?? null; }
  get length() { return this.data.size; }
}

function makeStorageContext(entries = []) {
  const localStorage = new MockStorage(entries);
  const window = { localStorage };
  const context = vm.createContext({
    Storage: MockStorage,
    window,
    encodeURIComponent,
    Date,
    console,
  });
  vm.runInContext(helperSource, context);
  return { context, window, localStorage };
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
      TRADES: [{ id: 'cached' }],
      filteredTrades: [{ id: 'cached' }],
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

