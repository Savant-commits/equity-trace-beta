// Namespace first-party user data in localStorage by authenticated user ID.
(function installEquityTraceUserStorage() {
  if (window.ETUserStorage) return;

  const USER_KEYS = new Set([
    'tradingJournalTrades', 'tradeDataVersion', 'tradingJournal_v3_cleaned', 'etVersion_4a',
    'equityTraceAccounts', 'accounts_v3_cleaned', 'eq_playbooks', 'playbooks_v4_full_clean',
    'eq_sample_pb_dismissed', 'et_sb_migrated', 'et-filter-state', 'et-pending-deletes',
    'et-settings', 'hiddenAccountIds', 'et-acct-labels', 'et-trade-images', 'et_trade_images',
    'et-user-profile', 'profile_v3_cleaned', 'et-profile-photo', 'etImportSourceTimezone',
    'etBrokerAutoImportConnections', 'et_hidden_cols_v1', 'etThemeHintSeen'
  ]);
  const OWNER_KEY = 'et:user-data-owner';
  const UNOWNED_BACKUP_KEY = 'et:unowned-user-data-backup:v1';
  const original = {
    getItem: Storage.prototype.getItem,
    setItem: Storage.prototype.setItem,
    removeItem: Storage.prototype.removeItem,
    key: Storage.prototype.key,
  };
  let storageLengthDescriptor;
  for (let proto = Storage.prototype; proto && !storageLengthDescriptor; proto = Object.getPrototypeOf(proto)) {
    storageLengthDescriptor = Object.getOwnPropertyDescriptor(proto, 'length');
  }
  const storageLength = storageLengthDescriptor?.get;
  let scope = null;
  let cacheBackupSequence = 0;

  function namespacedKey(key, forScope = scope) {
    if (!USER_KEYS.has(String(key))) return String(key);
    if (!forScope) return null;
    return `et:user:${encodeURIComponent(forScope)}:${String(key)}`;
  }

  function rawGet(key) { return original.getItem.call(window.localStorage, key); }
  function rawSet(key, value) { original.setItem.call(window.localStorage, key, value); }

  Storage.prototype.getItem = function(key) {
    if (this !== window.localStorage) return original.getItem.call(this, key);
    const physical = namespacedKey(key);
    return physical ? original.getItem.call(this, physical) : null;
  };
  Storage.prototype.setItem = function(key, value) {
    if (this !== window.localStorage) return original.setItem.call(this, key, value);
    const physical = namespacedKey(key);
    if (physical) original.setItem.call(this, physical, value);
  };
  Storage.prototype.removeItem = function(key) {
    if (this !== window.localStorage) return original.removeItem.call(this, key);
    const physical = namespacedKey(key);
    if (physical) original.removeItem.call(this, physical);
  };
  Storage.prototype.key = function(index) {
    if (this !== window.localStorage) return original.key.call(this, index);
    const ownPrefix = scope ? `et:user:${encodeURIComponent(scope)}:` : null;
    const visibleKeys = [];
    for (let i = 0; i < storageLength.call(this); i++) {
      const key = original.key.call(this, i);
      if (key && key.startsWith('et:user:') && (!ownPrefix || !key.startsWith(ownPrefix))) continue;
      if (key === UNOWNED_BACKUP_KEY) continue;
      visibleKeys.push(key);
    }
    return visibleKeys[index] ?? null;
  };

  function readScopeData(forScope) {
    const data = {};
    USER_KEYS.forEach(key => {
      const value = rawGet(namespacedKey(key, forScope));
      if (value !== null) data[key] = value;
    });
    return data;
  }

  function hasValues(data) { return data && Object.keys(data).length > 0; }

  function rawKeys() {
    const keys = [];
    for (let i = 0; i < storageLength.call(window.localStorage); i++) {
      const key = original.key.call(window.localStorage, i);
      if (key !== null) keys.push(key);
    }
    return keys;
  }

  function pruneCacheBackups(prefix, keep = 3) {
    const keys = rawKeys()
      .filter(key => key.startsWith(prefix))
      .sort((a, b) => b.localeCompare(a));
    keys.slice(keep).forEach(key => original.removeItem.call(window.localStorage, key));
  }

  function preserveCurrentCache() {
    if (!scope || scope === 'local') return true;
    const snapshot = readScopeData(scope);
    if (!hasValues(snapshot)) return true;
    const serialized = JSON.stringify(snapshot);
    const prefix = `et:user:${encodeURIComponent(scope)}:cache-backup:`;
    try {
      if (rawKeys().some(key => key.startsWith(prefix) && rawGet(key) === serialized)) return true;
      const stamp = String(Date.now()).padStart(13, '0');
      rawSet(`${prefix}${stamp}-${String(++cacheBackupSequence).padStart(6, '0')}`, serialized);
      pruneCacheBackups(prefix, 3);
      return true;
    } catch (error) {
      console.warn('Could not back up user cache before cloud refresh:', error);
      return false;
    }
  }

  function stableTradeUuid(trade) {
    return trade?._uuid || trade?.stable_uuid || trade?.trade_uuid || trade?.uuid || null;
  }

  function tradeContentKey(trade) {
    if (!trade || typeof trade !== 'object') return JSON.stringify(trade);
    const normalized = {};
    Object.keys(trade).sort().forEach(key => {
      if (['id', '_uuid', 'stable_uuid', 'trade_uuid', 'uuid', '_syncStatus', '_client_uuid', '_collision_resolved', '_original_id'].includes(key)) return;
      normalized[key] = trade[key];
    });
    return JSON.stringify(normalized);
  }

  function tradeIdentity(trade) {
    const uuid = stableTradeUuid(trade);
    if (uuid) return `uuid:${String(uuid)}`;
    return `content:${tradeContentKey(trade)}`;
  }

  let collisionSequence = 0;
  function getUnusedNumericId(usedIds) {
    let max = 0;
    usedIds.forEach(value => {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > max) max = numeric;
    });
    let candidate = max + 1;
    while (usedIds.has(candidate) || usedIds.has(String(candidate))) candidate++;
    return candidate;
  }

  function remapTradeImages(oldId, newId, move = false) {
    if (oldId == null || newId == null || String(oldId) === String(newId)) return;
    const key = 'et-trade-images';
    let all = {};
    try { all = JSON.parse(rawGet(namespacedKey(key)) || '{}'); } catch (_) { all = {}; }
    const source = all[String(oldId)];
    if (!source) return;
    if (!all[String(newId)]) all[String(newId)] = source;
    if (move) delete all[String(oldId)];
    rawSet(namespacedKey(key), JSON.stringify(all));
  }

  function reconcileTradeRecords(unownedRecords, currentRecords) {
    const merged = [];
    const identities = new Map();

    function addRecord(record, sourceIsCurrent) {
      if (!record || typeof record !== 'object') return;
      const identity = tradeIdentity(record);
      const existingIndex = identities.get(identity);
      if (existingIndex !== undefined) {
        const existing = merged[existingIndex];
        merged[existingIndex] = { ...existing, ...record, id: existing.id ?? record.id };
        return;
      }
      merged.push({ ...record });
      identities.set(identity, merged.length - 1);
    }

    unownedRecords.forEach(record => addRecord(record, false));

    const usedIds = new Set();
    merged.forEach(record => { if (record?.id != null) usedIds.add(String(record.id)); });

    currentRecords.forEach(record => {
      const identity = tradeIdentity(record);
      const existingIndex = identities.get(identity);
      if (existingIndex !== undefined) {
        const existing = merged[existingIndex];
        merged[existingIndex] = { ...existing, ...record };
        return;
      }

      const copied = { ...record };
      if (copied.id != null) {
        const numericId = String(copied.id);
        const collides = usedIds.has(numericId);
        if (collides) {
          const oldId = copied.id;
          let newId;
          if (copied._collision_resolved && copied._local_uuid) {
            newId = copied.id;
            if (!usedIds.has(String(newId))) {
              usedIds.add(String(newId));
            } else if (String(newId) !== numericId) {
              newId = getUnusedNumericId(usedIds);
              usedIds.add(String(newId));
              copied.id = newId;
            }
          } else {
            newId = getUnusedNumericId(usedIds);
            usedIds.add(String(newId));
            copied.id = newId;
            copied._original_id = oldId;
            copied._collision_resolved = true;
            copied._local_uuid = copied._local_uuid || `local-trade-${Date.now()}-${++collisionSequence}`;
            copied._syncStatus = 'unsynced';
            remapTradeImages(oldId, newId, false);
          }
        } else {
          usedIds.add(numericId);
        }
      }

      merged.push(copied);
      identities.set(tradeIdentity(copied), merged.length - 1);
    });

    return merged;
  }

  function getMigrationData(userId) {
    const id = String(userId || '');
    if (!id) return {};
    const current = readScopeData(id);
    const accepted = getUnownedData(id) || {};
    const unowned = { ...(accepted.legacy || {}), ...(accepted.local || {}) };
    const merged = { ...unowned, ...current };

    const unownedTrades = (() => { try { return JSON.parse(unowned.tradingJournalTrades || '[]'); } catch (_) { return []; } })();
    const currentTrades = (() => { try { return JSON.parse(current.tradingJournalTrades || '[]'); } catch (_) { return []; } })();
    if (unowned.tradingJournalTrades !== undefined || current.tradingJournalTrades !== undefined) {
      const reconciled = reconcileTradeRecords(Array.isArray(unownedTrades) ? unownedTrades : [], Array.isArray(currentTrades) ? currentTrades : []);
      merged.tradingJournalTrades = JSON.stringify(reconciled);
      if (scope === id) rawSet(namespacedKey('tradingJournalTrades', id), merged.tradingJournalTrades);
    }

    const identity = {
      equityTraceAccounts: item => item.id ?? item.key ?? item.phase,
      eq_playbooks: item => item._uuid ?? item.id ?? item.name,
    };
    Object.entries(identity).forEach(([key, getId]) => {
      const records = new Map();
      for (const serialized of [unowned[key], current[key]]) {
        try {
          const items = JSON.parse(serialized || '[]');
          if (!Array.isArray(items)) continue;
          for (const item of items) {
            const rawId = getId(item);
            const idKey = rawId == null ? JSON.stringify(item) : String(rawId);
            records.set(idKey, { ...(records.get(idKey) || {}), ...item });
          }
        } catch (_) {}
      }
      if (unowned[key] !== undefined || current[key] !== undefined) merged[key] = JSON.stringify([...records.values()]);
    });
    return merged;
  }

  function getUnownedData(userId) {
    const currentOwner = rawGet(OWNER_KEY);
    if (currentOwner && userId && currentOwner !== String(userId)) return null;
    const backupKey = currentOwner ? `et:user:${encodeURIComponent(currentOwner)}:unowned-backup` : UNOWNED_BACKUP_KEY;
    const existing = rawGet(backupKey);
    let previous = null;
    if (existing) {
      try { previous = JSON.parse(existing); } catch (_) { return null; }
    }

    const legacy = {};
    USER_KEYS.forEach(key => {
      const value = rawGet(key);
      if (value !== null) legacy[key] = value;
    });
    const local = readScopeData('local');
    if (!hasValues(legacy) && !hasValues(local)) return previous;
    const data = {
      legacy: { ...(previous?.legacy || {}), ...legacy },
      local: { ...(previous?.local || {}), ...local },
    };
    if (previous && JSON.stringify(previous) === JSON.stringify(data)) return previous;

    // Archive the older snapshot before extending it with newly discovered data.
    if (existing) rawSet(`${backupKey}:archive:${Date.now()}`, existing);
    rawSet(UNOWNED_BACKUP_KEY, JSON.stringify(data));
    if (currentOwner) rawSet(backupKey, JSON.stringify(data));
    return data;
  }

  function claimUnownedData(userId) {
    const id = String(userId || '');
    if (!id) throw new Error('Cannot claim local data without an authenticated user ID.');
    const currentOwner = rawGet(OWNER_KEY);
    if (currentOwner && currentOwner !== id) return null;

    const data = getUnownedData(id);
    if (!data) return null;
    rawSet(`et:user:${encodeURIComponent(id)}:unowned-backup`, JSON.stringify(data));
    const ownedData = { ...(data.legacy || {}), ...(data.local || {}) };
    delete ownedData.et_sb_migrated;
    Object.entries(ownedData).forEach(([key, value]) => {
      const targetKey = namespacedKey(key, id);
      if (targetKey && rawGet(targetKey) === null) rawSet(targetKey, value);
    });
    rawSet(OWNER_KEY, id);
    return data;
  }

  window.ETUserStorage = {
    activate(userId) {
      if (!userId) throw new Error('A user ID is required to activate user storage.');
      scope = String(userId);
      return readScopeData(scope);
    },
    activateLocal() {
      scope = 'local';
      if (!rawGet(OWNER_KEY)) {
        const unowned = getUnownedData();
        const legacy = unowned?.legacy || {};
        Object.entries(legacy).forEach(([key, value]) => {
          if (rawGet(namespacedKey(key, 'local')) === null) rawSet(namespacedKey(key, 'local'), value);
        });
      }
      return readScopeData(scope);
    },
    deactivate() { scope = null; },
    getScope() { return scope; },
    getUnownedData,
    getMigrationData,
    claimUnownedData,
    preserveCurrentCache,
    isUserKey(key) { return USER_KEYS.has(String(key)); },
    remapTradeImages,
    reconcileTradeRecords,
  };
})();
