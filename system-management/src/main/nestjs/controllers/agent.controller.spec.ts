import { describe, it, expect, vi } from 'vitest'
import { AgentController, resolveRunBackground } from './agent.controller'
import { AgentHostError } from '../services/agent-host-client'

function createRes() {
    const res: any = {}
    res.status = vi.fn(() => res)
    res.json = vi.fn(() => res)
    return res
}

function createClient(overrides: Record<string, unknown> = {}) {
    return {
        getAuthMode: () => 'admin',
        createRun: vi.fn().mockResolvedValue({ run_id: 'r1', session_id: 's1', status: 'running' }),
        ...overrides,
    } as any
}

describe('AgentController', () => {
    it('normalizes background runs and honors sync debug', () => {
        expect(resolveRunBackground(undefined, {} as any)).toBe(true)
        expect(resolveRunBackground(true, {} as any)).toBe(true)
        expect(resolveRunBackground(false, {} as any)).toBe(false)
        expect(resolveRunBackground(true, { LOCAL_LLM_PROVIDER_AGENT_SYNC_DEBUG: 'true' } as any)).toBe(false)
        expect(resolveRunBackground(undefined, { LOCAL_LLM_PROVIDER_AGENT_SYNC_DEBUG: 'TRUE' } as any)).toBe(false)
    })

    it('injects admin client capabilities and background flag', async () => {
        const client = createClient()
        const controller = new AgentController(client, undefined, {} as any)
        const res = createRes()

        await controller.createRun({ body: { query: 'hi', session_id: 's1' } } as any, res)

        expect(client.createRun).toHaveBeenCalledWith({
            query: 'hi',
            session_id: 's1',
            background: true,
            client_capabilities: ['filesystem'],
        })
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ run_id: 'r1' }))
    })

    it('does not inject capabilities for client credentials', async () => {
        const client = createClient({ getAuthMode: () => 'client' })
        const controller = new AgentController(client, undefined, {} as any)
        const res = createRes()

        await controller.createRun({ body: { query: 'hi' } } as any, res)

        expect(client.createRun).toHaveBeenCalledWith({ query: 'hi', background: true })
    })

    it('rejects an empty session_id', async () => {
        const client = createClient()
        const controller = new AgentController(client, undefined, {} as any)
        const res = createRes()

        await controller.createRun({ body: { session_id: '' } } as any, res)

        expect(res.status).toHaveBeenCalledWith(400)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_session_id' }))
        expect(client.createRun).not.toHaveBeenCalled()
    })

    it('re-registers the client and retries once after an offline conflict', async () => {
        const client = createClient({
            createRun: vi.fn()
                .mockRejectedValueOnce(new AgentHostError({
                    status: 409,
                    code: 'agent_http_409',
                    message: 'Client is offline; re-register required',
                }))
                .mockResolvedValueOnce({ run_id: 'r1', session_id: 's1', status: 'running' }),
        })
        const session = { ensureRegistered: vi.fn().mockResolvedValue(null) } as any
        const controller = new AgentController(client, session, {} as any)
        const res = createRes()

        await controller.createRun({ body: { query: 'hi' } } as any, res)

        expect(session.ensureRegistered).toHaveBeenCalledWith(true)
        expect(client.createRun).toHaveBeenCalledTimes(2)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ run_id: 'r1' }))
    })

    it('refuses client registration in admin mode', async () => {
        const client = createClient()
        const session = { isClientMode: () => false } as any
        const controller = new AgentController(client, session, {} as any)
        const res = createRes()

        await controller.registerClient({ body: {} } as any, res)

        expect(res.status).toHaveBeenCalledWith(400)
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            code: 'agent_client_registration_requires_client_token',
        }))
    })
})
