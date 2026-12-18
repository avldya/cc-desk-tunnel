------------------------------ MODULE Protocol ------------------------------
\* The checker compares the two policy sets below with the public Zod command
\* union and supplies the actual browser allowlist from web-commands.ts.
CONSTANT ActualBrowser
DesktopOnly == {"account.login","account.token","account.code","account.cancel","account.logout",
  "account.apiKey","account.apiKey.remove","account.use","identity.update",
  "claude.versions.get","claude.versions.install","claude.versions.remove","claude.versions.use",
  "project.memory.link","project.memory.unlink","session.memory","session.mcp","bg.restart","bg.rm",
  "settings.get","settings.update","compaction.update","device.shell","device.rename","instructions.get",
  "instructions.update","service.update.check","service.update.install","project.move",
  "project.add","project.remove","project.rename","project.order","session.move","session.fork","terminal.open",
  "web.certificate.get","web.certificate.set","web.certificate.reset"}
BrowserPolicy == {"server.session.create","session.create","session.subscribe","session.history",
  "queue.add","queue.remove","queue.move","queue.send","queue.resume","bg.log","bg.stop",
  "session.status","session.stats","session.rename","session.delete","session.configure",
  "session.mute","session.compact","message.send","run.cancel","run.continue","run.task.stop",
  "terminal.close","terminal.send","run.task.background","approval.reply","approval.hold","usage.summary","usage.query",
  "quota.watch","presence","account.status","compaction.get","plugin.enable","plugin.configure",
  "plugin.try","plugin.log","web.settings.get","web.settings.update","web.sessions.revoke",
  "web.totp.setup","web.totp.enable","web.totp.disable"}
RPC == DesktopOnly \cup BrowserPolicy
VARIABLES peer, command, dispatched
vars == <<peer,command,dispatched>>
Init == /\ peer = "first" /\ command = "none" /\ dispatched = FALSE
SignIn(as) == /\ peer = "first" /\ command = "none" /\ peer' = as /\ UNCHANGED <<command,dispatched>>
Close == /\ peer' = "first" /\ command' = "none" /\ dispatched' = FALSE
Receive(c) == /\ command' = c /\ UNCHANGED peer
              /\ dispatched' = (peer = "desktop" \/ (peer = "browser" /\ c \in ActualBrowser))
Next == Close \/ (\E p \in {"browser","desktop","files","carrier"} : SignIn(p))
        \/ \E c \in RPC : Receive(c)
Spec == Init /\ [][Next]_vars
Policy == dispatched <=> (command \in RPC /\
           (peer = "desktop" \/ (peer = "browser" /\ command \in BrowserPolicy)))
=============================================================================
