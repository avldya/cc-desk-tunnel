# CC Desk Tunnel 状态机与 TLA+ 验证

本次审计以 `f05240b` 为基线。服务协议版本为 32。最容易遗漏的转换来自两个入口对同一资源的操作，例如关闭服务与排队中的插件调用，以及断线后的旧回调与新窗口的终端接管。模型把这些动作放进同一状态空间，让 TLC 尝试所有可达顺序。

## 从指令找到实现

控制协议有 **58 个带请求 ID 的命令、16 个独立客户端帧、35 种服务端消息和 27 种会话事件**。其中 34 个命令进入浏览器允许列表。检查脚本将命令集合与实际 Zod 契约逐项比较，并将浏览器模型的实测配置与服务端允许列表比较。命令预算按连接计算，持久化消息和会话创建另有跨连接的幂等规则。[协议契约](../packages/protocol/src/index.ts) · [命令入口](../apps/server/src/server.ts) · [浏览器权限](../apps/server/src/web-commands.ts)

| 指令或事件 | 前置状态、转换及可观察结果 | 对应模型或实现 |
| --- | --- | --- |
| `auth`、`web.auth`、`tunnel.carrier`、`files.attach` | 首帧决定连接用途。认证或版本检查失败则关闭。承载及文件连接移出业务广播集合，所属控制连接关闭时回收。 | Protocol、Connections、WebAccess |
| `device`、`tunnel.credentials`、`leave`、心跳、断线、宽限期到时 | 每条控制连接绑定一个设备。探测成功后设备门切换通道。最后一个连接意外离线时，已有运行可在宽限期内恢复。主动离开或宽限期耗尽则回收。服务端自有会话另有固定设备。 | Connections、Lifecycle |
| `forward.offer`、`forward.answer`、`mcp.offer` | 执行端提交完整转发表或 MCP 服务清单。转发申请可能被拒、超时、离线或获准。服务端收到监听结果后才能报告端口已开。 | Forward、McpHub |
| `web.activity`、Web 登录、退出、会话查询 | 活动延长空闲期限。有效期、撤销和关闭影响后续控制帧。读取登录请求体后再次核对 Web 入口配置。 | WebAccess |
| `web.settings.get/update`、`web.sessions.revoke`、`web.totp.setup/enable/disable`、`web.certificate.get/set/reset` | 域名或路径切换使旧登录失效。两步验证从待验证到启用，验证器变更撤销其他登录。证书管理只接受桌面命令。关闭 Web 断开连接，已有 Cookie 的有效期仍按原规则计算。 | WebAccess、Protocol；[证书](../apps/server/src/web-certificate.ts) |
| `session.create`、`server.session.create`、`session.fork` | 创建或复制原生与镜像会话，归属目标设备。相同创建意图重试返回已有会话，冲突返回错误。分叉可指定首条用户消息作为截点。 | Store、Admission、RequestCache |
| `project.add/remove/rename/move`、`session.move/rename/delete/configure/mute`、`device.shell` | 项目按设备和路径区分。项目迁移同时提交目录注册、原生根与成员会话。活动运行和终端限制变更。静音可在运行中切换。Shell 偏好在设备支持的集合内生效。 | Store、Admission；[会话存储](../apps/server/src/store.ts) |
| `message.send`、`run.continue`、`session.compact`、空闲压缩定时器 | 空闲会话占用运行名额。原生运行可追加消息。终端占用、变更、升级、账号切换及容量决定能否启动。消息从提交到交给 SDK，再到收到回执；中断保留可确认的最后状态。 | Admission、Delivery、Recovery |
| `approval.reply/hold`、`run.cancel`、`run.task.stop/background`、原生回执 | 按运行和审批 ID 路由。首个有效回答生效。继续等待撤销倒计时。任务后台化与结束由 SDK 报告。取消、定时拒绝、问题回答和计划确认走不同分支。 | Delivery、Admission；[倒计时](../apps/server/src/approval-countdown.ts) |
| `terminal.open/close/input/resize/ack`、终端输出与退出 | 打开、接管、快照渲染、确认字节和脱离各自有时序。接管改变所有者，输入、尺寸和回执检查连接及终端 ID。高水位暂停 PTY，收到回执后恢复；超时脱离或关闭。 | TerminalHandoff、Connections、Admission；[PTY](../apps/server/src/native-terminal.ts) |
| `session.subscribe/history`、`session.history.next/cancel`、快照与增量 | 选择会话替换订阅。游标与历史版本不符则重置。大页按窗口发送，取消、超时、切换会话和断线结算当前请求。 | ClientHistory；[服务端投递](../apps/server/src/history-delivery.ts) · [客户端](../apps/desktop/src/client.ts) |
| `session.status/stats`、`usage.summary/query`、`quota.watch`、`presence` | 原生运行可直接刷新状态；独立读取需要占用状态读名额。统计查询读镜像，额度订阅与当前观看会话保存在连接上，影响采样和插件通知。 | Admission、Protocol；[额度](../apps/server/src/native-controls.ts) · [统计](../apps/server/src/usage.ts) |
| `account.status/login/code/token/cancel/logout` | 登录请求创建原生进程，回填、取消、超时、退出影响状态。生成的令牌只发往发起连接。不同窗口可以协助完成登录。账号写入与原生工作互斥。 | AccountLogin、Admission |
| `settings.get/update`、`instructions.get/update`、`compaction.get/update` | 设置写回后读取新值。全局指令按读取时的内容版本更新，冲突要求重新读取。压缩设置变化撤销旧计时器并按近期使用记录重新排期。 | Instructions、Admission；[设置](../apps/server/src/native-settings.ts) · [压缩](../apps/server/src/idle-compaction.ts) |
| `plugin.enable/configure/try/log`、钩子、超时、文件监听 | 插件发现、配置完整、开关和事件匹配决定自动执行。手动试跑有独立语义。已接纳的调用进入运行或等待队列，完成、失败、超时及关闭均须结算。读日志可显式清空。 | PluginQueue；[插件实现](../apps/server/src/plugins.ts) |
| `service.update.check/install`、清理、下载、校验、重启 | 检查可产生无更新、手动升级、可安装或失败。安装中阻止新工作，强制安装允许已有工作被重启中断。候选版本启动失败三次后回退到镜像程序。 | Admission、Release、Lifecycle |

## 服务协议之外的入口

| 入口与状态 | 查实现的位置 |
| --- | --- |
| 桌面连接配置、登录窗口、本机组件、控制桥、证书固定、执行通道和重连。连接 ID 与窗口生命周期决定哪一个异步结果仍有效。 | [桌面主进程](../apps/desktop/electron/main.cjs) · [配置与连接](../apps/desktop/electron/connections.cjs) · [控制桥](../apps/desktop/electron/proxy-bridge.mjs) |
| Electron 主进程有 80 个通过字面量登记的 IPC 入口。文件面板、剪贴板、项目、计划任务、更新、代理、MCP 与窗口操作均可通过索引定位到处理函数。 | [源码索引脚本](inventory.mjs) · [渲染进程桥](../apps/desktop/electron/preload.cjs) |
| 历史缓存、草稿、离线与重连、片段合并、问答、计划与工具状态、后台任务、搜索和翻页。信息来自 SQLite 镜像、IndexedDB、本机设置及 SDK 事件。 | [客户端](../apps/desktop/src/client.ts) · [历史缓存](../apps/desktop/src/historyCache.ts) · [会话投影](../apps/desktop/src/transcript.ts) · [任务投影](../packages/protocol/src/tasks.ts) |
| 桌面计划任务经历加载、到期、暂不可发、已发、错过和失败。改规则和删除期间，晚到的发送结果只能更新原来的进度记录。手动运行和定时触发共享同一条在途记录。 | [计划任务](../apps/desktop/src/schedules.ts) · [Schedules](Schedules.tla) |
| 文件列表、选择、打开 SFTP、递归扫描、冲突策略、断点续传、取消与清理。文件面板的传输与会话的聊天运行有独立生命周期。 | [文件面板主进程](../apps/desktop/electron/files.mjs) · [服务端文件通道](../apps/server/src/files.ts) · [FileCopy](FileCopy.tla) |
| 本机 MCP 配置和启停、共享端点选主、借用前握手、独立本机回退、上游重连与关闭。进程可各自本地回退，共享端点只有一个持有者。 | [共享端点](../apps/desktop/electron/mcp-hub-shared.mjs) · [上游](../apps/desktop/electron/mcp-upstream.mjs) · [McpHub](McpHub.tla) |
| CLI 的登录、服务器选择、配置、更新、在线守护、会话创建与接管。程序化入口有 status、tell、wait、logs、stop、approve、deny、answer、mute、unmute 和打印模式。forward 与 mcp 各有自己的配置命令。 | [CLI 分派](../apps/cli/src/main.mjs) · [运行跟随](../apps/cli/src/agent.mjs) · [在线重连](../apps/cli/src/online.mjs) · [转发](../apps/cli/src/forward.mjs) · [MCP](../apps/cli/src/mcp.mjs) |
| ACP 的 initialize、session/new、load、close、set_mode、set_config_option、prompt、cancel，以及向宿主发出的权限询问、增量结果和终止原因。 | [ACP 分派与事件翻译](../apps/cli/src/acp.mjs) |
| 安装、打包、升级、配置换代、备份恢复、客户端自更新、运行版本选择及进程退出。平台安装器、Shell 和 CI 中还存在独立分支。 | [部署管理](../deploy/manage.sh) · [镜像启动](../deploy/docker/entrypoint.sh) · [服务启动](../apps/server/src/main.ts) · [客户端升级](../apps/desktop/electron/service-upgrade.mjs) · [发布](../scripts/release.mjs) |

从仓库根目录运行以下命令可列出协议的每个名字，或者定位更细的分支。默认索引覆盖 259 个 Git 跟踪的产品与构建脚本文件。JS/TS 使用 TypeScript AST，记录条件及两侧位置、switch、异步等待、事件、赋值和典型状态写入。Shell、PowerShell、Python 和工作流使用文本规则。行号随工作树重新计算。一个分支可能只是输入格式判断，多个模块也可能共同实现一台状态机。

```sh
node formal/inventory.mjs --protocol
node formal/inventory.mjs
node formal/inventory.mjs apps/server/src/server.ts
node formal/inventory.mjs apps/desktop/electron/main.cjs
node formal/inventory.mjs --all
```

## 模型与已检查的性质

下面以一个原生会话为例。两扇窗口可能同时操作同一会话，账号和升级状态又由所有会话共享，所以单看会话的 `running` 字段无法判断下一条指令能否执行。

```mermaid
stateDiagram-v2
    state "空闲" as Idle
    state "原生运行" as Running
    state "等待审批" as Waiting
    state "终端启动中" as Opening
    state "终端已有所有者" as Attached
    state "终端等待重连" as Detached
    state "原生会话变更" as Changing
    [*] --> Idle
    Idle --> Running: 发送、继续或压缩获准
    Running --> Waiting: 原生权限请求
    Waiting --> Running: 最后一项审批结算
    Running --> Idle: 完成、取消或失败
    Waiting --> Idle: 运行结束
    Idle --> Opening: 终端获准并预占名额
    Opening --> Attached: 原生进程就绪
    Opening --> Idle: 启动失败
    Attached --> Detached: 断线或输出回执超时
    Detached --> Attached: 宽限期内重连
    Detached --> Idle: 超时且进程退出
    Attached --> Idle: 关闭且进程退出
    Idle --> Changing: 原生改名、删除或分叉
    Changing --> Idle: 改名或分叉完成，或变更失败
    Changing --> [*]: 删除成功
```

下表的状态数是各模型的可达状态数。独立模型的计数相加为 **6,700**，各模型的 TLC 搜索队列最终均为零。不同域的交互仅在同一模型显式写出时受到该次检查，例如 Admission 同时包含两组会话资源、账号和升级。

| 模型 | 有限域与性质 | 可达状态 |
| --- | --- | ---: |
| [Admission](Admission.tla) | 2 会话、2 名额。会话与终端互斥，账号变更独占，强制或普通升级后禁止新增工作。已有运行可继续改变活动状态。 | 172 |
| [Protocol](Protocol.tla) | 58 个 RPC 在握手、桌面、浏览器、文件、承载连接之间的分派；与代码中的 34 个浏览器允许项核对。 | 295 |
| [Connections](Connections.tla) | 2 连接、2 设备。成员归属唯一，离线宽限与终端所有权一致。 | 512 |
| [TerminalHandoff](TerminalHandoff.tla) | 3 个异步渲染票据，交叉接管和迟到快照只能发布到当前附件。 | 32 |
| [Delivery](Delivery.tla) | 2 条消息、2 个审批。只有已交付的输入能被确认，关闭后没有待决项，最终审批结果不可改写。为用两个审批覆盖封顶后的拒绝，模型把阈值缩为 1；产品值为 3。 | 1,904 |
| [Recovery](Recovery.tla) | 2 条消息、2 项工具；恢复任一步可再次崩溃。已收到的回执和已完成工具保留，未确认和未知保留不确定性。 | 2,086 |
| [ClientHistory](ClientHistory.tla) | 2 个会话，5 个历史块，4 个块的窗口。只应用当前页，断线结算请求，重新连接不会自动重发。 | 233 |
| [RequestCache](RequestCache.tla) | 3 个 ID、2 个输入、1 个在途名额与 1 个已完成缓存位。已完成记录被淘汰时仍能找到在途请求。 | 37 |
| [Store](Store.tla) | 2 个项目成员及 2 种创建输入；项目注册、成员和缓存一起切换，改名不改变原始创建意图。 | 40 |
| [AccountLogin](AccountLogin.tla) | 2 个连接。发起者、填码者和令牌接收者分别建模；取消后不能交付令牌。 | 100 |
| [WebAccess](WebAccess.tla) | 2 个浏览器。登录提交时入口仍有效，两步验证的同一时段不能重复发放登录，撤销后会话失效。关闭套接字的网络握手抽象为失去业务访问资格。 | 160 |
| [Instructions](Instructions.tla) | 2 个编辑器和 2 个非空内容；版本不同的写入必须报告冲突并保留当前内容。 | 151 |
| [PluginQueue](PluginQueue.tla) | 3 个调用、1 个运行位、1 个排队位。关闭结算等待者；已运行的子进程最终退出时，队列最终排空。 | 101 |
| [Lifecycle](Lifecycle.tla) | 两次异步绑定、关闭和一个更新检查。绑定返回或失败、关闭回调获得调度后，监听资源最终释放，已停止的检查不再通知。 | 28 |
| [Release](Release.tla) | 一个候选版本、三次启动预算。只发布校验通过的候选；回退镜像启动成功不能重置失败候选的计数。 | 58 |
| [Schedules](Schedules.tla) | 1 个计划 ID、2 种规则及删除、重建、迟到结果。删除项不会由旧结果重新创建。 | 32 |
| [McpHub](McpHub.tla) | 2 个进程。共享端点持有者唯一；本地运行上游需要相应角色，已关闭实例不接受旧代回调。假定操作系统的独占绑定成立。 | 369 |
| [FileCopy](FileCopy.tla) | 源长 0–2，目标缺失或长 0–2。检查覆盖、跳过、续传、取消与失败结算。成功复制要求目标存在且长度一致；等长续传沿用产品对已有前缀的信任。 | 258 |
| [Forward](Forward.tla) | 2 个候选客户端、1 个转发申请。只有当前被询问者可答复，获准且收到监听报告才能返回 open。 | 132 |

## 已确认并修复的问题

| 原先可能发生的结果 | 修复后的行为与证据 |
| --- | --- |
| 插件正在执行时关闭，排队试跑的 Promise 永久悬挂，服务会一直等待。 | 关闭时逐个结算队列里的调用，晚到的试跑不会启动。有旧配置反例和实际插件进程的回归测试。[旧模型配置](baseline/PluginQueue.cfg) · [测试](../apps/server/test/plugins.test.ts) |
| 同一连接改登记另一设备后，第一台设备可能仍被判为在线。终端接管重叠时，过期快照可能发往后来的窗口或收到无效缓冲。 | 身份在连接内固定；同身份重报无副作用。渲染完成时检查本次缓冲身份，脱离和进程退出使旧快照失效。[服务测试](../apps/server/test/server.test.ts) · [PTY 测试](../apps/server/test/native-terminal.test.ts) |
| 通道关闭恰逢端口绑定时，旧监听可能残留，旧设备门的迟到清理可能删除重连设备的目录。 | 关闭等待绑定结算，并在新一代门可使用目录之前完成旧目录的清理；从等待队列交给承载时再检查流量名额。[通道测试](../apps/server/test/tunnel.test.ts) |
| 升级或账号改动过程中，继续运行、后台压缩、新终端或原生变更有路径仍能获准。账号填码还可能改变生成令牌的接收连接。 | 新工作在共同入口检查状态，保留已有工作的停止与应答。账号模块加载后重新判断占用，退出期间持有占用标记，令牌绑定发起连接。[分派实现](../apps/server/src/server.ts) · [Admission](Admission.tla) · [AccountLogin](AccountLogin.tla) |
| 缓存溢出可能淘汰仍在执行的请求。原始创建输入与当前标题、目录或设备混用，重连后的幂等判断会出错。 | 分开限制在途和已完成记录，缓存保存输入摘要。创建与分叉的原始输入随会话事务保存，分叉中的同 ID 请求共享结果。自动标题的占位文本允许随语言变化。旧库缺少原始输入时只能比较现有可用字段。[存储](../apps/server/src/store.ts) · [重试测试](../apps/server/test/move.test.ts) |
| 项目移动中间失败可能只移动部分会话；SDK 过早返回回执可能把尚未交给它的消息记为送达。 | 整个项目移动放在 SQLite 事务内，回滚时清除受影响的内存缓存；只接受已交付消息的回执。[项目回滚测试](../apps/server/test/move.test.ts) · [输入测试](../apps/server/test/native-input.test.ts) |
| 登录请求读体期间更换 Web 入口仍可能按旧条件签发会话。更新检查关闭后仍可能启动或回调；回退启动可能重置坏版本的失败次数。 | 签发前检查配置身份；关闭会取消定时器及下载请求；只有实际从版本目录启动的程序才能清零启动计数。[Web 入口](../apps/server/src/web-access.ts) · [更新测试](../apps/server/test/updates.test.ts) · [启动确认](../apps/server/src/main.ts) |
| 定时任务删除或改期后旧发送仍可能写回进度，手动与自动发送也可能重叠。 | 用本次进度对象判定结果归属，合并同一进度上的并发发送，订阅变更优先于迟到的首次读取。[计划任务](../apps/desktop/src/schedules.ts) · [桌面用例](../apps/desktop/test/app.spec.ts) |
| 复制零字节文件时可能报告成功但未创建或截断目标。递归链接、取消期间取得的 SFTP 会话及失败的中转文件也缺少完整收尾。 | 区分目标缺失与等长续传，识别祖先目录循环，回收迟到的会话和失败时的中转文件，校验目录创建结果。[文件实现](../apps/desktop/electron/files.mjs) · [文件测试](../apps/desktop/test-main/files.test.mjs) |

## 复查

本次使用 Node 24、Java 21 和官方 TLC 2.19。先安装仓库锁定的依赖，再将官方发布包中的 `tla2tools.jar` 路径作为参数。检查器在临时目录运行，首先要求旧的插件模型检出指定反例，然后要求当前目录中的每份配置通过，任一步不符即以非零状态退出。[官方发布包与校验值](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4) · [TLC 工具说明](https://lamport.azurewebsites.net/tla/tools.html)

```sh
node formal/check.mjs /path/to/tla2tools.jar
```

旧插件模型的最短反例沿着“初始 → A 运行 → B 排队 → 服务关闭”经过四个状态。最后一个状态中队列已空，B 仍在等待。代码回归测试在产品的 8 个运行位上提交 10 个试跑，验证前 8 个结束、后 2 个结算且没有启动。

本次实现验证在 Windows 上进行。Node 报告 1,085 项通过、85 项跳过、零失败；运行命令另排除了名称含 `through crafted host-key requests` 的 SSH 构造报文用例。Edge 的 5 项定向用例覆盖定时任务、三种消息交付状态及重连后不重发。TypeScript 检查、格式检查及桌面生产构建通过。

模型把网络字节、SQL 引擎、SDK、操作系统和外部升级程序的内部行为抽象为成功、失败或中断。活性检查另依赖模型声明的公平调度条件。分支索引可定位尚未独立形式化的界面、脚本和第三方交互。现有验证没有建立从整个 TypeScript、Electron 和 Shell 实现到模型的精化证明，也不能据此断言项目中再无逻辑缺陷。
