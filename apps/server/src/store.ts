import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type StatementResultingChanges, type StatementSync } from 'node:sqlite';
import {
  continues,
  deviceHost,
  hostVariants,
  isFragment,
  pathKey,
  planModeSchema,
  platformOf,
  snapshotSchema,
  sessionSchema,
  terminalStatuses,
} from '@cc-desk-tunnel/protocol';
import { deviceTerms, systemShell } from './device-terms.ts';
import { deviceSection } from './session-prompt.ts';
import {
  copyMemory,
  defaultMemoryDirectory,
  memoryDirectory,
  mergeMemory,
  overfull,
} from './shared-memory.ts';
import type { Execution } from './device-terms.ts';
import type { DeviceName } from './device-names.ts';
import { phrase } from '@cc-desk-tunnel/i18n';
import { DomainError, said } from './errors.ts';
import type {
  Device,
  DevicePlatform,
  DeviceShell,
  Effort,
  EventPayload,
  HistoryPage,
  MessageQueue,
  PermissionMode,
  Project,
  Session,
  SessionEvent,
  SessionSnapshot,
} from '@cc-desk-tunnel/protocol';

type StoredSession = SessionSnapshot & { createRequestId: string };
type StoreStamp = { local: number; external: number };
const sameStamp = (a: StoreStamp | undefined, b: StoreStamp) =>
  a?.local === b.local && a.external === b.external;
export const createInput = (
  deviceId: string,
  path: string,
  title: string,
  plain = false,
  autoTitle = false,
) => JSON.stringify(['session.create', deviceId, path, autoTitle ? null : title, plain, autoTitle]);
// A session going into plan mode remembers the mode it was in, which a plan approved goes back to by default, as
// Claude Code's own plan approval offers.
function setMode(session: Session, permissionMode: PermissionMode) {
  if (permissionMode === 'plan' && session.permissionMode !== 'plan') {
    const before = planModeSchema.safeParse(session.permissionMode);
    if (before.success) session.modeBeforePlan = before.data;
    else delete session.modeBeforePlan;
  }
  session.permissionMode = permissionMode;
}
const pageEvents = 1000;
const pageBytes = 512 * 1024;
// The folders the desktop makes for plain sessions, a day and under it a time. Before the service kept the
// projects, the folder of every other session was taken for one; this tells the two apart once, when the list is
// first made from the sessions (and for a session from before computers were told apart, when it gets one).
const plainFolder = /[\\/]\d{4}-\d{2}-\d{2}[\\/]\d{6}(-\d+)?[\\/]*$/;

// What goes beside the copy of the history made before it is rewritten.
const backupNote = (file: string) => `CC Desk Tunnel：会话历史备份

${file} 是升级前的会话库（sessions.sqlite）的完整副本，在服务端第一次以新版本启动、整理会话历史之前生成。

为什么会有它
  旧版本把 Claude 输出的每一小段文字各存为一条记录。新版本改为一段输出只存一条，并在升级时把已有的
  记录按同样的方式合并。合并不改变任何会话的内容，只减少记录的条数和文件的大小。这份副本是合并之前的原样。

什么时候用得上
  正常情况下用不上。合并后的会话库旧版本也能直接读取，退回旧版本不需要这份副本。
  只有在升级后发现某个会话的历史内容不对时，才需要用它恢复。

如何恢复
  1. 停止服务。
  2. 在数据目录里删除 sessions.sqlite、sessions.sqlite-wal、sessions.sqlite-shm（后两个可能不存在）。
  3. 把 ${file} 复制到数据目录，改名为 sessions.sqlite。
  4. 启动服务。服务会重新备份并再次合并。
  注意：恢复之后，升级以来新产生的会话和消息不在其中。

确认一切正常后，这个目录可以整个删除。

---

${file} is a full copy of the session library (sessions.sqlite) as it was before the service, started in a new
version for the first time, merged the records of streamed output: one record for a stretch of output where
there was one for each piece. No content changes. Older versions read the merged library as it is. To go back
to the copy: stop the service, delete sessions.sqlite, sessions.sqlite-wal and sessions.sqlite-shm from the
data directory, copy ${file} there as sessions.sqlite and start the service; what was added since the upgrade
is not in it. Once all is well this directory can be deleted.
`;

// Reading a session's native state when it is opened is not use of it: these do not move it up the list.
const stateReadings = new Set<EventPayload['type']>(['native.capabilities', 'native.metrics']);

const readingQuery = {
  capabilities: `SELECT session_id, sequence, data FROM events
    WHERE json_extract(data, '$.payload.type') = 'native.capabilities' ORDER BY rowid DESC LIMIT 1`,
  metrics: `SELECT session_id, sequence, data FROM events WHERE session_id = ?
    AND json_extract(data, '$.payload.type') = 'native.metrics' ORDER BY sequence DESC LIMIT 1`,
  cachedTurn: `SELECT session_id, sequence, data FROM events WHERE session_id = ?
    AND json_extract(data, '$.payload.type') IN ('native.metrics', 'native.compact')
    AND (json_extract(data, '$.payload.type') = 'native.compact' OR json_extract(data, '$.payload.cacheTtl') IS NOT NULL)
    ORDER BY sequence DESC LIMIT 1`,
};
type Reading = keyof typeof readingQuery;

// A session as a list shows it: with how many messages wait in its queue, and whether the queue is paused.
function queued(session: Session, queue?: MessageQueue): Session {
  delete session.queued;
  if (queue?.items.length) session.queued = { count: queue.items.length, paused: queue.paused };
  return session;
}

function listed(row: { [key: string]: unknown }) {
  const session = sessionSchema.parse(JSON.parse(String(row.metadata)));
  return queued(session, row.data ? JSON.parse(String(row.data)) : undefined);
}

// Keep CLI slash commands at the start of the prompt, without consuming a pending notice.
function slashCommand(text: string) {
  return /^\/[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.:-]*(?=\s|$)/u.test(text.trimStart());
}
export function nativeInputText(text: string) {
  return slashCommand(text) ? text.trimStart() : text;
}

export class SessionStore {
  directory: string;
  database: DatabaseSync;
  private stampQuery?: StatementSync;
  private externalVersion?: number;
  // Sessions as last read or written: an event is recorded without reading its session back.
  private known = new Map<string, { record: string; createRequestId: string }>();
  // Session reads only need the summary. Only callers of queue() need a private copy of the drafts.
  private queues = new Map<string, MessageQueue>();

  // Claude Code's configuration directory, where it keeps a directory's memory by itself (see shared-memory.ts).
  private claudeConfig?: string;

  constructor(directory: string, { claudeConfig }: { claudeConfig?: string } = {}) {
    this.directory = directory;
    this.claudeConfig = claudeConfig;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(join(directory, 'sessions.sqlite'));
    if (process.platform !== 'win32') chmodSync(join(directory, 'sessions.sqlite'), 0o600);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      -- In WAL mode NORMAL syncs at checkpoints instead of on every commit: a crash of the process loses nothing and
      -- the library is never corrupted; only an outage of the whole machine may take back the last few writes.
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, metadata TEXT NOT NULL, create_request_id TEXT UNIQUE NOT NULL
      );
      CREATE TABLE IF NOT EXISTS queues (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, data TEXT NOT NULL
      );
      UPDATE queues SET data = json_set(data, '$.paused', json('true'))
        WHERE json_array_length(data, '$.items') > 0 AND NOT json_extract(data, '$.paused');
      CREATE TABLE IF NOT EXISTS events (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL, run_id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (session_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS events_run ON events(session_id, run_id, sequence);
      CREATE TABLE IF NOT EXISTS creation_inputs (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, input TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS history_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_roots (
        device_id TEXT NOT NULL, path_key TEXT NOT NULL, root TEXT NOT NULL,
        PRIMARY KEY (device_id, path_key)
      );
      CREATE TABLE IF NOT EXISTS device_shells (
        device_id TEXT PRIMARY KEY, shells TEXT NOT NULL, preferred TEXT
      );
      CREATE TABLE IF NOT EXISTS device_mcp_keys (
        device_id TEXT PRIMARY KEY, mcp_key TEXT UNIQUE NOT NULL
      );
      -- The names of the user's computers (see device-names.ts): the one each gives itself as it last said it, the one
      -- the user gave it, and the host name sessions reach it by, given once.
      CREATE TABLE IF NOT EXISTS device_names (
        device_id TEXT PRIMARY KEY, hostname TEXT NOT NULL, alias TEXT, host TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS projects (
        device_id TEXT NOT NULL, path_key TEXT NOT NULL, path TEXT NOT NULL, device TEXT NOT NULL,
        name TEXT, created_at TEXT NOT NULL, position INTEGER,
        PRIMARY KEY (device_id, path_key)
      );
      -- The memory of a folder of a computer, kept like its native root after it is no project any more: its Git
      -- remote as reported, and the group whose memory it shares, if any (see shared-memory.ts). manual: the user
      -- linked it or took it out of a group, which the remote does not change.
      CREATE TABLE IF NOT EXISTS project_memory (
        device_id TEXT NOT NULL, path_key TEXT NOT NULL, remote TEXT, memory TEXT,
        manual INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (device_id, path_key)
      );
    `);
    // A database from before projects could be put in order has no place for it.
    if (
      !this.database
        .prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name = 'position'")
        .get()
    )
      this.database.exec('ALTER TABLE projects ADD COLUMN position INTEGER');
    this.database.prepare("INSERT OR IGNORE INTO history_meta VALUES ('id', ?)").run(randomUUID());
    try {
      this.importJson();
      this.restoreUpdatedAt();
      this.mergeFragments();
      this.seedProjects();
      for (const session of this.list()) {
        if (!session.activeRun) continue;
        const { id: runId, connectionId } = session.activeRun;
        const events = this.runEvents(session.id, runId);
        const native = events.some((event) => event.payload.type === 'native.session');
        for (const event of events) {
          if (event.payload.type !== 'message.user') continue;
          const messageId = event.payload.messageId;
          const delivery = events.findLast(
            (item) =>
              item.payload.type === 'message.delivery' && item.payload.messageId === messageId,
          )?.payload;
          if (
            delivery?.type === 'message.delivery' &&
            ['submitted', 'queued'].includes(delivery.status)
          )
            this.append(session.id, runId, {
              type: 'message.delivery',
              messageId,
              status: delivery.status === 'submitted' ? 'not_sent' : 'unconfirmed',
            });
        }
        for (const event of events) {
          if (event.payload.type !== 'tool.requested') continue;
          const toolId = event.payload.toolId;
          if (
            events.some(
              (item) => item.payload.type === 'tool.result' && item.payload.toolId === toolId,
            )
          )
            continue;
          const { message: output, phrase: note } = said(
            phrase(native ? 'service:tool.restartedUnknown' : 'service:tool.restartedSimulated'),
          );
          this.append(session.id, runId, {
            type: 'tool.result',
            toolId,
            status: native ? 'unknown' : 'cancelled',
            output,
            phrase: note,
            exitCode: null,
          });
        }
        this.append(session.id, runId, {
          type: 'run.status',
          status: 'cancelled',
          connectionId,
          reason: phrase('service:stopped.serviceRestarted'),
        });
      }
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  private importJson() {
    if (this.database.prepare('SELECT name FROM migrations WHERE name = ?').get('json-import'))
      return;
    this.database.exec('BEGIN');
    try {
      for (const file of readdirSync(this.directory).filter((file) => file.endsWith('.json'))) {
        const value = JSON.parse(readFileSync(join(this.directory, file), 'utf8'));
        const record = snapshotSchema.parse(value);
        if (
          file !== `${record.session.id}.json` ||
          typeof value.createRequestId !== 'string' ||
          record.events.some(
            (event, index) => event.sessionId !== record.session.id || event.sequence !== index + 1,
          )
        )
          throw new Error(`Invalid legacy session: ${file}`);
        this.database
          .prepare('INSERT INTO sessions VALUES (?, ?, ?)')
          .run(record.session.id, JSON.stringify(record.session), value.createRequestId);
        const insert = this.database.prepare('INSERT INTO events VALUES (?, ?, ?, ?)');
        for (const event of record.events)
          insert.run(event.sessionId, event.sequence, event.runId, JSON.stringify(event));
      }
      this.database.prepare('INSERT INTO migrations VALUES (?)').run('json-import');
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  // Sessions that had only been looked at carry the time of that look; they get back the time of what last
  // happened in them.
  private restoreUpdatedAt() {
    if (this.database.prepare("SELECT 1 FROM migrations WHERE name = 'updated-at-activity'").get())
      return;
    const kinds = [...stateReadings].map((kind) => `'${kind}'`).join(', ');
    const last = this.database.prepare(
      'SELECT data FROM events WHERE session_id = ? ORDER BY sequence DESC LIMIT 1',
    );
    const activity = this.database.prepare(
      `SELECT data FROM events WHERE session_id = ? AND json_extract(data, '$.payload.type') NOT IN (${kinds})
      ORDER BY sequence DESC LIMIT 1`,
    );
    this.database.exec('BEGIN');
    try {
      for (const session of this.list()) {
        const row = last.get(session.id);
        if (!row) continue;
        const event = JSON.parse(String(row.data)) as SessionEvent;
        if (!stateReadings.has(event.payload.type) || session.updatedAt !== event.createdAt)
          continue;
        const before = activity.get(session.id);
        session.updatedAt = before
          ? (JSON.parse(String(before.data)) as SessionEvent).createdAt
          : session.createdAt;
        this.save(session);
      }
      this.database.prepare("INSERT INTO migrations VALUES ('updated-at-activity')").run();
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  // Output used to be stored a piece at a time and put together when read. It is stored whole now, and what
  // is already there is put together once, after a copy of the library has been set aside. An event that
  // takes in the ones before it keeps its own number, so the numbers clients hold stay good.
  private mergeFragments() {
    if (this.database.prepare("SELECT 1 FROM migrations WHERE name = 'merged-fragments'").get())
      return;
    const before = Number(
      this.database.prepare('SELECT COUNT(*) AS count FROM events').get()!.count,
    );
    if (!before) {
      this.database.prepare("INSERT INTO migrations VALUES ('merged-fragments')").run();
      return;
    }
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    const backups = join(this.directory, 'backups', `history-${stamp}`);
    const file = `sessions-${stamp}.sqlite`;
    mkdirSync(backups, { recursive: true, mode: 0o700 });
    this.database.exec(`VACUUM INTO '${join(backups, file).replaceAll("'", "''")}'`);
    if (process.platform !== 'win32') chmodSync(join(backups, file), 0o600);
    writeFileSync(join(backups, 'README.txt'), backupNote(file), { mode: 0o600 });
    const rows = this.database.prepare(
      'SELECT sequence, data FROM events WHERE session_id = ? ORDER BY sequence',
    );
    const rewrite = this.database.prepare(
      'UPDATE events SET data = ? WHERE session_id = ? AND sequence = ?',
    );
    const remove = this.database.prepare(
      'DELETE FROM events WHERE session_id = ? AND sequence >= ? AND sequence < ?',
    );
    this.database.exec('BEGIN');
    try {
      for (const session of this.database.prepare('SELECT id FROM sessions').all()) {
        const id = String(session.id);
        // The stretch being put together: its first number, and its last event holding all of the text.
        let open: { first: number; event: SessionEvent; merged: boolean } | undefined;
        const close = () => {
          if (open?.merged) {
            remove.run(id, open.first, open.event.sequence);
            rewrite.run(JSON.stringify(open.event), id, open.event.sequence);
          }
          open = undefined;
        };
        for (const row of rows.all(id)) {
          const event = JSON.parse(String(row.data)) as SessionEvent;
          const payload = event.payload;
          const last = open?.event.payload;
          if (
            open &&
            last &&
            isFragment(payload) &&
            isFragment(last) &&
            event.runId === open.event.runId &&
            continues(last, payload)
          ) {
            open.event = { ...event, payload: { ...payload, text: last.text + payload.text } };
            open.merged = true;
            continue;
          }
          close();
          if (isFragment(payload)) open = { first: event.sequence, event, merged: false };
        }
        close();
      }
      this.database.prepare("INSERT INTO migrations VALUES ('merged-fragments')").run();
      this.renameHistory();
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    const after = Number(
      this.database.prepare('SELECT COUNT(*) AS count FROM events').get()!.count,
    );
    // Giving the space back is worth having and nothing depends on it.
    try {
      this.database.exec(
        'PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);',
      );
    } catch {}
    console.log(
      `Session history merged: ${before} records are now ${after}. The library as it was is kept in ${backups}`,
    );
  }

  // The projects start as the folders the sessions are in, but for those of plain sessions: the desktop's own
  // folders for them, and the service's (its native/ directory).
  private seedProjects() {
    if (this.database.prepare("SELECT 1 FROM migrations WHERE name = 'projects'").get()) return;
    const own = join(this.directory, 'native');
    this.database.exec('BEGIN');
    try {
      // In the order they were made, the first session of a folder giving the project its place in the list.
      const sessions = this.list().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const session of sessions)
        if (
          session.device &&
          !plainFolder.test(session.projectPath) &&
          !session.projectPath.startsWith(own)
        )
          this.register(session.device, session.projectPath, undefined, session.createdAt);
      this.database.prepare("INSERT INTO migrations VALUES ('projects')").run();
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  projects(): Project[] {
    // Each group's index is read once.
    const full = new Map<string, boolean>();
    const overfullGroup = (group: string) => {
      if (!full.has(group)) full.set(group, overfull(memoryDirectory(this.directory, group)));
      return full.get(group)!;
    };
    return this.database
      .prepare(
        `SELECT projects.device, projects.path, projects.name, projects.created_at, native_roots.root,
          project_memory.remote, project_memory.memory, project_memory.manual
        FROM projects JOIN native_roots USING (device_id, path_key)
        LEFT JOIN project_memory USING (device_id, path_key)
        ORDER BY projects.position IS NULL, projects.position, projects.created_at, projects.rowid`,
      )
      .all()
      .map((row) => ({
        device: JSON.parse(String(row.device)) as Device,
        path: String(row.path),
        ...(row.name ? { name: String(row.name) } : {}),
        root: String(row.root),
        createdAt: String(row.created_at),
        ...(row.remote ? { remote: String(row.remote) } : {}),
        ...(row.memory
          ? {
              memory: {
                group: String(row.memory),
                ...(row.manual ? { manual: true as const } : {}),
                ...(overfullGroup(String(row.memory)) ? { overfull: true as const } : {}),
              },
            }
          : {}),
      }));
  }
  // What the service keeps of a folder's memory.
  private memoryRow(deviceId: string, path: string) {
    const row = this.database
      .prepare(
        'SELECT remote, memory, manual FROM project_memory WHERE device_id = ? AND path_key = ?',
      )
      .get(deviceId, pathKey(path));
    return row
      ? {
          remote: row.remote === null ? null : String(row.remote),
          memory: row.memory === null ? null : String(row.memory),
          manual: !!row.manual,
        }
      : undefined;
  }
  // The projects that share a group's memory.
  private members(group: string) {
    return this.database
      .prepare(
        `SELECT project_memory.device_id, projects.path FROM project_memory JOIN projects USING (device_id, path_key)
        WHERE project_memory.memory = ?`,
      )
      .all(group)
      .map((row) => ({ deviceId: String(row.device_id), path: String(row.path) }));
  }
  // The memory a folder's sessions have now: its group's, or the one Claude Code keeps for the directory it works in
  // for the folder, if it has one.
  private currentMemory(deviceId: string, path: string) {
    const group = this.memoryRow(deviceId, path)?.memory;
    if (group) return memoryDirectory(this.directory, group);
    const row = this.database
      .prepare('SELECT root FROM native_roots WHERE device_id = ? AND path_key = ?')
      .get(deviceId, pathKey(path));
    // As `nativeDirectory` in claude.ts has it.
    return row
      ? defaultMemoryDirectory(join(this.directory, 'native', String(row.root)), this.claudeConfig)
      : undefined;
  }
  // Puts a folder into a group, bringing what its sessions remembered along: the group's memory gains it, and the
  // memory it had stays as it was.
  private joinGroup(deviceId: string, path: string, group: string, manual: boolean) {
    const had = this.currentMemory(deviceId, path);
    mkdirSync(memoryDirectory(this.directory, group), { recursive: true, mode: 0o700 });
    if (had) mergeMemory(had, memoryDirectory(this.directory, group));
    this.database
      .prepare(
        `INSERT INTO project_memory (device_id, path_key, memory, manual) VALUES (?, ?, ?, ?)
        ON CONFLICT(device_id, path_key) DO UPDATE SET memory = excluded.memory, manual = excluded.manual`,
      )
      .run(deviceId, pathKey(path), group, manual ? 1 : 0);
  }
  // A folder's group, made for it now if it has none.
  private groupOf(deviceId: string, path: string) {
    const row = this.memoryRow(deviceId, path);
    if (row?.memory) return row.memory;
    const group = randomUUID();
    this.joinGroup(deviceId, path, group, row?.manual ?? false);
    return group;
  }
  // What a computer reports of a project's Git remote. Projects with the same one share a memory from then, those
  // the user linked or took out of a group aside: one that has none, or is the only one with its remote, keeps its
  // own memory. Says whether anything changed.
  remote(deviceId: string, path: string, remote: string | null) {
    if (!this.isProject(deviceId, path)) return false;
    const before = this.memoryRow(deviceId, path);
    if ((before?.remote ?? null) === remote) return false;
    this.database
      .prepare(
        `INSERT INTO project_memory (device_id, path_key, remote) VALUES (?, ?, ?)
        ON CONFLICT(device_id, path_key) DO UPDATE SET remote = excluded.remote`,
      )
      .run(deviceId, pathKey(path), remote);
    if (!remote || before?.manual) return true;
    const partners = this.database
      .prepare(
        `SELECT project_memory.device_id, projects.path, project_memory.memory
        FROM project_memory JOIN projects USING (device_id, path_key)
        WHERE project_memory.remote = ? AND NOT project_memory.manual
          AND NOT (project_memory.device_id = ? AND project_memory.path_key = ?)
        ORDER BY projects.created_at, projects.rowid`,
      )
      .all(remote, deviceId, pathKey(path))
      .map((row) => ({
        deviceId: String(row.device_id),
        path: String(row.path),
        memory: row.memory === null ? null : String(row.memory),
      }));
    const grouped = partners.find((partner) => partner.memory)?.memory;
    if (grouped) {
      if (grouped !== before?.memory) this.joinGroup(deviceId, path, grouped, false);
      return true;
    }
    if (!partners.length) return true;
    // A group of its own alone, as a project another links to has, takes the others in; one it shares with
    // projects of another remote stays theirs.
    const own = before?.memory;
    const group =
      own &&
      this.members(own).every(
        (member) => member.deviceId === deviceId && pathKey(member.path) === pathKey(path),
      )
        ? own
        : randomUUID();
    for (const partner of partners) this.joinGroup(partner.deviceId, partner.path, group, false);
    if (group !== own) this.joinGroup(deviceId, path, group, false);
    return true;
  }
  // Has a project share the memory of another project, which gets a group for it if it has none.
  linkMemory(deviceId: string, path: string, to: { deviceId: string; path: string }) {
    if (!this.isProject(deviceId, path) || !this.isProject(to.deviceId, to.path))
      throw new DomainError('not_found', phrase('service:project.notFound'));
    if (deviceId === to.deviceId && pathKey(path) === pathKey(to.path))
      throw new DomainError('memory_same', phrase('service:sharedMemory.same'));
    const group = this.groupOf(to.deviceId, to.path);
    if (this.memoryRow(deviceId, path)?.memory !== group)
      this.joinGroup(deviceId, path, group, true);
    else
      this.database
        .prepare('UPDATE project_memory SET manual = 1 WHERE device_id = ? AND path_key = ?')
        .run(deviceId, pathKey(path));
  }
  // Gives a project that shares its memory a group of its own, which starts as a copy of the memory it shared. It
  // stays apart until the user links it again, whatever its remote.
  unlinkMemory(deviceId: string, path: string) {
    const row = this.memoryRow(deviceId, path);
    if (!this.isProject(deviceId, path))
      throw new DomainError('not_found', phrase('service:project.notFound'));
    if (!row?.memory || this.members(row.memory).length < 2)
      throw new DomainError('memory_not_shared', phrase('service:sharedMemory.notShared'));
    const group = randomUUID();
    copyMemory(memoryDirectory(this.directory, row.memory), memoryDirectory(this.directory, group));
    this.database
      .prepare(
        'UPDATE project_memory SET memory = ?, manual = 1 WHERE device_id = ? AND path_key = ?',
      )
      .run(group, deviceId, pathKey(path));
  }
  // Has a session use the memory of a project other than its own, which gets a group for it if it has none; with
  // none, or its own project, the session uses its own project's again.
  sessionMemory(sessionId: string, project: { deviceId: string; path: string } | null) {
    const { session } = this.get(sessionId);
    if (
      project &&
      !(
        session.device?.id === project.deviceId &&
        pathKey(session.projectPath) === pathKey(project.path)
      )
    ) {
      if (!this.isProject(project.deviceId, project.path))
        throw new DomainError('not_found', phrase('service:project.notFound'));
      this.groupOf(project.deviceId, project.path);
      session.memory = { device: project.deviceId, path: project.path };
    } else delete session.memory;
    this.save(session);
    return session;
  }
  // The memory a session's CLI is told to use, where it is not the one Claude Code keeps for the directory it works
  // in: that of the project the user chose for the session, or that of the project it is in now, when it is a
  // group's. `shared`: other projects use it as well.
  memoryOf(session: Session) {
    const own = session.device && { deviceId: session.device.id, path: session.projectPath };
    const chosen = session.memory && { deviceId: session.memory.device, path: session.memory.path };
    const from = chosen ?? own;
    // A session that kept the directory of the project it was in before (see `move`) keeps that one's memory, as it
    // would by itself, unless the project it is in now has a group.
    const kept =
      !chosen && session.nativeRoot
        ? this.database
            .prepare(
              `SELECT project_memory.memory FROM native_roots JOIN project_memory USING (device_id, path_key)
              WHERE native_roots.root = ? AND project_memory.memory IS NOT NULL`,
            )
            .get(session.nativeRoot)?.memory
        : undefined;
    const group =
      (from && this.memoryRow(from.deviceId, from.path)?.memory) ||
      (kept ? String(kept) : undefined);
    if (!group) return undefined;
    const others = this.members(group).filter(
      (member) =>
        !own || member.deviceId !== own.deviceId || pathKey(member.path) !== pathKey(own.path),
    );
    return { directory: memoryDirectory(this.directory, group), shared: others.length > 0 };
  }
  isProject(deviceId: string, path: string) {
    return !!this.database
      .prepare('SELECT 1 FROM projects WHERE device_id = ? AND path_key = ?')
      .get(deviceId, pathKey(path));
  }
  // Makes a folder of a computer one of its projects, with the directory Claude Code is to work in for it; one
  // that is already keeps its place in the list, and its name unless another is given.
  register(device: Device, path: string, name?: string, createdAt = new Date().toISOString()) {
    this.rootFor(device, path);
    const result = this.database
      .prepare(
        `INSERT INTO projects (device_id, path_key, path, device, name, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id, path_key) DO UPDATE SET name = COALESCE(excluded.name, projects.name)`,
      )
      .run(device.id, pathKey(path), path, JSON.stringify(device), name ?? null, createdAt);
    this.preserveReadings(result);
  }
  // The folder and its sessions stay where they are, and so does the directory Claude Code worked in for it: made a
  // project again, it has its memory back.
  unregister(deviceId: string, path: string) {
    const removed = this.database
      .prepare('DELETE FROM projects WHERE device_id = ? AND path_key = ?')
      .run(deviceId, pathKey(path));
    if (!removed.changes) throw new DomainError('not_found', phrase('service:project.notFound'));
  }
  // The computer's projects in the order given; one left out comes after them, as it was made.
  orderProjects(deviceId: string, paths: string[]) {
    const place = this.database.prepare(
      'UPDATE projects SET position = ? WHERE device_id = ? AND path_key = ?',
    );
    this.database.exec('BEGIN');
    try {
      this.database
        .prepare('UPDATE projects SET position = NULL WHERE device_id = ?')
        .run(deviceId);
      paths.forEach((path, index) => place.run(index, deviceId, pathKey(path)));
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  renameProject(deviceId: string, path: string, name: string) {
    const renamed = this.database
      .prepare('UPDATE projects SET name = ? WHERE device_id = ? AND path_key = ?')
      .run(name || null, deviceId, pathKey(path));
    if (!renamed.changes) throw new DomainError('not_found', phrase('service:project.notFound'));
  }

  list(): Session[] {
    return this.database
      .prepare('SELECT metadata, data FROM sessions LEFT JOIN queues ON session_id = id')
      .all()
      .map(listed)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  // Keep only the last two answers used on reconnect, one per query. A rolled-back
  // write also advances total_changes(); data_version covers other connections.
  private lastPresence?: { stamp: StoreStamp; deviceId: string; found: boolean };
  private lastName?: { stamp: StoreStamp; device: string };
  private stamp() {
    if (this.database.isTransaction) return;
    this.stampQuery ??= this.database.prepare(
      'SELECT total_changes() AS local, data_version AS external FROM pragma_data_version',
    );
    const stamp = this.stampQuery.get() as StoreStamp;
    if (this.externalVersion !== stamp.external) {
      // An external rename must survive a subsequent subscription or metadata write.
      this.known.clear();
      this.queues.clear();
      this.names = undefined;
      this.externalVersion = stamp.external;
    }
    return stamp;
  }
  private revision?: { stamp: StoreStamp; id: string; groups: Map<string, boolean> };
  directoryId() {
    const stamp = this.stamp();
    if (!stamp) return;
    // MEMORY.md can change without any database write. Check each visible group once on reconnect.
    if (!this.revision || !sameStamp(stamp, this.revision.stamp)) {
      const groups = new Map<string, boolean>();
      for (const { memory } of this.database
        .prepare(
          'SELECT DISTINCT memory FROM project_memory JOIN projects USING (device_id, path_key) WHERE memory IS NOT NULL',
        )
        .all())
        groups.set(String(memory), overfull(memoryDirectory(this.directory, String(memory))));
      this.revision = { stamp, id: randomUUID(), groups };
    } else {
      for (const [group, full] of this.revision.groups) {
        const current = overfull(memoryDirectory(this.directory, group));
        if (current !== full) {
          this.revision.groups.set(group, current);
          this.revision.id = randomUUID();
        }
      }
    }
    return this.revision.id;
  }
  hasDevice(deviceId: string): boolean {
    const stamp = this.stamp();
    if (this.lastPresence?.deviceId === deviceId && sameStamp(stamp, this.lastPresence.stamp))
      return this.lastPresence.found;
    const found = !!this.database
      .prepare("SELECT 1 FROM sessions WHERE json_extract(metadata, '$.device.id') = ? LIMIT 1")
      .get(deviceId);
    if (stamp) this.lastPresence = { stamp, deviceId, found };
    return found;
  }

  private entry(sessionId: string) {
    this.stamp();
    let entry = this.known.get(sessionId);
    if (!entry) {
      const row = this.database
        .prepare('SELECT metadata, create_request_id FROM sessions WHERE id = ?')
        .get(sessionId);
      if (!row) throw new DomainError('not_found', phrase('service:session.notFound'));
      entry = {
        record: JSON.stringify(sessionSchema.parse(JSON.parse(String(row.metadata)))),
        createRequestId: String(row.create_request_id),
      };
      // A caller can still roll back a rename read through an outer savepoint.
      if (!this.database.isTransaction) this.known.set(sessionId, entry);
    }
    return entry;
  }
  // The caller gets its own copy: what it changes counts once it is saved.
  get(sessionId: string): StoredSession {
    const entry = this.entry(sessionId);
    const store = this;
    return {
      session: queued(JSON.parse(entry.record) as Session, this.readQueue(sessionId)),
      createRequestId: entry.createRequestId,
      get events() {
        return store.events(sessionId);
      },
    };
  }

  private events(sessionId: string, after = 0, before = Number.MAX_SAFE_INTEGER) {
    return this.database
      .prepare(
        'SELECT data FROM events WHERE session_id = ? AND sequence > ? AND sequence < ? ORDER BY sequence',
      )
      .all(sessionId, after, before)
      .map((row) => JSON.parse(String(row.data)) as SessionEvent);
  }
  private runEvents(sessionId: string, runId: string) {
    return this.database
      .prepare('SELECT data FROM events WHERE session_id = ? AND run_id = ? ORDER BY sequence')
      .all(sessionId, runId)
      .map((row) => JSON.parse(String(row.data)) as SessionEvent);
  }
  // Clients keep the history they have read under this name. Whatever rewrites stored events gives it a new one,
  // in the same transaction, so that what they kept is not taken for the history as it is now.
  get historyId() {
    return String(
      this.database.prepare("SELECT value FROM history_meta WHERE key = 'id'").get()!.value,
    );
  }
  private renameHistory() {
    this.database.prepare("UPDATE history_meta SET value = ? WHERE key = 'id'").run(randomUUID());
  }
  // Whether the session still has the event a client holds as its last, recorded when it says.
  holds(sessionId: string, sequence: number, createdAt: string) {
    const row = this.database
      .prepare(
        "SELECT json_extract(data, '$.createdAt') AS at FROM events WHERE session_id = ? AND sequence = ?",
      )
      .get(sessionId, sequence);
    return !!row && String(row.at) === createdAt;
  }
  private lastSequence(sessionId: string) {
    return Number(
      this.database
        .prepare('SELECT COALESCE(MAX(sequence), 0) AS value FROM events WHERE session_id = ?')
        .get(sessionId)!.value,
    );
  }
  hasNativeContext(sessionId: string) {
    return !!this.database
      .prepare(
        "SELECT 1 FROM events WHERE session_id = ? AND json_extract(data, '$.payload.type') = 'native.session' LIMIT 1",
      )
      .get(sessionId);
  }
  // Keep at most one location (or a confirmed miss) per query, never a copy of
  // the payload. Credit only direct writes known to leave a result unchanged.
  // Trigger side effects, external writes, forks and deletions still invalidate it.
  private readings = new Map<
    Reading,
    {
      stamp: StoreStamp;
      sessionId?: string;
      position: { sessionId: string; sequence: number } | null;
    }
  >();
  private preserveReadings(result: StatementResultingChanges, payload?: EventPayload) {
    if (!this.readings.size) return;
    if (payload?.type === 'native.capabilities') this.readings.delete('capabilities');
    if (payload?.type === 'native.metrics') this.readings.delete('metrics');
    if (
      payload?.type === 'native.compact' ||
      (payload?.type === 'native.metrics' && payload.cacheTtl)
    )
      this.readings.delete('cachedTurn');
    for (const held of this.readings.values()) held.stamp.local += Number(result.changes);
  }
  private reading(kind: Reading, sessionId?: string) {
    const stamp = this.stamp();
    const held = this.readings.get(kind);
    const hit =
      held && held.sessionId === sessionId && sameStamp(stamp, held.stamp) ? held : undefined;
    if (hit?.position === null) return;
    const row = hit
      ? this.database
          .prepare('SELECT data FROM events WHERE session_id = ? AND sequence = ?')
          .get(hit.position.sessionId, hit.position.sequence)
      : this.database
          .prepare(readingQuery[kind])
          .get(...(sessionId === undefined ? [] : [sessionId]));
    if (!hit && stamp)
      this.readings.set(kind, {
        stamp,
        sessionId,
        position: row
          ? { sessionId: String(row.session_id), sequence: Number(row.sequence) }
          : null,
      });
    return row ? (JSON.parse(String(row.data)) as SessionEvent) : undefined;
  }
  latestCapabilities() {
    const payload = this.reading('capabilities')?.payload;
    return payload?.type === 'native.capabilities' ? payload : null;
  }
  lastMetrics(sessionId: string) {
    const payload = this.reading('metrics', sessionId)?.payload;
    return payload?.type === 'native.metrics' ? payload : null;
  }
  // A compaction ends the usefulness of the preceding cache reading.
  lastCachedTurn(sessionId: string) {
    const event = this.reading('cachedTurn', sessionId);
    return event?.payload.type === 'native.metrics'
      ? { metrics: event.payload, endedAt: Date.parse(event.createdAt) }
      : null;
  }
  private readQueue(sessionId: string): MessageQueue {
    const cached = !this.database.isTransaction && this.queues.get(sessionId);
    if (cached) return cached;
    const row = this.database
      .prepare('SELECT data FROM queues WHERE session_id = ?')
      .get(sessionId);
    const queue: MessageQueue = row ? JSON.parse(String(row.data)) : { paused: false, items: [] };
    if (!this.database.isTransaction) this.queues.set(sessionId, queue);
    return queue;
  }
  queue(sessionId: string): MessageQueue {
    this.stamp();
    return structuredClone(this.readQueue(sessionId));
  }
  saveQueue(sessionId: string, queue: MessageQueue) {
    const result =
      !queue.items.length && !queue.paused
        ? this.database.prepare('DELETE FROM queues WHERE session_id = ?').run(sessionId)
        : this.database
            .prepare('INSERT OR REPLACE INTO queues VALUES (?, ?)')
            .run(sessionId, JSON.stringify(queue));
    this.preserveReadings(result);
    // The transaction may still roll back. Never cache its uncommitted queue.
    this.queues.delete(sessionId);
  }
  userMessage(sessionId: string, messageId: string) {
    const row = this.database
      .prepare(
        "SELECT data FROM events WHERE session_id = ? AND json_extract(data, '$.payload.messageId') = ? AND json_extract(data, '$.payload.type') = 'message.user' LIMIT 1",
      )
      .get(sessionId, messageId);
    return row ? (JSON.parse(String(row.data)) as SessionEvent) : undefined;
  }
  // A first send was followed by a running status and then its delivery. An additional send
  // went straight to delivery. Only a retry needs to check for an interrupted older write.
  afterMessage(event: SessionEvent): EventPayload[] {
    if (event.payload.type !== 'message.user') return [];
    // Restart closes any older pending sends first. Their outcomes say nothing about this one.
    return this.database
      .prepare(
        `SELECT data FROM events WHERE session_id = ? AND run_id = ? AND sequence > ?
         AND NOT (json_extract(data, '$.payload.type') = 'message.delivery'
           AND json_extract(data, '$.payload.status') IN ('not_sent', 'unconfirmed')
           AND json_extract(data, '$.payload.messageId') <> ?)
         ORDER BY sequence LIMIT 2`,
      )
      .all(event.sessionId, event.runId, event.sequence, event.payload.messageId)
      .map((row) => (JSON.parse(String(row.data)) as SessionEvent).payload);
  }

  // The session's folder becomes a project of its computer unless the session is a plain one.
  create(
    requestId: string,
    title: string,
    projectPath: string,
    device: Device,
    plain = false,
    autoTitle = false,
    input = createInput(device.id, projectPath, title, plain, autoTitle),
  ): Session {
    const existing = this.existingCreate(
      requestId,
      input,
      device.id,
      projectPath,
      title,
      autoTitle,
    );
    if (existing) return existing;
    const now = new Date().toISOString();
    this.database.exec('SAVEPOINT create_session');
    try {
      const session: Session = {
        id: randomUUID(),
        title,
        autoTitle,
        projectPath,
        device,
        nativeRoot: this.rootFor(device, projectPath),
        permissionMode: 'auto',
        model: null,
        effort: null,
        createdAt: now,
        updatedAt: now,
        activeRun: null,
      };
      if (!plain) this.register(device, projectPath);
      const result = this.database
        .prepare('INSERT INTO sessions VALUES (?, ?, ?)')
        .run(session.id, JSON.stringify(session), requestId);
      this.preserveReadings(result);
      this.rememberCreation(session.id, input);
      this.database.exec('RELEASE create_session');
      return session;
    } catch (error) {
      this.database.exec('ROLLBACK TO create_session; RELEASE create_session');
      throw error;
    }
  }

  // A plain session on this server has one directory that is both its project and its native root.
  createOnServer(requestId: string, title: string, device: Device, autoTitle = false): Session {
    const input = JSON.stringify([
      'server.session.create',
      device.id,
      autoTitle ? null : title,
      autoTitle,
    ]);
    const existing = this.created(
      requestId,
      input,
      (session) =>
        session.device?.id === device.id &&
        ((session.autoTitle && autoTitle) || session.title === title),
    );
    if (existing) return existing;
    const root = randomUUID();
    const projectPath = join(this.directory, 'native', root);
    this.database.exec('BEGIN');
    try {
      const result = this.database
        .prepare('INSERT INTO native_roots VALUES (?, ?, ?)')
        .run(device.id, pathKey(projectPath), root);
      this.preserveReadings(result);
      const session = this.create(requestId, title, projectPath, device, true, autoTitle, input);
      this.database.exec('COMMIT');
      return session;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  private rememberCreation(sessionId: string, input: string) {
    const result = this.database
      .prepare('INSERT INTO creation_inputs VALUES (?, ?)')
      .run(sessionId, input);
    this.preserveReadings(result);
  }
  existingCreate(
    requestId: string,
    input: string,
    deviceId: string,
    projectPath: string,
    title: string,
    autoTitle = false,
  ) {
    return this.created(
      requestId,
      input,
      (session) =>
        (!session.device || session.device.id === deviceId) &&
        session.projectPath === projectPath &&
        ((session.autoTitle && autoTitle) || session.title === title),
    );
  }
  created(requestId: string, input: string, legacy: (session: Session) => boolean | undefined) {
    const row = this.database
      .prepare(
        'SELECT metadata, input, data FROM sessions LEFT JOIN creation_inputs ON creation_inputs.session_id = id LEFT JOIN queues ON queues.session_id = id WHERE create_request_id = ?',
      )
      .get(requestId);
    if (!row) return undefined;
    const session = listed(row);
    if (row.input === null ? !legacy(session) : row.input !== input)
      throw new DomainError('request_conflict', phrase('service:request.conflict'));
    return session;
  }
  // Where a fork that stops before this message cuts the history. Only a message that started its run
  // qualifies: cutting at one added mid-run would leave half a run behind.
  forkPoint(sessionId: string, messageId: string) {
    const event = this.userMessage(sessionId, messageId);
    if (!event) throw new DomainError('not_found', phrase('service:message.notFound'));
    if (this.runEvents(sessionId, event.runId)[0]!.sequence !== event.sequence)
      throw new DomainError('fork_point', phrase('service:fork.midRun'));
    return event.sequence;
  }
  // Copies a session and its events before `beforeSequence` under `id`, onto the computer that asked and
  // into its directory there. Without native history to resume, the copy also drops the events that would
  // claim there is one.
  fork(
    requestId: string,
    sourceId: string,
    id: string,
    title: string,
    native: boolean,
    place: { device: Device; projectPath?: string },
    beforeSequence?: number,
    input = JSON.stringify([
      'session.fork',
      sourceId,
      place.device.id,
      title,
      place.projectPath,
      beforeSequence,
    ]),
  ): Session {
    const { queued: _, ...source } = this.get(sourceId).session;
    const now = new Date().toISOString();
    this.database.exec('BEGIN');
    try {
      const session: Session = {
        ...source,
        id,
        title,
        device: place.device,
        projectPath: place.projectPath ?? source.projectPath,
        autoTitle: false,
        // A copy is heard from until it is muted in its turn.
        muted: undefined,
        // Claude Code forks a session beside it, in the directory it works in.
        nativeRoot: native
          ? (source.nativeRoot ?? source.id)
          : this.rootFor(place.device, place.projectPath ?? source.projectPath),
        createdAt: now,
        updatedAt: now,
        activeRun: null,
      };
      const events = this.events(sourceId, 0, beforeSequence).filter(
        ({ payload }) =>
          native || (payload.type !== 'native.session' && payload.type !== 'native.context'),
      );
      // A copy placed in a folder of its own makes it a project; one beside its source is where that is.
      if (place.projectPath) this.register(place.device, place.projectPath);
      this.database
        .prepare('INSERT INTO sessions VALUES (?, ?, ?)')
        .run(id, JSON.stringify(session), requestId);
      this.rememberCreation(id, input);
      const insert = this.database.prepare('INSERT INTO events VALUES (?, ?, ?, ?)');
      events.forEach((event, index) => {
        const payload =
          'nativeSessionId' in event.payload
            ? { ...event.payload, nativeSessionId: id }
            : event.payload;
        const copy: SessionEvent = { ...event, sessionId: id, sequence: index + 1, payload };
        insert.run(id, copy.sequence, copy.runId, JSON.stringify(copy));
      });
      this.database.exec('COMMIT');
      return session;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  snapshot(sessionId: string, afterSequence = 0): SessionSnapshot {
    const { session } = this.get(sessionId);
    if (afterSequence > this.lastSequence(sessionId))
      throw new DomainError('invalid_cursor', phrase('service:history.resumeCursor'));
    return { session, events: this.events(sessionId, afterSequence) };
  }

  private fitsHistoryPage(sessionId: string, after: number, last: number) {
    // Merged histories have holes. A wide gap may still fit, so probe the sequence
    // index for the first excess event before reading any event sizes.
    if (
      last - after > pageEvents &&
      this.database
        .prepare('SELECT 1 FROM events WHERE session_id = ? AND sequence > ? LIMIT 1 OFFSET ?')
        .get(sessionId, after, pageEvents)
    )
      return false;
    const size = this.database
      .prepare(
        'SELECT COUNT(*) AS count, COALESCE(SUM(octet_length(data)), 0) AS bytes FROM events WHERE session_id = ? AND sequence > ?',
      )
      .get(sessionId, after)!;
    return Number(size.count) <= pageEvents && Number(size.bytes) <= pageBytes;
  }

  private historyRuns(sessionId: string, lower: number, upper: number) {
    // Grouping is cheaper on short ranges, where every event may be needed.
    if (upper - lower - 1 <= pageEvents)
      return this.database
        .prepare(
          `SELECT run_id, MIN(sequence) AS first FROM events
           WHERE session_id = ? AND sequence > ? AND sequence < ?
           GROUP BY run_id ORDER BY first DESC`,
        )
        .all(sessionId, lower, upper);
    // Walk backwards, yielding only the first event of each run in this range.
    // The events_run index checks for predecessors even when runs interleave.
    return this.database
      .prepare(
        `SELECT e.run_id, e.sequence AS first FROM events e
         WHERE e.session_id = ? AND e.sequence > ? AND e.sequence < ?
           AND NOT EXISTS (
             SELECT 1 FROM events p WHERE p.session_id = e.session_id AND p.run_id = e.run_id
               AND p.sequence > ? AND p.sequence < e.sequence
           )
         ORDER BY e.sequence DESC`,
      )
      .iterate(sessionId, lower, upper, lower);
  }

  history(
    sessionId: string,
    requestId: string,
    afterSequence = 0,
    beforeSequence?: number,
    // An earlier page stops here: the client holds what is at or before it.
    lower = 0,
  ): HistoryPage {
    const { session } = this.get(sessionId);
    const last = this.lastSequence(sessionId);
    if (afterSequence > last || (beforeSequence !== undefined && beforeSequence > last + 1))
      throw new DomainError('invalid_cursor', phrase('service:history.cursor'));
    if (afterSequence > 0 && this.fitsHistoryPage(sessionId, afterSequence, last)) {
      const events = this.events(sessionId, afterSequence);
      return {
        session,
        requestId,
        mode: 'append',
        events,
        firstSequence: events[0]?.sequence ?? 0,
        lastSequence: last,
        hasEarlier: false,
      };
    }
    // Keep a complete run together: a single unusually large run may exceed the soft page budget.
    const upper = beforeSequence ?? last + 1;
    const sizeOf = this.database.prepare(
      `SELECT COUNT(*) AS count, SUM(octet_length(data)) AS bytes
       FROM events WHERE session_id = ? AND run_id = ? AND sequence > ? AND sequence < ?`,
    );
    let first = 0,
      count = 0,
      bytes = 0;
    for (const group of this.historyRuns(sessionId, lower, upper)) {
      // The sole run is included regardless of size. Avoid scanning it a second time.
      if (!first && group.first === lower + 1) {
        first = Number(group.first);
        break;
      }
      const size = sizeOf.get(sessionId, group.run_id, lower, upper)!;
      if (
        first &&
        (count + Number(size.count) > pageEvents || bytes + Number(size.bytes) > pageBytes)
      )
        break;
      first = Number(group.first);
      count += Number(size.count);
      bytes += Number(size.bytes);
      if (count >= pageEvents || bytes >= pageBytes) break;
    }
    const events = first ? this.events(sessionId, first - 1, beforeSequence) : [];
    return {
      session,
      requestId,
      mode: beforeSequence === undefined ? 'replace' : 'prepend',
      events,
      firstSequence: first,
      lastSequence: events.at(-1)?.sequence ?? 0,
      // Numbers are not consecutive in history that was merged, so the first of a session need not be 1.
      hasEarlier:
        !!first &&
        !!this.database
          .prepare(
            'SELECT 1 FROM events WHERE session_id = ? AND sequence > ? AND sequence < ? LIMIT 1',
          )
          .get(sessionId, lower, first),
    };
  }

  // `createdAt` is given for what happened before it is recorded, such as a terminal's turns.
  append(
    sessionId: string,
    runId: string,
    payload: EventPayload,
    createdAt = new Date().toISOString(),
  ): SessionEvent {
    return this.appendBatch(sessionId, runId, [payload], { createdAt }).events[0];
  }
  // The next native input can also consume a one-time notice about a move or a shell change.
  // Commit that change with the input, its delivery intent and the run that owns it.
  appendBatch(
    sessionId: string,
    runId: string,
    payloads: EventPayload[],
    {
      createdAt = new Date().toISOString(),
      noticeFor,
      queued,
    }: { createdAt?: string; noticeFor?: string; queued?: string } = {},
  ) {
    const { session } = this.get(sessionId);
    this.database.exec('BEGIN');
    try {
      const message = payloads.find((item) => item.type === 'message.user');
      const notice =
        noticeFor && message && !slashCommand(message.text)
          ? this.updateNotice(session, noticeFor)
          : '';
      // A submitted draft and its history change hands in the same commit. An idle add may
      // submit immediately, without ever being saved in the queue.
      if (queued && message?.messageId === queued) {
        const queue = this.readQueue(sessionId);
        const items = queue.items.filter((item) => item.id !== queued);
        if (items.length !== queue.items.length)
          this.saveQueue(sessionId, { items, paused: queue.paused && !!items.length });
      }
      let sequence = this.lastSequence(sessionId);
      const insert = this.database.prepare('INSERT INTO events VALUES (?, ?, ?, ?)');
      const events = payloads.map((payload): SessionEvent => {
        const event = { sessionId, runId, sequence: ++sequence, createdAt, payload };
        const result = insert.run(sessionId, sequence, runId, JSON.stringify(event));
        this.preserveReadings(result, payload);
        if (!stateReadings.has(payload.type)) session.updatedAt = createdAt;
        if (payload.type === 'run.status')
          session.activeRun = terminalStatuses.has(payload.status)
            ? null
            : {
                id: runId,
                status: payload.status,
                connectionId: payload.connectionId,
                ...(payload.surface ? { surface: payload.surface } : {}),
                ...(payload.waiting ? { waiting: payload.waiting } : {}),
                ...(payload.activity ? { activity: payload.activity } : {}),
                ...(payload.holder ? { holder: payload.holder } : {}),
              };
        return event;
      });
      this.save(session);
      this.database.exec('COMMIT');
      return { events, notice };
    } catch (error) {
      this.known.delete(sessionId);
      if (this.database.isTransaction) this.database.exec('ROLLBACK');
      throw error;
    }
  }

  delete(sessionId: string): void {
    const { session } = this.get(sessionId);
    if (session.activeRun)
      throw new DomainError('run_active', phrase('service:session.deleteRunActive'));
    this.database.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    this.known.delete(sessionId);
    this.queues.delete(sessionId);
  }
  configure(
    sessionId: string,
    permissionMode: PermissionMode,
    model?: string | null,
    effort?: Effort | null,
  ) {
    const { session } = this.get(sessionId);
    if (session.activeRun)
      throw new DomainError('run_active', phrase('service:session.modeRunActive'));
    setMode(session, permissionMode);
    if (model !== undefined) session.model = model;
    if (effort !== undefined) session.effort = effort;
    session.updatedAt = new Date().toISOString();
    this.save(session);
    return session;
  }
  // The mode Claude Code went into by itself during a run (see `native.mode`), kept for the turns that follow.
  adoptMode(sessionId: string, permissionMode: PermissionMode) {
    const { session } = this.get(sessionId);
    if (session.permissionMode === permissionMode) return session;
    setMode(session, permissionMode);
    session.updatedAt = new Date().toISOString();
    this.save(session);
    return session;
  }
  // Points the session at a directory on a computer, which may be another one than it was on, and makes the
  // directory a project there. What Claude knows of either changes with the next message: `notice`.
  move(sessionId: string, projectPath: string, device: Device) {
    const { session } = this.get(sessionId);
    if (session.activeRun)
      throw new DomainError('run_active', phrase('service:session.projectRunActive'));
    this.register(device, projectPath);
    if (session.projectPath === projectPath && session.device?.id === device.id) return session;
    session.projectPath = projectPath;
    session.device = device;
    // Claude Code finds a session's history only in the directory it works in, so one with history stays there.
    if (!this.hasNativeContext(sessionId)) session.nativeRoot = this.rootFor(device, projectPath);
    session.updatedAt = new Date().toISOString();
    this.save(session);
    return session;
  }
  // Points a project of a computer at another directory there. Its sessions move with it, and so does the
  // directory Claude Code works in for it, unless the other directory has one already. A directory that is a
  // project already takes the moved one in, keeping its own name if it has one.
  moveProject(from: string, to: string, device: Device) {
    const sessions = this.list();
    const members = sessions.filter(
      (session) =>
        pathKey(session.projectPath) === pathKey(from) &&
        // Before computers were told apart they were all Windows ones, and one of them takes those over.
        (session.device ? session.device.id === device.id : platformOf(device) === 'win32'),
    );
    if (members.some((session) => session.activeRun))
      throw new DomainError('run_active', phrase('service:project.moveRunActive'));
    this.database.exec('BEGIN');
    try {
      this.database
        .prepare(
          'UPDATE OR IGNORE native_roots SET path_key = ? WHERE device_id = ? AND path_key = ?',
        )
        .run(pathKey(to), device.id, pathKey(from));
      // Its memory goes along too, and so do the sessions that chose it.
      this.database
        .prepare(
          'UPDATE OR IGNORE project_memory SET path_key = ? WHERE device_id = ? AND path_key = ?',
        )
        .run(pathKey(to), device.id, pathKey(from));
      // Broadcast members in their original order, then other sessions that chose this memory.
      // A member can be in both sets; the move below supplies its final state.
      const changed = new Map(members.map((session) => [session.id, session]));
      for (const session of sessions)
        if (
          session.memory?.device === device.id &&
          session.memory.path !== to &&
          pathKey(session.memory.path) === pathKey(from)
        ) {
          session.memory = { device: device.id, path: to };
          this.save(session);
          changed.set(session.id, session);
        }
      // The project's row moves where it is, and so keeps its place among projects made in the same moment. Into a
      // folder that is a project already, it joins that one, which takes its name if it has none.
      if (pathKey(to) !== pathKey(from) && this.isProject(device.id, to)) {
        this.database
          .prepare(
            `UPDATE projects SET name = COALESCE(name,
            (SELECT name FROM projects WHERE device_id = ? AND path_key = ?)) WHERE device_id = ? AND path_key = ?`,
          )
          .run(device.id, pathKey(from), device.id, pathKey(to));
        this.database
          .prepare('DELETE FROM projects WHERE device_id = ? AND path_key = ?')
          .run(device.id, pathKey(from));
      } else
        this.database
          .prepare(
            'UPDATE projects SET path_key = ?, path = ? WHERE device_id = ? AND path_key = ?',
          )
          .run(pathKey(to), to, device.id, pathKey(from));
      this.register(device, to);
      for (const { id } of members) changed.set(id, this.move(id, to, device));
      this.database.exec('COMMIT');
      return [...changed.values()];
    } catch (error) {
      // Sessions outside the project may have changed their memory reference too.
      this.known.clear();
      if (this.database.isTransaction) this.database.exec('ROLLBACK');
      throw error;
    }
  }
  // The directory Claude Code works in for a directory of a computer: one for each project, shared by its
  // sessions. A session without a project has a folder of its own there, and so a directory of its own here.
  private rootFor(device: Device, path: string) {
    const key = pathKey(path);
    const result = this.database
      .prepare('INSERT OR IGNORE INTO native_roots VALUES (?, ?, ?)')
      .run(device.id, key, randomUUID());
    this.preserveReadings(result);
    const row = this.database
      .prepare('SELECT root FROM native_roots WHERE device_id = ? AND path_key = ?')
      .get(device.id, key)!;
    return String(row.root);
  }
  // A session from before computers were told apart becomes that of the first one to use it, where it is, its
  // folder a project there as it would have been made one had the session had a computer (see `seedProjects`).
  claim(sessionId: string, device: Device) {
    const { session } = this.get(sessionId);
    if (session.device) return session;
    session.device = device;
    if (!plainFolder.test(session.projectPath)) this.register(device, session.projectPath);
    if (session.prompt) {
      session.prompt.device ??= device.id;
      if (session.prompt.told) session.prompt.told.device ??= device.id;
    }
    this.save(session);
    return session;
  }
  // A computer goes by the name it last signed in with, in every session that is on it and in its projects.
  named(device: Device) {
    const record = JSON.stringify(device);
    const stamp = this.stamp();
    if (this.lastName?.device === record && sameStamp(stamp, this.lastName.stamp)) return [];
    let changed: Session[] = [];
    this.database.exec('SAVEPOINT name_device');
    try {
      this.database
        .prepare('UPDATE projects SET device = ? WHERE device_id = ? AND device <> ?')
        .run(record, device.id, record);
      changed = this.database
        .prepare(
          `SELECT metadata, data FROM sessions LEFT JOIN queues ON session_id = id WHERE json_extract(metadata, '$.device.id') = ?
          AND json_extract(metadata, '$.device.name') IS NOT ?`,
        )
        .all(device.id, device.name)
        .map(listed)
        .filter((session) => session.device?.name !== device.name)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const session of changed) {
        session.device = device;
        this.save(session);
      }
      this.database.exec('RELEASE name_device');
    } catch (error) {
      for (const session of changed) this.known.delete(session.id);
      if (this.database.isTransaction)
        this.database.exec('ROLLBACK TO name_device; RELEASE name_device');
      throw error;
    }
    // Only cache the check against its original snapshot, and never a pending rename.
    if (stamp) this.lastName = { stamp, device: record };
    else for (const session of changed) this.known.delete(session.id);
    return changed;
  }
  // How Claude's commands run on a computer: the shells its SSH service last said it has, and the one of them the
  // user prefers, if any. A computer not heard from since has the one its system always has.
  execution(deviceId: string | undefined, platform: DevicePlatform): Execution {
    const row = deviceId
      ? this.database
          .prepare('SELECT shells, preferred FROM device_shells WHERE device_id = ?')
          .get(deviceId)
      : undefined;
    const said: DeviceShell[] = row ? JSON.parse(String(row.shells)) : [];
    const shells = said.length ? said : [systemShell(platform)];
    const shell = row?.preferred as DeviceShell | null | undefined;
    return { platform, shells, ...(shell && shells.includes(shell) ? { shell } : {}) };
  }
  equip(deviceId: string, shells: DeviceShell[]) {
    this.database
      .prepare(
        `INSERT INTO device_shells VALUES (?, ?, NULL) ON CONFLICT(device_id)
        DO UPDATE SET shells = excluded.shells WHERE device_shells.shells <> excluded.shells`,
      )
      .run(deviceId, JSON.stringify(shells));
  }
  prefer(deviceId: string, shell: DeviceShell | null) {
    this.database
      .prepare(
        "INSERT INTO device_shells VALUES (?, '[]', ?) ON CONFLICT(device_id) DO UPDATE SET preferred = excluded.preferred",
      )
      .run(deviceId, shell);
  }
  // Stable, lowercase ASCII device prefix for Claude Code MCP server names (`<deviceKey>-<mcpName>`).
  // Assigned once per device ID and persisted forever so renaming a computer or connecting another computer
  // with the same name never invalidates Claude Code's per-server permission rules.
  mcpKey(device: Pick<Device, 'id' | 'name'>): string {
    const existing = this.database
      .prepare('SELECT mcp_key FROM device_mcp_keys WHERE device_id = ?')
      .get(device.id);
    if (existing) return String(existing.mcp_key);
    const slug = device.name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 16)
      .replace(/-+$/g, '');
    const cleanId = device.id.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const tail =
      cleanId.length >= 6
        ? cleanId.slice(0, 6)
        : createHash('sha256').update(device.id).digest('hex').slice(0, 6);
    // When a computer's hostname contains no ASCII letters/digits (e.g. pure CJK), prefix with
    // `pc-` so humans and Claude still recognize the prefix as a computer rather than bare hex.
    const fallbackKey = `pc-${tail}`;
    const candidates: string[] = [slug || fallbackKey];
    if (slug) {
      const prefix = slug.slice(0, 9).replace(/-+$/g, '');
      candidates.push(prefix ? `${prefix}-${tail}` : fallbackKey);
    }
    const taken = this.database.prepare('SELECT 1 FROM device_mcp_keys WHERE mcp_key = ?');
    const insert = this.database.prepare(
      'INSERT OR IGNORE INTO device_mcp_keys (device_id, mcp_key) VALUES (?, ?)',
    );
    const trySave = (candidate: string): string | undefined => {
      if (taken.get(candidate)) return undefined;
      insert.run(device.id, candidate);
      const saved = this.database
        .prepare('SELECT mcp_key FROM device_mcp_keys WHERE device_id = ?')
        .get(device.id);
      return saved ? String(saved.mcp_key) : undefined;
    };
    for (const candidate of candidates) {
      const saved = trySave(candidate);
      if (saved) return saved;
    }
    for (let attempt = 0; ; attempt++) {
      const fallback = `pc-${createHash('sha256').update(`${device.id}\0${attempt}`).digest('hex').slice(0, 12)}`;
      const saved = trySave(fallback);
      if (saved) return saved;
    }
  }
  // The names of the user's computers the service has met or the user named, by ID (see device-names.ts).
  private names?: Map<string, DeviceName>;
  deviceNames(): Map<string, DeviceName> {
    this.names ??= new Map(
      this.database
        .prepare('SELECT device_id, hostname, alias, host FROM device_names')
        .all()
        .map((row) => [
          String(row.device_id),
          {
            hostname: String(row.hostname),
            ...(row.alias ? { alias: String(row.alias) } : {}),
            ...(row.host ? { host: String(row.host) } : {}),
          },
        ]),
    );
    return this.names;
  }
  // A computer connected, under the name it gives itself: that name is kept as it said it, and the first time the
  // computer is given the host name sessions reach it by from then on. Both the label and the original
  // hostname are visible to clients, including when only the latter changes.
  seeDevice(device: Pick<Device, 'id' | 'name'>): boolean {
    const before = this.deviceNames().get(device.id);
    if (before?.host && before.hostname === device.name) return false;
    const taken: string[] = [];
    if (!before?.host) {
      for (const [id, entry] of this.deviceNames()) {
        if (id === device.id) continue;
        if (entry.host) taken.push(entry.host);
        taken.push(entry.hostname.toLowerCase());
        if (entry.alias) taken.push(entry.alias.toLowerCase());
      }
    }
    this.database
      .prepare(
        `INSERT INTO device_names (device_id, hostname, host) VALUES (?, ?, ?)
        ON CONFLICT (device_id) DO UPDATE SET hostname = excluded.hostname,
          host = COALESCE(device_names.host, excluded.host)`,
      )
      .run(device.id, device.name, before?.host ?? deviceHost(device, taken));
    this.names = undefined;
    // The first identity frame follows ready. If named() already checked the same directory
    // and this was the only write, assigning an SSH host cannot change projects or sessions.
    // Keep the revision only for that exact snapshot. Triggers and other writers invalidate it.
    const revision = this.revision;
    if (
      !before &&
      revision &&
      this.lastName?.device === JSON.stringify(device) &&
      sameStamp(this.lastName.stamp, revision.stamp)
    ) {
      const after = this.stamp();
      if (
        after &&
        after.external === revision.stamp.external &&
        after.local === revision.stamp.local + 1
      )
        revision.stamp = after;
    }
    return !before || before.hostname !== device.name;
  }
  // The user names one of their computers, `known` as a record has it where the service has not met it since it
  // kept names; an empty name, or its own host name, gives it back that. A name is one computer's alone: no other is
  // called so, nor has it as its host name or the host name sessions reach it by. What the service calls it now.
  renameDevice(
    device: Pick<Device, 'id' | 'name'>,
    name: string,
    others: Pick<Device, 'id' | 'name'>[],
  ) {
    const names = this.deviceNames();
    const hostname = names.get(device.id)?.hostname ?? device.name;
    const alias = name.trim() && name.trim() !== hostname ? name.trim() : null;
    if (alias) {
      const lower = alias.toLowerCase();
      const called = [
        // "device" and the SSH shell selectors always route to their original targets.
        ...hostVariants('device'),
        ...[...names].flatMap(([id, entry]) =>
          id === device.id
            ? []
            : [entry.alias, entry.hostname, ...(entry.host ? hostVariants(entry.host) : [])],
        ),
        ...others.filter((other) => other.id !== device.id).map((other) => other.name),
      ];
      if (called.some((other) => other?.toLowerCase() === lower))
        throw new DomainError('name_taken', phrase('service:device.nameTaken', { name: alias }));
    }
    this.database
      .prepare(
        `INSERT INTO device_names (device_id, hostname, alias) VALUES (?, ?, ?)
        ON CONFLICT (device_id) DO UPDATE SET alias = excluded.alias`,
      )
      .run(device.id, hostname, alias);
    this.names = undefined;
    return alias ?? hostname;
  }
  // A prompt from before shells were named in it names, from its first run on, those its computer has then.
  private nameShells(session: Session) {
    const said = session.prompt;
    if (!said || said.shells) return;
    const { shells, shell } = this.execution(said.device, said.platform ?? 'win32');
    said.shells = shells;
    if (shell) said.shell = shell;
    this.save(session);
  }
  // Claude Code dispatches slash commands from the first word of the prompt. Keep any pending
  // change to the session's project or device for the next regular message.
  nativePrompt(sessionId: string, server: string, text: string) {
    if (slashCommand(text)) return text.trimStart();
    return this.notice(sessionId, server) + text;
  }
  // The text that tells Claude what its system prompt no longer has right, to go in front of the user's next
  // message: a project directory or a computer other than the one it knows, from the prompt or from an earlier
  // notice, or other shells, or another one the user prefers. It is given out once. `server` is the device ID of
  // the sessions the service itself owns, whose project is on this server.
  notice(sessionId: string, server: string) {
    const { session } = this.get(sessionId);
    const notice = this.updateNotice(session, server);
    if (notice) this.save(session);
    return notice;
  }
  private updateNotice(session: Session, server: string) {
    const said = session.prompt;
    if (!said || said.compacted) return '';
    this.nameShells(session);
    const known = said.told ?? said;
    const device = session.device?.id;
    const platform = platformOf(session.device);
    const execution = this.execution(device, platform);
    const here = device === server;
    const wasHere = known.device === server;
    // A notice from before shells were named in one is told again. The server has no shells to tell of.
    const sameShells = !!known.shells && known.shells.join() === execution.shells.join();
    const samePreference = here || (sameShells && known.shell === execution.shell);
    if (known.projectPath === session.projectPath && known.device === device && samePreference)
      return '';
    said.told = {
      projectPath: session.projectPath,
      device,
      platform,
      shells: execution.shells,
      ...(execution.shell ? { shell: execution.shell } : {}),
    };
    const paths = `The project directory is now ${JSON.stringify(session.projectPath)} (it was ${JSON.stringify(known.projectPath)}).`;
    if (here)
      return wasHere
        ? `[CC Desk Tunnel: the user moved this session to another project on this server. ${paths} From now on use the new directory as the project directory, in place of the one given earlier.]\n\n`
        : `[CC Desk Tunnel: the user moved this session to a project on this server. ${paths} From now on work on it here with your own tools: this session has no computer of its own, so device names none. What the earlier computer had is not here unless you find it here.]\n\n`;
    if (wasHere)
      return `[CC Desk Tunnel: the user moved this session to a project on one of their computers, ${JSON.stringify(session.device!.name)}, which is from now on this session's own computer, the device. ${paths} From now on: ${deviceSection(session.projectPath, execution).join(' ')}]\n\n`;
    const terms = deviceTerms(execution, session.projectPath);
    // The prompt's account of scripts and command lines holds for one system, its shells and the one preferred.
    const scripts =
      (known.platform ?? 'win32') === platform && samePreference
        ? ''
        : ` This replaces what was said of scripts and command lines: ${terms.script} ${terms.command}`;
    if (known.device !== device)
      return `[CC Desk Tunnel: the user now continues this session from another of their computers, ${JSON.stringify(session.device!.name)}. From now on the device is that computer: ${terms.name}. ${paths} What the earlier computer had, its files, paths and running processes, is not on this one unless you find it there.${scripts}]\n\n`;
    if (known.projectPath !== session.projectPath)
      return `[CC Desk Tunnel: the user moved this session to another project on the device. ${paths} From now on use the new directory as the project directory, in place of the one given earlier.${scripts}]\n\n`;
    const change = !sameShells
      ? 'the shells the device runs scripts in changed.'
      : execution.shell
        ? `the user now prefers ${execution.shell === 'bash' ? 'Git Bash' : 'PowerShell'} for scripts on the device.`
        : 'the user no longer prefers a shell for scripts on the device.';
    return `[CC Desk Tunnel: ${change}${scripts}]\n\n`;
  }
  // What the system prompt of a run says. A prompt that changes costs the whole conversation's prompt cache,
  // so it stays what it first was — through moves and other shells, which `notice` tells Claude of — until a
  // compaction, which rewrites everything after the prompt anyway; the run after that says what is current.
  promptValues(sessionId: string): { projectPath: string; execution: Execution } {
    const { session } = this.get(sessionId);
    const said = session.prompt;
    if (said && !said.compacted) {
      this.nameShells(session);
      return {
        projectPath: said.projectPath,
        execution: {
          platform: said.platform ?? 'win32',
          shells: said.shells!,
          ...(said.shell ? { shell: said.shell } : {}),
        },
      };
    }
    const platform = platformOf(session.device);
    const execution = this.execution(session.device?.id, platform);
    session.prompt = {
      projectPath: session.projectPath,
      device: session.device?.id,
      platform,
      shells: execution.shells,
      ...(execution.shell ? { shell: execution.shell } : {}),
    };
    this.save(session);
    return { projectPath: session.projectPath, execution };
  }
  compacted(sessionId: string) {
    const { session } = this.get(sessionId);
    if (!session.prompt || session.prompt.compacted) return;
    session.prompt.compacted = true;
    this.save(session);
  }
  rename(sessionId: string, title: string) {
    const { session } = this.get(sessionId);
    if (session.activeRun)
      throw new DomainError('run_active', phrase('service:session.renameRunActive'));
    session.title = title;
    session.autoTitle = false;
    session.updatedAt = new Date().toISOString();
    this.save(session);
    return session;
  }
  mute(sessionId: string, muted: boolean) {
    const { session } = this.get(sessionId);
    if (muted) session.muted = true;
    else delete session.muted;
    this.save(session);
    return session;
  }
  // The title the CLI gives the session: one it wrote itself, or (`byUser`) one the user gave it there, after which the
  // title is automatic no more. Unlike a rename from a window, it comes while the session runs.
  renameNative(sessionId: string, title: string, byUser = false) {
    const { session } = this.get(sessionId);
    session.title = title;
    if (byUser) session.autoTitle = false;
    this.save(session);
    return session;
  }
  private save(session: Session) {
    // What is queued is read from the queue each time, never kept with the session.
    const { queued: _, ...kept } = session;
    const record = JSON.stringify(kept);
    const result = this.database
      .prepare('UPDATE sessions SET metadata = ? WHERE id = ?')
      .run(record, session.id);
    this.preserveReadings(result);
    const entry = this.known.get(session.id);
    if (entry) entry.record = record;
  }
  close() {
    this.database.close();
  }
}
