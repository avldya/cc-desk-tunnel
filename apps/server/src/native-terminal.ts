import { spawn as spawnPty } from 'node-pty';
import type { IPty } from 'node-pty';
import type { Session, TerminalActivity } from '@cc-desk-tunnel/protocol';
import type { ClaudeOptions } from './claude.ts';
import { cliDefaults, givenTitle, sshPath } from './claude.ts';
import { DomainError } from './errors.ts';
import { phrase } from '@cc-desk-tunnel/i18n';
import { sessionPrompt } from './session-prompt.ts';
import type { SessionMcpPrompt } from './session-prompt.ts';
import type { Execution } from './device-terms.ts';
import type { SshConnection } from './tunnel.ts';
import { readFileSync } from 'node:fs';
import { expendable } from './memory.ts';
import headless from '@xterm/headless';
import serialize from '@xterm/addon-serialize';

// node-pty takes a plain string map, while a process environment may hold undefined entries.
export function definedEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

export function terminalEnvironment(
  options: ClaudeOptions,
  inherited: NodeJS.ProcessEnv = process.env,
  ssh?: SshConnection,
): Record<string, string> {
  const env = { ...cliDefaults, ...definedEnvironment(inherited) };
  // Reuse the private provider configuration as a normal CLI process environment.
  if (options.settingsPath) {
    const settings = JSON.parse(readFileSync(options.settingsPath, 'utf8'));
    if (settings.env && typeof settings.env === 'object')
      for (const [key, value] of Object.entries(settings.env))
        if (typeof value === 'string') env[key] = value;
  }
  const result: Record<string, string> = {
    ...env,
    ...options.environment,
    ...sshPath(ssh, inherited.PATH),
    TERM: 'xterm-256color',
  };
  // The CLI reports what started it from these. A terminal runs the interactive CLI and must never pass for an SDK
  // process, whatever this process inherited.
  for (const name of Object.keys(result))
    if (name === 'CLAUDE_CODE_ENTRYPOINT' || name.startsWith('CLAUDE_AGENT_SDK_'))
      delete result[name];
  return result;
}

type TerminalProcess = Pick<
  IPty,
  'onData' | 'onExit' | 'write' | 'resize' | 'pause' | 'resume' | 'kill' | 'pid'
>;
export type TerminalSpawner = (
  file: string,
  args: string[],
  options: { cwd: string; cols: number; rows: number; env: Record<string, string>; name: string },
) => TerminalProcess;

// A terminal works in the same native session as its session's chat runs: it resumes it, or creates it under the
// session's ID when there is none yet. `settingsPath` replaces the provider's settings, with the terminal's hooks
// added to them.
export function terminalArguments(
  options: ClaudeOptions,
  session: Session,
  {
    resume,
    settingsPath,
    mcpConfigPath,
    mcpPrompt,
    execution,
    memoryShared,
  }: {
    resume: boolean;
    settingsPath: string;
    mcpConfigPath?: string;
    mcpPrompt?: SessionMcpPrompt;
    execution?: Execution;
    // The memory the settings name is shared with other projects (see `SessionStore.memoryOf`).
    memoryShared?: boolean;
  },
) {
  return [
    resume ? '--resume' : '--session-id',
    session.id,
    // A session the user named before its first run starts by that name (see `givenTitle`).
    ...(!resume && givenTitle(session) ? [`--name=${session.title}`] : []),
    '--permission-mode',
    session.permissionMode === 'default' ? 'manual' : session.permissionMode,
    '--append-system-prompt',
    sessionPrompt(
      session.projectPath,
      session.id,
      execution,
      options.help,
      mcpPrompt,
      memoryShared,
    ),
    ...((session.model ?? options.model) ? ['--model', session.model ?? options.model!] : []),
    ...(session.effort ? ['--effort', session.effort] : []),
    '--settings',
    settingsPath,
    // Device-local MCP servers coexist with server-side MCPs (never pass --strict-mcp-config).
    ...(mcpConfigPath ? ['--mcp-config', mcpConfigPath] : []),
  ];
}

// What a client may have switched on for the screen it showed before; cleared before another screen is drawn.
const RESET =
  '\x1b[?25h\x1b[?2004l\x1b[?1004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1l\x1b[<u\x1b[>4;0m' +
  '\x1b[?1049l\x1b[0m\x1b[H\x1b[2J\x1b[3J';
// Output is gathered for this long, or up to this much, before it is sent: a CLI redraws its screen in many small
// writes, and one frame for them all is one message, one relay and one render instead of many. VS Code's terminal
// gathers its output the same way.
const GATHER_MS = 5;
const GATHER_LIMIT = 16384;
const PAUSE_BYTES = 128 * 1024;
const RESUME_BYTES = 32 * 1024;
const ACK_IDLE_MS = 30_000;
// Keyboard modes a CLI may switch on that the screen model does not keep: the kitty keyboard protocol and xterm's
// modifyOtherKeys.
const KEYBOARD = /\x1b\[>(\d+)u|\x1b\[<\d*u|\x1b\[>4;(\d+)m/g;

// OSC 7501, the Program Status Protocol (CLI 2.1.295 and later): the CLI asks the terminal whether it shows a
// program's status, and once answered reports each change of what it is doing. The service answers for the terminal
// and reads the reports; the question does not reach the client's terminal, the reports do, for one that shows them.
const PROGRAM_STATUS = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const STATUS_ASKED = /\x1b\]7501;\?(?:\x07|\x1b\\)/g;
const STATUS_SHOWN = '\x1b]7501;?\x1b\\';
// What a report says the CLI is doing: working on a turn, waiting for the user to allow a tool or answer a question,
// or neither (done, stopped, failed, or out of its sign-in). A dialog of its own says nothing of the turn. Only the
// conversation's own report counts; one with an id is a subagent's or a task's.
export function programStatus(report: string): TerminalActivity | undefined {
  const fields = new Map(
    report.split(':').map((field) => {
      const at = field.indexOf('=');
      return at < 0 ? [field, ''] : [field.slice(0, at), field.slice(at + 1)];
    }),
  );
  if (fields.get('app') !== 'claude-code' || fields.has('id')) return undefined;
  switch (fields.get('state')) {
    case 'working':
      return 'working';
    case 'blocked':
      return ['permission', 'question'].includes(fields.get('kind') ?? '')
        ? 'waiting'
        : fields.get('kind') === 'auth'
          ? 'idle'
          : undefined;
    case 'done':
    case 'idle':
    case 'error':
      return 'idle';
  }
}

// A terminal that keeps running while no client shows it (`screen`) also writes its output to a screen model. A client
// that attaches gets the current screen first, then the live output; one that stops acknowledging for 30 s is
// detached and the CLI goes on. Without a screen the terminal ends then. The screen model, the snapshot and the modes
// it restores follow jiangan-code/cc-desk-tunnel.
export class NativeTerminal {
  process: TerminalProcess;
  outstanding = 0;
  paused = false;
  attached = true;
  exited = false;
  closing = false;
  closed: Promise<void>;
  private resolveClosed!: () => void;
  private killTimer?: ReturnType<typeof setTimeout>;
  private ackTimer?: ReturnType<typeof setTimeout>;
  private finishExit?: () => void;
  private gathered = '';
  private flushing = false;
  private gatherTimer?: ReturnType<typeof setTimeout>;
  private cols: number;
  private rows: number;
  private data: (text: string, bytes: number) => void;
  private detached?: () => void;
  private screen?: InstanceType<typeof headless.Terminal>;
  private serializer?: InstanceType<typeof serialize.SerializeAddon>;
  // The window title the CLI last set, which the screen's content does not hold.
  private title?: string;
  // Output that arrived while the screen was being captured for an attach; it follows the capture.
  private pending?: string[];
  private cancelSnapshot?: () => void;
  private kitty = 0;
  private otherKeys = 0;
  private status?: (activity: TerminalActivity) => void;
  private statusTail = '';
  private reported?: TerminalActivity;
  private promptReads = new Set<() => void>();
  private submission: Promise<void> = Promise.resolve();
  constructor(
    file: string,
    args: string[],
    options: {
      cwd: string;
      cols: number;
      rows: number;
      env: Record<string, string>;
      // Keep a screen model, and on a client's 30 s of silence call `detached` instead of ending.
      screen?: { detached: () => void };
      // Told what the CLI reports it is doing, as it changes (see `programStatus`).
      status?: (activity: TerminalActivity) => void;
    },
    data: (text: string, bytes: number) => void,
    exit: (code: number | null) => void | Promise<void>,
    spawn: TerminalSpawner = spawnPty,
  ) {
    const { screen, status, ...spawnOptions } = options;
    this.status = status;
    this.cols = options.cols;
    this.rows = options.rows;
    this.data = data;
    this.closed = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });
    if (screen) {
      this.detached = screen.detached;
      this.screen = new headless.Terminal({
        cols: options.cols,
        rows: options.rows,
        scrollback: 1000,
        allowProposedApi: true,
      });
      this.serializer = new serialize.SerializeAddon();
      this.screen.loadAddon(this.serializer);
      this.screen.onTitleChange((title) => (this.title = title));
    }
    this.process = spawn(file, args, { ...spawnOptions, name: 'xterm-256color' });
    expendable(this.process.pid);
    this.process.onData((data) => {
      if (this.exited || this.closing) return;
      const text = this.status ? this.programStatus(data) : data;
      if (this.screen) {
        this.screen.write(text);
        for (const [, kitty, otherKeys] of text.matchAll(KEYBOARD)) {
          if (otherKeys !== undefined) this.otherKeys = Number(otherKeys);
          else this.kitty = kitty === undefined ? 0 : Number(kitty);
        }
      }
      if (this.pending) this.pending.push(text);
      else if (this.attached) this.gather(text);
    });
    this.process.onExit(({ exitCode }) => {
      this.exited = true;
      this.cancelSnapshot?.();
      this.cancelSnapshot = undefined;
      this.pending = undefined;
      if (process.platform === 'linux') {
        try {
          process.kill(-this.process.pid, 'SIGKILL');
        } catch {}
      }
      clearTimeout(this.killTimer);
      for (const finish of this.promptReads) finish();
      this.screen?.dispose();
      // What the end leads to may take a while, such as recording what the terminal added; closing waits for it.
      this.finishExit = () => {
        this.finishExit = undefined;
        this.paused = false;
        clearTimeout(this.ackTimer);
        void Promise.resolve()
          .then(() => exit(exitCode))
          .catch(() => {})
          .finally(() => this.resolveClosed());
      };
      // A final PTY read can itself span several windows. Queue terminal.closed after its last frame.
      this.flush();
    });
  }
  // Answers the CLI's question of OSC 7501 and reads its reports, a report cut at a chunk's end with the next chunk.
  private programStatus(text: string) {
    const scanned = this.statusTail + text;
    let end = 0;
    for (const match of scanned.matchAll(PROGRAM_STATUS)) {
      end = match.index + match[0].length;
      if (match[1] === '?') {
        this.process.write(STATUS_SHOWN);
        continue;
      }
      const activity = programStatus(match[1]);
      if (activity && activity !== this.reported) {
        this.reported = activity;
        this.status!(activity);
      }
    }
    const open = scanned.lastIndexOf('\x1b]7501;');
    this.statusTail = open >= end ? scanned.slice(open, open + 4096) : '';
    return text.replace(STATUS_ASKED, '');
  }
  private gather(text: string) {
    this.gathered += text;
    if (this.paused) return;
    if (this.gathered.length >= GATHER_LIMIT) this.flush();
    else this.gatherTimer ??= setTimeout(() => this.flush(), GATHER_MS);
  }
  private waitForAck() {
    clearTimeout(this.ackTimer);
    this.ackTimer = setTimeout(() => {
      this.detach();
      // Report an undelivered tail even if the child has just exited. The owner
      // must see a stalled terminal before the exit continuation runs.
      if (this.screen) this.detached?.();
      else if (!this.exited && !this.closing) void this.close();
    }, ACK_IDLE_MS);
  }
  private flush() {
    if (this.flushing) return;
    clearTimeout(this.gatherTimer);
    this.gatherTimer = undefined;
    // A PTY read or a restored screen can exceed the entire window. Keep its unsent suffix
    // ahead of any later output, and never charge a partial UTF-8 character to a frame.
    this.flushing = true;
    try {
      while (this.gathered) {
        const text = this.gathered;
        let end = Math.min(GATHER_LIMIT, text.length);
        const last = text.charCodeAt(end - 1);
        if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
        const chunk = text.slice(0, end);
        const bytes = Buffer.byteLength(chunk, 'utf8');
        if (this.outstanding + bytes > PAUSE_BYTES) break;
        this.gathered = text.slice(end);
        this.outstanding += bytes;
        this.data(chunk, bytes);
      }
    } finally {
      this.flushing = false;
    }
    if (this.exited && !this.gathered) this.finishExit?.();
    else if (this.gathered || this.outstanding >= PAUSE_BYTES) {
      if (!this.paused) {
        this.paused = true;
        this.waitForAck();
        if (!this.exited && !this.closing) this.process.pause();
      }
    } else if (this.paused) {
      this.paused = false;
      clearTimeout(this.ackTimer);
      if (!this.closing && !this.exited) this.process.resume();
    }
  }
  // The CLI runs on unwatched: its output only updates the screen model.
  detach() {
    this.attached = false;
    this.pending = undefined;
    this.cancelSnapshot?.();
    this.cancelSnapshot = undefined;
    clearTimeout(this.gatherTimer);
    this.gatherTimer = undefined;
    this.gathered = '';
    this.outstanding = 0;
    clearTimeout(this.ackTimer);
    if (this.paused) {
      this.paused = false;
      if (!this.closing && !this.exited) this.process.resume();
    }
    this.finishExit?.();
  }
  // Shows the terminal to a client at its size: the current screen, drawn on a cleared one, then the live output.
  async attach(cols: number, rows: number) {
    const screen = this.screen;
    if (!screen || this.exited || this.closing) return;
    this.detach();
    this.resize(cols, rows);
    const later: string[] = [];
    this.pending = later;
    const keyboard =
      (this.kitty ? `\x1b[>${this.kitty}u` : '') +
      (this.otherKeys ? `\x1b[>4;${this.otherKeys}m` : '');
    // Capture inside the write callback. Before an await continuation runs, xterm can
    // already have parsed the writes in 'later', which would replay them twice.
    await new Promise<void>((resolve, reject) => {
      this.cancelSnapshot = resolve;
      screen.write('', () => {
        if (this.pending !== later || this.exited || this.closing) return resolve();
        this.cancelSnapshot = undefined;
        this.pending = undefined;
        try {
          this.gathered = this.snapshot(screen, keyboard) + later.join('');
          this.attached = true;
          this.flush();
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
  }
  private snapshot(screen: InstanceType<typeof headless.Terminal>, keyboard: string) {
    const core = (
      screen as unknown as {
        _core?: {
          coreService?: { isCursorHidden?: boolean };
          coreMouseService?: { activeEncoding?: string };
        };
      }
    )._core;
    return (
      RESET +
      this.serializer!.serialize({ scrollback: 1000 }) +
      (core?.coreMouseService?.activeEncoding === 'SGR' ? '\x1b[?1006h' : '') +
      keyboard +
      (core?.coreService?.isCursorHidden ? '\x1b[?25l' : '') +
      // A window that showed something else meanwhile, such as that it was reconnecting, is named again.
      (this.title === undefined ? '' : `\x1b]0;${this.title}\x07`)
    );
  }
  write(text: string) {
    if (!this.exited && !this.closing) this.process.write(text);
  }
  // Text entered as a person at the terminal would, then Enter: a line as typed, several lines, tabs or a long text as a
  // terminal pastes them, which is how the CLI takes in pasted text. Control characters are left out, lest one end the
  // pasting or act as a key. Enter follows a moment later, once the CLI took the text in.
  submit(text: string, check = () => {}) {
    const submit = this.submission.then(async () => {
      const writable = () => {
        check();
        if (this.closing || this.exited)
          throw new DomainError('terminal_inactive', phrase('service:terminal.ended'));
        if (this.reported === 'waiting')
          throw new DomainError('terminal_waiting', phrase('service:terminal.waiting'));
      };
      // Check the screen after the preceding submission has finished. A queued send may now face a menu or a draft.
      writable();
      if (this.screen && (await this.atPrompt()) === false)
        throw new DomainError('terminal_unready', phrase('service:terminal.unready'));
      writable();
      // A leading ! switches the CLI to shell mode. Check after removing control characters.
      const clean = text
        .replace(/\r\n?/g, '\n')
        .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
        .replace(/^!/, ' !');
      this.write(/[\n\t]/.test(clean) || clean.length > 200 ? `\x1b[200~${clean}\x1b[201~` : clean);
      await new Promise((resolve) => setTimeout(resolve, 150));
      writable();
      // Our text can now occupy the prompt; Enter must still belong to the input field.
      if (this.screen && (await this.atPrompt(false)) === false)
        throw new DomainError('terminal_unready', phrase('service:terminal.unready'));
      writable();
      this.write('\r');
    });
    this.submission = submit.catch(() => {});
    return submit;
  }
  // Whether the CLI shows its prompt, empty, so that what is entered goes to it, as CLI 2.1.346 draws it: the input
  // between two rules across the screen, the session's name at the right of the upper one if it has a name, its first
  // line begun with ❯ and nothing typed, a dimmed hint aside. A menu, a picker, a search, the transcript or the shell's
  // ! take the prompt's place, and what is entered goes to them: the model picker sets the model on Enter. The CLI
  // does not report these. Without a screen model it is not known.
  async atPrompt(requireEmpty = true): Promise<boolean | undefined> {
    const screen = this.screen;
    if (!screen || this.exited || this.closing) return undefined;
    await new Promise<void>((resolve) => {
      const finish = () => {
        this.promptReads.delete(finish);
        resolve();
      };
      this.promptReads.add(finish);
      screen.write('', finish);
    });
    if (this.exited || this.closing) return undefined;
    const buffer = screen.buffer.active;
    const cell = buffer.getNullCell();
    const lines: string[] = [];
    for (let y = buffer.viewportY; y < buffer.viewportY + screen.rows; y++) {
      const line = buffer.getLine(y);
      let text = '';
      for (let x = 0; line && x < screen.cols; x++) {
        const at = line.getCell(x, cell);
        if (at && !at.isDim()) text += at.getChars() || ' ';
      }
      lines.push(text.trimEnd());
    }
    const rules = lines.flatMap((line, at) =>
      line.length >= screen.cols / 2 && /^─+(?: .+ ─+)?$/.test(line) ? [at] : [],
    );
    const [top, bottom] = rules.slice(-2);
    if (top === undefined || bottom === undefined || bottom - top < 2) return false;
    const [first = '', ...more] = lines.slice(top + 1, bottom);
    return (
      /^❯(\s|$)/.test(first) &&
      (!requireEmpty || (!first.slice(1).trim() && more.every((line) => !line.trim())))
    );
  }
  resize(cols: number, rows: number) {
    if (!this.exited && !this.closing && (this.cols !== cols || this.rows !== rows)) {
      this.cols = cols;
      this.rows = rows;
      this.process.resize(cols, rows);
      this.screen?.resize(cols, rows);
    }
  }
  acknowledge(bytes: number) {
    // After a detach, acknowledgments of what was sent before it may still arrive; they count for nothing.
    if (bytes > this.outstanding && this.screen) return;
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.outstanding)
      throw new Error('Invalid terminal acknowledgment');
    this.outstanding -= bytes;
    if (this.paused) {
      this.waitForAck();
      if (this.outstanding < RESUME_BYTES) this.flush();
    }
  }
  close() {
    if (this.exited || this.closing) return this.closed;
    this.flush();
    this.closing = true;
    if (!this.gathered) clearTimeout(this.ackTimer);
    if (this.paused) this.process.resume();
    // forkpty starts a separate process group; clean descendants as well as the foreground CLI.
    try {
      if (process.platform === 'linux') process.kill(-this.process.pid, 'SIGTERM');
      else this.process.kill();
    } catch {
      try {
        this.process.kill();
      } catch {}
    }
    this.killTimer = setTimeout(() => {
      try {
        if (process.platform === 'linux') process.kill(-this.process.pid, 'SIGKILL');
        else this.process.kill();
      } catch {}
    }, 2000);
    return this.closed;
  }
}
