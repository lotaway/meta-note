# TODO

- [x] Electron 冒烟与 CI 全自动化（`6b34ce1`）
- [x] 统一桌面端 env 与端口口径（`9bd131b`）
- [x] UI 国际化（i18n）（`09dec16`）
- [x] CI 失败修复：browser e2e / unit flake / 死依赖 rebuild / Electron dist 路径（`a69a4bf` / `d66cd5a` / `83d1269` / `0f45b84` / `c1507ad`）

## Agent/HITL 客户端适配（local-llm-provider `4b21e58`）

> 服务端在 `d74be47` 之后完成了 Figma OAuth/REST、HITL 决策矩阵、客户端身份/能力注册、后台 run、pending 过期与重启恢复等契约变更；`TODO_CLIENT.md` 已同步至 `4b21e58`。详细联调清单继续维护在该文件，本节作为当前必须跟进的客户端任务列表。
> 对照契约：`../../local-llm-provider/AGENT_HOST_CONTRACT.md`、`../../local-llm-provider/README.md`、`../../local-llm-provider/EXTERNAL_AUTH.md`。  
> 关键提交：`64f1915`（后台 run）、`9ed51ee`（能力注册）、`db991a3`（可撤销客户端凭证）、`7c7ff38` / `c2234bb`（operation_approval）、`b5d5d19`（write_outcome_confirmation）、`982ea76`（pending 过期）、`c04b694`（OAuth callback 模式）、`d1b429e`（状态脱敏）、`6571dcd`（client 身份绑定）、`2d3c348`（run 快照/恢复）、`a57e10f`（最终状态文档）。

### P0 — 阻塞联调

- [x] **升级契约基线与类型**
  - 已将 `TODO_CLIENT.md` 的核对 commit 从 `d74be47` 更新到 `4b21e58`，同步端点表、pending/decision 字段和错误码；PR 注明服务端 commit。
  - 扩展 `AgentPendingAction` / `AgentRunResponse`：`pending_human`、`pending_client_execution`、`session_id`、`run_id`、`status`、`expires_at`、`resume_strategy`、`effect`、`operation`、`arguments_fingerprint`、`tool_schema_version`、`scope`、`request_correlation_id`、`required_capability`、`client_capabilities`、`backend_available`、`execution_location`。
  - 验收：类型与 `AGENT_HOST_CONTRACT.md` 一致；不再读取 `pending.scopes`，也不依赖 `state.context/history/final_result`。

- [x] **Run 创建改为显式后台执行**
  - `createAgentRun` 显式发送 `background: true`；创建后按 1.5–2s 轮询 `GET /v1/agents/runs/{run_id}`，`running` 可退避，进入 `waiting_human/waiting_client` 后停止自动轮询。
  - 仅在 `LOCAL_LLM_PROVIDER_AGENT_SYNC_DEBUG=true` 时发送 `background: false`，并使用 `LOCAL_LLM_PROVIDER_AGENT_SYNC_TIMEOUT_MS`（默认 15 分钟）放宽超时；后台创建使用 `LOCAL_LLM_PROVIDER_AGENT_CREATE_TIMEOUT_MS`（默认 30s）。
  - 验收：长任务不因代理超时失败；`running -> waiting_* -> terminal` 流转正确；轮询不会重复创建 run。

- [x] **客户端身份与能力注册**
  - 增加客户端身份配置：推荐使用可撤销客户端凭证（服务端 `LLP_CLIENT_CREDENTIALS_FILE`，字段 `id/token/revoked/authorized_capabilities`），保留 `ADMIN_TOKEN` 兼容模式；token 仅主进程持有。
  - 主进程实现 `POST /v1/agents/clients/register`、`/heartbeat`、`/disconnect`、`GET /clients/me`，并通过本地 `/api/agent/clients/*` 代理暴露；启动/重连时注册当前能力，运行期按配置间隔心跳，能力变化时重新注册，退出时断开。
  - 非 admin 客户端必须先注册且在线才能创建 run；收到 `409 Client is offline; re-register required` 时重新注册；请求体 `client_capabilities` 只做子集校验，不再是能力权威来源。admin 兼容模式无法注册，仍须在 run 请求中显式传能力列表。
  - 心跳只更新 `last_seen_at`；当前服务端不会因心跳缺失自动判离线，客户端退出时必须 `disconnect`，异常退出后重连先 `register`。
  - 验收：注册/心跳/断开/重连可用；离线时服务端拒绝委派；多客户端能力集合互不影响；能力变更后重新注册生效。

- [x] **能力命名与本地执行器对齐**
  - 服务端 `required_capability` 使用分类 `filesystem|shell|desktop`；客户端已建立“分类 -> 允许的本地工具”映射（`filesystem` -> `filesystem.list/read_text`），保留工具级白名单、workspace root 与文件大小限制；`shell/desktop` 为空并拒绝。
  - `GET /api/agent/local/capabilities` 同时返回分类和工具列表（或新增分类字段），UI 用分类判断是否允许执行。
  - 验收：`waiting_client` 的 `required_capability=filesystem` 能执行允许的本地文件工具；未启用的 `shell/desktop` 被拒绝。

- [x] **客户端执行契约补齐**
  - 使用 `pending_client_execution` 的 `execution_id/pending_id`、`required_capability`、`client_capabilities`、`backend_available`（如有）、`execution_location=client`、`status`、`expires_at`（可能为 `null`）、`resume_strategy`。
  - 回传必须带 `session_id` + `execution_id`；`success=false` 必须带非空 `error`；`409` 处理 execution/session 不匹配、重复冲突、已处理；不要自动换结果重试，先刷新。
  - 验收：执行成功、用户拒绝、能力不足、重复回传、服务端重启后回传均有测试与明确 UI 提示。

### P1 — HITL / Figma 授权

- [x] **扩展 decision 与 pending kind**
  - `AgentDecision` 增加 `mark_completed`、`confirm_retry`；按 pending kind 渲染按钮：
    - `tool_approval` / `operation_approval`：`approve|reject|cancel`
    - `mcp_auth_required`：`authorization_completed|reject|cancel`
    - `write_outcome_confirmation`：`mark_completed|confirm_retry|cancel`
  - `operation_approval` 展示 `operation`、`effect`、`arguments_fingerprint`、`tool_schema_version`；`write_outcome_confirmation` 展示 `request_correlation_id` 和“结果不确定”说明，绝不提供普通 `approve/reject`。
  - 验收：按钮矩阵与服务端一致；客户端阻止非法决策；`422`（未知决策）与 `409`（与当前 pending 不兼容）有明确映射，`409` 不消费 pending。

- [x] **授权完成只确认身份，写操作继续审批**
  - `authorization_completed` 后读操作自动恢复；写操作会返回新的 `operation_approval`，UI 必须继续展示审批，不能显示任务已完成。
  - Figma 授权 pending 使用 `kind=mcp_auth_required`、`action=provider_auth_required`、`provider=figma`；UI 按 provider 展示“Figma 授权”，不要按 MCP 设备流或安装流程处理。
  - 保留授权前 `GET /auth/{provider}/status` 检查，但只以 `status=connected` 作为可提交条件；服务端返回 `409 provider ... is not authorized` 时刷新并继续等待，不误报失败。
  - 验收：Figma 读操作授权后自动恢复；写操作生成独立审批；GitHub MCP 授权行为不回归。

- [x] **scope 与授权状态字段统一**
  - pending 使用 `scope`（字符串或数组），删除 `pending.scopes` 读取；`/auth/{provider}/status` 只使用 `status`、`token_type`、`scope`、`expires_at`、`user_id_string` 白名单字段。
  - UI 展示 provider、scope、user_id_string、过期时间；不展示 access/refresh token、client secret、authorize_url query/state。
  - 验收：Figma/GitHub 授权信息正确显示；`connected|expired|missing` 状态均有可操作提示。

- [x] **Figma 配置、设备流与撤销**
  - Figma 配置缺失时服务端直接失败（`Figma OAuth configuration error`）；客户端展示 `state.error_message`，提示检查 `FIGMA_CLIENT_ID/SECRET/REDIRECT_URI/ALLOWED_SCOPES`，不要停在永久 waiting。
  - Figma `device`/`installation` 返回 `400 unsupported_auth_flow`；客户端不展示设备流入口。
  - Figma `revoke` 仅删除本地凭证，UI 提示用户到 Figma authorized apps 断开远端授权；不要暗示远端已撤销。
  - 验收：配置错误、403/429、授权失败、撤销均有清晰提示，不自动重试授权。

- [x] **pending 过期与放弃**
  - 解析 `expires_at`（epoch 秒，可能 `null`）与 `resume_strategy`、`status`；展示倒计时，过期后禁用提交并提示。
  - 人类 pending 默认 10 分钟过期；服务端返回 `409 pending has expired` / `already decided` 时刷新状态，不自动重试。
  - 用户放弃时显式提交 `cancel`；`waiting_client` 的 `expires_at` 可能为 `null`，不按 10 分钟强制过期。
  - 验收：过期、重复决策、取消路径均有测试；过期后不产生工具执行。

### P2 — 生命周期、安全与测试

- [x] **Session / run 生命周期**
  - `session_id` 省略或 `null` = 新建；空字符串返回 `400`；同一 session 存在 `running|waiting_human|waiting_client` 时返回 `409 Session already has an active run`，客户端应继续轮询/恢复或新建 session。
  - 新增 `POST /v1/agents/runs/{run_id}/cancel` 与 UI 取消；服务端取消后状态为 `failed` 且 `state.error_message="Run cancelled"`，UI 显示为“已取消”。
  - 重启后：`running` 变为 `failed`（`Interrupted by server restart`）；仅启用 `AGENT_RUN_STORE_ENABLED` / `AGENT_RUN_STORE_PATH` 时 waiting run 可恢复。未启用持久化时 `404` 提示新建，不要假设 pending 一定可恢复。
  - 验收：并发 session、取消、重启恢复/失效、404/409 提示均正确。

- [x] **错误映射**
  - 统一处理 `400/401/403/404/409/422/504` 与网络错误；解析 FastAPI `detail` 字符串和 `422` 校验数组；识别 `unsupported_auth_flow` 结构化错误。
  - `403` 区分“run/session 属于其他 client”和“能力未注册/未授权”；`401` 包含客户端凭证被撤销，提示更新 token。
  - 验收：所有错误有可操作提示；不把 `409` 一律当成可重试；不泄露敏感信息。

- [x] **状态与日志脱敏**
  - 服务端 `state` 仅含 `status/current_agent/iteration_count/iteration_count_round/max_iterations/error_message/has_final_result`；客户端不要依赖 `state.context/history/final_result`。
  - 日志只记录 `run_id/session_id/pending_id/execution_id/decision/status/httpStatus/provider`；禁止记录 token、secret、authorize_url query/state、完整 operation body。
  - 原始 pending 查看继续脱敏；客户端 token 只存主进程/OS 安全存储。
  - 验收：日志与 UI 无敏感凭证。

- [ ] **测试、文档与联调**（测试与文档已完成；E3 真机联调待做）
  - Vitest 增加：background 轮询、registration/heartbeat/offline、operation_approval、write_outcome_confirmation、pending 过期、scope 字段、422/409、cancel、client result 幂等/冲突。
  - E3 联调新增：Figma 授权 -> REST 读恢复 -> REST 写生成 operation_approval -> 批准执行；Figma 写结果不确定 -> mark_completed/confirm_retry/cancel；客户端离线重注册；服务端重启恢复。
  - 更新 `system-management/.env.example`、`system-management/README.md`、`TODO_CLIENT.md`；跑 `npm run test:run` 与 `npm run typecheck`。
  - 当前状态：`npm run test:run` 27 files / 267 tests 通过；`npm run typecheck` 仅既有 `rust-bridge` 缺失 `../../native/index`。客户端确认与 `4b21e58` 对齐。

### 约束

- 不把 OAuth `state` 当作 `pending_id`；`pending_id` / `execution_id` 是唯一键。
- `409` 后不自动换 decision/结果重试；先刷新状态。
- 不自动执行 `operation_approval` 或 `write_outcome_confirmation`；必须等用户明确决策。
- Figma 不使用 PAT、plan token、device flow 或 `mcp.figma.com` 官方 MCP 作为替代。
- 本地文件/目录/进程/桌面动作只能由客户端执行，服务端不得代为执行；客户端也要做路径/能力白名单。
