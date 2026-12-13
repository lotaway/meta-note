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

export interface LocalAgentCapabilities {
    /** Tool-level names kept for backwards compatibility with older provider payloads. */
    capabilities: string[]
    /** Capability categories used by the provider (`filesystem|shell|desktop`). */
    categories: Record<string, string[]>
}

type Handler = (args: Record<string, unknown>) => Promise<unknown> | unknown

interface LocalTool {
    category: string
    handler: Handler
}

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

const tools: Record<string, LocalTool> = {
    'system.ping': {
        category: 'system',
        handler: () => ({ ok: true, time: new Date().toISOString() }),
    },
    'system.info': {
        category: 'system',
        handler: () => ({ platform: process.platform, node: process.version, cwd: process.cwd() }),
    },
    'filesystem.list': {
        category: 'filesystem',
        handler: async (args) => {
            const dir = assertInsideRoot(String(args.path || ''))
            const entries = await fs.promises.readdir(dir, { withFileTypes: true })
            return entries.slice(0, 200).map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other' }))
        },
    },
    'filesystem.read_text': {
        category: 'filesystem',
        handler: async (args) => {
            const file = assertInsideRoot(String(args.path || ''))
            const stat = await fs.promises.stat(file)
            if (!stat.isFile()) throw new Error('not a file')
            if (stat.size > 256 * 1024) throw new Error('file too large')
            const content = await fs.promises.readFile(file, 'utf8')
            return { path: file, size: stat.size, content }
        },
    },
}

const CATEGORY_TOOLS: Record<string, string[]> = {
    filesystem: ['filesystem.list', 'filesystem.read_text'],
    // No local shell/desktop executor is enabled in this build. Registering the
    // category is deliberately disallowed until a real whitelisted handler exists.
    shell: [],
    desktop: [],
}

export function listLocalAgentCapabilities(): string[] {
    return Object.keys(tools).sort()
}

export function listLocalAgentCapabilityCategories(): string[] {
    return Object.entries(CATEGORY_TOOLS)
        .filter(([, names]) => names.length > 0)
        .map(([category]) => category)
        .sort()
}

export function getLocalAgentCapabilities(): LocalAgentCapabilities {
    const categories: Record<string, string[]> = {}
    for (const [category, names] of Object.entries(CATEGORY_TOOLS)) {
        categories[category] = [...names]
    }
    return { capabilities: listLocalAgentCapabilities(), categories }
}

function isCategory(value: string): boolean {
    return Object.prototype.hasOwnProperty.call(CATEGORY_TOOLS, value)
}

function resolveTool(req: ClientExecutionRequest, capability: string): { tool: string; category: string } | null {
    if (isCategory(capability)) {
        const tool = String(req.tool || '').trim()
        const allowed = CATEGORY_TOOLS[capability] || []
        if (!tool) return null
        if (!allowed.includes(tool)) return null
        return { tool, category: capability }
    }
    const tool = capability || String(req.tool || '').trim()
    const entry = tools[tool]
    if (!entry) return null
    return { tool, category: entry.category }
}

export async function executeLocalAgentRequest(req: ClientExecutionRequest): Promise<ClientExecutionResult> {
    try {
        const capability = String(req.required_capability || req.tool || '').trim()
        if (!capability) return { success: false, error: 'missing required_capability/tool' }

        const resolved = resolveTool(req, capability)
        if (!resolved) {
            if (isCategory(capability)) {
                const allowed = CATEGORY_TOOLS[capability] || []
                if (!allowed.length) {
                    return { success: false, error: `local capability category not enabled: ${capability}` }
                }
                return { success: false, error: `tool not allowed for capability ${capability}: ${String(req.tool || '')}` }
            }
            return { success: false, error: `local capability not allowed: ${capability}` }
        }

        const data = await tools[resolved.tool].handler(asObject(req.arguments))
        return { success: true, data }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
}
