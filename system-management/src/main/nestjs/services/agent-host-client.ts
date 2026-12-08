export type AgentDecision = 'approve' | 'reject' | 'authorization_completed' | 'cancel'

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

export interface AgentClientResultRequest {
    session_id: string
    execution_id: string
    success: boolean
    data?: unknown
    error?: string
}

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
    status: string
    current_agent?: string | null
    pending?: AgentPendingAction | null
    state?: Record<string, unknown>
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

function asMessage(detail: unknown, fallback: string): string {
    if (typeof detail === 'string' && detail.trim()) return detail
    if (detail && typeof detail === 'object' && 'message' in detail) {
        const msg = (detail as { message?: unknown }).message
        if (typeof msg === 'string' && msg.trim()) return msg
    }
    return fallback
}

export function resolveAgentProviderBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.LOCAL_LLM_PROVIDER_URL?.trim()
    if (explicit) return trimTrailingSlash(explicit)
    const legacy = env.LOCAL_LLM_PROVIDER?.trim()
    if (legacy) return trimTrailingSlash(legacy)
    return 'http://127.0.0.1:8434'
}

export function resolveAgentProviderToken(env: NodeJS.ProcessEnv = process.env): string {
    return env.LOCAL_LLM_PROVIDER_ADMIN_TOKEN?.trim() || ''
}

export class AgentHostClient {
    constructor(
        private readonly baseUrl = resolveAgentProviderBaseUrl(),
        private readonly adminToken = resolveAgentProviderToken(),
        private readonly timeoutMs = 120_000,
        private readonly fetchImpl: typeof fetch = fetch,
    ) {}

    private ensureConfigured(): void {
        if (!this.adminToken) {
            throw new AgentHostError({
                status: 401,
                code: 'agent_admin_token_missing',
                message: 'LOCAL_LLM_PROVIDER_ADMIN_TOKEN is not configured',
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
                    Authorization: `Bearer ${this.adminToken}`,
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
                const detail = data && typeof data === 'object' && 'detail' in (data as any)
                    ? (data as any).detail
                    : data
                throw new AgentHostError({
                    status: response.status,
                    code: `agent_http_${response.status}`,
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
        return this.request<AgentRunResponse>('/v1/agents/runs', {
            method: 'POST',
            body: JSON.stringify(req),
        })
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

    async submitDecision(runId: string, req: AgentDecisionRequest): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/runs/${encodeURIComponent(runId)}/decisions`, {
            method: 'POST',
            body: JSON.stringify(req),
        })
    }

    async getAuthStatus(provider: string): Promise<Record<string, unknown>> {
        return this.request<Record<string, unknown>>(`/auth/${encodeURIComponent(provider)}/status`, {
            method: 'GET',
        }, 30_000)
    }

    async submitClientResult(runId: string, req: AgentClientResultRequest): Promise<AgentRunResponse> {
        return this.request<AgentRunResponse>(`/v1/agents/runs/${encodeURIComponent(runId)}/client-results`, {
            method: 'POST',
            body: JSON.stringify(req),
        })
    }
}
