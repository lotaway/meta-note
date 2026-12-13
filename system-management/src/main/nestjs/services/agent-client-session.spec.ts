import { describe, it, expect, vi } from 'vitest'
import { AgentClientSession } from './agent-client-session'
import { AgentHostError } from './agent-host-client'

function registration(capabilities = ['filesystem']) {
    return {
        client_id: 'client-1',
        client_name: 'meta-note',
        capabilities,
        authorized_capabilities: capabilities,
        status: 'online',
    }
}

function inactiveClient() {
    return {
        isClientMode: () => false,
        registerClient: vi.fn(),
        heartbeatClient: vi.fn(),
        disconnectClient: vi.fn(),
    } as any
}

function activeClient(overrides: Record<string, unknown> = {}) {
    return {
        isClientMode: () => true,
        registerClient: vi.fn().mockResolvedValue(registration()),
        heartbeatClient: vi.fn().mockResolvedValue(registration()),
        disconnectClient: vi.fn().mockResolvedValue(registration()),
        ...overrides,
    } as any
}

describe('AgentClientSession', () => {
    it('does not register in admin mode', async () => {
        const client = inactiveClient()
        const session = new AgentClientSession(client, () => ['filesystem'], {} as any)

        await session.start()
        await expect(session.register()).resolves.toBeNull()
        await session.heartbeatNow()
        await session.stop()

        expect(client.registerClient).not.toHaveBeenCalled()
        expect(client.heartbeatClient).not.toHaveBeenCalled()
        expect(client.disconnectClient).not.toHaveBeenCalled()
    })

    it('registers sorted capabilities, heartbeats, and disconnects', async () => {
        const client = activeClient()
        const session = new AgentClientSession(
            client,
            () => ['filesystem', 'desktop'],
            { LOCAL_LLM_PROVIDER_CLIENT_HEARTBEAT_MS: '5000' } as any,
        )

        await session.start()
        expect(client.registerClient).toHaveBeenCalledWith({
            capabilities: ['desktop', 'filesystem'],
            client_name: 'meta-note',
            metadata: { app: 'meta-note' },
        })

        await session.heartbeatNow()
        expect(client.heartbeatClient).toHaveBeenCalledOnce()

        await session.stop()
        expect(client.disconnectClient).toHaveBeenCalledOnce()
    })

    it('re-registers after an offline heartbeat conflict', async () => {
        const offline = new AgentHostError({
            status: 409,
            code: 'agent_http_409',
            message: 'Client is offline; re-register required',
        })
        const client = activeClient({
            heartbeatClient: vi.fn().mockRejectedValueOnce(offline),
        })
        const session = new AgentClientSession(client, () => ['filesystem'], {} as any)

        await session.register()
        await session.heartbeatNow()

        expect(client.registerClient).toHaveBeenCalledTimes(2)
        expect(session.getLastRegistration()?.client_id).toBe('client-1')
        expect(session.getLastError()).toBe('')
    })

    it('re-registers when capabilities change', async () => {
        let capabilities = ['filesystem']
        const client = activeClient()
        const session = new AgentClientSession(client, () => capabilities, {} as any)

        await session.ensureRegistered()
        capabilities = ['filesystem', 'shell']
        await session.ensureRegistered()

        expect(client.registerClient).toHaveBeenCalledTimes(2)
        expect(client.registerClient.mock.calls[1][0].capabilities).toEqual(['filesystem', 'shell'])
    })

    it('records registration failures without throwing from stop', async () => {
        const client = activeClient({
            registerClient: vi.fn().mockRejectedValue(new AgentHostError({
                status: 403,
                code: 'agent_http_403',
                message: 'capability not authorized',
            })),
        })
        const session = new AgentClientSession(client, () => ['shell'], {} as any)

        await expect(session.register()).rejects.toMatchObject({ status: 403 })
        expect(session.getLastError()).toContain('403')

        await expect(session.stop()).resolves.toBeUndefined()
        expect(client.disconnectClient).not.toHaveBeenCalled()
    })
})
