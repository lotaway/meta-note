import { apiFetch, resolveApiBase } from './local-api'

export type AgentRunStatus =
    | 'running'
    | 'waiting_human'
    | 'waiting_client'
    | 'completed'
    | 'failed'
    | 'max_iterations'
    | 'cancelled'
    | string

export type AgentDecision = 'approve' | 'reject' | 'authorization_completed' | 'cancel'

export interface AgentPendingAction {
    pending_id?: string
    kind?: string
    action?: string
    agent?: string
    tool?: string
    task?: string
    arguments?: unknown
    original_query?: string
    provider?: string
    scopes?: unknown
    authorize_url?: string
    resource_metadata?: unknown
    redirect_uri?: string
    state?: string
    safety?: string
    [key: string]: unknown
}

export interface AgentRunResponse {
    run_id: string
    session_id: string
    status: AgentRunStatus
    current_agent?: string | null
    pending?: AgentPendingAction | null
    state?: Record<string, unknown>
    [key: string]: unknown
}

export interface AgentRunRequest {
    query?: unknown
    messages?: unknown[]
    session_id?: string
    start_agent?: string
    context?: Record<string, unknown>
}

export interface AgentDecisionRequest {
    session_id: string
    pending_id: string
    decision: AgentDecision
    feedback?: string
    data?: unknown
}

export interface AgentApiError extends Error {
    status?: number
    code?: string
    detail?: unknown
}

async function parseJson<T>(response: Response): Promise<T> {
    const text = await response.text()
    if (!text) return {} as T
    try {
        return JSON.parse(text) as T
    } catch {
        return { detail: text } as T
    }
}

async function request<T>(path: string, init: RequestInit = {}, base?: string): Promise<T> {
    const response = await apiFetch(path, {
        ...init,
        headers: {
            'Content-Type': 'application/json',
            ...(init.headers || {}),
        },
    }, resolveApiBase(base))

    const data = await parseJson<T & { error?: string; code?: string; detail?: unknown }>(response)
    if (!response.ok) {
        const err = new Error(
            (typeof (data as any)?.error === 'string' && (data as any).error)
            || (typeof (data as any)?.detail === 'string' && (data as any).detail)
            || `Agent API request failed (${response.status})`
        ) as AgentApiError
        err.status = response.status
        err.code = typeof (data as any)?.code === 'string' ? (data as any).code : undefined
        err.detail = (data as any)?.detail
        throw err
    }
    return data
}

export async function createAgentRun(req: AgentRunRequest, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>('/api/agent/runs', {
        method: 'POST',
        body: JSON.stringify(req),
    }, base)
}

export async function getAgentRun(runId: string, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>(`/api/agent/runs/${encodeURIComponent(runId)}`, {
        method: 'GET',
    }, base)
}

export async function getAgentSessionStatus(sessionId: string, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>(`/api/agent/sessions/${encodeURIComponent(sessionId)}/status`, {
        method: 'GET',
    }, base)
}

export async function submitAgentDecision(runId: string, req: AgentDecisionRequest, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>(`/api/agent/runs/${encodeURIComponent(runId)}/decisions`, {
        method: 'POST',
        body: JSON.stringify(req),
    }, base)
}

export interface AgentAuthStatus {
    provider: string
    connected?: boolean
    status?: string
    [key: string]: unknown
}

export async function getAgentAuthStatus(provider: string, base?: string): Promise<AgentAuthStatus> {
    return request<AgentAuthStatus>(`/api/agent/auth/${encodeURIComponent(provider)}/status`, {
        method: 'GET',
    }, base)
}

export function getPendingKind(pending?: AgentPendingAction | null): string {
    if (!pending) return ''
    const kind = pending.kind || pending.action
    return typeof kind === 'string' ? kind : ''
}

export function isPendingDecisionMatch(pending: AgentPendingAction | null | undefined, pendingId: string): boolean {
    if (!pending || !pendingId) return false
    return pending.pending_id === pendingId
}
