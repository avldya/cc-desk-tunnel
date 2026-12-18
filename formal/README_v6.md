# 协议 37 与目录重连验证 · 2026-12-17

本轮整合 Fork `9723973` 和上游 `68bcf5f`，以 `e5f0d69` 的产品源码生成模型。[上一轮协议 36 验证](README_v5.md)

## 跨版本和权限边界

- [协议历史](../packages/protocol/src/index.ts)保留 `0.3.30 → 36` 和 `0.3.31 → 37`。[桌面升级测试](../apps/desktop/test-main/service-upgrade.test.mjs)用本地 WebSocket 模拟旧服务，检查独立升级连接按旧版认证、请求安装新版本，以及随后探测恢复当前协议。测试没有下载或安装发布包。
- [服务端握手测试](../apps/server/test/directory.test.ts)让协议 36 客户端携带有效目录标识重连。错误令牌只得到 `unauthorized` 和关闭码 4001，正确令牌得到 `version_mismatch`、服务版本和关闭码 4002。同一标识仍可供协议 37 客户端重连。旧版浏览器携带有效登录和目录标识也会先被拒绝，不接收目录。
- [协议模型](Protocol.tla)和[权限检查](protocol-policy.mjs)核对 82 个 RPC，浏览器仍可使用其中 43 个。[浏览器 WebSocket 接口测试](../apps/server/test/web-server.test.ts)验证 `device.rename` 和 `project.order` 返回 `web_forbidden`。[协议测试](../packages/protocol/test/protocol.test.ts)检查名称、路径列表的长度限制及不允许传入的路由字段。

## 目录缓存

[Directory 模型](Directory.tla)考察一次完整目录响应到首次设备登记，假定 `named()` 已检查同一设备。模型允许登记前后各类写入交错，每类独立本地写入和外部提交至多一次。仅分配 SSH 主机名时，目录标识应可复用。有项目变更时，即使发生在登记触发器内，重连也必须重新发送目录。

15 个可达状态均满足 `CurrentSnapshot` 和 `ReuseUnchanged`。[负向配置](baseline/Directory.cfg)取消登记后的计数检查，触发器使本地写入增量达到 2，旧标识错误地跟随新计数，第二个状态即违反 `CurrentSnapshot`。[SQLite 回归](../apps/server/test/directory.test.ts)通过 `AFTER INSERT ON device_names` 实际改写项目名，验证首次重连取得新目录，再次重连可命中。该测试文件也覆盖另一数据库连接改写设备别名和磁盘记忆索引独立变化，后者未纳入此模型。

## 复核

在 Windows x64，使用 Node 24.16.0、TLC 2.19（tla2tools 1.7.4）、Java 21、PowerShell 7、Python 3.14、shfmt 3.15.0。以下命令在工作区根目录执行，最后一个参数指向已有目录。若 shfmt 不在 PATH，可将环境变量 `SHFMT` 设为该可执行文件的绝对路径。

```sh
node formal/protocol-policy.mjs
node --test apps/server/test/directory.test.ts apps/server/test/web-server.test.ts packages/protocol/test/protocol.test.ts apps/desktop/test-main/service-upgrade.test.mjs
node formal/check_v2.mjs /absolute/path/to/tla2tools.jar /existing/output/directory
```

| 项目 | 结果 |
| --- | --- |
| 上述四个测试文件 | 45 项全部通过 |
| 手写模型 | 47 个配置，75,610 个不同状态 |
| 源码生成模型 | 323 个文件，68 个配置，96,202 个不同状态 |
| 负向配置 | 16 个均出现指定反例，包括插件队列和目录登记 |

[检查器](check_v2.mjs)按配置文件名核对领域模型统计和负向结果。`verification.json` 提供逐项数据，`counterexamples/` 保留对应反例，`coverage.tsv` 和生成模块的 JSON 提供源码位置。状态数对每个模型分别去重后求和。有限模型只检查建模的状态和交错，不代表生产环境覆盖率。
