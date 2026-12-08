# TODO_CLIENT — Agent/HITL 对接任务清单（meta-note -> local-llm-provider）

> 状态：M0 服务端基线已可用（已核对 `../../local-llm-provider` commit `d74be47`：`interfaces/http/routes/agent_routes.py`、`clients/agents/agent_runtime.py`、`tests/test_agent_host_api.py`、`main.py`）。  
> 目标：在 meta-note（Electron + NestJS 主进程 + React renderer）中接入 local-llm-provider 的 Agent/HITL 能力；本文档同时作为实施跟踪清单。

## 本次已落地（C0 起步，2026-03-07）

- [x] 文档补强：补充 meta-note 架构约束、配置约定、契约核对（基于 `../../local-llm-provider` 实际代码）、状态/错误/恢复策略、工程门禁。
- [x] A1（部分）：`system-management/.env.example` 增加 `LOCAL_LLM_PROVIDER_URL` / `LOCAL_LLM_PROVIDER_ADMIN_TOKEN`；主进程读取 token 并注入上游请求；Renderer 不持有 ADMIN_TOKEN。
- [x] A2（基础）：主进程 `AgentHostClient`（`system-management/src/main/nestjs/services/agent-host-client.ts`）封装 create/get/status/decision；统一错误映射（含 401/404/409/timeout/network）；本地代理路由 `POST/GET /api/agent/*`（`system-management/src/main/http-server.ts` + `agent.controller.ts`）。
- [x] A2（renderer 基础）：`system-management/src/renderer/services/agent-api.ts` 通过本地 `apiFetch` 调用代理接口（不接触 ADMIN_TOKEN）。
- [x] A3（基础状态逻辑+UI 接线）：`system-management/src/renderer/services/agent-hitl.ts` 提供 run/pending 状态归约、决策前置校验、轮询判定、404/409 恢复提示、localStorage 持久化/恢复辅助；`system-management/src/renderer/pages/AgentPage.tsx` 已接入创建/刷新/轮询/恢复。
- [x] B1/B2（基础 UI）：Agent 页面支持 `tool_approval` 展示与批准/拒绝；提交时按 `pending_id` 校验，in-flight 禁用，409/404 后刷新。
- [x] C1/C2/C3/C4（基础 UI/链路）：支持 `mcp_auth_required` 展示、主进程安全打开授权链接（可配置 allowlist；未知 host 默认拒绝，可选确认）、提交前检查 `/auth/{provider}/status`、`authorization_completed` 决策提交、取消。
- [x] 测试（新增）：`agent-host-client.spec.ts`、`agent-url.spec.ts`、`agent-hitl.test.ts`、`http-server.agent.spec.ts`；并同步更新了 `preload.spec.ts` 的允许方法清单（新增 `openAgentAuthUrl`）。
- [x] D1（代码审计/基础处理）：主进程不记录 ADMIN_TOKEN/URL query；Agent 页面仅展示授权 URL 域名摘要（不展示 query/hash/state）；不渲染 OAuth state。
- [x] D2（部分）：`system-management/README.md`、`.env.example` 已补充 Agent 代理/鉴权边界说明；PR 仍需注明对接的 local-llm-provider commit。
- [x] E2（本地验证）：`npm install --legacy-peer-deps` 完成；`npm run test:run` 通过（25 files / 241 tests）；`npm run typecheck` 无新增错误（仅既有 `src/main/rust-bridge.ts` 缺少 `../../native/index`）。
- [x] 可选 UI 增强（已完成基础版）：run 历史切换、复制 run/session/pending_id、暂停/继续轮询、current_agent/最后更新时间、授权状态徽标、原始 pending 脱敏查看、404/409 快捷恢复按钮、错误码提示映射。
- [x] F（基础版）：本地客户端执行闭环已接入（白名单本地执行器 + `/client-results` 回传 + `waiting_client` UI）；仅限安全白名单能力。
- [ ] 未完成（需运行 local-llm-provider/真实联调）：E3 四场景联调（普通 run、tool_approval、mcp_auth_required 恢复、重复点击幂等）+ waiting_client 真机回归。

## 0. 评审结论与落地约束

### 0.1 结论

- 服务端契约方向可用：`/v1/agents/*`、`pending_id` 主键、`approve/reject/authorization_completed/cancel` 决策语义、401/404/409 基本错误语义已在服务端实现/测试中体现。
- 本清单可作为 **M0 对接需求**；按本文“架构/配置/测试门禁”补齐后可作为 meta-note 实施标准。

### 0.2 meta-note 架构约束（必须遵守）

- **调用链（推荐）**：`Renderer UI -> preload/IPC 或本地 NestJS HTTP -> Main process(NestJS service) -> local-llm-provider /v1/agents/*`。
- **密钥边界**：`LOCAL_LLM_PROVIDER_ADMIN_TOKEN` 仅主进程读取（`process.env` / dotenv），仅主进程注入 `Authorization: Bearer ...`；Renderer 不持有、不请求、不记录 token。
- **Renderer 允许调用的本地能力**：仅调用本地受控 API（现有 `127.0.0.1:<VITE_WEB_SERVER_PORT>` NestJS）或受控 IPC；不得直接向 `127.0.0.1:8434` 发带 ADMIN_TOKEN 的请求。
- **手写客户端**：遵循仓库约定，不生成 API client（见 `README.md`）；类型/请求封装手写维护。
- **契约同步**：对接字段以 local-llm-provider controller/schema/测试为准；PR/提交注明 local-llm-provider commit。

### 0.3 配置约定

- [x] 在 `system-management/.env.example` 增加 `LOCAL_LLM_PROVIDER_URL` / `LOCAL_LLM_PROVIDER_ADMIN_TOKEN`（兼容 `LOCAL_LLM_PROVIDER` fallback）。
- [x] README 已说明两者关系（Agent API vs chat/completions 代理）及安全边界。
- [x] 未配置 token 时，主进程返回明确错误（`agent_admin_token_missing`），不回传 token。

## 1. 服务端契约（M0，已核对）

### 1.1 鉴权与路由

- `/v1/*`：需要 `Authorization: Bearer <ADMIN_TOKEN>`（`main.py` `_is_protected`）。
- `/auth/{provider}/callback`、`/auth/{provider}/device`、`/auth/{provider}/device/poll`：公开。
- 其他 `/auth/*`（含 `/auth/{provider}/status`）：需要 ADMIN_TOKEN。
- 401 响应体（当前实现）：`{"detail": "Missing Authorization header"}` 或 `{"detail": "Invalid admin token"}`。

### 1.2 Agent API

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/v1/agents/runs` | 创建并执行一次 run（服务端 `await runtime.execute(...)` 后返回） |
| GET | `/v1/agents/runs/{run_id}` | 查询 run 状态 |
| POST | `/v1/agents/runs/{run_id}/decisions` | 提交 HITL 决策 |
| GET | `/v1/agents/sessions/{session_id}/status` | 查询 session 最新 run 状态 |

#### 创建 run

请求（服务端接受）：

```json
{
  "query": "用户任务",
  "messages": [],
  "session_id": "optional-client-session-id",
  "start_agent": "qa",
  "context": {}
}
```

说明：`messages` 为服务端兼容字段（TODO 原文未列出）；客户端默认使用 `query`。

响应关键字段：

```json
{
  "run_id": "uuid",
  "session_id": "session-id",
  "status": "running|waiting_human|waiting_client|completed|failed|max_iterations",
  "current_agent": "agent-name",
  "pending": { "...": "..." },
  "state": { "...": "..." }
}
```

#### 提交决策

请求：

```json
{
  "session_id": "session-id",
  "pending_id": "pending-id",
  "decision": "approve|reject|authorization_completed|cancel",
  "feedback": "optional",
  "data": {}
}
```

语义（服务端当前行为）：

| decision | 适用场景 | 服务端行为 |
|---|---|---|
| `approve` | 工具审批通过 | 视为 approved，重放原工具调用 |
| `reject` | 拒绝当前操作 | 记录拒绝并按 runtime 流转 |
| `authorization_completed` | 用户已在浏览器完成外部授权 | 视为 approved；runtime/agent 负责校验 provider 凭证，未授权则拒绝 |
| `cancel` | 放弃当前等待 | 按决策流转（客户端按拒绝/取消语义展示） |

错误约定（当前实现）：

- `400`：请求无效/处理异常（`detail` 字符串）
- `401`：鉴权失败
- `404`：run/session 不存在
- `409`：`session_id` 不匹配、`pending_id` 不匹配、当前 pending 冲突（`detail` 字符串）

幂等：同一 `pending_id` 重复提交相同决策返回 200 且不重复执行工具（已由服务端测试覆盖）。

### 1.3 Pending payload（当前字段，防御式解析）

服务端 `_pending_payload` 当前可能出现字段：

| 字段 | 说明 |
|---|---|
| `pending_id` | HITL 待处理唯一标识，客户端决策必须携带 |
| `kind` / `action` | `tool_approval` 或 `mcp_auth_required`（可能仅有其一） |
| `agent` | 产生 pending 的 agent |
| `tool` | 工具名 |
| `task` | 任务描述 |
| `arguments` | 工具参数（可能含描述性占位，必须防御式展示） |
| `original_query` | 原始用户请求 |
| `provider` | 授权 provider，如 `github` |
| `scopes` | 请求权限 |
| `authorize_url` | 浏览器授权地址 |
| `resource_metadata` | MCP 资源元数据 |
| `redirect_uri` | OAuth 回调地址 |
| `state` | OAuth state，**不是** pending 管理主键 |
| `safety` | 安全级别（可选） |

未冻结字段（服务端后续可能补齐）：`expires_at`、`resume_strategy`、`status`、更严格的 `task/arguments` 语义、结构化错误码。

### 1.4 运行时现实（实现必须考虑）

- `AgentRunManager` 为进程内内存存储：**local-llm-provider 重启后 run/session 状态丢失**。
- `create_run` 会等待 runtime 执行返回；客户端必须有超时与“处理中”状态。
- `state` 包含 `context/history/private_contexts` 等全量信息：不得全量写日志，不得直接渲染敏感/内部字段。

## 2. 客户端必须完成的任务

### A. 基础接入（阻塞，C0）

- [x] **A1. 配置与密钥接入（主进程）**
  - 主进程读取 `LOCAL_LLM_PROVIDER_URL`/`LOCAL_LLM_PROVIDER_ADMIN_TOKEN`（并定义与现有 `LOCAL_LLM_PROVIDER` 的兼容策略）。
  - 通过 NestJS service/受控 IPC 暴露 agent 能力；Renderer 不直接接触 ADMIN_TOKEN。
  - `.env.example`、`system-management/README.md` 补充配置说明。
  - 验收：未配置 token 时返回明确错误；token 不出现在 renderer state、日志、错误堆栈上报。

- [x] **A2. Agent Host API Client（主进程侧）**
  - 封装 `createRun`、`getRun`、`getSessionStatus`、`submitDecision`。
  - TypeScript 类型至少包含：`RunRequest`、`RunResponse`、`PendingAction`、`DecisionRequest`、`AgentApiError`。
  - 统一错误映射：401/403/404/409/400/超时/网络错误；解析 FastAPI `detail`。
  - 防御式解析 `pending`（未知字段容忍、缺字段降级）。
  - 验收：任意 API 失败有可诊断错误；不因缺字段崩溃。

- [x] **A3. 会话与 run 状态管理（renderer + 本地存储）**
  - 维护 `session_id`、当前 `run_id`；持久化最小恢复信息（至少 session_id/run_id）。
  - UI 状态机覆盖：`idle/running/waiting_human/waiting_client/completed/failed/max_iterations/cancelled/error`（未知状态兜底）。
  - 轮询策略：running/waiting_client 时轮询（建议 1-2s + 退避）；waiting_human 停止自动轮询（或低频）；提交决策后立即刷新。
  - 区分恢复场景：客户端重连/刷新可恢复；local-llm-provider 重启导致 404 时提示“会话已失效，请新建 run”。
  - 验收：刷新页面后可恢复到 waiting_human；服务端重启后 404 有明确提示。

### B. HITL 工具审批（C1）

- [x] **B1. tool_approval UI**
  - 当 `pending.kind/action == "tool_approval"`，展示：agent、工具名、任务、参数（JSON 折叠/截断）、安全级别（如有）、原始请求（可选）。
  - 提供“批准 / 拒绝”操作；拒绝可填反馈。
  - 提交：`approve` / `reject`，必须携带 `session_id + pending_id`。
  - 验收：批准后继续执行；拒绝后状态正确刷新并展示结果/错误。

- [x] **B2. 防重复提交与并发保护**
  - 同一 `pending_id` 请求 in-flight 时禁用按钮。
  - 收到 200 刷新状态；收到 409 刷新状态并提示“该请求已处理或已过期”；收到 404 提示会话失效。
  - 验收：快速重复点击不产生重复执行（服务端幂等 + 客户端防抖双保险）。

### C. MCP 授权 HITL（C2）

- [x] **C1. mcp_auth_required UI**
  - 当 `pending.kind/action == "mcp_auth_required"`，展示 provider、scopes、tool/task、资源信息、风险说明。
  - `authorize_url` 仅展示域名/关键信息摘要；不展示 token/code_verifier/state 完整敏感值。
  - 操作：“打开授权链接”“我已完成授权，继续”“取消”。

- [x] **C2. 安全打开浏览器（主进程）**
  - 仅主进程校验 URL 后调用 `shell.openExternal`。
  - 校验：协议 `https:`；禁止 `javascript:`/`file:`/`data:`；禁止内嵌用户名密码；host 在允许列表或与 provider 预期域名匹配；未知域名需二次确认（产品策略明确后实现）。
  - 审计日志仅记录 `provider/domain/pending_id/run_id`，不记录 query/hash。
  - 验收：非法 URL 不打开；renderer 无任意外链打开能力。

- [x] **C3. 授权完成恢复**
  - “我已完成授权，继续”提交 `decision=authorization_completed`（携带 pending_id）。
  - 可选前置检查：主进程调用 `GET /auth/{provider}/status`（带 ADMIN_TOKEN）确认 `connected`；未连接则阻止提交并提示。
  - 服务端返回未授权/凭证无效时，保持 waiting_human 可恢复，不误报成功。
  - 验收：授权后原工具调用重放成功，无需用户重输任务。

- [x] **C4. 取消与异常**
  - 取消提交 `decision=cancel`（或产品定义的等价语义）并刷新状态。
  - 对过期/失效/404/409 做可理解提示与恢复动作。

### D. 安全、日志与文档（C3）

- [x] **D1. 日志与隐私**
  - 禁止记录：ADMIN_TOKEN、OAuth access/refresh token、client secret、code_verifier、授权码、完整 authorize_url query/hash。
  - 允许记录：`run_id/session_id/pending_id/provider/decision/status/httpStatus`。
  - `state` 全量响应不写入日志；UI 仅展示必要字段。

- [x] **D2. 文档同步（基础）**
  - 更新 `system-management/README.md` / `.env.example`：local-llm-provider Agent 配置、鉴权边界、本地单用户假设。
  - 记录对接的 local-llm-provider commit（契约来源）。

### E. 测试与验收（C3）

- [x] **E1. 自动化测试（Vitest）**
  - 主进程 Agent API client：请求头注入、错误映射（401/404/409/400/timeout）、幂等决策处理、非法 URL 拦截。
  - renderer 状态机/纯逻辑：pending 解析、防重复提交、404/409 恢复分支。
  - 不依赖真实 local-llm-provider 服务；使用 mock/fetch stub。

- [x] **E2. 工程门禁（本地）**
  - `cd system-management && npm run test:run`（通过，25 files / 241 tests）
  - `cd system-management && npm run typecheck`（无新增错误；仅既有 `src/main/rust-bridge.ts` 缺少 `../../native/index`）

- [ ] **E3. 端到端联调清单（本地，阻塞：暂不启动 local-llm-provider）**
  - 场景 1：普通 agent run 完成。
  - 场景 2：tool_approval 批准/拒绝。
  - 场景 3：GitHub MCP 未授权 -> `mcp_auth_required` -> 浏览器授权 -> `authorization_completed` -> 工具重放。
  - 场景 4：重复点击批准/继续，不重复执行。
  - 场景 5：客户端刷新/重开后恢复 waiting_human；local-llm-provider 重启后 404 被正确提示。

## 3. 建议实施顺序

1. **C0 基础**：A1-A3（配置、主进程 client、状态模型/轮询）。
2. **C1 审批闭环**：B1-B2（先不接 OAuth）。
3. **C2 授权闭环**：C1-C4（安全打开链接 + 授权恢复）。
4. **C3 加固**：D1-D2、E1-E3（日志、文档、测试、联调）。

## 4. 验收标准（必须满足）

- [x] 只调用 `/v1/agents/*`（通过本地 `/api/agent/*` 代理），不调用旧 `/agents/*`。
- [x] ADMIN_TOKEN 仅主进程持有；renderer/日志/UI 无敏感凭证（UI 脱敏）。
- [x] `tool_approval` 可批准/拒绝，状态正确刷新（代码+单测；E3 真机待验）。
- [x] `mcp_auth_required` 可由主进程安全打开浏览器并在授权后恢复原工具调用（代码+单测；E3 真机待验）。
- [x] `pending_id` 是决策主键；OAuth `state` 不被当作 pending 主键。
- [x] 重复决策本地防重入；服务端 409/404 冲突可恢复（真机幂等待 E3）。
- [x] `authorization_completed` 前先检查授权状态；未授权时阻止提交并提示。
- [x] `npm run test:run` 通过；`npm run typecheck` 无新增错误（仅既有 rust-bridge 环境问题）。

## F. 本地客户端执行（必须，基础版已落地）

> 已按 local-llm-provider `d74be47` 的实际契约接入基础版：`POST /v1/agents/runs/{run_id}/client-results`（`ClientExecutionResultRequest`：`session_id/execution_id/success/data/error`），run 可能返回 `status=waiting_client` + `pending_client_execution`（含 `execution_id/pending_id/tool/task/arguments/required_capability`）。

- [x] **F1. 本地执行器（基础白名单）**
  - 主进程本地执行器：`system-management/src/main/nestjs/services/agent-local-executor.ts`。
  - 当前白名单能力：`system.ping`、`system.info`、`filesystem.list`、`filesystem.read_text`（受 `LOCAL_AGENT_WORKSPACE_ROOT` 限制，默认 `process.cwd()`）。
  - 本地受控 API：`GET /api/agent/local/capabilities`、`POST /api/agent/local/execute`。

- [x] **F2. 执行权限与安全（基础）**
  - 未知 capability 拒绝；文件系统能力限制在 workspace root 内，拒绝越界路径；读文件限制 256KB。
  - 执行请求要求 `run_id/session_id/execution_id`；结果回传同样绑定三者。

- [x] **F3. 结果回传（基础）**
  - renderer 本地执行后通过 `/api/agent/runs/:runId/client-results` 回传结构化结果；支持用户拒绝（`success=false`）。
  - 404/409 触发刷新/恢复提示；重复提交幂等由服务端负责（客户端兼容错误展示）。

- [x] **F4. UI（基础）**
  - Agent 页面展示 `waiting_client` / `pending_client_execution`（tool/capability/task/arguments/execution_id）。
  - 提供“执行并回传”/“拒绝本地执行”；未暴露能力会被阻止并提示。
  - 后续增强：高风险能力分级确认弹窗、按能力粒度授权开关、执行结果历史展示。
