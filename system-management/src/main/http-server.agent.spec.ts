import { describe, it, expect, vi, afterEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { HttpServer } from './http-server'
import { AgentController } from './nestjs/controllers/agent.controller'
import type { ConfigController } from './nestjs/controllers/config.controller'
import type { LLMController } from './nestjs/controllers/llm.controller'
import type { AuthController } from './nestjs/controllers/auth.controller'
import type { ScreenshotController } from './nestjs/controllers/screenshot.controller'
import type { SystemController } from './nestjs/controllers/system.controller'
import type { TTSController } from './nestjs/controllers/tts.controller'
import type { NoteController } from './nestjs/controllers/note.controller'
import type { StudyController } from './nestjs/controllers/study.controller'

let server: Server | undefined

afterEach(() => {
    server?.close()
    server = undefined
})

function handler() {
    return vi.fn((_req: unknown, res: { json: (body: unknown) => void }) => res.json({}))
}

async function start(client: any): Promise<{ port: number; token: string }> {
    const passthrough = {
        getConfig: handler(), getShow: handler(), getTags: handler(), chatCompletions: handler(),
        handleToken: handler(), getAppScreenshot: handler(), getDesktopScreenshot: handler(),
        readFileInDirectory: handler(), mergeVideo: handler(), getStatus: handler(),
        synthesize: handler(), download: handler(), delete: handler(),
        generate: handler(), deleteTask: handler(), getResult: handler(), handleRequest: handler(),
    }
    const instance = new HttpServer(
        passthrough as unknown as ConfigController,
        passthrough as unknown as LLMController,
        passthrough as unknown as AuthController,
        passthrough as unknown as ScreenshotController,
        passthrough as unknown as SystemController,
        passthrough as unknown as TTSController,
        passthrough as unknown as NoteController,
        passthrough as unknown as StudyController,
        new AgentController(client),
        0,
    )
    const httpServer = instance.start() as Server
    await new Promise<void>(resolve => httpServer.once('listening', () => resolve()))
    server = httpServer
    return { port: (httpServer.address() as AddressInfo).port, token: instance.getToken() }
}

describe('HttpServer agent routes', () => {
    it('proxies create run and returns pending', async () => {
        const client = {
            createRun: vi.fn().mockResolvedValue({
                run_id: 'r1', session_id: 's1', status: 'waiting_human',
                pending: { pending_id: 'p1', kind: 'tool_approval', tool: 'echo' },
            }),
        }
        const { port, token } = await start(client)
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ query: 'hello', session_id: 's1' }),
        })
        expect(res.status).toBe(200)
        const body = await res.json() as any
        expect(body.pending.pending_id).toBe('p1')
        expect(client.createRun).toHaveBeenCalledWith({ query: 'hello', session_id: 's1' })
    })

    it('proxies decisions and preserves 409', async () => {
        const err = Object.assign(new Error('pending_id does not match current pending action'), { status: 409, code: 'agent_http_409', detail: 'pending_id does not match current pending action' })
        err.name = 'AgentHostError'
        // Make instanceof work by using real class
        const { AgentHostError } = await import('./nestjs/services/agent-host-client')
        const client = {
            submitDecision: vi.fn().mockRejectedValue(new AgentHostError({ status: 409, code: 'agent_http_409', message: 'pending_id does not match current pending action', detail: 'pending_id does not match current pending action' })),
        }
        const { port, token } = await start(client)
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/runs/r1/decisions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ session_id: 's1', pending_id: 'bad', decision: 'approve' }),
        })
        expect(res.status).toBe(409)
        const body = await res.json() as any
        expect(body.code).toBe('agent_http_409')
    })

    it('proxies auth status', async () => {
        const client = {
            getAuthStatus: vi.fn().mockResolvedValue({ provider: 'github', connected: true, status: 'connected' }),
        }
        const { port, token } = await start(client)
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/auth/github/status`, {
            headers: { Authorization: `Bearer ${token}` },
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({ provider: 'github', connected: true })
    })

    it('requires local api token', async () => {
        const client = { getRun: vi.fn() }
        const { port } = await start(client)
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/runs/r1`)
        expect(res.status).toBe(401)
        expect(client.getRun).not.toHaveBeenCalled()
    })

    it('proxies client results', async () => {
        const client = {
            submitClientResult: vi.fn().mockResolvedValue({ run_id: 'r1', session_id: 's1', status: 'completed' }),
        }
        const { port, token } = await start(client)
        const res = await fetch(`http://127.0.0.1:${port}/api/agent/runs/r1/client-results`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ session_id: 's1', execution_id: 'e1', success: true, data: { ok: true } }),
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({ status: 'completed' })
        expect(client.submitClientResult).toHaveBeenCalledWith('r1', { session_id: 's1', execution_id: 'e1', success: true, data: { ok: true } })
    })

    it('lists local capabilities and validates execute payload', async () => {
        const client = {}
        const { port, token } = await start(client)
        const capsRes = await fetch(`http://127.0.0.1:${port}/api/agent/local/capabilities`, {
            headers: { Authorization: `Bearer ${token}` },
        })
        expect(capsRes.status).toBe(200)
        const caps = await capsRes.json() as any
        expect(caps.capabilities).toContain('system.ping')

        const bad = await fetch(`http://127.0.0.1:${port}/api/agent/local/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ run_id: 'r1' }),
        })
        expect(bad.status).toBe(400)
    })
})
