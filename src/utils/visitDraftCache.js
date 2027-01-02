// Volatile, per-application-session recovery. No localStorage, IndexedDB,
// network writes or persistent encryption keys are introduced here.
export function createVisitDraftCache(getScope) {
  let currentScope = null;
  const drafts = new Map();
  const owners = new Map();
  const syncScope = () => {
    const next = getScope();
    if (next !== currentScope) {
      drafts.clear();
      owners.clear();
      currentScope = next;
    }
    return next;
  };
  return {
    read(key) {
      if (!key || !syncScope()) return null;
      return drafts.get(key) ?? null;
    },
    claim(key) {
      const scope = syncScope();
      const token = Symbol();
      if (scope && key) owners.set(key, token);
      const allowed = () => Boolean(scope && key && syncScope() === scope && owners.get(key) === token);
      return {
        isCurrent: allowed,
        write(snapshot) {
          if (!allowed()) return;
          if (!snapshot || (!snapshot.source.trim() && !snapshot.audioId && !snapshot.reviewDraft)) drafts.delete(key);
          else drafts.set(key, { ...snapshot, reviewDraft: snapshot.reviewDraft
            ? { ...snapshot.reviewDraft, approved: false } : null });
        },
        clear() { if (allowed()) drafts.delete(key); },
      };
    },
    clear() {
      drafts.clear();
      owners.clear();
      currentScope = null;
    },
  };
}
