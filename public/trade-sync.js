// Trade identity and sync rules. Pure functions, shared by the app and the tests.
(function (root) {
  const FIELDS = ['date','time','symbol','type','dir','entry','exit','size','sl','tp','comm','setup','model','session','account','rating','notes','emotions','pnl'];
  const NUMERIC = new Set(['entry','exit','size','sl','tp','comm','rating','pnl']);
  const norm = (k, v) => {
    if (v === undefined || v === null || v === '') return k === 'comm' ? 0 : k === 'emotions' ? [] : null;
    if (NUMERIC.has(k)) return Number(v);
    if (k === 'time') return String(v).slice(0, 5);
    return v;
  };
  const contentKey = t => JSON.stringify(FIELDS.map(k => norm(k, t[k])));
  const uid = () => root.crypto.randomUUID();
  const nextId = used => { let n = 0; used.forEach(v => { if (Number.isFinite(v) && v > n) n = v; }); return Math.floor(n) + 1; };

  // Called before a user-initiated save: flags new and edited trades, lists removed ones.
  // tab = what this browser tab has loaded and removed. Storage is shared between tabs,
  // so a trade missing here is only a delete if this tab had seen it.
  function prepare(previous, next, deletes, tab) {
    const byId = new Map(previous.map(t => [t.id, t]));
    const byUid = new Map(previous.filter(t => t._uuid).map(t => [t._uuid, t]));
    const pending = new Set(deletes);
    next.forEach(t => {
      let old = t._uuid ? byUid.get(t._uuid) : byId.get(t.id);
      if (!t._uuid && old?._uuid) {
        // Same number as a synced trade: identical content keeps its identity, anything else is new.
        if (contentKey(old) === contentKey(t)) Object.assign(t, { _uuid: old._uuid, _neverSynced: old._neverSynced, _dirty: old._dirty });
        else old = undefined;
      }
      const restored = !!tab && tab.removed.delete(t._uuid);
      if (!t._uuid && !old) { t._uuid = uid(); t._neverSynced = true; }
      else if (t._uuid && (pending.delete(t._uuid) || restored)) t._neverSynced = true;   // undo of a delete
      else if (t._uuid && old && !t._neverSynced && contentKey(old) !== contentKey(t)) t._dirty = true;
    });
    const kept = new Set(next.map(t => t._uuid));
    const removed = [];
    const ids = new Set(next.map(t => t.id));
    byUid.forEach((old, u) => {
      if (kept.has(u)) return;
      if (!tab || tab.known.has(u)) {
        tab?.removed.add(u);
        if (!old._neverSynced) removed.push(u);
      } else if (!pending.has(u)) {                                            // added by another tab
        const copy = { ...old };
        if (ids.has(copy.id)) copy.id = nextId(ids);
        ids.add(copy.id);
        next.push(copy);
        kept.add(u);
      }
    });
    if (tab) tab.known = new Set([...kept].filter(Boolean));
    return { removed, deletes: [...pending] };
  }

  // Combines the cloud rows with this device's copy. Running it twice gives the same result.
  function reconcile(cloud, local, deletes) {
    const gone = new Set(deletes);
    const visible = cloud.filter(t => !gone.has(t._uuid)).map(t => ({ ...t }));
    const at = new Map(visible.map((t, i) => [t._uuid, i]));
    const claimed = new Set();
    const used = new Set(visible.map(t => t.id));
    const renumbered = [];
    const keep = t => {
      if (used.has(t.id)) { const id = nextId(used); renumbered.push([t.id, id]); t.id = id; }
      used.add(t.id); visible.push(t);
    };
    const extras = [];
    local.forEach(t => {
      if (t._uuid && gone.has(t._uuid)) return;
      if (t._uuid && at.has(t._uuid)) {
        claimed.add(t._uuid);
        if (t._dirty) visible[at.get(t._uuid)] = { ...t };
        return;
      }
      extras.push(t);
    });
    extras.forEach(t => {
      if (t._uuid && !t._neverSynced && !t._needsReview) return;               // deleted on another device
      const same = visible.filter(c => !claimed.has(c._uuid) && at.has(c._uuid) && contentKey(c) === contentKey(t));
      const match = same.find(c => c.id === t.id) || (t._neverSynced ? null : same[0]);
      if (match) { claimed.add(match._uuid); return; }
      const copy = { ...t };
      if (!copy._neverSynced) copy._needsReview = true;                        // unknown origin: never auto-upload
      keep(copy);
    });
    return { visible, renumbered };
  }

  // Decides what to write. cloud = current rows as app objects.
  function planPush(local, cloud) {
    const rows = new Map(cloud.map(t => [t._uuid, t]));
    const used = new Set(cloud.map(t => t.id));
    const inserts = [], updates = [], done = [];
    local.forEach(t => {
      if (!t._uuid) return;
      if (rows.has(t._uuid)) {
        if (t._dirty || t._neverSynced) updates.push(t);
        return;
      }
      if (!t._neverSynced) return;                                             // do not resurrect
      const twin = cloud.find(c => c.id === t.id && contentKey(c) === contentKey(t));
      if (twin) { done.push({ uid: t._uuid, newUid: twin._uuid }); return; }
      const id = used.has(t.id) ? nextId(used) : t.id;
      used.add(id);
      inserts.push({ ...t, id, _oldId: t.id });
    });
    return { inserts, updates, done };
  }

  root.ETTradeSync = { contentKey, prepare, reconcile, planPush, newUid: uid };
})(typeof globalThis !== 'undefined' ? globalThis : window);

// HTML escaping for user-controlled values. etJs is for strings inside inline handlers.
(function (root) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  root.etEsc = v => String(v ?? '').replace(/[&<>"']/g, c => map[c]);
  root.etJs = v => root.etEsc(String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n'));
})(typeof globalThis !== 'undefined' ? globalThis : window);
