import * as express from 'express'
import { AgentHostClient, AgentHostError } from '../services/agent-host-client'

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
}
