# 参与贡献

欢迎提交 [issue](https://github.com/daosrc/dao-nebula-memory/issues) 或 PR。提交前请先确认：

## 开发环境

- Node.js ≥ 22.5（项目使用内置 `node:sqlite` 与 FTS5）
- pnpm（见 `package.json` 的 `packageManager`）

```bash
pnpm install
pnpm build
pnpm test
```

`pnpm-workspace.yaml` 的 `allowBuilds` 已允许 `esbuild` 的构建脚本（`tsx` 依赖它）；pnpm 11 对未批准的依赖构建脚本会以 `ERR_PNPM_IGNORED_BUILDS` 失败。

## 约定

- **任何写入路径都要经过脱敏闸门**（`packages/core/src/redact.ts`）。新增写入口（CLI / MCP / 导入 / 收件箱 / 整合）必须复用 `redactText` / `redactFields`，不要绕过。
- **不物理覆盖历史**：结论替换使用 `supersede` 链，不删除旧记录。
- **安全自动处理、例外人工确认**：默认 `autoApply=true`，确定性动作（TTL 归档、启发式精确去重、收件箱整理、清理重复/失效/超期提案）自动执行；高置信度低风险提案按阈值自动应用并写 journal。置顶、私密、最高重要度、低置信度与手动提案仍需人工确认；不要把自动审核阈值改成无条件自动应用。
- **隐私默认收敛**：`sensitivity: private` 的记录默认不进入检索、上下文、LLM 提示和星云图。
- **命名空间**：MCP 工具统一 `dao_nebula_*`，资源 `dao-nebula://`，避免与 `memory_*` 等其他 MCP 冲突。
- **按需调用**：不要在工具描述、提示词或文档中要求每次会话强制加载记忆。
- **自动记忆保持低消耗**：OpenCode 插件的捕获与召回只做本地事件缓冲与规则抽取，不调用 LLM、不自动启动管理页服务；自动整理通过 `dn consolidate` 遵循 `llmMode`（默认 `agent` 运行时只读复用当前 Agent 模型与凭据，不落盘；`env` 使用管理页保存的配置/钥匙串或环境变量；手动可加 `--no-llm`）；新增自动写入必须经过 `addRecord` / `supersedeRecord` 的脱敏闸门。
- **凭据边界**：不得把 API Key 写入配置、记忆库、仓库、日志或状态接口；`env` 模式手动表单的 API Key 仅存入 macOS 系统钥匙串，且接口只返回是否已配置。
- 新增行为请补充 `packages/core/test/*.test.ts` 中的测试。

## 提交 PR

1. 保持改动聚焦，说明动机和影响。
2. 确保 `pnpm build && pnpm test` 通过。
3. 不要在 issue / PR / 测试数据中粘贴真实的密钥或 token。
