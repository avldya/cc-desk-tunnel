# 桌面界面与部署脚本的 TLA+ 交互验证

本轮在初版 19 份模型上增加 17 份行为模型，并把原先仅能查询的源码索引转换成可运行的控制流、界面状态、IPC 和工作流模型。每个生成的程序位置都能追溯到文件，JS 和 Shell 位置还记录行列。初版报告保留在 [README.md](README.md)。

## 验证结果

| 检查层 | 覆盖 | TLC 可达状态 |
| --- | --- | ---: |
| 手写行为模型 | 36 个配置。17 个新增配置包含桌面、客户端与服务端、部署及构建的交互 | 53,384 |
| 按源码生成的模型 | 40 组控制流、1 组 React 状态、1 组 Electron IPC、5 组 GitHub 工作流 | 62,919 |
| 旧行为对照 | 初版插件队列和本轮 11 个指定反例。运行器要求每个旧配置报告预期的性质违反 | 单独检查 |

83 个正向配置的搜索队列全部耗尽。表中计数按模型分别去重后相加。不同模型中同名的连接或会话没有共同的全局状态编号。

### 桌面及跨模块行为

| 场景 | 同一次搜索中发生的动作与验证性质 |
| --- | --- |
| [草稿与消息交付](ComposerDelivery.tla) | 桌面读取旧草稿、清空、编辑、发送、回执和断线可交错。收到旧回执时保留更新的编辑，服务端消息状态继续遵守 Delivery 的约束。 |
| [指令编辑器](EditorConflict.tla) | 两个编辑器读写同一份指令。在重新读取期间继续输入、远端写入或保存时，界面保留本地文本及其原始版本，服务端仍能正确报告冲突。 |
| [列表和历史分页](PickerHistory.tla) · [页面导航](NavigationView.tla) | 切换会话、取消历史投递、缓存未命中及翻页可交错。迟到的 IndexedDB 结果不能为前一会话启动新的历史投递。导航模型包括浏览器、桌面、抽屉、弹窗和两项导航历史。 |
| [文件预览与传输](PanelTransfer.tla) | 两台设备可以有相同文件路径。切换设备、重新打开、读取结束及传输结果交错时，只有当前读取才能发布预览。文件复制成功和取消沿用 FileCopy 的判据。 |
| [账号窗口与升级探测](LauncherProbe.tla) · [桌面安装器](ClientInstaller.tla) | 改地址或取消后，旧服务探测不能打开错误的窗口。下载、验证、关闭其他实例、安装交接、macOS 就绪回执和回退进入显式模型。 |
| [工作台、运行名额与升级](WorkbenchRelease.tla) | 同时实例化 Release、Admission、ClientHistory。一次发送同时改变本地请求与服务端运行。安装失败可释放升级占用，重启会中断旧连接并清空活动进程。 |
| [定时任务与运行名额](ScheduledAdmission.tla) · [浏览器与协议](WebWindow.tla) | 同一次定时发送可以被服务端接受或因忙碌推迟；改期后旧回执不能改新进度。Web 入口关闭、登录撤销与协议帧分派共同决定工作台是否还能操作会话。 |
| [请求与忙碌提示](ViewRequests.tla) · [ACP 会话](AcpSession.tla) | 多个界面操作可以并发。最后一个操作结束后解除忙碌，分页结果属于最后一次查询。ACP 同一会话的并发 prompt 按顺序完成；关闭会话结算本地等待者，排队中的请求不能再发送。 |
| [服务关闭与插件队列](ShutdownQueue.tla) | 停止服务使插件队列和监听器一起停止接纳工作。在绑定、退出和关闭回调最终获得调度的前提下，两者最终回收。 |

### 部署及构建行为

| 场景 | 同一次搜索中发生的动作与验证性质 |
| --- | --- |
| [管理命令](ManagerCommands.tla) | 从 `manage.sh` 的真实分派核对 20 个命令。模型区分初始化、停止、启动、准备镜像、升级、备份、还原、证书更换以及读操作。在候选镜像激活失败时检查原镜像及服务状态。 |
| [还原事务](RestoreTransaction.tla) | 把三项数据的移走和装入拆成独立动作。在任意移动之间失败或中断都可检查回滚。运行中的服务只能看到一套完整数据。活性依赖恢复动作最终执行。 |
| [还原与容器启动](RestoreBoot.tla) | 同时执行还原目录移动与 Release 的容器启动、健康确认和候选版本回退。旧模型允许在移动过程中启动；新入口依据磁盘上的还原阶段决定是否放行。 |
| [Docker 构建阶段](ImageBuild.tla) | 从 Dockerfile 的实际 `FROM` 继承关系核对模型参数。区分源码构建与已带 Web 产物的发布归档。Web 安装依赖不需要清除服务端构建层的依赖树。 |
| [发布工作流生成器](pipeline.mjs) | 从仓库的 5 份 workflow 读取 job、条件和 `needs`。检查制品附加和发布的前置任务。矩阵任务在该层以聚合结果表示。 |

## 源码覆盖和抽象边界

生成器读取原索引中的 259 个 Git 跟踪文件，另纳入部署 Dockerfile，共 260 个文件。包含 104 个桌面渲染源码文件、39 个 Electron 文件、9 个部署文件、21 个构建及发布脚本、5 个工作流，以及其余 82 个 CLI、服务端和共享包文件。每个文件的入口数、控制位置数和边数见生成包内的 `coverage.tsv`。

- 控制流模型包含 57,291 个位置、90,947 条边。JS/TS 覆盖函数和回调入口、分支、短路、循环、异常路径、写入、await 和 yield。Bash 使用 shfmt 语法树，PowerShell 使用官方解析器，Python 使用标准库 AST。NSIS、Dockerfile 与 Compose 按本仓库使用的指令建模。[生成器](source-model.mjs) · [控制流性质](SourceFlow.tla)
- React 模型包含 254 个 `useState` 状态单元和 649 处写入或传递 setter 的位置。字面量、有限联合类型和布尔翻转保留，复杂对象和计算结果抽象为所属值域。Electron 模型逐一核对 preload 的 80 个 IPC 通道与主进程登记的 80 个处理器。[React 状态](react-state.mjs) · [Electron 分派](ipc-model.mjs)
- 控制流图检查目标位置与异步续点。各函数以独立激活为边界，外部调用可能成功或失败。React 字段按单字段检查。多个控件、会话、文件、命令或进程的业务性质由上表的交互模型验证。原生二进制内部、任意磁盘故障、所有数值输入及所有进程的笛卡尔积仍超出穷举范围。

## 修复与实际回归

- 草稿加载前的删除单独记录，发送成功只清理发送时的那一版草稿。其他控件触发压缩时保留输入框内容。指令重载、文件根目录和预览读取、版本探测及分页均检查结果归属。替换文件操作对话框时会结算旧等待者。[桌面竞态回归](../apps/desktop/test/state-interactions.spec.ts) · [历史分页回归](../apps/desktop/test-main/client.test.mjs) · [启动窗口回归](../apps/desktop/test/client-upgrade.spec.ts)
- ACP 在会话边界排队，支持取消及关闭，旧权限回复不能提交给已替换的会话。界面忙碌提示按在途操作计数，用量页按请求代次应用结果。[ACP 并发回归](../apps/cli/test/agent.test.mjs) · [用量页](../apps/desktop/src/UsagePanel.tsx)
- 还原、备份及证书轮换按阶段记录操作。移动目录或激活候选失败时保留本机配置、原数据和原服务状态；下一次写管理命令可以继续未完成的回滚。发布备份文件时检查同名冲突。管理升级在健康检查成功后才放弃原镜像选择。[部署脚本](../deploy/manage.sh) · [容器入口](../deploy/docker/entrypoint.sh) · [故障测试](../deploy/test-scripts.sh)
- 真实 Linux 镜像构建暴露了发布脚本模拟测试看不到的两个问题。Web 阶段原先继承生产 `node_modules`，`npm ci` 清理下层文件时出现 EIO。独立安装后，固定版本的 Linux Node 在运行 React 编译器时又以 132 退出。现在两个阶段从干净的 workspace 分出，只在容器内运行 Vite 构建时指定基线 JIT。[Dockerfile](../deploy/docker/Dockerfile)

## 实际运行结果

| 回归层 | 最终结果 | 环境与范围 |
| --- | ---: | --- |
| 桌面界面与 Electron | 158 通过，2 跳过，0 失败 | Windows x64，Edge 与本机 Electron。整轮涵盖跨设备同路径预览、延迟读取、输入、重连、计划任务、文件面板、设置和升级。 |
| Windows 打包程序 | 1 通过 | 随后补齐 OpenSSH 与 PowerShell，用本次源码构建未打安装器的 Windows 应用目录，再独立运行前一行跳过的打包程序冒烟测试。官方订阅用例因没有 `NATIVE_TEST_CONFIG` 仍未运行。 |
| Node 工作区套件 | 1,111 通过，61 跳过，0 失败 | 安装仓库固定的 Windows 组件后重跑。SSH 进程生命周期测试使用临时密钥并隔离本机 SSH 配置。按前次审计口径过滤了名称含 `through crafted host-key requests` 的构造报文用例。 |
| Linux 镜像内的服务端套件 | 147 通过，0 跳过，0 失败 | 在本次实际构建的 amd64 生产镜像中，运行 server、plugins、updates、native-terminal、native-input、move、tunnel、web-access 八个测试文件。只读挂载测试源码与测试所需的静态资源。 |
| Linux 部署脚本与故障注入 | 通过 | Ubuntu 24.04 运行 `deploy/test-scripts.sh`。涵盖镜像激活失败、还原中途移动失败、遗留日志恢复、证书更新失败、嵌套管理配置和无效初始化。 |
| 真实容器与镜像迁移 | 两套均通过 | 隔离的 Linux Docker Engine 28.5.2、Compose 2.40.3、独立网络和数据目录。使用传统构建器从源码构建实际镜像，并运行 `deploy/test.sh` 和 `deploy/test-image.sh`。检查自签和 CA 证书、续期、反向代理、备份还原、六种还原阶段的启动行为、失败拉取、私有临时 registry、容器重建及旧数据库迁移。 |
| 静态检查与构建 | 通过 | TypeScript、Prettier、桌面生产构建、仓库检查及 `git diff --check`。 |

模型中的构建失败对照来自本次 Docker Desktop 实跑。该引擎在最后导出镜像时无响应，最终的镜像构建和两套容器回归使用隔离引擎完成。Windows/Linux 结果按各自的环境记录；本轮没有执行 macOS 原生安装或 ARM64 部署。

## 复查

依赖为仓库锁定的 Node 24 工作区、Java、TLC 2.19（tla2tools 1.7.4）、shfmt 3.10.0、PowerShell 7 和 Python 3。可用 `SHFMT`、`PWSH`、`PYTHON` 指定可执行文件。生成器按本地工作树重新构造控制流。

```sh
node formal/check_v2.mjs /absolute/path/to/tla2tools.jar /existing/output/directory
```

输出目录中的 `verification.json` 给出逐模型状态数；`counterexamples/` 保存本轮新增的旧配置反例；`domain/` 保存手写规格和配置；`Source*.json` 将每个控制流位置映射回源码。省略最后一个参数时，只保留检查输出并清理临时目录。初版插件对照仍由基础检查器负责。[复查入口](check_v2.mjs)
