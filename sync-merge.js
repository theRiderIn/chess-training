// Three-way merge of the training data (chess-training-data.json) for multi-device sync.
//
// Every device remembers the last version it synced with GitHub (the "base"). When it syncs,
// it merges three versions: base, local (this device) and remote (GitHub, possibly changed by
// another device or by tools/coach_plan.py). Per value:
//   - only one side changed it since base  -> that side's version wins
//   - both changed it                       -> objects merge per key, keyed lists per record,
//                                              otherwise the side with the newer savedAt wins
//   - one side deleted it, the other edited -> the edit is kept (no silent loss)
// Deletions need no tombstones: "in base, unchanged on one side, gone on the other" = deleted.
//
// Exposes window.SyncMerge = { mergeData, same } (pure, no DOM). Tests: tests/sync-merge.test.html
(function (root) {
  'use strict';
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  // Canonical JSON (sorted keys, undefined dropped) so key order never counts as a change.
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(x => x === undefined ? 'null' : canon(x)).join(',') + ']';
    if (isObj(v)) return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return v === undefined ? 'undefined' : JSON.stringify(v);
  }
  const same = (a, b) => a === b || canon(a) === canon(b);

  // Lists whose items are records with an identity; merged record by record.
  const KEYED = {
    'sessions': s => s && s.id,
    'coach.tasks': t => t && t.id,
    'coachArchive': p => p && `${p.review || ''}|${p.publishedAt || 0}`,
  };

  function mergeKeyed(b, l, r, path, ctx) {
    const keyOf = KEYED[path];
    const toMap = a => { const m = new Map(); (Array.isArray(a) ? a : []).forEach((x, i) => m.set(keyOf(x) || `#${i}:${canon(x)}`, x)); return m; };
    const mb = toMap(b), ml = toMap(l), mr = toMap(r);
    const keys = [...ml.keys(), ...[...mr.keys()].filter(k => !ml.has(k))];
    const out = [];
    for (const k of keys) {
      const v = merge(mb.get(k), ml.get(k), mr.get(k), path + '[]', ctx);
      if (v !== undefined) out.push(v);
    }
    return out;
  }

  function merge(b, l, r, path, ctx) {
    if (same(l, r)) return l;
    if (same(b, l)) return r;   // only remote changed
    if (same(b, r)) return l;   // only local changed
    // both sides changed, differently
    if (l === undefined) return r; // deleted here, edited there: keep the edit
    if (r === undefined) return l;
    if (path === 'savedAt') return Math.max(+l || 0, +r || 0);
    if (path === 'coach' && isObj(l) && isObj(r) && (l.publishedAt || 0) !== (r.publishedAt || 0)) {
      // A new plan was published on one side: it wins as a whole; ticks made on the other
      // side's (older) plan are carried over afterwards (see carryTicks).
      const lNewer = (l.publishedAt || 0) > (r.publishedAt || 0);
      ctx.coachLoser = lNewer ? r : l;
      return lNewer ? l : r;
    }
    if (KEYED[path] && Array.isArray(l) && Array.isArray(r)) return mergeKeyed(b, l, r, path, ctx);
    if (isObj(l) && isObj(r)) {
      const out = {};
      const keys = [...Object.keys(l), ...Object.keys(r).filter(k => !(k in l))];
      for (const k of keys) {
        const v = merge(isObj(b) ? b[k] : undefined, l[k], r[k], path ? path + '.' + k : k, ctx);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    return ctx.preferLocal ? l : r;
  }

  // Ticks made on a plan that was replaced meanwhile must not get lost: copy them onto the same
  // plan (republished) or onto its archived copy (new plan). Mirrors mergeCoachFrom in index.html.
  function carryTicks(out, loser) {
    const win = out.coach;
    if (!win || !loser || !Array.isArray(loser.tasks)) return;
    const target = win.review === loser.review ? win
      : (out.coachArchive || []).find(a => a.review === loser.review && a.publishedAt === loser.publishedAt);
    if (!target || !Array.isArray(target.tasks)) return;
    for (const t of target.tasks) {
      const o = loser.tasks.find(x => x.id === t.id);
      if (o && o.done && !t.done) {
        t.done = true;
        if (o.doneAt) t.doneAt = o.doneAt;
        if (o.sessionId) t.sessionId = o.sessionId;
      }
    }
  }

  // base may be null (first sync of this device): then lists are unioned and conflicting
  // values go to the side with the newer savedAt.
  function mergeData(base, local, remote) {
    const clone = v => v == null ? v : JSON.parse(JSON.stringify(v));
    base = clone(base); local = clone(local); remote = clone(remote);
    if (!remote) return local;
    if (!local) return remote;
    const ctx = { preferLocal: (local.savedAt || 0) >= (remote.savedAt || 0), coachLoser: null };
    const out = merge(base == null ? undefined : base, local, remote, '', ctx);
    if (ctx.coachLoser) carryTicks(out, ctx.coachLoser);
    if (Array.isArray(out.sessions)) out.sessions.sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.createdAt || 0) - (b.createdAt || 0));
    return out;
  }

  root.SyncMerge = { mergeData, same };
})(typeof window !== 'undefined' ? window : globalThis);
