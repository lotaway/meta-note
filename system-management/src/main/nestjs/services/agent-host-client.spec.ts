import { describe, it, expect, vi } from 'vitest'
import { AgentHostClient, AgentHostError, resolveAgentProviderAuth, resolveAgentProviderBaseUrl } from './agent-host-client'

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })
}

describe('AgentHostClient', () => {
    it('resolves base URL with fallback', () => {
        expect(resolveAgentProviderBaseUrl({ LOCAL_LLM_PROVIDER_URL: 'http://x:1/' } as any)).toBe('http://x:1')
        expect(resolveAgentProviderBaseUrl({ LOCAL_LLM_PROVIDER: 'http://y:2/' } as any)).toBe('http://y:2')
        expect(resolveAgentProviderBaseUrl({} as any)).toBe('http://127.0.0.1:8434')
    })

    it('injects admin token and calls createRun', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ run_id: 'r1', session_id: 's1', status: 'completed' }))
        const client = new AgentHostClient('http://127.0.0.1:8434', 'secret', 5000, fetchImpl as any)
        const result = await client.createRun({ query: 'hi', session_id: 's1' })

        expect(result.run_id).toBe('r1')
        expect(fetchImpl).toHaveBeenCalledOnce()
        const [url, init] = fetchImpl.mock.calls[0]
        expect(url).toBe('http://127.0.0.1:8434/v1/agents/runs')
        expect(init.method).toBe('POST')
        expect((init.headers as any).Authorization).toBe('Bearer secret')
    })

    it('maps 409 detail errors', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ detail: 'pending_id does not match current pending action' }, 409))
        const client = new AgentHostClient('http://127.0.0.1:8434', 'secret', 5000, fetchImpl as any)

        await expect(client.submitDecision('r1', {
            session_id: 's1',
            pending_id: 'p1',
            decision: 'approve',
        })).rejects.toMatchObject({
            name: 'AgentHostError',
            status: 409,
            message: 'pending_id does not match current pending action',
        } satisfies Partial<AgentHostError>)
    })

    it('fails clearly when token is missing', async () => {
        const fetchImpl = vi.fn()
        const client = new AgentHostClient('http://127.0.0.1:8434', '', 5000, fetchImpl as any)
        await expect(client.getRun('r1')).rejects.toMatchObject({ status: 401, code: 'agent_admin_token_missing' })
        expect(fetchImpl).not.toHaveBeenCalled()
    })

    it('gets auth status from provider endpoint', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ provider: 'github', connected: true, status: 'connected' }))
        const client = new AgentHostClient('http://127.0.0.1:8434', 'secret', 5000, fetchImpl as any)
        const result = await client.getAuthStatus('github')
        expect(result.connected).toBe(true)
        expect(fetchImpl.mock.calls[0][0]).toBe('http://127.0.0.1:8434/auth/github/status')
    })

    it('prefers client token over admin token', () => {
        expect(resolveAgentProviderAuth({
            LOCAL_LLM_PROVIDER_CLIENT_TOKEN: 'client-token',
            LOCAL_LLM_PROVIDER_ADMIN_TOKEN: 'admin-token',
            LOCAL_LLM_PROVIDER_CLIENT_ID: 'meta-note',
        } as any)).toMatchObject({ token: 'client-token', mode: 'client', clientId: 'meta-note' })
        expect(resolveAgentProviderAuth({ LOCAL_LLM_PROVIDER_ADMIN_TOKEN: 'admin-token' } as any))
            .toMatchObject({ token: 'admin-token', mode: 'admin' })
    })

    it('defaults createRun to background and forwards explicit sync mode', async () => {
        const fetchImpl = vi.fn().mockImplementation(async () =>
            jsonResponse({ run_id: 'r1', session_id: 's1', status: 'running' }))
        const client = new AgentHostClient('http://127.0.0.1:8434', 'secret', 5000, fetchImpl as any)

        await client.createRun({ query: 'hi' })
        expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({ query: 'hi', background: true })

        await client.createRun({ query: 'hi', background: false })
        expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toMatchObject({ query: 'hi', background: false })
    })

    it('maps structured 422 validation errors', async () => {
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({
            detail: [{ loc: ['body', 'decision'], msg: 'Input should be a valid decision', type: 'literal_error' }],
        }, 422))
        const client = new AgentHostClient('http://127.0.0.1:8434', 'secret', 5000, fetchImpl as any)

        await expect(client.submitDecision('r1', {
            session_id: 's1',
            pending_id: 'p1',
            decision: 'approve',
        })).rejects.toMatchObject({
            status: 422,
            message: 'body.decision: Input should be a valid decision',
        })
    })

    it('registers and heartbeats the client identity', async () => {
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce(jsonResponse({ client_id: 'c1', capabilities: ['filesystem'] }))
            .mockResolvedValueOnce(jsonResponse({ client_id: 'c1', status: 'online' }))
        const client = new AgentHostClient('http://127.0.0.1:8434', 'secret', 5000, fetchImpl as any, 'client')

        await client.registerClient({ capabilities: ['filesystem'] })
        await client.heartbeatClient()

        expect(fetchImpl.mock.calls[0][0]).toBe('http://127.0.0.1:8434/v1/agents/clients/register')
        expect(fetchImpl.mock.calls[1][0]).toBe('http://127.0.0.1:8434/v1/agents/clients/heartbeat')
        expect(client.getAuthMode()).toBe('client')
    })
})
