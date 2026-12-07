export interface AgentAuthUrlValidation {
    ok: boolean
    url?: string
    reason?: string
    host?: string
    provider?: string
    requiresConfirmation?: boolean
}

const DEFAULT_ALLOWED_HOSTS: Record<string, string[]> = {
    github: ['github.com'],
}

function normalizeHost(host: string): string {
    return host.trim().toLowerCase()
}

function parseAllowedHostsEnv(raw: string | undefined): Record<string, string[]> {
    if (!raw?.trim()) return {}
    // JSON format: {"github":["github.com"],"gitlab":["gitlab.com"]}
    if (raw.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(raw) as Record<string, unknown>
            const out: Record<string, string[]> = {}
            for (const [key, value] of Object.entries(parsed)) {
                if (Array.isArray(value)) {
                    out[key.trim().toLowerCase()] = value.filter((v): v is string => typeof v === 'string').map(normalizeHost).filter(Boolean)
                } else if (typeof value === 'string') {
                    out[key.trim().toLowerCase()] = value.split(',').map(normalizeHost).filter(Boolean)
                }
            }
            return out
        } catch {
            return {}
        }
    }

    // String format: github=github.com,api.github.com;gitlab=gitlab.com
    const out: Record<string, string[]> = {}
    for (const part of raw.split(';')) {
        const [providerRaw, hostsRaw] = part.split('=')
        if (!providerRaw || !hostsRaw) continue
        const provider = providerRaw.trim().toLowerCase()
        const hosts = hostsRaw.split(',').map(normalizeHost).filter(Boolean)
        if (provider && hosts.length > 0) out[provider] = hosts
    }
    return out
}

export function resolveAgentAuthAllowedHosts(
    provider?: string,
    env: NodeJS.ProcessEnv = process.env,
): string[] | undefined {
    const name = provider?.trim().toLowerCase()
    if (!name) return undefined
    const configured = parseAllowedHostsEnv(env.LOCAL_LLM_PROVIDER_AUTH_ALLOWED_HOSTS)
    const hosts = configured[name] ?? DEFAULT_ALLOWED_HOSTS[name]
    return hosts && hosts.length > 0 ? hosts : undefined
}

export function validateAgentAuthUrl(
    rawUrl: string,
    options?: { provider?: string; allowedHosts?: string[]; allowUnknownHost?: boolean },
): AgentAuthUrlValidation {
    let parsed: URL
    try {
        parsed = new URL(rawUrl)
    } catch {
        return { ok: false, reason: 'invalid_url' }
    }

    if (parsed.protocol !== 'https:') {
        return { ok: false, reason: 'protocol_not_allowed' }
    }
    if (parsed.username || parsed.password) {
        return { ok: false, reason: 'embedded_credentials_not_allowed' }
    }

    const provider = options?.provider?.trim().toLowerCase()
    const host = normalizeHost(parsed.hostname)
    const allowedHosts = options?.allowedHosts
    if (!allowedHosts || allowedHosts.length === 0) {
        if (options?.allowUnknownHost) {
            parsed.hash = ''
            return { ok: true, url: parsed.toString(), host, provider, requiresConfirmation: true }
        }
        return { ok: false, reason: 'provider_allowlist_missing', host, provider }
    }

    const allowed = allowedHosts.some((item) => host === normalizeHost(item) || host.endsWith(`.${normalizeHost(item)}`))
    if (!allowed) {
        if (options?.allowUnknownHost) {
            parsed.hash = ''
            return { ok: true, url: parsed.toString(), host, provider, requiresConfirmation: true }
        }
        return { ok: false, reason: 'host_not_allowed', host, provider }
    }

    parsed.hash = ''
    return { ok: true, url: parsed.toString(), host, provider }
}
