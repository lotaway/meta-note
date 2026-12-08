import type { AgentDecision, AgentPendingAction, AgentRunResponse, AgentRunStatus } from './agent-api'
import { getPendingKind, isPendingDecisionMatch, getPendingClientExecution } from './agent-api'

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
    error: '',
    errorStatus: undefined,
    errorCode: undefined,
    lastUpdatedAt: 0,
    history: [],
}

function upsertHistory(history: AgentRunHistoryItem[], item: AgentRunHistoryItem): AgentRunHistoryItem[] {
    const next = [item, ...history.filter((h) => h.runId !== item.runId)]
    return next.slice(0, 10)
}

export function reduceRunResponse(prev: AgentHitlState, run: AgentRunResponse, query?: string): AgentHitlState {
    const sessionId = run.session_id || prev.sessionId
    const runId = run.run_id || prev.runId
    const status = (run.status || 'idle') as AgentHitlState['status']
    const updatedAt = Date.now()
    const history = runId ? upsertHistory(prev.history, {
        runId,
        sessionId,
        status,
        updatedAt,
        query: query ?? prev.history.find((h) => h.runId === runId)?.query,
    }) : prev.history
    const pendingClient = getPendingClientExecution(run)
    const pendingHuman = run.pending && getPendingKind(run.pending) !== 'client_execution_required' ? run.pending : (run.pending_human ?? null)
    return {
        ...prev,
        sessionId,
        runId,
        status,
        currentAgent: typeof run.current_agent === 'string' ? run.current_agent : prev.currentAgent,
        pending: pendingHuman,
        pendingClient,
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

export function reduceAgentError(prev: AgentHitlState, error: unknown): AgentHitlState {
    const message = error instanceof Error ? error.message : String(error)
    return {
        ...prev,
        error: message,
        errorStatus: getAgentErrorStatus(error),
        errorCode: getAgentErrorCode(error),
        lastUpdatedAt: Date.now(),
    }
}

export function canSubmitDecision(state: AgentHitlState, pendingId: string): boolean {
    if (!state.runId || !state.sessionId) return false
    if (state.status !== 'waiting_human') return false
    if (!state.pending) return false
    return isPendingDecisionMatch(state.pending, pendingId)
}

export function isTerminalStatus(status: AgentHitlState['status']): boolean {
    return status === 'completed' || status === 'failed' || status === 'max_iterations' || status === 'cancelled'
}

export function shouldPollStatus(status: AgentHitlState['status']): boolean {
    return status === 'running' || status === 'waiting_client'
}

export function canSubmitClientResult(state: AgentHitlState, executionId: string): boolean {
    if (!state.runId || !state.sessionId) return false
    if (state.status !== 'waiting_client') return false
    const p = state.pendingClient
    if (!p) return false
    const id = String(p.execution_id || p.pending_id || '')
    return Boolean(id) && id === executionId
}

export function describePendingAction(pending?: AgentPendingAction | null): string {
    const kind = getPendingKind(pending)
    if (kind === 'tool_approval') return '需要工具审批'
    if (kind === 'mcp_auth_required') return '需要 MCP 授权'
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
    if (!canSubmitDecision(state, pendingId)) {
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
    if (code === 'agent_admin_token_missing') return '请在 system-management/.env 配置 LOCAL_LLM_PROVIDER_ADMIN_TOKEN（仅主进程使用）。'
    if (status === 401 || status === 403) return '请检查本地 Agent Provider 配置与 ADMIN_TOKEN。'
    if (status === 404) return '会话或 run 不存在（服务端可能已重启），请新建任务。'
    if (status === 409) return '待处理状态已变化，请刷新当前 run 状态。'
    if (status === 504) return '请求超时，请稍后刷新状态。'
    if (status === 400) return '请求被拒绝或参数无效，请检查当前待处理操作。'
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
            lastUpdatedAt: typeof parsed.lastUpdatedAt === 'number' ? parsed.lastUpdatedAt : 0,
            history: Array.isArray(parsed.history) ? parsed.history.filter((x): x is AgentRunHistoryItem => !!x && typeof x === 'object' && typeof (x as any).runId === 'string').slice(0, 10) : [],
        }
    } catch {
        return initialAgentHitlState
    }
}
