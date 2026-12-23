// Testable trade/cloud reconciliation used by journal.html.
export function stableTradeUuid(trade) {
  return trade?._uuid || trade?.stable_uuid || trade?.trade_uuid || trade?.uuid || null;
}

export function tradeContentKey(trade) {
  if (!trade || typeof trade !== 'object') return JSON.stringify(trade);
  const normalized = {};
  Object.keys(trade).sort().forEach(key => {
    if (['_uuid', 'stable_uuid', 'trade_uuid', 'uuid', 'id', 'neverSynced', '_neverSynced', '_syncStatus', '_client_uuid', '_collision_resolved', '_original_id'].includes(key)) return;
    normalized[key] = trade[key];
  });
  return JSON.stringify(normalized);
}

export function isExplicitNeverSynced(trade) {
  return trade?.neverSynced === true || trade?._neverSynced === true;
}

export function hasExplicitSyncState(trade) {
  return trade && (typeof trade.neverSynced === 'boolean' || typeof trade._neverSynced === 'boolean');
}

export function reconcileTradeReload(localTrades, cloudTrades, options = {}) {
  const cloud = Array.isArray(cloudTrades) ? cloudTrades.map(trade => ({ ...trade })) : [];
  const local = Array.isArray(localTrades) ? [...localTrades] : [];
  const usedIds = new Set(cloud.map(trade => String(trade?.id)).filter(id => id && id !== 'undefined'));
  const identities = new Map();
  const contentMatches = new Map();

  const identityFor = trade => {
    const uuid = stableTradeUuid(trade);
    return uuid ? `uuid:${String(uuid)}` : `content:${tradeContentKey(trade)}`;
  };

  cloud.forEach(trade => {
    identities.set(identityFor(trade), trade);
    contentMatches.set(`${String(trade.id)}|${tradeContentKey(trade)}`, trade);
  });

  const visible = [...cloud];
  const uploadCandidates = [];
  const needsUserConfirmation = [];
  let collisionSequence = 0;

  function nextUnusedId() {
    let max = 0;
    usedIds.forEach(value => {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > max) max = numeric;
    });
    let candidate = max + 1;
    while (usedIds.has(String(candidate))) candidate++;
    return candidate;
  }

  local.forEach(localTrade => {
    if (!localTrade || typeof localTrade !== 'object') return;

    const uuid = stableTradeUuid(localTrade);
    if (uuid) {
      if (!identities.has(`uuid:${String(uuid)}`)) {
        return; // A UUID-backed row missing from cloud was deleted; never re-upload it.
      }
      return; // It is represented by the cloud copy.
    }

    const contentMatchKey = `${String(localTrade.id)}|${tradeContentKey(localTrade)}`;
    if (contentMatches.has(contentMatchKey)) {
      // Same numeric id and normalized content: show the cloud copy once.
      return;
    }

    const copied = { ...localTrade };

    if (isExplicitNeverSynced(copied)) {
      if (copied.id != null && usedIds.has(String(copied.id)) && !copied._collision_resolved) {
        const oldId = copied.id;
        const newId = nextUnusedId();
        copied.id = newId;
        copied._original_id = oldId;
        copied._collision_resolved = true;
        copied._local_uuid = copied._local_uuid || `local-trade-${Date.now()}-${++collisionSequence}`;
        usedIds.add(String(newId));
        if (typeof options.remapImages === 'function') options.remapImages(oldId, newId);
      } else if (copied.id != null) {
        usedIds.add(String(copied.id));
      }
      copied._syncStatus = 'unsynced';
      visible.push(copied);
      uploadCandidates.push(copied);
      return;
    }

    // Old record without an explicit sync flag: compare after normalisation.
    // If it is not positively the same, retain it visibly but ask before upload.
    if (hasExplicitSyncState(copied)) {
      copied.neverSynced = false;
    }
    copied._syncStatus = 'needs-sync-review';
    copied._needsSyncConsent = true;
    needsUserConfirmation.push(copied);
    visible.push(copied);
  });

  return {
    visibleTrades: visible,
    uploadCandidates,
    deletedTradeIds: local
      .filter(trade => stableTradeUuid(trade) && !cloud.some(cloudTrade => stableTradeUuid(cloudTrade) === stableTradeUuid(trade)))
      .map(trade => stableTradeUuid(trade)),
    needsUserConfirmation,
  };
}

export async function reloadAppDataFromSupabase(sb, storage, localTrades, localAccounts, localPlaybooks, logger = console, options = {}) {
  const user = await sb.getUser();
  if (!user || storage?.getScope?.() !== user.id) return { visibleTrades: localTrades || [], accounts: localAccounts || [], playbooks: localPlaybooks || [], uploadCandidates: [], needsUserConfirmation: [] };

  try { storage?.preserveCurrentCache?.(); } catch (error) { logger?.warn?.('Cache backup failed; continuing:', error); }

  const [trades, accounts, playbooks] = await Promise.all([
    sb.loadTrades(),
    sb.loadAccounts(),
    sb.loadPlaybooks(),
  ]);

  if (storage?.getScope?.() !== user.id) return { visibleTrades: localTrades || [], accounts: localAccounts || [], playbooks: localPlaybooks || [], uploadCandidates: [], needsUserConfirmation: [] };

  const reconciled = reconcileTradeReload(localTrades, trades, {
    remapImages: options.remapImages,
  });

  if (reconciled.needsUserConfirmation.length && typeof options.askForUploadConsent === 'function') {
    options.askForUploadConsent(reconciled.needsUserConfirmation);
  }

  return { ...reconciled, visibleTrades: reconciled.visibleTrades, accounts: accounts || [], playbooks: playbooks || [] };
}

if (typeof window !== 'undefined') {
  window.EquityTraceCloudReload = { reloadAppDataFromSupabase, reconcileTradeReload, stableTradeUuid, tradeContentKey, isExplicitNeverSynced, hasExplicitSyncState };
}
