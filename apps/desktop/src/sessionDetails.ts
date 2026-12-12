import { TaskList } from '@cc-desk-tunnel/protocol';
import type {
  EventPayload,
  NativeCapabilities,
  NativeMetrics,
  NativeSession,
  SessionEvent,
} from '@cc-desk-tunnel/protocol';

// The composer and status bar follow recorded events. Unfinished text and tool output affect only the transcript.
export function sessionDetails(events: SessionEvent[]) {
  const tasks = new TaskList();
  let nativeSession: NativeSession | null = null;
  let capabilities: NativeCapabilities | null = null;
  let metrics: NativeMetrics | null = null;
  let lastStatus: Extract<EventPayload, { type: 'run.status' }> | undefined;
  let canCompact = false;
  let turnReports = 0;
  for (const { payload } of events) {
    tasks.apply(payload);
    if (payload.type === 'native.session') nativeSession = payload;
    else if (payload.type === 'native.capabilities') capabilities = payload;
    else if (payload.type === 'native.metrics') metrics = payload;
    else if (payload.type === 'native.context') canCompact = payload.persisted;
    else if (payload.type === 'run.status') lastStatus = payload;
    // Each report refreshes the figures, including an update to an earlier question.
    else if (payload.type === 'turn.stats') turnReports++;
  }
  return {
    nativeSession,
    capabilities,
    metrics,
    lastStatus,
    canCompact,
    turnReports,
    tasks: tasks.list,
  };
}
