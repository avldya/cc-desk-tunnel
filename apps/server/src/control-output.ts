import { WebSocket } from 'ws';
import { continues, isFragment, type Fragment, type ServerMessage } from '@cc-desk-tunnel/protocol';

type Piece = Extract<ServerMessage, { type: 'session.fragment' }> & { payload: Fragment };
export type ControlPeer = {
  socket: WebSocket;
  pendingOutput?: { piece: Piece; timer: ReturnType<typeof setTimeout> };
};

// Only batch when the connection is already behind. Keep at most one contiguous
// piece, below one normal frame even for text requiring six-byte JSON escapes.
const HIGH_WATER_BYTES = 128 * 1024;
const MAX_CHARACTERS = 16 * 1024;
const FLUSH_MS = 16;

function write(socket: WebSocket, text: string, compress = false) {
  try {
    socket.send(text, { compress });
    return true;
  } catch {
    // A closed or failed transport must not interrupt delivery to other peers.
    socket.terminate();
    return false;
  }
}

function flush(peer: ControlPeer) {
  const pending = peer.pendingOutput;
  if (!pending) return true;
  peer.pendingOutput = undefined;
  clearTimeout(pending.timer);
  return (
    peer.socket.readyState === WebSocket.OPEN && write(peer.socket, JSON.stringify(pending.piece))
  );
}

export function send(peer: ControlPeer, message: ServerMessage, encoded?: string) {
  const socket = peer.socket;
  if (socket.readyState !== WebSocket.OPEN) return;
  if (
    message.type === 'session.fragment' &&
    isFragment(message.payload) &&
    socket.bufferedAmount >= HIGH_WATER_BYTES &&
    message.payload.text.length < MAX_CHARACTERS
  ) {
    const prior = peer.pendingOutput?.piece;
    if (
      prior &&
      prior.sessionId === message.sessionId &&
      prior.runId === message.runId &&
      continues(prior.payload, message.payload) &&
      prior.payload.text.length + message.payload.text.length <= MAX_CHARACTERS
    ) {
      prior.payload.text += message.payload.text;
      return;
    }
    if (prior && !flush(peer)) return;
    // A broadcast may still be delivering the original object to other peers.
    peer.pendingOutput = {
      piece: { ...message, payload: { ...message.payload } },
      timer: setTimeout(() => flush(peer), FLUSH_MS),
    };
    return;
  }
  // A committed event, snapshot or control reply must not overtake a fragment.
  if (peer.pendingOutput && !flush(peer)) return;
  write(
    socket,
    encoded ?? JSON.stringify(message),
    message.type === 'session.snapshot' || message.type === 'session.history.part',
  );
}
