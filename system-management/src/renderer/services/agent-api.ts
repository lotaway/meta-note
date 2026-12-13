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

export type AgentDecision =
    | 'approve'
    | 'reject'
    | 'authorization_completed'
    | 'cancel'
    | 'mark_completed'
    | 'confirm_retry'

// Mirrors AGENT_HOST_CONTRACT.md (local-llm-provider 4b21e58). Keep in sync with
// src/main/nestjs/services/agent-host-client.ts.
export interface AgentPendingAction {
    pending_id?: string
    execution_id?: string
    session_id?: string
    run_id?: string
    kind?: string
    action?: string
    agent?: string
    tool?: string
    task?: string
    arguments?: unknown
    original_query?: string
    provider?: string
    scope?: string | string[]
    authorize_url?: string
    resource_metadata?: unknown
    redirect_uri?: string
    state?: string
    safety?: string
    status?: string
    expires_at?: number | null
    resume_strategy?: string
    effect?: string
    operation?: Record<string, unknown>
    arguments_fingerprint?: string
    tool_schema_version?: string
    request_correlation_id?: string
    required_capability?: string
    client_capabilities?: string[]
    backend_available?: boolean | string
    execution_location?: string
    [key: string]: unknown
}

export interface AgentRunState {
    status?: string
    current_agent?: string | null
    iteration_count?: number
    iteration_count_round?: number
    max_iterations?: number
    error_message?: string
    has_final_result?: boolean
    [key: string]: unknown
}

export interface AgentRunResponse {
    run_id: string
    session_id: string
    status: AgentRunStatus
    current_agent?: string | null
    pending?: AgentPendingAction | null
    pending_client_execution?: AgentPendingAction | null
    pending_human?: AgentPendingAction | null
    state?: AgentRunState
    [key: string]: unknown
}

export interface AgentRunRequest {
    query?: unknown
    messages?: unknown[]
    session_id?: string | null
    start_agent?: string
    context?: Record<string, unknown>
    client_capabilities?: string[]
    background?: boolean
}

export interface AgentDecisionRequest {
    session_id: string
    pending_id: string
    decision: AgentDecision
    feedback?: string
    data?: unknown
}

export interface AgentClientResultRequest {
    session_id: string
    execution_id: string
    success: boolean
    data?: unknown
    error?: string
}

export interface AgentClientRegistration {
    client_id: string
    client_name?: string
    capabilities?: string[]
    authorized_capabilities?: string[]
    status?: string
    registered_at?: number
    updated_at?: number
    last_seen_at?: number
    [key: string]: unknown
}

export interface LocalExecutionRequest {
    run_id: string
    session_id: string
    execution_id: string
    tool?: string
    task?: string
    arguments?: unknown
    required_capability?: string
}

export interface LocalExecutionResult {
    success: boolean
    data?: unknown
    error?: string
}

export interface LocalAgentCapabilities {
    capabilities: string[]
    categories?: Record<string, string[]>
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

function detailMessage(detail: unknown): string | undefined {
    if (typeof detail === 'string' && detail.trim()) return detail
    if (Array.isArray(detail)) {
        const parts = detail
            .map((item) => {
                if (typeof item === 'string') return item
                if (item && typeof item === 'object' && 'msg' in item) {
                    const msg = (item as { msg?: unknown }).msg
                    const loc = (item as { loc?: unknown }).loc
                    const where = Array.isArray(loc) ? loc.filter((x) => typeof x === 'string' || typeof x === 'number').join('.') : ''
                    return where ? `${where}: ${String(msg)}` : String(msg)
                }
                return ''
            })
            .filter(Boolean)
        if (parts.length) return parts.join('; ')
    }
    if (detail && typeof detail === 'object') {
        const value = detail as Record<string, unknown>
        if (typeof value.message === 'string' && value.message.trim()) return value.message
        if (value.error && typeof value.error === 'object') return detailMessage(value.error)
    }
    return undefined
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
            || detailMessage((data as any)?.detail)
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
        body: JSON.stringify({ background: true, ...req }),
    }, base)
}

export async function getAgentRun(runId: string, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>(`/api/agent/runs/${encodeURIComponent(runId)}`, {
        method: 'GET',
    }, base)
}

export async function cancelAgentRun(runId: string, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>(`/api/agent/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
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
    status?: 'connected' | 'expired' | 'missing' | string
    connected?: boolean
    token_type?: string
    scope?: string
    expires_at?: number
    user_id_string?: string
    [key: string]: unknown
}

export async function getAgentAuthStatus(provider: string, base?: string): Promise<AgentAuthStatus> {
    return request<AgentAuthStatus>(`/api/agent/auth/${encodeURIComponent(provider)}/status`, {
        method: 'GET',
    }, base)
}

export async function revokeAgentAuth(provider: string, base?: string): Promise<{ provider: string; revoked: boolean }> {
    return request<{ provider: string; revoked: boolean }>(`/api/agent/auth/${encodeURIComponent(provider)}/revoke`, {
        method: 'POST',
    }, base)
}

export async function submitAgentClientResult(runId: string, req: AgentClientResultRequest, base?: string): Promise<AgentRunResponse> {
    return request<AgentRunResponse>(`/api/agent/runs/${encodeURIComponent(runId)}/client-results`, {
        method: 'POST',
        body: JSON.stringify(req),
    }, base)
}

export async function getAgentLocalCapabilities(base?: string): Promise<LocalAgentCapabilities> {
    return request<LocalAgentCapabilities>('/api/agent/local/capabilities', { method: 'GET' }, base)
}

export async function executeAgentLocal(req: LocalExecutionRequest, base?: string): Promise<LocalExecutionResult> {
    return request<LocalExecutionResult>('/api/agent/local/execute', {
        method: 'POST',
        body: JSON.stringify(req),
    }, base)
}

export async function registerAgentClient(capabilities?: string[], base?: string): Promise<AgentClientRegistration> {
    return request<AgentClientRegistration>('/api/agent/clients/register', {
        method: 'POST',
        body: JSON.stringify(capabilities ? { capabilities } : {}),
    }, base)
}

export async function getAgentClientMe(base?: string): Promise<AgentClientRegistration> {
    return request<AgentClientRegistration>('/api/agent/clients/me', { method: 'GET' }, base)
}

export function getPendingClientExecution(run: AgentRunResponse | null | undefined): AgentPendingAction | null {
    if (!run) return null
    const p = run.pending_client_execution ?? (getPendingKind(run.pending) === 'client_execution_required' ? run.pending : null)
    return p && typeof p === 'object' ? p : null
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

export function isClientExecutionPending(pending?: AgentPendingAction | null): boolean {
    const kind = getPendingKind(pending)
    return kind === 'client_execution_required' || kind === 'client_execution'
}
