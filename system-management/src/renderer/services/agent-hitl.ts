import type { AgentDecision, AgentPendingAction, AgentRunResponse, AgentRunState, AgentRunStatus } from './agent-api'
import {
    getPendingKind,
    isPendingDecisionMatch,
    getPendingClientExecution,
    isClientExecutionPending,
} from './agent-api'

export interface AgentRunHistoryItem {
    runId: string
    sessionId: string
    status: AgentRunStatus | 'idle'
    updatedAt: number
    query?: string
}

export interface AgentHitlState {
    sessionId: string
    runId: string
    status: AgentRunStatus | 'idle'
    currentAgent?: string
    pending: AgentPendingAction | null
    pendingClient: AgentPendingAction | null
    runState?: AgentRunState
    stateError: string
    error: string
    errorStatus?: number
    errorCode?: string
    lastUpdatedAt: number
    history: AgentRunHistoryItem[]
}

export const initialAgentHitlState: AgentHitlState = {
    sessionId: '',
    runId: '',
    status: 'idle',
    currentAgent: undefined,
    pending: null,
    pendingClient: null,
    runState: undefined,
    stateError: '',
    error: '',
    errorStatus: undefined,
    errorCode: undefined,
    lastUpdatedAt: 0,
    history: [],
}

export const PENDING_DECISIONS: Record<string, AgentDecision[]> = {
    tool_approval: ['approve', 'reject', 'cancel'],
    operation_approval: ['approve', 'reject', 'cancel'],
    mcp_auth_required: ['authorization_completed', 'reject', 'cancel'],
    write_outcome_confirmation: ['mark_completed', 'confirm_retry', 'cancel'],
}

export function getAllowedDecisions(kind: string): AgentDecision[] {
    return PENDING_DECISIONS[kind] ? [...PENDING_DECISIONS[kind]] : []
}

export function isDecisionAllowed(kind: string, decision: AgentDecision): boolean {
    return getAllowedDecisions(kind).includes(decision)
}

export function isPendingExpired(pending: AgentPendingAction | null | undefined, nowMs = Date.now()): boolean {
    const expiresAt = pending?.expires_at
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return false
    // Contract uses epoch seconds; tolerate milliseconds from older mocks.
    const expiresAtMs = expiresAt > 1e12 ? expiresAt : expiresAt * 1000
    return expiresAtMs <= nowMs
}

function upsertHistory(history: AgentRunHistoryItem[], item: AgentRunHistoryItem): AgentRunHistoryItem[] {
    const next = [item, ...history.filter((h) => h.runId !== item.runId)]
    return next.slice(0, 10)
}

function effectiveStatus(run: AgentRunResponse): AgentHitlState['status'] {
    const status = (run.status || 'idle') as AgentHitlState['status']
    if (status === 'failed' && run.state?.error_message === 'Run cancelled') return 'cancelled'
    return status
}

export function reduceRunResponse(prev: AgentHitlState, run: AgentRunResponse, query?: string): AgentHitlState {
    const sessionId = run.session_id || prev.sessionId
    const runId = run.run_id || prev.runId
    const status = effectiveStatus(run)
    const updatedAt = Date.now()
    const history = runId ? upsertHistory(prev.history, {
        runId,
        sessionId,
        status,
        updatedAt,
        query: query ?? prev.history.find((h) => h.runId === runId)?.query,
    }) : prev.history
    const pendingClient = getPendingClientExecution(run)
    const pendingHuman = run.pending_human
        ?? (!isClientExecutionPending(run.pending) ? run.pending : null)
        ?? null
    return {
        ...prev,
        sessionId,
        runId,
        status,
        currentAgent: typeof run.current_agent === 'string' ? run.current_agent : prev.currentAgent,
        pending: pendingHuman,
        pendingClient,
        runState: run.state && typeof run.state === 'object' ? run.state : prev.runState,
        stateError: typeof run.state?.error_message === 'string' ? run.state.error_message : '',
        error: '',
        errorStatus: undefined,
        errorCode: undefined,
        lastUpdatedAt: updatedAt,
        history,
    }
}

export function getAgentErrorStatus(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') return undefined
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' ? status : undefined
}

export function getAgentErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
}

export function getAgentErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

export function reduceAgentError(prev: AgentHitlState, error: unknown): AgentHitlState {
    const message = getAgentErrorMessage(error)
    return {
        ...prev,
        error: message,
        errorStatus: getAgentErrorStatus(error),
        errorCode: getAgentErrorCode(error),
        lastUpdatedAt: Date.now(),
    }
}

export function canSubmitDecision(state: AgentHitlState, pendingId: string, decision?: AgentDecision): boolean {
    if (!state.runId || !state.sessionId) return false
    if (state.status !== 'waiting_human') return false
    if (!state.pending) return false
    if (!isPendingDecisionMatch(state.pending, pendingId)) return false
    if (isPendingExpired(state.pending)) return false
    if (decision && !isDecisionAllowed(getPendingKind(state.pending), decision)) return false
    return true
}

export function isTerminalStatus(status: AgentHitlState['status']): boolean {
    return status === 'completed' || status === 'failed' || status === 'max_iterations' || status === 'cancelled'
}

export function shouldPollStatus(status: AgentHitlState['status']): boolean {
    // Entering waiting_human/waiting_client is a stable hand-off point. A
    // background run only needs polling while it is actively running.
    return status === 'running'
}

export function canSubmitClientResult(state: AgentHitlState, executionId: string): boolean {
    if (!state.runId || !state.sessionId) return false
    if (state.status !== 'waiting_client') return false
    const p = state.pendingClient
    if (!p) return false
    if (isPendingExpired(p)) return false
    const id = String(p.execution_id || p.pending_id || '')
    return Boolean(id) && id === executionId
}

export function describePendingAction(pending?: AgentPendingAction | null): string {
    const kind = getPendingKind(pending)
    const provider = typeof pending?.provider === 'string' ? pending.provider : ''
    if (kind === 'tool_approval') return '需要工具审批'
    if (kind === 'operation_approval') return '需要写操作审批'
    if (kind === 'mcp_auth_required') {
        if (provider.toLowerCase() === 'figma') return '需要 Figma 授权'
        return provider ? `需要 ${provider} 授权` : '需要 MCP 授权'
    }
    if (kind === 'write_outcome_confirmation') return '写操作结果不确定，需要确认'
    if (kind === 'client_execution_required' || kind === 'client_execution') return '需要本地客户端执行'
    if (kind) return `需要人工处理：${kind}`
    return '需要人工处理'
}

export function buildDecisionRequest(
    state: AgentHitlState,
    decision: AgentDecision,
    pendingId: string,
    feedback?: string,
): { runId: string; payload: { session_id: string; pending_id: string; decision: AgentDecision; feedback?: string } } {
    if (!canSubmitDecision(state, pendingId, decision)) {
        const kind = getPendingKind(state.pending)
        if (isPendingExpired(state.pending)) throw new Error('当前待处理操作已过期，请刷新状态')
        if (kind && !isDecisionAllowed(kind, decision)) {
            throw new Error(`当前 ${kind} 不支持决策 ${decision}`)
        }
        throw new Error('当前没有可提交的待处理操作')
    }
    return {
        runId: state.runId,
        payload: {
            session_id: state.sessionId,
            pending_id: pendingId,
            decision,
            ...(feedback ? { feedback } : {}),
        },
    }
}

export function getRecoveryHint(error: unknown): string {
    const status = getAgentErrorStatus(error)
    const code = (error && typeof error === 'object' && typeof (error as any).code === 'string') ? (error as any).code as string : ''
    const message = getAgentErrorMessage(error)
    if (code === 'agent_admin_token_missing') return '请在 system-management/.env 配置 LOCAL_LLM_PROVIDER_ADMIN_TOKEN 或 LOCAL_LLM_PROVIDER_CLIENT_TOKEN（仅主进程使用）。'
    if (code === 'agent_unsupported_auth_flow' || /unsupported_auth_flow/.test(message)) return '该 Provider 不支持此授权流程，请使用浏览器 Web 授权。'
    if (status === 401) return '凭据无效或客户端凭证已被撤销，请更新主进程配置后重启。'
    if (status === 403) return /another client|does not belong/i.test(message)
        ? '该 run/session 属于其他客户端，请新建会话。'
        : '客户端能力未注册或未授权，请检查能力配置并重新注册。'
    if (status === 404) return '会话或 run 不存在（服务端可能已重启且未启用持久化），请新建任务。'
    if (status === 409) {
        if (/expired/i.test(message)) return '待处理操作已过期，请刷新状态。'
        if (/already decided|conflicts with previous/i.test(message)) return '该操作已处理，请刷新状态。'
        if (/not authorized/i.test(message)) return 'Provider 授权尚未生效，请完成授权后刷新。'
        if (/active run/i.test(message)) return '当前会话已有进行中的 run，请继续轮询或新建会话。'
        if (/not resumable|offline|register/i.test(message)) return '运行状态不可恢复或客户端已离线，请刷新/重新注册。'
        return '待处理状态已变化，请刷新当前 run 状态。'
    }
    if (status === 422) return '决策值不被服务端接受，请刷新后使用当前待处理操作支持的按钮。'
    if (status === 504) return '请求超时，请稍后刷新状态。'
    if (status === 400) {
        if (/session_id/i.test(message)) return 'session_id 无效（空字符串不允许），请新建会话。'
        return '请求被拒绝或参数无效，请检查当前待处理操作。'
    }
    if (status === 502) return '无法连接 local-llm-provider，请确认服务已启动。'
    return '请稍后重试或刷新状态。'
}

export function persistAgentHitlState(state: AgentHitlState): void {
    try {
        localStorage.setItem('agent-hitl-state', JSON.stringify({
            sessionId: state.sessionId,
            runId: state.runId,
            status: state.status,
            currentAgent: state.currentAgent,
            pending: state.pending,
            pendingClient: state.pendingClient,
            runState: state.runState,
            stateError: state.stateError,
            lastUpdatedAt: state.lastUpdatedAt,
            history: state.history,
        }))
    } catch {
        // ignore storage failures
    }
}

export function loadAgentHitlState(): AgentHitlState {
    try {
        const raw = localStorage.getItem('agent-hitl-state')
        if (!raw) return initialAgentHitlState
        const parsed = JSON.parse(raw) as Partial<AgentHitlState>
        return {
            ...initialAgentHitlState,
            sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : '',
            runId: typeof parsed.runId === 'string' ? parsed.runId : '',
            status: typeof parsed.status === 'string' ? (parsed.status as AgentHitlState['status']) : 'idle',
            currentAgent: typeof parsed.currentAgent === 'string' ? parsed.currentAgent : undefined,
            pending: parsed.pending && typeof parsed.pending === 'object' ? parsed.pending as AgentPendingAction : null,
            pendingClient: (parsed as any).pendingClient && typeof (parsed as any).pendingClient === 'object' ? (parsed as any).pendingClient as AgentPendingAction : null,
            runState: parsed.runState && typeof parsed.runState === 'object' ? parsed.runState : undefined,
            stateError: typeof parsed.stateError === 'string' ? parsed.stateError : '',
            lastUpdatedAt: typeof parsed.lastUpdatedAt === 'number' ? parsed.lastUpdatedAt : 0,
            history: Array.isArray(parsed.history) ? parsed.history.filter((x): x is AgentRunHistoryItem => !!x && typeof x === 'object' && typeof (x as any).runId === 'string').slice(0, 10) : [],
        }
    } catch {
        return initialAgentHitlState
    }
}
