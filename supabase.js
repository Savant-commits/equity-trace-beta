// ═══════════════════════════════════════════════════════════════
//  supabase.js  —  Drop this file next to your index.html
//  Then add:  <script src="supabase.js"></script>
//  BEFORE all other <script> tags in index.html
// ═══════════════════════════════════════════════════════════════

// ── Supabase credentials are loaded from Vite environment variables ──
// Create a .env file with VITE_SUPABASE_URL and VITE_SUPABASE_ANON.
let _env = {};
try {
  if (typeof import.meta !== 'undefined' && import.meta.env) _env = import.meta.env || {};
} catch (e) {
  _env = {};
}
if ((!_env || Object.keys(_env).length === 0) && typeof window !== 'undefined') {
  _env = window.__APP_ENV__ || window.APP_ENV || {};
}
const SUPABASE_URL = (_env?.VITE_SUPABASE_URL || _env?.SUPABASE_URL || window?.VITE_SUPABASE_URL || window?.SUPABASE_URL || '');
const SUPABASE_ANON = (_env?.VITE_SUPABASE_ANON || _env?.SUPABASE_ANON || window?.VITE_SUPABASE_ANON || window?.SUPABASE_ANON || '');

// ── Load Supabase JS SDK from CDN ──
// (already injected via index.html <script> tag — see setup guide)

let _supabase = null;

function getSupabase() {
  if (!_supabase) {
    if (!SUPABASE_URL || !SUPABASE_ANON) {
      console.error('Supabase not configured; SUPABASE_URL or SUPABASE_ANON missing.');
      return null;
    }
    if (typeof supabase === 'undefined' || !supabase.createClient) {
      console.error('Supabase SDK not loaded. Check your index.html script tag.');
      return null;
    }
    _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON);
  }
  return _supabase;
}

function requireClient() {
  const client = getSupabase();
  if (!client) throw new Error('Supabase not configured');
  return client;
}

function normalizePublicUsername(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 24);
}

const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON);
if (!isSupabaseConfigured) {
  console.info('Supabase backend not configured; running in local-only mode. Add local-env.js with SUPABASE_URL and SUPABASE_ANON or use a Vite env file.');
}

function createSupabaseStub() {
  const noop = async () => null;
  return {
    signUp: async () => { throw new Error('Supabase not configured'); },
    signIn: async () => { throw new Error('Supabase not configured'); },
    resetPassword: async () => { throw new Error('Supabase not configured'); },
    updatePassword: async () => { throw new Error('Supabase not configured'); },
    signOut: async () => null,
    getUser: async () => null,
    onAuthChange: () => () => {},
    loadTrades: async () => [],
    saveTrade: noop,
    deleteTrade: noop,
    saveAllTrades: noop,
    loadAccounts: async () => [],
    saveAccount: noop,
    deleteAccount: noop,
    saveAllAccounts: noop,
    loadPlaybooks: async () => [],
    savePlaybooks: noop,
    loadTradeImages: async () => [],
    saveTradeImages: noop,
    loadOwnPublicProfile: async () => null,
    savePublicProfile: noop,
    getPublicTraderStats: async () => null,
    getSetting: async () => null,
    setSetting: noop,
    migrateFromLocalStorage: noop,
  };
}


// ═══════════════════════════════════════════════════════════════
//  AUTH
// ═══════════════════════════════════════════════════════════════

async function sbSignUp(email, password) {
  const { data, error } = await requireClient().auth.signUp({ email, password });
  if (error) throw error;
  return data;
}

async function sbSignIn(email, password) {
  const { data, error } = await requireClient().auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

async function sbResetPassword(email) {
  const redirectTo = window.location.origin + window.location.pathname;
  const { data, error } = await requireClient().auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw error;
  return data;
}

async function sbSignOut() {
  const { error } = await requireClient().auth.signOut();
  if (error) throw error;
}

async function sbGetUser() {
  const { data: { user } } = await requireClient().auth.getUser();
  return user;
}

async function sbGetWriteUser() {
  const storageOwner = window.ETUserStorage?.getScope();
  const user = await sbGetUser();
  if (!user || !storageOwner || storageOwner !== user.id || window.ETUserStorage?.getScope() !== storageOwner) {
    throw new Error('The active local-data owner does not match the signed-in user.');
  }
  return user;
}

// Listen for auth state changes (login / logout / token refresh)
function sbOnAuthChange(callback) {
  return requireClient().auth.onAuthStateChange((event, session) => {
    callback(session?.user ?? null, event);
  });
}

async function sbUpdatePassword(newPassword) {
  const client = requireClient();

  const { data: userData } = await client.auth.getUser();
  let user = userData?.user;

  if (!user && window.location.hash.includes('type=recovery')) {
    const { data: sessionData, error: sessionError } = await client.auth.getSessionFromUrl({ storeSession: true });
    if (sessionError) throw sessionError;
    const refreshed = await client.auth.getUser();
    user = refreshed.data?.user;
  }

  if (!user) {
    throw new Error('No auth session available. Re-open the password reset link and try again.');
  }

  const { data, error } = await client.auth.updateUser({ password: newPassword });
  if (error) throw error;
  return data;
}


// ═══════════════════════════════════════════════════════════════
//  PUBLIC PROFILES
// ═══════════════════════════════════════════════════════════════

function dbToPublicProfile(row) {
  return {
    publicUsername: row?.username ?? '',
    bio: row?.bio ?? '',
    isPublic: !!row?.is_public,
  };
}

async function sbLoadOwnPublicProfile() {
  return null;
}

async function sbSavePublicProfile(profile) {
  return true;
}

async function sbGetPublicTraderStats(username) {
  return null;
}


// ═══════════════════════════════════════════════════════════════
//  TRADES
// ═══════════════════════════════════════════════════════════════

// Convert DB row → app trade object
function dbToTrade(row) {
  return {
    id:       row.legacy_id ?? row.id,  // keep numeric id for app compat
    _uuid:    row.id,                   // store real UUID for DB ops
    date:     row.date,
    time:     row.time,
    symbol:   row.symbol,
    type:     row.type,
    dir:      row.dir,
    entry:    row.entry,
    exit:     row.exit,
    size:     row.size,
    sl:       row.sl,
    tp:       row.tp,
    comm:     row.comm,
    setup:    row.setup,
    model:    row.model,
    session:  row.session,
    account:  row.account,
    rating:   row.rating,
    notes:    row.notes,
    emotions: row.emotions ?? [],
    pnl:      row.pnl,
  };
}

// Convert app trade object → DB insert/update payload
function tradeToDb(trade, userId) {
  const payload = {
    user_id:   userId,
    legacy_id: typeof trade.id === 'number' ? trade.id : null,
    date:      trade.date,
    time:      trade.time,
    symbol:    trade.symbol,
    type:      trade.type,
    dir:       trade.dir,
    entry:     trade.entry,
    exit:      trade.exit,
    size:      trade.size,
    sl:        trade.sl    ?? null,
    tp:        trade.tp    ?? null,
    comm:      trade.comm  ?? 0,
    setup:     trade.setup ?? null,
    model:     trade.model ?? null,
    session:   trade.session ?? null,
    account:   trade.account ?? null,
    rating:    trade.rating ?? null,
    notes:     trade.notes ?? null,
    emotions:  trade.emotions ?? [],
    pnl:       trade.pnl,
  };
  return payload;
}

async function sbLoadTrades() {
  const user = await sbGetUser();
  if (!user) throw new Error('Not authenticated while loading trades.');

  const { data, error } = await requireClient()
    .from('trades')
    .select('*')
    .eq('user_id', user.id)
    .order('date', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map(dbToTrade);
}

async function sbSaveTrade(trade) {
  const user = await sbGetWriteUser();

  const payload = tradeToDb(trade, user.id);

  // If trade has a UUID already, update; otherwise insert
  if (trade._uuid) {
    const { data, error } = await requireClient()
      .from('trades')
      .update(payload)
      .eq('id', trade._uuid)
      .eq('user_id', user.id)
      .select()
      .single();
    if (error) throw error;
    return dbToTrade(data);
  } else {
    const { data, error } = await requireClient()
      .from('trades')
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    return dbToTrade(data);
  }
}

async function sbDeleteTrade(trade) {
  const user = await sbGetWriteUser();

  const uuid = trade._uuid || trade.id;
  const { error } = await requireClient()
    .from('trades')
    .delete()
    .eq('id', uuid)
    .eq('user_id', user.id);
  if (error) throw error;
}

// Saves run one at a time so overlapping calls cannot overwrite each other.
let writeQueue = Promise.resolve();
function queued(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => {});
  return run;
}

// Writes new and edited trades and applies pending deletes.
// Returns what succeeded so the caller can clear its flags.
function sbSaveAllTrades(trades, deletes = []) {
  return queued(async () => {
    const user = await sbGetWriteUser();
    const table = () => requireClient().from('trades');

    if (deletes.length) {
      const { error } = await table().delete().eq('user_id', user.id).in('id', deletes);
      if (error) throw error;
    }

    const cloud = await sbLoadTrades();
    const { inserts, updates, done } = window.ETTradeSync.planPush(trades, cloud);

    for (let i = 0; i < inserts.length; i += 200) {
      const chunk = inserts.slice(i, i + 200);
      const { error } = await table().upsert(
        chunk.map(t => ({ ...tradeToDb(t, user.id), id: t._uuid })), { onConflict: 'id' });
      if (error) throw error;
      chunk.forEach(t => done.push({ uid: t._uuid, oldId: t._oldId, id: t.id }));
    }
    for (const t of updates) {
      const { error } = await table().update(tradeToDb(t, user.id)).eq('id', t._uuid).eq('user_id', user.id);
      if (error) throw error;
      done.push({ uid: t._uuid });
    }
    return { done, deleted: deletes };
  });
}


// ═══════════════════════════════════════════════════════════════
//  ACCOUNTS
// ═══════════════════════════════════════════════════════════════

function dbToAccount(row) {
  return {
    id:            row.legacy_id ?? 1,
    _uuid:         row.id,
    firm:          row.firm,
    phase:         row.phase,
    key:           row.key,
    balance:       row.balance,
    type:          row.type,
    active:        row.active,
    startBal:      row.start_bal,
    maxDrawdown:   row.max_drawdown,
    dailyLoss:     row.daily_loss,
    profitTarget:  row.profit_target,
    ddType:        row.dd_type,
    challengeType: row.challenge_type,
    currentPhase:  row.current_phase,
  };
}

function accountToDb(acct, userId) {
  return {
    user_id:       userId,
    legacy_id:     typeof acct.id === 'number' ? acct.id : null,
    firm:          acct.firm,
    phase:         acct.phase,
    key:           acct.key ?? acct.phase,
    balance:       acct.balance ?? null,
    type:          acct.type ?? 'DEMO',
    active:        acct.active ?? true,
    start_bal:     acct.startBal ?? 0,
    max_drawdown:  acct.maxDrawdown ?? 8,
    daily_loss:    acct.dailyLoss ?? 4,
    profit_target: acct.profitTarget ?? null,
    dd_type:       acct.ddType ?? 'trailing',
    challenge_type: acct.challengeType ?? null,
    current_phase: acct.currentPhase ?? null,
  };
}

async function sbLoadAccounts() {
  const user = await sbGetUser();
  if (!user) throw new Error('Not authenticated while loading accounts.');

  const { data, error } = await requireClient()
    .from('accounts')
    .select('*')
    .eq('user_id', user.id)
    .order('legacy_id', { ascending: true });

  if (error) throw error;
  return (data || []).map(dbToAccount);
}

async function sbSaveAccount(acct) {
  const user = await sbGetWriteUser();

  const payload = accountToDb(acct, user.id);

  if (acct._uuid) {
    const { data, error } = await requireClient()
      .from('accounts')
      .update(payload)
      .eq('id', acct._uuid)
      .eq('user_id', user.id)
      .select()
      .single();
    if (error) throw error;
    return dbToAccount(data);
  } else {
    const { data, error } = await requireClient()
      .from('accounts')
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    return dbToAccount(data);
  }
}

async function sbDeleteAccount(acct) {
  const user = await sbGetWriteUser();

  const uuid = acct._uuid;
  if (!uuid) return;
  const { error } = await requireClient()
    .from('accounts')
    .delete()
    .eq('id', uuid)
    .eq('user_id', user.id);
  if (error) throw error;
}

async function sbSaveAllAccounts(accounts) {
  const user = await sbGetWriteUser();

  const payloads = accounts.map(a => accountToDb(a, user.id));
  const { error } = await requireClient()
    .from('accounts')
    .upsert(payloads, { onConflict: 'user_id,legacy_id', ignoreDuplicates: false });
  if (error) throw error;
}


// ═══════════════════════════════════════════════════════════════
//  PLAYBOOKS
// ═══════════════════════════════════════════════════════════════

function dbToPlaybook(row) {
  return {
    _uuid:   row.id,
    name:    row.name,
    emoji:   row.emoji,
    avgR:    row.avg_r,
    desc:    row.description,
    images:  [],  // playbook images not stored in DB — kept in trade_images
  };
}

async function sbLoadPlaybooks() {
  const user = await sbGetUser();
  if (!user) throw new Error('Not authenticated while loading playbooks.');

  const { data, error } = await requireClient()
    .from('playbooks')
    .select('*')
    .eq('user_id', user.id)
    .order('sort_order', { ascending: true });

  if (error) throw error;
  if (!data || data.length === 0) return [];
  return data.map(dbToPlaybook);
}

// New rows are written before old ones are removed, so a failure cannot lose data.
function replaceRows(table, filters, payloads) {
  return queued(async () => {
    const scope = q => Object.entries(filters).reduce((acc, [k, v]) => acc.eq(k, v), q);
    const { data: old, error: readError } = await scope(requireClient().from(table).select('id'));
    if (readError) throw readError;
    if (payloads.length) {
      const { error } = await requireClient().from(table).insert(payloads);
      if (error) throw error;
    }
    const ids = (old || []).map(row => row.id);
    if (ids.length) {
      const { error } = await scope(requireClient().from(table).delete()).in('id', ids);
      if (error) throw error;
    }
  });
}

async function sbSavePlaybooks(playbooks) {
  const user = await sbGetWriteUser();
  return replaceRows('playbooks', { user_id: user.id }, playbooks.map((p, i) => ({
    user_id:     user.id,
    name:        p.name,
    emoji:       p.emoji ?? '📈',
    avg_r:       p.avgR ?? '',
    description: p.desc ?? '',
    sort_order:  i,
  })));
}


// ═══════════════════════════════════════════════════════════════
//  TRADE IMAGES
// ═══════════════════════════════════════════════════════════════

async function sbLoadTradeImages(tradeUuid) {
  const user = await sbGetUser();
  if (!user) return [];

  const { data, error } = await requireClient()
    .from('trade_images')
    .select('*')
    .eq('trade_id', tradeUuid)
    .eq('user_id', user.id)
    .order('sort_order', { ascending: true });

  if (error) { console.error('sbLoadTradeImages:', error); return []; }
  return (data || []).map(row => ({
    id:    row.id,
    label: row.label ?? '',
    data:  row.data,
  }));
}

async function sbSaveTradeImages(tradeUuid, images) {
  const user = await sbGetWriteUser();
  return replaceRows('trade_images', { user_id: user.id, trade_id: tradeUuid }, (images || []).map((img, i) => ({
    user_id:    user.id,
    trade_id:   tradeUuid,
    label:      img.label ?? '',
    data:       img.data,
    sort_order: i,
  })));
}


// ═══════════════════════════════════════════════════════════════
//  USER SETTINGS  (theme, filter state, hidden accounts, etc.)
// ═══════════════════════════════════════════════════════════════

async function sbGetSetting(key) {
  const user = await sbGetUser();
  if (!user) return null;

  const { data, error } = await requireClient()
    .from('user_settings')
    .select('value')
    .eq('user_id', user.id)
    .eq('key', key)
    .maybeSingle();

  if (error) { console.error('sbGetSetting:', error); return null; }
  return data?.value ?? null;
}

async function sbSetSetting(key, value) {
  const user = await sbGetWriteUser();

  const { error } = await requireClient()
    .from('user_settings')
    .upsert({ user_id: user.id, key, value }, { onConflict: 'user_id,key' });

  if (error) throw error;
}


// ═══════════════════════════════════════════════════════════════
//  ONE-TIME MIGRATION  —  localStorage → Supabase
//  Called once when user first signs in
// ═══════════════════════════════════════════════════════════════

async function migrateLocalStorageToSupabase() {
  const user = await sbGetUser();
  if (!user) throw new Error('Not authenticated');
  if (window.ETUserStorage?.getScope() !== user.id) {
    throw new Error('Local data is not activated for the signed-in user.');
  }

  const unowned = window.ETUserStorage?.getUnownedData(user.id);
  if (unowned) {
    const legacy = window.ETUserStorage.getMigrationData(user.id);
    const recordCount = ['tradingJournalTrades', 'equityTraceAccounts', 'eq_playbooks']
      .reduce((count, key) => {
        try { return count + (JSON.parse(legacy[key] || '[]').length || 0); }
        catch { return count; }
      }, 0);
    const accepted = window.confirm(
      `Existing browser data has no confirmed owner. A backup will be kept. Upload ${recordCount} local trade/account/playbook records to this account?`
    );
    if (!accepted) return;
    if (!window.ETUserStorage.claimUnownedData(user.id)) {
      throw new Error('These local records are already associated with another account.');
    }
  }

  const migrationKey = 'et_sb_migrated';
  if (localStorage.getItem(migrationKey)) return;  // already done
  const migrationData = window.ETUserStorage?.getMigrationData(user.id) || {};

  console.log('🔄 Migrating localStorage data to Supabase...');
  const errors = [];

  try {
    // 1. Accounts
    const rawAccounts = migrationData.equityTraceAccounts ?? localStorage.getItem('equityTraceAccounts');
    if (rawAccounts) {
      const accounts = JSON.parse(rawAccounts);
      if (accounts.length > 0) {
        await sbSaveAllAccounts(accounts);
        console.log(`  ✓ Migrated ${accounts.length} accounts`);
      }
    }
  } catch(e) { errors.push('accounts: ' + e.message); }

  try {
    // 2. Trades
    const rawTrades = migrationData.tradingJournalTrades ?? localStorage.getItem('tradingJournalTrades');
    if (rawTrades) {
      const trades = JSON.parse(rawTrades);
      if (trades.length > 0) {
        // The user agreed to upload these, so flag them. planPush skips identical cloud rows.
        await sbSaveAllTrades(trades.map(t => ({ ...t, _uuid: t._uuid || crypto.randomUUID(), _neverSynced: true })));
        console.log(`  ✓ Migrated ${trades.length} trades`);
      }
    }
  } catch(e) { errors.push('trades: ' + e.message); }

  try {
    // 3. Playbooks
    const rawPb = migrationData.eq_playbooks ?? localStorage.getItem('eq_playbooks');
    if (rawPb) {
      const pb = JSON.parse(rawPb);
      await sbSavePlaybooks(pb);
      console.log(`  ✓ Migrated ${pb.length} playbooks`);
    }
  } catch(e) { errors.push('playbooks: ' + e.message); }

  try {
    // 4. Settings
    const settingsKeys = ['et-filter-state', 'hiddenAccountIds', 'et-acct-labels'];
    for (const key of settingsKeys) {
      const val = migrationData[key] ?? localStorage.getItem(key);
      if (val !== null) {
        try {
          await sbSetSetting(key, JSON.parse(val));
        } catch {
          await sbSetSetting(key, val);
        }
      }
    }
    console.log('  ✓ Migrated settings');
  } catch(e) { errors.push('settings: ' + e.message); }

  try {
    const rawProfile = migrationData['et-user-profile'] ?? localStorage.getItem('et-user-profile');
    if (rawProfile) {
      const profile = JSON.parse(rawProfile);
      // Public profile migration to Supabase is disabled to avoid public_profiles table errors.
      // await sbSavePublicProfile({
      //   name: profile.name || '',
      //   handle: profile.handle || '',
      //   publicUsername: profile.publicUsername || profile.handle || '',
      //   bio: profile.bio || '',
      //   isPublic: !!profile.isPublic,
      // });
      // console.log('  ✓ Migrated public profile');
    }
  } catch(e) { errors.push('public profile: ' + e.message); }
  if (errors.length > 0) {
    console.warn('Migration completed with errors:', errors);
  } else {
    localStorage.setItem(migrationKey, '1');
    console.log('✅ Migration complete — all data synced to Supabase');
  }
}


// ═══════════════════════════════════════════════════════════════
//  CONVENIENCE: expose on window so app.js can call directly
// ═══════════════════════════════════════════════════════════════
window.SB = isSupabaseConfigured ? {
  // auth
  signUp:    sbSignUp,
  signIn:    sbSignIn,
  resetPassword: sbResetPassword,
  updatePassword: sbUpdatePassword,
  signOut:   sbSignOut,
  getUser:   sbGetUser,
  onAuthChange: sbOnAuthChange,
  // trades
  loadTrades:    sbLoadTrades,
  saveTrade:     sbSaveTrade,
  deleteTrade:   sbDeleteTrade,
  saveAllTrades: sbSaveAllTrades,
  // accounts
  loadAccounts:    sbLoadAccounts,
  saveAccount:     sbSaveAccount,
  deleteAccount:   sbDeleteAccount,
  saveAllAccounts: sbSaveAllAccounts,
  // playbooks
  loadPlaybooks: sbLoadPlaybooks,
  savePlaybooks: sbSavePlaybooks,
  // images
  loadTradeImages: sbLoadTradeImages,
  saveTradeImages: sbSaveTradeImages,
  // public profiles (disabled)
  loadOwnPublicProfile: sbLoadOwnPublicProfile,
  savePublicProfile: sbSavePublicProfile,
  getPublicTraderStats: sbGetPublicTraderStats,
  // settings
  getSetting: sbGetSetting,
  setSetting: sbSetSetting,
  // migration
  migrateFromLocalStorage: migrateLocalStorageToSupabase,
} : createSupabaseStub();

console.log('✓ supabase.js loaded');
