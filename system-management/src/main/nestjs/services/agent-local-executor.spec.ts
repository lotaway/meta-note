import { describe, it, expect } from 'vitest'
import { executeLocalAgentRequest, getLocalAgentCapabilities, listLocalAgentCapabilities } from './agent-local-executor'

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

    it('exposes filesystem category and keeps shell/desktop disabled', () => {
        const caps = getLocalAgentCapabilities()
        expect(caps.categories.filesystem).toEqual(expect.arrayContaining(['filesystem.list', 'filesystem.read_text']))
        expect(caps.categories.shell).toEqual([])
        expect(caps.categories.desktop).toEqual([])
    })

    it('executes an allowed tool through its capability category', async () => {
        const result = await executeLocalAgentRequest({
            run_id: 'r1',
            session_id: 's1',
            execution_id: 'e1',
            required_capability: 'filesystem',
            tool: 'filesystem.list',
            arguments: { path: process.cwd() },
        })
        expect(result.success).toBe(true)
        expect(Array.isArray(result.data)).toBe(true)
    })

    it('rejects tools not allowed for a category', async () => {
        const result = await executeLocalAgentRequest({
            run_id: 'r1',
            session_id: 's1',
            execution_id: 'e1',
            required_capability: 'filesystem',
            tool: 'system.ping',
            arguments: {},
        })
        expect(result.success).toBe(false)
        expect(String(result.error)).toContain('tool not allowed')
    })

    it('rejects disabled shell category', async () => {
        const result = await executeLocalAgentRequest({
            run_id: 'r1',
            session_id: 's1',
            execution_id: 'e1',
            required_capability: 'shell',
            tool: 'shell.exec',
            arguments: { cmd: 'echo hi' },
        })
        expect(result.success).toBe(false)
        expect(String(result.error)).toContain('not enabled')
    })
})
