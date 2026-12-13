import type { AgentClientRegistrationResponse, AgentHostClient } from './agent-host-client'
import { AgentHostError } from './agent-host-client'
import { listLocalAgentCapabilityCategories } from './agent-local-executor'

const DEFAULT_HEARTBEAT_MS = 30_000
const MIN_HEARTBEAT_MS = 5_000

function resolveHeartbeatInterval(env: NodeJS.ProcessEnv = process.env): number {
    const raw = Number(env.LOCAL_LLM_PROVIDER_CLIENT_HEARTBEAT_MS)
    if (Number.isFinite(raw) && raw >= MIN_HEARTBEAT_MS) return raw
    return DEFAULT_HEARTBEAT_MS
}

function asRegistrationError(error: unknown): string {
    if (error instanceof AgentHostError) return `${error.status}/${error.code}: ${error.message}`
    return error instanceof Error ? error.message : String(error)
}

/**
 * Owns the client credential lifecycle: register on startup, heartbeat while
 * running, re-register after capability changes or "client offline" conflicts,
 * and disconnect on shutdown. Admin-token mode keeps working but cannot
 * register; it relies on client_capabilities on each run request.
 */
export class AgentClientSession {
    private heartbeatTimer: NodeJS.Timeout | null = null
    private registered = false
    private stopped = false
    private lastCapabilities: string[] = []
    private lastRegistration: AgentClientRegistrationResponse | null = null
    private lastError: string = ''

    constructor(
        private readonly client: AgentHostClient,
        private readonly getCapabilities: () => string[] = listLocalAgentCapabilityCategories,
        private readonly env: NodeJS.ProcessEnv = process.env,
    ) {}

    isClientMode(): boolean {
        return this.client.isClientMode()
    }

    getLastRegistration(): AgentClientRegistrationResponse | null {
        return this.lastRegistration
    }

    getLastError(): string {
        return this.lastError
    }

    async start(): Promise<void> {
        if (this.stopped || !this.isClientMode()) return
        await this.ensureRegistered()
        if (this.stopped || !this.registered) return
        this.startHeartbeat()
    }

    private startHeartbeat(): void {
        this.stopHeartbeat()
        const interval = resolveHeartbeatInterval(this.env)
        this.heartbeatTimer = setInterval(() => {
            void this.heartbeat().catch(() => { /* heartbeat errors are retried by the next tick */ })
        }, interval)
        this.heartbeatTimer.unref?.()
    }

    private stopHeartbeat(): void {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer)
            this.heartbeatTimer = null
        }
    }

    async ensureRegistered(force = false): Promise<AgentClientRegistrationResponse | null> {
        if (!this.isClientMode()) return null
        const capabilities = this.getCapabilities().slice().sort()
        const changed = capabilities.join('\n') !== this.lastCapabilities.join('\n')
        if (!force && this.registered && !changed) return this.lastRegistration
        return this.register(capabilities)
    }

    async register(capabilities = this.getCapabilities().slice().sort()): Promise<AgentClientRegistrationResponse | null> {
        if (!this.isClientMode()) return null
        try {
            const registration = await this.client.registerClient({
                capabilities,
                client_name: this.env.LOCAL_LLM_PROVIDER_CLIENT_NAME?.trim() || 'meta-note',
                metadata: { app: 'meta-note' },
            })
            this.registered = true
            this.lastCapabilities = capabilities
            this.lastRegistration = registration
            this.lastError = ''
            return registration
        } catch (error) {
            this.registered = false
            this.lastError = asRegistrationError(error)
            throw error
        }
    }

    async heartbeatNow(): Promise<void> {
        if (!this.isClientMode() || this.stopped) return
        try {
            const registration = await this.client.heartbeatClient()
            this.registered = true
            this.lastRegistration = registration
            this.lastError = ''
        } catch (error) {
            this.registered = false
            this.lastError = asRegistrationError(error)
            if (error instanceof AgentHostError && (error.status === 404 || error.status === 409)) {
                await this.ensureRegistered(true)
                return
            }
            throw error
        }
    }

    private async heartbeat(): Promise<void> {
        await this.ensureRegistered()
        await this.heartbeatNow()
    }

    async stop(): Promise<void> {
        this.stopped = true
        this.stopHeartbeat()
        if (!this.isClientMode() || !this.registered) return
        try {
            await this.client.disconnectClient()
        } catch {
            // Best effort: the server also treats a fresh register as a reconnect.
        } finally {
            this.registered = false
        }
    }
}
