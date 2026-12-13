export type AgentDecision =
    | 'approve'
    | 'reject'
    | 'authorization_completed'
    | 'cancel'
    | 'mark_completed'
    | 'confirm_retry'

export type AgentAuthMode = 'admin' | 'client'

export interface AgentProviderAuth {
    token: string
    mode: AgentAuthMode
    clientId?: string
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

export interface AgentClientRegistrationRequest {
    capabilities: string[]
    client_name?: string
    metadata?: Record<string, unknown>
}

export interface AgentClientRegistrationResponse {
    client_id: string
    client_name?: string
    capabilities: string[]
    authorized_capabilities: string[]
    status: string
    registered_at?: number
    updated_at?: number
    last_seen_at?: number
    [key: string]: unknown
}

// Mirrors AGENT_HOST_CONTRACT.md (local-llm-provider 4b21e58).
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
    status: string
    current_agent?: string | null
    pending?: AgentPendingAction | null
    pending_human?: AgentPendingAction | null
    pending_client_execution?: AgentPendingAction | null
    state?: AgentRunState
    [key: string]: unknown
}

export interface AgentAuthStatusResponse {
    provider: string
    status?: 'connected' | 'expired' | 'missing' | string
    token_type?: string
    scope?: string
    expires_at?: number
    user_id_string?: string
    [key: string]: unknown
}

export interface AgentApiErrorShape {
    status: number
    code: string
    message: string
    detail?: unknown
}

export class AgentHostError extends Error {
    status: number
    code: string
    detail?: unknown

    constructor(shape: AgentApiErrorShape) {
        super(shape.message)
        this.name = 'AgentHostError'
        this.status = shape.status
        this.code = shape.code
        this.detail = shape.detail
    }
}

function trimTrailingSlash(value: string): string {
    return value.replace(/\/$/, '')
}

function detailToMessage(detail: unknown): string | undefined {
    if (typeof detail === 'string' && detail.trim()) return detail
    if (Array.isArray(detail)) {
        // FastAPI 422 validation errors: [{ loc, msg, type }]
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
        if (typeof value.code === 'string' && value.code.trim()) return value.code
        if (value.error && typeof value.error === 'object') return detailToMessage(value.error)
    }
    return undefined
}

function asMessage(detail: unknown, fallback: string): string {
    return detailToMessage(detail) || fallback
}

function structuredErrorCode(data: unknown): string | undefined {
    if (!data || typeof data !== 'object') return undefined
    const error = (data as Record<string, unknown>).error
    if (error && typeof error === 'object' && typeof (error as Record<string, unknown>).code === 'string') {
        return String((error as Record<string, unknown>).code)
    }
    return undefined
}

function structuredErrorDetail(data: unknown): unknown {
    if (!data || typeof data !== 'object') return undefined
    const error = (data as Record<string, unknown>).error
    return error && typeof error === 'object' ? error : undefined
}

export function resolveAgentProviderBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.LOCAL_LLM_PROVIDER_URL?.trim()
    if (explicit) return trimTrailingSlash(explicit)
    const legacy = env.LOCAL_LLM_PROVIDER?.trim()
    if (legacy) return trimTrailingSlash(legacy)
    return 'http://127.0.0.1:8434'
}

export function resolveAgentProviderAuth(env: NodeJS.ProcessEnv = process.env): AgentProviderAuth {
    const clientToken = env.LOCAL_LLM_PROVIDER_CLIENT_TOKEN?.trim()
    if (clientToken) {
        return {
            token: clientToken,
            mode: 'client',
            clientId: env.LOCAL_LLM_PROVIDER_CLIENT_ID?.trim() || undefined,
        }
    }
    return {
        token: env.LOCAL_LLM_PROVIDER_ADMIN_TOKEN?.trim() || '',
        mode: 'admin',
    }
}

export function resolveAgentProviderToken(env: NodeJS.ProcessEnv = process.env): string {
    return resolveAgentProviderAuth(env).token
}

export function resolveAgentCreateRunTimeout(env: NodeJS.ProcessEnv = process.env): number {
    const raw = Number(env.LOCAL_LLM_PROVIDER_AGENT_CREATE_TIMEOUT_MS)
    // Background creation only waits for the run record to be accepted.
    if (Number.isFinite(raw) && raw > 0) return raw
    return 30_000
}

export function resolveAgentSyncRunTimeout(env: NodeJS.ProcessEnv = process.env): number {
    const raw = Number(env.LOCAL_LLM_PROVIDER_AGENT_SYNC_TIMEOUT_MS)
    // Sync debug mode waits for the full agent loop; keep the old 120s only as a floor.
    if (Number.isFinite(raw) && raw > 0) return raw
    return 15 * 60_000
}

export class AgentHostClient {
    constructor(
        private readonly baseUrl = resolveAgentProviderBaseUrl(),
        private readonly token = resolveAgentProviderToken(),
        private readonly timeoutMs = 120_000,
        private readonly fetchImpl: typeof fetch = fetch,
        private readonly authMode: AgentAuthMode = 'admin',
    ) {}

    getAuthMode(): AgentAuthMode {
        return this.authMode
    }

    isClientMode(): boolean {
        return this.authMode === 'client'
    }

    private ensureConfigured(): void {
        if (!this.token) {
            throw new AgentHostError({
                status: 401,
                code: 'agent_admin_token_missing',
                message: 'LOCAL_LLM_PROVIDER_ADMIN_TOKEN or LOCAL_LLM_PROVIDER_CLIENT_TOKEN is not configured',
            })
        }
    }

    private async request<T>(path: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<T> {
        this.ensureConfigured()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
            const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
                ...init,
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                    ...(init.headers || {}),
                },
                signal: controller.signal,
            })

            const text = await response.text()
            let data: unknown = undefined
            if (text) {
                try { data = JSON.parse(text) } catch { data = text }
            }

            if (!response.ok) {
                const payload = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
                const detail = payload && 'detail' in payload
                    ? payload.detail
                    : structuredErrorDetail(data) ?? data
                const errorCode = structuredErrorCode(data)
                throw new AgentHostError({
                    status: response.status,
                    code: errorCode ? `agent_${errorCode}` : `agent_http_${response.status}`,
                    message: asMessage(detail, `Agent provider request failed (${response.status})`),
                    detail,
                })
            }

            return data as T
        } catch (error: any) {
            if (error instanceof AgentHostError) throw error
            if (error?.name === 'AbortError') {
                throw new AgentHostError({
                    status: 504,
                    code: 'agent_timeout',
                    message: `Agent provider request timed out after ${timeoutMs}ms`,
                })
            }
            throw new AgentHostError({
                status: 502,
                code: 'agent_network_error',
                message: asMessage(error?.message, 'Failed to reach local-llm-provider agent API'),
            })
        } finally {
            clearTimeout(timer)
        }
    }

    async createRun(req: AgentRunRequest): Promise<AgentRunResponse> {
        const background = req.background !== false
        return this.request<AgentRunResponse>('/v1/agents/runs', {
            method: 'POST',
            body: JSON.stringify({ ...req, background }),
        }, background ? resolveAgentCreateRunTimeout() : Math.max(this.timeoutMs, resolveAgentSyncRunTimeout()))
    }

    async getRun(runId: string): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/runs/${encodeURIComponent(runId)}`, {
            method: 'GET',
        }, 30_000)
    }

    async getSessionStatus(sessionId: string): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/sessions/${encodeURIComponent(sessionId)}/status`, {
            method: 'GET',
        }, 30_000)
    }

    async cancelRun(runId: string): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/runs/${encodeURIComponent(runId)}/cancel`, {
            method: 'POST',
        }, 30_000)
    }

    async submitDecision(runId: string, req: AgentDecisionRequest): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/runs/${encodeURIComponent(runId)}/decisions`, {
            method: 'POST',
            body: JSON.stringify(req),
        })
    }

    async getAuthStatus(provider: string): Promise<AgentAuthStatusResponse> {
        return this.request<AgentAuthStatusResponse>(`/auth/${encodeURIComponent(provider)}/status`, {
            method: 'GET',
        }, 30_000)
    }

    async revokeAuth(provider: string): Promise<{ provider: string; revoked: boolean; [key: string]: unknown }> {
        return this.request<{ provider: string; revoked: boolean; [key: string]: unknown }>(`/auth/${encodeURIComponent(provider)}/revoke`, {
            method: 'POST',
        }, 30_000)
    }

    async submitClientResult(runId: string, req: AgentClientResultRequest): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/runs/${encodeURIComponent(runId)}/client-results`, {
            method: 'POST',
            body: JSON.stringify(req),
        })
    }

    async registerClient(req: AgentClientRegistrationRequest): Promise<AgentClientRegistrationResponse> {
        return this.request<AgentClientRegistrationResponse>('/v1/agents/clients/register', {
            method: 'POST',
            body: JSON.stringify(req),
        }, 30_000)
    }

    async heartbeatClient(): Promise<AgentClientRegistrationResponse> {
        return this.request<AgentClientRegistrationResponse>('/v1/agents/clients/heartbeat', {
            method: 'POST',
        }, 30_000)
    }

    async disconnectClient(): Promise<AgentClientRegistrationResponse> {
        return this.request<AgentClientRegistrationResponse>('/v1/agents/clients/disconnect', {
            method: 'POST',
        }, 30_000)
    }

    async getClientMe(): Promise<Record<string, unknown>> {
        return this.request<Record<string, unknown>>('/v1/agents/clients/me', {
            method: 'GET',
        }, 30_000)
    }
}
