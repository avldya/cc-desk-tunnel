# 上游终端、定时任务与部署的交互验证

本次将个人分支 `b97b9cf` 与上游 `54785e9` 合并。两边的共同祖先是 `173f9ee`。本次上游有 21 个提交，协议号为 33，桌面包版本标为 0.3.25。此前的验证记录见[上一版报告](README_v3.md)。

| 实现入口与状态变化 | 本次检查 |
| --- | --- |
| [终端输入](../apps/server/src/native-terminal.ts) | [TerminalDispatch](TerminalDispatch.tla) 复用 TerminalCommands 的终端 ID、活动状态、关闭及发送动作。在发送排队后切到菜单或输入草稿会阻止写入。已写入文字后若切到菜单或等待审批，延迟的回车也会被拒绝。取消、到期或被新计时器取代的空闲压缩请求无法继续写入。 |
| [定时任务](../apps/desktop/src/schedules.ts) | [ScheduleTerminal](ScheduleTerminal.tla) 复用 Schedules 的改期、删除和结果归属规则，区分普通消息与终端输入。调度时忙碌的会话延后，服务端处理消息时再次判断输入界面。 |
| [ACP](../apps/cli/src/acp.mjs) | [AcpTerminal](AcpTerminal.tla) 将 AcpSession 的单会话队列连接到普通运行和两代终端。终端被替换时旧回复失效。关闭后进行中和排队的请求均结算。 |
| [终端记录](../apps/server/src/server.ts)和[通知](../apps/server/src/service-events.ts) | [TerminalTurn](TerminalTurn.tla) 检查完成事件与记录读入的先后关系，覆盖等待用户、超时、同批下一轮开始和静音或前台状态。真实实现最多等待记录 3 秒，模型将等待缩为两个计时步。 |
| [终端接管](../apps/server/src/native-terminal.ts) | [RestoredTitle](RestoredTitle.tla) 复用 TerminalHandoff 的快照标识。窗口恢复时显示当前终端的标题，旧窗口迟到的快照无法覆盖新窗口。 |
| [内存限制](../apps/server/src/memory.ts)与[运行准入](../apps/server/src/server.ts) | [MemoryAdmission](MemoryAdmission.tla) 复用 Admission 的容量、账号和升级互斥。模型区分低内存、有余量和不可读取。开新终端被拒后可退回待命并重试，同时模拟内核选择某个 CLI 子进程结束的结果。 |
| [MCP 本机套接字](../apps/desktop/electron/mcp-hub-shared.mjs) | [SocketRecheck](SocketRecheck.tla) 区分第一次拒绝、等待后重试、端点已替换和取消。删除需要第二次仍然拒绝连接且文件身份匹配。 |
| [独立 CLI 的 POSIX 安装脚本](../apps/cli/install/install.sh) | [CliInstall](CliInstall.tla) 检查暂存、保存旧目录、激活、失败恢复及桌面版链接归属；[脚本回归](../deploy/test-scripts.sh) 让激活改名失败，再验证旧版本可读。 |

本次合并将空输入框检查放入 PTY 的串行发送队列。套用旧的检查顺序时，[旧行为配置](baseline/TerminalDispatch.cfg) 能找到排队后界面变化仍写入的反例。空闲压缩在写入时重新核对计时器的身份、会话状态和到期时间；POSIX 安装脚本在新目录激活失败时恢复旧目录。

## 验证范围

TLC 2.19 完成 45 个手写行为配置（75,474 个去重可达状态）与 49 个源码生成配置（63,792 个去重可达状态）。14 个旧行为配置各自检出预期反例，包含基础运行器的插件队列配置。状态按配置分别计数。生成器覆盖 261 个源码文件。使用 `node formal/check_v2.mjs <tla2tools.jar> <输出目录>` 可以重新生成规格、映射、反例和逐项计数。

这些模型使用有限的会话、请求和终端数量。屏幕解析按可见输入框、草稿、菜单等观测结果建模。资源模型抽象 Linux 内核的进程选择，套接字模型将最后的身份核对和删除视为一个动作，安装模型假设一次安装及可工作的恢复改名。各模型的 TLC 结果只涵盖上述抽象和指定性质。

## 实现回归

Windows x64 的 Node 工作区共 1,190 项，1,128 项通过，62 项按平台或依赖条件跳过，0 项失败。桌面全套复跑为 159 项通过，包含实际打包程序的启动与退出。官方订阅用例缺少 `NATIVE_TEST_CONFIG`，跳过 1 项。首次桌面运行前未单独构建 Electron 所需的渲染文件，且环境中的终端配色变量向插件输出注入了 Node 警告；补齐生产构建并清理测试子进程的配色变量后，完整套件通过。

TypeScript、Prettier、仓库检查和部署脚本故障注入均通过。终端测试覆盖同一请求写入文字和发送回车之间切到菜单、排队请求看到新菜单，以及 PTY 关闭后屏幕读取的结算。独立 CLI 安装测试注入最终改名失败，检查原目录恢复。

Ubuntu amd64 的隔离 Docker Engine 从合并源码构建生产镜像。真实容器的 `deploy/test.sh` 和 `deploy/test-image.sh` 均通过，涵盖旧数据库迁移、证书续期、备份还原、容器重建、私有临时镜像仓库和拉取失败。镜像内的 174 项服务端用例通过，0 项跳过。最初的并行运行有两个测试进程因 V8 的 `has_exception()` 内部检查退出，随后固定两个逻辑 CPU，并按单测试文件并发完成全部 174 项。镜像构建遇到过 npm 网络连接重置，重试成功。

Linux 工作区使用同一生产镜像派生的测试环境、Node 24.22.2 和 Xvfb。1,190 项中 1,156 项通过，34 项按环境跳过，0 项失败。本轮直接运行的平台为 Windows x64 和 Linux amd64。
