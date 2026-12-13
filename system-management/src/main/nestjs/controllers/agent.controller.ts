import * as express from 'express'
import type { AgentClientSession } from '../services/agent-client-session'
import { AgentHostClient, AgentHostError } from '../services/agent-host-client'
import {
    executeLocalAgentRequest,
    getLocalAgentCapabilities,
    listLocalAgentCapabilityCategories,
} from '../services/agent-local-executor'

function writeError(res: express.Response, error: unknown): void {
    if (error instanceof AgentHostError) {
        res.status(error.status).json({
            error: error.message,
            code: error.code,
            detail: error.detail,
        })
        return
    }
    const message = error instanceof Error ? error.message : 'Unknown agent error'
    res.status(500).json({ error: message, code: 'agent_internal_error' })
}

function isOfflineConflict(error: unknown): boolean {
    if (!(error instanceof AgentHostError) || error.status !== 409) return false
    return /client is offline|must register|not registered|re-register/i.test(error.message)
}

export function resolveRunBackground(requested: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
    if (env.LOCAL_LLM_PROVIDER_AGENT_SYNC_DEBUG?.toLowerCase() === 'true') return false
    if (typeof requested === 'boolean') return requested
    return true
}

export class AgentController {
    constructor(
        private readonly client: AgentHostClient,
        private readonly clientSession?: AgentClientSession,
        private readonly env: NodeJS.ProcessEnv = process.env,
    ) {}

    private async withClientRegistration<T>(operation: () => Promise<T>): Promise<T> {
        try {
            return await operation()
        } catch (error) {
            if (isOfflineConflict(error) && this.clientSession) {
                await this.clientSession.ensureRegistered(true)
                return operation()
            }
            throw error
        }
    }

    async createRun(req: express.Request, res: express.Response): Promise<void> {
        try {
            const body = { ...(req.body ?? {}) } as Record<string, unknown>
            body.background = resolveRunBackground(body.background, this.env)
            if (body.session_id === '') {
                res.status(400).json({ error: 'session_id must be omitted or non-empty', code: 'invalid_session_id' })
                return
            }
            if (this.client.getAuthMode() === 'admin') {
                // Admin credentials cannot register; the request must declare the
                // capabilities explicitly. The server treats this as a subset check.
                if (!Array.isArray(body.client_capabilities)) {
                    body.client_capabilities = listLocalAgentCapabilityCategories()
                }
            }
            const result = await this.withClientRegistration(() => this.client.createRun(body))
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async getRun(req: express.Request, res: express.Response): Promise<void> {
        try {
            const runId = String(req.params.runId || '')
            const result = await this.client.getRun(runId)
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async cancelRun(req: express.Request, res: express.Response): Promise<void> {
        try {
            const runId = String(req.params.runId || '')
            const result = await this.client.cancelRun(runId)
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async submitDecision(req: express.Request, res: express.Response): Promise<void> {
        try {
            const runId = String(req.params.runId || '')
            const result = await this.client.submitDecision(runId, req.body ?? {})
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async getSessionStatus(req: express.Request, res: express.Response): Promise<void> {
        try {
            const sessionId = String(req.params.sessionId || '')
            const result = await this.client.getSessionStatus(sessionId)
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async getAuthStatus(req: express.Request, res: express.Response): Promise<void> {
        try {
            const provider = String(req.params.provider || '')
            const result = await this.client.getAuthStatus(provider)
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async revokeAuth(req: express.Request, res: express.Response): Promise<void> {
        try {
            const provider = String(req.params.provider || '')
            const result = await this.client.revokeAuth(provider)
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async submitClientResult(req: express.Request, res: express.Response): Promise<void> {
        try {
            const runId = String(req.params.runId || '')
            const body = (req.body ?? {}) as Record<string, unknown>
            const sessionId = String(body.session_id || '')
            const executionId = String(body.execution_id || '')
            if (!sessionId || !executionId) {
                res.status(400).json({
                    error: 'session_id and execution_id are required',
                    code: 'invalid_client_result',
                })
                return
            }
            if (body.success === false && !String(body.error || '').trim()) {
                res.status(400).json({
                    error: 'error is required when success is false',
                    code: 'invalid_client_result',
                })
                return
            }
            const result = await this.client.submitClientResult(runId, {
                session_id: sessionId,
                execution_id: executionId,
                success: body.success !== false,
                data: body.data,
                ...(body.error !== undefined ? { error: String(body.error) } : {}),
            })
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async listLocalCapabilities(_req: express.Request, res: express.Response): Promise<void> {
        res.json(getLocalAgentCapabilities())
    }

    async executeLocal(req: express.Request, res: express.Response): Promise<void> {
        try {
            const body = (req.body ?? {}) as Record<string, unknown>
            const runId = String(body.run_id || '')
            const sessionId = String(body.session_id || '')
            const executionId = String(body.execution_id || '')
            if (!runId || !sessionId || !executionId) {
                res.status(400).json({ error: 'run_id, session_id, execution_id are required', code: 'invalid_client_execution_request' })
                return
            }
            const result = await executeLocalAgentRequest({
                run_id: runId,
                session_id: sessionId,
                execution_id: executionId,
                tool: typeof body.tool === 'string' ? body.tool : undefined,
                task: typeof body.task === 'string' ? body.task : undefined,
                arguments: body.arguments,
                required_capability: typeof body.required_capability === 'string' ? body.required_capability : undefined,
            })
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async registerClient(req: express.Request, res: express.Response): Promise<void> {
        try {
            if (this.clientSession && !this.clientSession.isClientMode()) {
                res.status(400).json({
                    error: 'Client registration requires LOCAL_LLM_PROVIDER_CLIENT_TOKEN; admin credentials cannot register',
                    code: 'agent_client_registration_requires_client_token',
                })
                return
            }
            const body = (req.body ?? {}) as Record<string, unknown>
            const capabilities = Array.isArray(body.capabilities)
                ? body.capabilities.map(String)
                : listLocalAgentCapabilityCategories()
            const result = this.clientSession
                ? await this.clientSession.register(capabilities)
                : await this.client.registerClient({
                    capabilities,
                    client_name: typeof body.client_name === 'string' ? body.client_name : 'meta-note',
                    metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata as Record<string, unknown> : {},
                })
            res.json(result ?? {})
        } catch (error) {
            writeError(res, error)
        }
    }

    async heartbeatClient(_req: express.Request, res: express.Response): Promise<void> {
        try {
            if (this.clientSession) {
                await this.clientSession.heartbeatNow()
                res.json(this.clientSession.getLastRegistration() ?? {})
                return
            }
            res.json(await this.client.heartbeatClient())
        } catch (error) {
            writeError(res, error)
        }
    }

    async disconnectClient(_req: express.Request, res: express.Response): Promise<void> {
        try {
            if (this.clientSession) {
                await this.clientSession.stop()
                res.json({ disconnected: true })
                return
            }
            res.json(await this.client.disconnectClient())
        } catch (error) {
            writeError(res, error)
        }
    }

    async getClientMe(_req: express.Request, res: express.Response): Promise<void> {
        try {
            if (this.clientSession && !this.clientSession.isClientMode()) {
                res.json({ client_id: 'admin', role: 'admin', authorized_capabilities: ['*'], registration: null })
                return
            }
            const result = await this.client.getClientMe()
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }
}
