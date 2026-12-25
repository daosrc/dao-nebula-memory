# 安全说明

- Dao Nebula Memory 默认把项目记忆放在仓库的 `.dao-nebula/` 中，**这些文件通常会随 git 提交**。不要把敏感信息（API key、token、密码、私钥）刻意写进记忆；所有写入路径虽有脱敏闸门兜底，但脱敏基于模式匹配，不能保证覆盖所有格式。
- 管理页（`dn ui`）默认只监听 `127.0.0.1` 且无鉴权，请勿暴露到公网或多人共享的主机。
- `DAO_NEBULA_LLM_API_KEY` 只从环境变量读取，不会写入记忆库或日志；向 LLM 发送前只包含 `active` 且非 `private` 的已脱敏记录。
- 如需报告安全问题，请避免在公开 issue 中粘贴真实敏感数据，优先通过 [GitHub Security Advisories](https://github.com/daosrc/dao-nebula-memory/security/advisories/new) 私下报告。
