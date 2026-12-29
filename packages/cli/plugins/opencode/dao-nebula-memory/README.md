# Dao Nebula Memory · OpenCode 插件

低消耗的自动记忆 / 自动整理 / 自动召回插件（OpenCode V2 事件与 hook API）。捕获与召回全程在本地完成，不调用 LLM；自动整理通过 `dn consolidate` 按 `~/.dao-nebula/config.json` 的 `llmMode` 决定是否使用 LLM（默认 `agent`：运行时只读复用当前 Agent 模型与凭据，不落盘；`env` 使用管理页表单/钥匙串或环境变量）。插件不会启动管理页 Web 服务。

## 安装

```bash
# 在 dao-nebula-memory 仓库中构建 CLI 后执行
dn plugin install          # 链接到 ~/.config/opencode/plugins/dao-nebula-memory
dn plugin status
# 重启 OpenCode 生效；卸载：dn plugin uninstall
```

`dn plugin install` 会：

1. 把本目录软链到 `~/.config/opencode/plugins/dao-nebula-memory`；
2. 在 `~/.config/opencode/opencode.json` 的 `plugins` 数组追加 `./plugins/dao-nebula-memory`（保留已有插件）；
3. 写入 `~/.dao-nebula/opencode-plugin.json`（记录本机 node 与 CLI 入口，供插件调用）。

## 行为

| 能力 | 触发 | 开销 |
| --- | --- | --- |
| 自动捕获 | `session.status=idle` / `session.compacted` / `session.deleted` | 本地规则抽取，不调用 LLM；只把最近 6 条用户消息与 5 条助手回复文本（截断）交给 `dn capture` |
| 自动召回 | 每次用户 prompt 发送前 | 调用 `dn recall` 本地关键词/2–3-gram 打分；仅当有命中时向 system context 注入 ≤ `DAO_NEBULA_RECALL_BUDGET`（默认 240）tokens、≤3 条；注入过的不再重复 |
| 自动整理 | 捕获有变化后（默认冷却 5 分钟） | `dn consolidate --quiet --scope project`：TTL、收件箱、启发式去重提案、LLM 提案（遵循 `llmMode`，仅在活跃记忆变化时调用）、画像/索引刷新 |
| 闲时整理 | 由 `dn scheduler install` 的定时任务负责 | 仅在空闲后运行；遵循 `llmMode` 解析 LLM（`agent` 模式由 launchd 进程直接只读读取 OpenCode 配置/凭据，不依赖 shell 环境变量），自动应用安全提案并清理重复/失效/过期项，例外留在待审核 |
| 管理页 | 不启动 | 需要时在终端运行 `dn ui`（默认仅 `127.0.0.1` 监听） |

## 环境变量

- LLM 相关配置仅在 `llmMode=env` 时生效：优先使用管理页「设置」表单保存的 Base URL/模型与 macOS 系统钥匙串中的 API Key，未保存时回退到 `DAO_NEBULA_LLM_BASE_URL` / `DAO_NEBULA_LLM_API_KEY` / `DAO_NEBULA_LLM_MODEL`；API Key 不写入 `config.json`，也不会出现在状态输出中。
- `DAO_NEBULA_AUTO_CAPTURE=0`：关闭自动捕获（仍可手动 `dn capture`）
- `DAO_NEBULA_AUTO_RECALL=0`：关闭自动召回（MCP/CLI 按需检索不受影响）
- `DAO_NEBULA_AUTO_CWD`：显式指定自动捕获/召回的目标仓库目录；默认使用会话所在 git 仓库，会话在家目录等非 git 目录打开时会从工具调用里出现的仓库路径推断，推断不到则回退到会话目录
- `DAO_NEBULA_RECALL_BUDGET`：自动召回的 token 预算，默认 `240`
- `DAO_NEBULA_RECALL_LIMIT`：自动召回最多条数，默认 `3`
- `DAO_NEBULA_AUTO_CONSOLIDATE_MINUTES`：插件触发自动整理的冷却分钟数，默认 `5`（冷却期内不重复执行；LLM 提案还会按活跃记忆变化去重）
- `DAO_NEBULA_AUTO_DEBUG=1`：把插件排错信息输出到 stderr

## 手动等价命令

```bash
# 捕获
echo '{"sessionId":"ses_demo","title":"登录态改造","messages":[{"role":"user","text":"记住：登录态统一用 httpOnly cookie。"},{"role":"assistant","text":"已改为 httpOnly cookie，并补充了相关测试。"}]}' | dn capture --stdin --json

# 召回
dn recall "之前登录态用什么方案" --budget 240
```
