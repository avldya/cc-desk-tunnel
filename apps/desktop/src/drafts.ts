import { useCallback, useEffect, useRef, useState } from 'react';

// Unsent text is the user's work: it is kept per session and written to disk shortly after every edit,
// so switching sessions, closing the window or a crash does not lose it.
export type Drafts = Record<string, string>;
type DraftUpdate = (current: string) => string;
type PendingEdits = string | { updates: DraftUpdate[]; base?: string };
const storageKey = 'proxy-drafts';
const delay = 300;

function clean(value: unknown): Drafts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => {
      return typeof entry[1] === 'string' && entry[1] !== '';
    }),
  );
}
async function load(): Promise<Drafts> {
  try {
    if (window.desktop) return clean(await window.desktop.loadDrafts());
    return clean(JSON.parse(localStorage.getItem(storageKey) ?? '{}'));
  } catch {
    return {};
  }
}
function store(drafts: Drafts) {
  if (window.desktop) void window.desktop.saveDrafts(drafts).catch(() => {});
  else localStorage.setItem(storageKey, JSON.stringify(drafts));
}

export function useDrafts() {
  const [drafts, setDrafts] = useState<Drafts>({});
  const latest = useRef(drafts);
  const loaded = useRef(false);
  // Empty edits count too: a clear while reading must hide an older saved draft.
  const edits = useRef(new Map<string, PendingEdits>());
  const revisions = useRef(new Map<string, number>());
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(() => {
    if (pending.current === undefined) return;
    clearTimeout(pending.current);
    pending.current = undefined;
    store(latest.current);
  }, []);
  const change = useCallback(
    (values: Drafts) => {
      latest.current = clean(values);
      setDrafts(latest.current);
      // Nothing is written before the saved drafts are read, or they would be replaced by a partial set.
      if (!loaded.current) return;
      clearTimeout(pending.current);
      pending.current = setTimeout(flush, delay);
    },
    [flush],
  );
  useEffect(() => {
    let current = true;
    void load().then((saved) => {
      if (!current) return;
      loaded.current = true;
      // Text typed while the saved drafts were being read wins over what was saved.
      for (const [id, edit] of edits.current) {
        if (typeof edit === 'string') saved[id] = edit;
        else {
          // A withdrawn message or a browser reference appends to the unseen draft.
          edit.base = saved[id] ?? '';
          saved[id] = edit.updates.reduce((value, update) => update(value), edit.base);
        }
      }
      edits.current.clear();
      change(saved);
    });
    window.addEventListener('pagehide', flush);
    return () => {
      current = false;
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [change, flush]);
  const setDraft = useCallback(
    (sessionId: string, text: string | DraftUpdate) => {
      const next = typeof text === 'string' ? text : text(latest.current[sessionId] ?? '');
      if (!loaded.current) {
        const pending = edits.current.get(sessionId);
        // Once the user explicitly replaces the text, the saved value no longer matters.
        if (typeof text === 'string' || typeof pending === 'string')
          edits.current.set(sessionId, next);
        else if (pending) pending.updates.push(text);
        else edits.current.set(sessionId, { updates: [text] });
      }
      revisions.current.set(sessionId, (revisions.current.get(sessionId) ?? 0) + 1);
      change({ ...latest.current, [sessionId]: next });
    },
    [change],
  );
  const clearOnSuccess = (sessionId: string) => {
    const revision = revisions.current.get(sessionId);
    const pending = edits.current.get(sessionId);
    return () => {
      if (revisions.current.get(sessionId) !== revision) return;
      // Only the visible additions were sent. Keep the original draft whether the read
      // finished before the acknowledgement or is still outstanding.
      if (typeof pending === 'object') {
        setDraft(sessionId, pending.base ?? '');
        if (!loaded.current) edits.current.delete(sessionId);
      } else setDraft(sessionId, '');
    };
  };
  return [drafts, setDraft, clearOnSuccess] as const;
}
