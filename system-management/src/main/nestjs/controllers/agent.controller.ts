import * as express from 'express'
import { AgentHostClient, AgentHostError } from '../services/agent-host-client'
import { executeLocalAgentRequest, listLocalAgentCapabilities } from '../services/agent-local-executor'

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

export class AgentController {
    constructor(private readonly client: AgentHostClient) {}

    async createRun(req: express.Request, res: express.Response): Promise<void> {
        try {
            const result = await this.client.createRun(req.body ?? {})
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

    async submitClientResult(req: express.Request, res: express.Response): Promise<void> {
        try {
            const runId = String(req.params.runId || '')
            const result = await this.client.submitClientResult(runId, req.body ?? {})
            res.json(result)
        } catch (error) {
            writeError(res, error)
        }
    }

    async listLocalCapabilities(_req: express.Request, res: express.Response): Promise<void> {
        res.json({ capabilities: listLocalAgentCapabilities() })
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
}
