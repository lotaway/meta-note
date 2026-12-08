import fs from 'node:fs'
import path from 'node:path'

export interface ClientExecutionRequest {
    run_id: string
    session_id: string
    execution_id: string
    tool?: string
    task?: string
    arguments?: unknown
    required_capability?: string
    [key: string]: unknown
}

export interface ClientExecutionResult {
    success: boolean
    data?: unknown
    error?: string
}

type Handler = (args: Record<string, unknown>) => Promise<unknown> | unknown

function asObject(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function resolveAllowedRoot(): string {
    return path.resolve(process.env.LOCAL_AGENT_WORKSPACE_ROOT || process.cwd())
}

function assertInsideRoot(target: string): string {
    const root = resolveAllowedRoot()
    const resolved = path.resolve(target)
    const rel = path.relative(root, resolved)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('path is outside allowed workspace root')
    }
    return resolved
}

const handlers: Record<string, Handler> = {
    'system.ping': () => ({ ok: true, time: new Date().toISOString() }),
    'system.info': () => ({ platform: process.platform, node: process.version, cwd: process.cwd() }),
    'filesystem.list': async (args) => {
        const dir = assertInsideRoot(String(args.path || ''))
        const entries = await fs.promises.readdir(dir, { withFileTypes: true })
        return entries.slice(0, 200).map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other' }))
    },
    'filesystem.read_text': async (args) => {
        const file = assertInsideRoot(String(args.path || ''))
        const stat = await fs.promises.stat(file)
        if (!stat.isFile()) throw new Error('not a file')
        if (stat.size > 256 * 1024) throw new Error('file too large')
        const content = await fs.promises.readFile(file, 'utf8')
        return { path: file, size: stat.size, content }
    },
}

export function listLocalAgentCapabilities(): string[] {
    return Object.keys(handlers).sort()
}

export async function executeLocalAgentRequest(req: ClientExecutionRequest): Promise<ClientExecutionResult> {
    try {
        const cap = String(req.required_capability || req.tool || '').trim()
        if (!cap) return { success: false, error: 'missing required_capability/tool' }
        const handler = handlers[cap]
        if (!handler) {
            return { success: false, error: `local capability not allowed: ${cap}` }
        }
        const data = await handler(asObject(req.arguments))
        return { success: true, data }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
}
