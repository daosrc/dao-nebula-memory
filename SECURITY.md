# 安全说明

- Dao Nebula Memory 默认把项目记忆放在仓库的 `.dao-nebula/` 中，**这些文件通常会随 git 提交**。不要把敏感信息（API key、token、密码、私钥）刻意写进记忆；所有写入路径虽有脱敏闸门兜底，但脱敏基于模式匹配，不能保证覆盖所有格式。
- 管理页（`dn ui`）默认只监听 `127.0.0.1` 且无鉴权，请勿暴露到公网或多人共享的主机。
- LLM 凭据只在运行时读取并仅存于进程内存，绝不写入记忆库、配置或日志：默认 `llmMode=agent` 只读复用当前 OpenCode Agent 的本地配置/凭据库，`llmMode=env` 只读 `DAO_NEBULA_LLM_API_KEY` 等环境变量。向 LLM 发送前只包含 `active` 且非 `private` 的已脱敏记录；状态输出与管理页只展示来源、provider、模型与 Base URL，不展示密钥。
- 默认 `autoApply=true` 时整合会按置信度阈值自动应用低风险提案，并清理重复/失效/超过 14 天的提案；置顶、私密、最高重要度（`importance >= 5` 的 archive/supersede 目标）、低置信度与 `origin=manual` 提案保留人工确认。自动应用与自动拒绝都会写 journal，可在「整合记录」审计；如希望全部提案都人工批准，可设置 `dn config set autoApply false`（仍会清理重复/失效/过期项）。
- 如需报告安全问题，请避免在公开 issue 中粘贴真实敏感数据，优先通过 [GitHub Security Advisories](https://github.com/daosrc/dao-nebula-memory/security/advisories/new) 私下报告。
