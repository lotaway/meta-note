import { describe, it, expect } from 'vitest'
import { resolveAgentAuthAllowedHosts, validateAgentAuthUrl } from './agent-url'

describe('validateAgentAuthUrl', () => {
    it('allows https github url for github provider', () => {
        const result = validateAgentAuthUrl('https://github.com/login/oauth/authorize?client_id=x', { provider: 'github', allowedHosts: ['github.com'] })
        expect(result.ok).toBe(true)
        expect(result.url).toContain('https://github.com/login/oauth/authorize')
    })

    it('rejects non-https urls', () => {
        expect(validateAgentAuthUrl('http://github.com/login/oauth/authorize', { provider: 'github', allowedHosts: ['github.com'] }).ok).toBe(false)
        expect(validateAgentAuthUrl('javascript:alert(1)', { provider: 'github', allowedHosts: ['github.com'] }).reason).toBe('protocol_not_allowed')
    })

    it('rejects embedded credentials', () => {
        const result = validateAgentAuthUrl('https://user:pass@github.com/login/oauth/authorize', { provider: 'github', allowedHosts: ['github.com'] })
        expect(result).toMatchObject({ ok: false, reason: 'embedded_credentials_not_allowed' })
    })

    it('rejects unexpected host for provider', () => {
        const result = validateAgentAuthUrl('https://evil.example.com/oauth', { provider: 'github', allowedHosts: ['github.com'] })
        expect(result).toMatchObject({ ok: false, reason: 'host_not_allowed' })
    })

    it('rejects unknown provider without allowlist by default', () => {
        const result = validateAgentAuthUrl('https://example.com/oauth', { provider: 'unknown' })
        expect(result).toMatchObject({ ok: false, reason: 'provider_allowlist_missing' })
    })

    it('can require confirmation for unknown host when explicitly allowed', () => {
        const result = validateAgentAuthUrl('https://gitlab.com/oauth', { provider: 'gitlab', allowUnknownHost: true })
        expect(result.ok).toBe(true)
        expect(result.requiresConfirmation).toBe(true)
        expect(result.host).toBe('gitlab.com')
    })
})

describe('resolveAgentAuthAllowedHosts', () => {
    it('uses built-in github default', () => {
        expect(resolveAgentAuthAllowedHosts('github', {} as any)).toEqual(['github.com'])
    })

    it('parses configured host mapping', () => {
        const env = { LOCAL_LLM_PROVIDER_AUTH_ALLOWED_HOSTS: 'github=github.com;gitlab=gitlab.com,oauth.gitlab.com' } as any
        expect(resolveAgentAuthAllowedHosts('gitlab', env)).toEqual(['gitlab.com', 'oauth.gitlab.com'])
    })

    it('supports JSON config', () => {
        const env = { LOCAL_LLM_PROVIDER_AUTH_ALLOWED_HOSTS: '{"gitlab":["gitlab.com"]}' } as any
        expect(resolveAgentAuthAllowedHosts('gitlab', env)).toEqual(['gitlab.com'])
    })
})
