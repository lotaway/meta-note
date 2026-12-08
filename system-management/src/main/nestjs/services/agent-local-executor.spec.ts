import { describe, it, expect } from 'vitest'
import { executeLocalAgentRequest, listLocalAgentCapabilities } from './agent-local-executor'

describe('agent-local-executor', () => {
    it('lists whitelisted capabilities', () => {
        const caps = listLocalAgentCapabilities()
        expect(caps).toContain('system.ping')
        expect(caps).toContain('filesystem.list')
    })

    it('executes allowed system.ping', async () => {
        const result = await executeLocalAgentRequest({
            run_id: 'r1',
            session_id: 's1',
            execution_id: 'e1',
            required_capability: 'system.ping',
            arguments: {},
        })
        expect(result.success).toBe(true)
        expect((result.data as any).ok).toBe(true)
    })

    it('rejects unknown capability', async () => {
        const result = await executeLocalAgentRequest({
            run_id: 'r1',
            session_id: 's1',
            execution_id: 'e1',
            required_capability: 'system.exec',
            arguments: { cmd: 'rm -rf /' },
        })
        expect(result.success).toBe(false)
        expect(String(result.error)).toContain('not allowed')
    })

    it('rejects filesystem path outside workspace root', async () => {
        const result = await executeLocalAgentRequest({
            run_id: 'r1',
            session_id: 's1',
            execution_id: 'e1',
            required_capability: 'filesystem.list',
            arguments: { path: '/etc' },
        })
        expect(result.success).toBe(false)
        expect(String(result.error)).toContain('outside allowed workspace root')
    })
})
