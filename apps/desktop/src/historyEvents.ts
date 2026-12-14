import type { SessionEvent } from '@cc-desk-tunnel/protocol';

// Each published history is sorted and unique. Check only the incoming batch for the usual
// stream append or earlier page. Replays and overlapping pages keep the last event at each number.
export function mergeEvents(recorded: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  if (!incoming.length) return recorded;
  if (incoming.every((event, i) => !i || event.sequence > incoming[i - 1].sequence)) {
    if (!recorded.length || incoming[0].sequence > recorded.at(-1)!.sequence)
      return recorded.concat(incoming);
    if (incoming.at(-1)!.sequence < recorded[0].sequence) return incoming.concat(recorded);
  }
  const bySequence = new Map<number, SessionEvent>();
  for (const event of recorded) bySequence.set(event.sequence, event);
  for (const event of incoming) bySequence.set(event.sequence, event);
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
}

// The unfinished output occupies the place of its eventual recording, for display and export only.
export function shownEvents(recorded: SessionEvent[], unfinished?: SessionEvent): SessionEvent[] {
  return unfinished
    ? recorded.concat({ ...unfinished, sequence: (recorded.at(-1)?.sequence ?? 0) + 1 })
    : recorded;
}
