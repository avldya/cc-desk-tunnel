import type { Device, ServerMessage } from '@cc-desk-tunnel/protocol';

// What the service knows of the name of one of the user's computers: the name it gives itself (`hostname`, as it
// last said it), the one the user gave it, if any (`alias`), and the host name sessions reach it by (`host`), given
// the first time the service met it and kept since.
export type DeviceName = { hostname: string; alias?: string; host?: string };

// A computer as the service calls it: by the name the user gave it, else by its host name as it last said it, with
// that host name beside a name the user gave. A record keeps the name the computer had when it was written; this is
// applied to what goes out, never to what is kept.
export function named<T extends Device>(device: T, entry: DeviceName | undefined): T {
  if (!entry?.alias && device.hostname === undefined && (!entry || device.name === entry.hostname))
    return device;
  const { hostname: _, ...rest } = device;
  if (!entry) return rest as T;
  return {
    ...rest,
    name: entry.alias ?? entry.hostname,
    ...(entry.alias ? { hostname: entry.hostname } : {}),
  } as T;
}

// The messages to a window or ccdt that name computers, with each named as above.
export function namedMessage(
  message: ServerMessage,
  entryOf: (deviceId: string) => DeviceName | undefined,
): ServerMessage {
  const device = <T extends Device>(value: T) => named(value, entryOf(value.id));
  // Reuse unmodified records on full directory reads, which can contain thousands of sessions.
  const record = <T extends { device?: Device | null }>(value: T): T => {
    if (!value.device) return value;
    const shown = device(value.device);
    return shown === value.device ? value : { ...value, device: shown };
  };
  switch (message.type) {
    case 'ready':
      return {
        ...message,
        sessions: message.sessions.map(record),
        projects: message.projects.map(record),
      };
    case 'session.updated':
    case 'session.snapshot':
      return { ...message, session: record(message.session) };
    case 'projects':
      return { ...message, projects: message.projects.map(record) };
    case 'devices':
      return {
        ...message,
        devices: message.devices.map((entry) => (entry.server ? entry : device(entry))),
      };
    case 'usage.page':
      return {
        ...message,
        byDevice: message.byDevice.map((entry) => {
          const known = entry.deviceId ? entryOf(entry.deviceId) : undefined;
          return known ? { ...entry, deviceName: known.alias ?? known.hostname } : entry;
        }),
      };
    default:
      return message;
  }
}

// The computers a word names, as the user or Claude may write one: its host name (without a shell's name after it),
// the name the user gave it, its own host name, or the start of its ID. Letter case aside.
export function devicesNamed(entries: Map<string, DeviceName>, word: string) {
  const text = word.trim().toLowerCase();
  if (!text) return [];
  const exact = [...entries].filter(
    ([, entry]) =>
      entry.host === text ||
      entry.alias?.toLowerCase() === text ||
      entry.hostname.toLowerCase() === text,
  );
  if (exact.length) return exact.map(([id]) => id);
  return text.length >= 4
    ? [...entries.keys()].filter((id) => id.toLowerCase().startsWith(text))
    : [];
}
