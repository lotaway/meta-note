import { describe, it, expect } from 'vitest'
import {
    buildDecisionRequest,
    canSubmitDecision,
    canSubmitClientResult,
    getRecoveryHint,
    initialAgentHitlState,
    reduceRunResponse,
    shouldPollStatus,
} from './agent-hitl'

describe('agent-hitl state helpers', () => {
    it('reduces run response and keeps session/run ids', () => {
        const next = reduceRunResponse(initialAgentHitlState, {
            run_id: 'r1',
            session_id: 's1',
            status: 'waiting_human',
            pending: { pending_id: 'p1', kind: 'tool_approval', tool: 't' },
        })
        expect(next.runId).toBe('r1')
        expect(next.sessionId).toBe('s1')
        expect(next.status).toBe('waiting_human')
        expect(next.pending?.pending_id).toBe('p1')
    })

    it('allows decision only for matching waiting_human pending', () => {
        const state = reduceRunResponse(initialAgentHitlState, {
            run_id: 'r1',
            session_id: 's1',
            status: 'waiting_human',
            pending: { pending_id: 'p1', kind: 'tool_approval' },
        })
        expect(canSubmitDecision(state, 'p1')).toBe(true)
        expect(canSubmitDecision(state, 'p2')).toBe(false)
        expect(canSubmitDecision({ ...state, status: 'running' }, 'p1')).toBe(false)
    })

    it('builds decision request with pending_id', () => {
        const state = reduceRunResponse(initialAgentHitlState, {
            run_id: 'r1',
            session_id: 's1',
            status: 'waiting_human',
            pending: { pending_id: 'p1', kind: 'mcp_auth_required' },
        })
        const req = buildDecisionRequest(state, 'authorization_completed', 'p1')
        expect(req).toEqual({
            runId: 'r1',
            payload: { session_id: 's1', pending_id: 'p1', decision: 'authorization_completed' },
        })
    })

    it('polls only running/waiting_client', () => {
        expect(shouldPollStatus('running')).toBe(true)
        expect(shouldPollStatus('waiting_client')).toBe(true)
        expect(shouldPollStatus('waiting_human')).toBe(false)
        expect(shouldPollStatus('completed')).toBe(false)
    })

    it('maps recovery hints by status', () => {
        expect(getRecoveryHint({ status: 404 })).toContain('新建任务')
        expect(getRecoveryHint({ status: 409 })).toContain('刷新')
        expect(getRecoveryHint({ code: 'agent_admin_token_missing' })).toContain('LOCAL_LLM_PROVIDER_ADMIN_TOKEN')
    })

    it('keeps run history', () => {
        const s1 = reduceRunResponse(initialAgentHitlState, { run_id: 'r1', session_id: 's1', status: 'running' }, 'q1')
        const s2 = reduceRunResponse(s1, { run_id: 'r2', session_id: 's1', status: 'waiting_human', pending: { pending_id: 'p1', kind: 'tool_approval' } }, 'q2')
        expect(s2.history).toHaveLength(2)
        expect(s2.history[0].runId).toBe('r2')
        expect(s2.history[1].query).toBe('q1')
    })

    it('handles waiting_client pending execution', () => {
        const state = reduceRunResponse(initialAgentHitlState, {
            run_id: 'r3', session_id: 's1', status: 'waiting_client',
            pending_client_execution: { execution_id: 'e1', pending_id: 'e1', kind: 'client_execution_required', tool: 'system.ping', arguments: {} },
        })
        expect(state.status).toBe('waiting_client')
        expect(state.pendingClient?.execution_id).toBe('e1')
        expect(canSubmitClientResult(state, 'e1')).toBe(true)
        expect(canSubmitClientResult(state, 'bad')).toBe(false)
    })
})
