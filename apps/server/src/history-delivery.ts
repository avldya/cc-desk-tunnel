import type { ServerMessage } from '@cc-desk-tunnel/protocol';
import { phrase } from '@cc-desk-tunnel/i18n';
import { DomainError } from './errors.ts';

// One page at a time per window. Pulling each part keeps a slow history from filling the
// WebSocket's send queue; the stored page and its captured live fragment stay unchanged.
const PART_CHARACTERS = 32 * 1024;
const IN_FLIGHT_PARTS = 4;
const IDLE_MS = 30_000;

// SessionStore gives this request its own page. Keep that snapshot (never re-read the
// database between ACKs), but encode its events on demand. A single run can be far larger
// than the page budget. Only the current event needs encoding space beyond the window.
function* pageJson(messages: ServerMessage[]) {
  yield '[';
  for (const [index, message] of messages.entries()) {
    if (index) yield ',';
    if (message.type !== 'session.snapshot') {
      yield JSON.stringify(message);
      continue;
    }
    const { events, ...header } = message;
    yield JSON.stringify(header).slice(0, -1) + ',"events":[';
    for (const [i, event] of events.entries()) {
      if (i) yield ',';
      yield JSON.stringify(event);
    }
    yield ']}';
  }
  yield ']';
}

// Return the last part, including an exactly full one, so no lookahead or empty final
// frame is needed. A page that fits in one part still goes out as ordinary messages.
function* parts(messages: ServerMessage[]) {
  let data = '';
  for (const json of pageJson(messages)) {
    let offset = 0;
    while (data.length + json.length - offset > PART_CHARACTERS) {
      const end = offset + PART_CHARACTERS - data.length;
      yield data + json.slice(offset, end);
      data = '';
      offset = end;
    }
    data += json.slice(offset);
  }
  return data;
}

export class HistoryDelivery {
  private current?: {
    requestId: string;
    sessionId: string;
    parts: Generator<string, string>;
    last: boolean;
    sending: boolean;
    outstanding: number;
    timer?: ReturnType<typeof setTimeout>;
    resolve: () => void;
    reject: (error: unknown) => void;
  };
  private send: (message: ServerMessage) => void;
  constructor(send: (message: ServerMessage) => void) {
    this.send = send;
  }

  deliver(requestId: string, sessionId: string, messages: ServerMessage[]) {
    this.cancel();
    const page = parts(messages);
    const first = page.next();
    if (first.done) {
      for (const message of messages) this.send(message);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      this.current = {
        requestId,
        sessionId,
        parts: page,
        last: false,
        sending: false,
        outstanding: 0,
        resolve,
        reject,
      };
      this.fill(first.value);
    });
  }

  next(requestId: string) {
    const current = this.current;
    if (!current || current.requestId !== requestId || !current.outstanding) return;
    current.outstanding--;
    if (!current.sending) this.fill();
  }

  private fill(first?: string) {
    const current = this.current!;
    clearTimeout(current.timer);
    current.sending = true;
    try {
      while (current.outstanding < IN_FLIGHT_PARTS && !current.last) {
        const part = first === undefined ? current.parts.next() : { value: first, done: false };
        first = undefined;
        current.last = !!part.done;
        current.outstanding++;
        this.send({
          type: 'session.history.part',
          requestId: current.requestId,
          sessionId: current.sessionId,
          data: part.value,
          last: current.last,
        });
        if (this.current !== current) return;
      }
    } catch (error) {
      if (this.current === current) this.current = undefined;
      current.reject(error);
      return;
    } finally {
      current.sending = false;
    }
    if (!current.outstanding) {
      this.current = undefined;
      current.resolve();
      return;
    }
    current.timer = setTimeout(() => {
      this.current = undefined;
      current.reject(new DomainError('history_stalled', phrase('service:history.stalled')));
    }, IDLE_MS);
  }

  cancel(requestId?: string) {
    const current = this.current;
    if (!current || (requestId && current.requestId !== requestId)) return;
    this.current = undefined;
    clearTimeout(current.timer);
    current.reject(new DomainError('history_cancelled', phrase('service:history.cancelled')));
  }
}
