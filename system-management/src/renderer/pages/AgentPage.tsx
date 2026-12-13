import { useEffect, useMemo, useRef, useState } from 'react'
import styled from 'styled-components'
import { t } from '../i18n'
import {
  cancelAgentRun,
  createAgentRun,
  getAgentRun,
  getAgentSessionStatus,
  getAgentAuthStatus,
  getAgentLocalCapabilities,
  getPendingKind,
  revokeAgentAuth,
  submitAgentClientResult,
  submitAgentDecision,
  executeAgentLocal,
  isClientExecutionPending,
  type AgentAuthStatus,
  type AgentDecision,
  type AgentPendingAction,
  type LocalAgentCapabilities,
} from '../services/agent-api'
import {
  buildDecisionRequest,
  canSubmitClientResult,
  canSubmitDecision,
  describePendingAction,
  getAgentErrorMessage,
  getAgentErrorStatus,
  getAllowedDecisions,
  getRecoveryHint,
  initialAgentHitlState,
  isDecisionAllowed,
  isPendingExpired,
  loadAgentHitlState,
  persistAgentHitlState,
  reduceAgentError,
  reduceRunResponse,
  shouldPollStatus,
  type AgentHitlState,
} from '../services/agent-hitl'

const Page = styled.div`
  height: 100vh;
  background: #111827;
  color: #e5e7eb;
  display: flex;
  flex-direction: column;
`
const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid #374151;
  background: #0f172a;
`
const Title = styled.h2` margin: 0; font-size: 18px; flex: 1; `
const Button = styled.button<{ $variant?: 'primary' | 'danger' | 'ghost' }>`
  padding: 8px 12px; border-radius: 6px; border: 1px solid #4b5563;
  background: ${({ $variant }) => $variant === 'primary' ? '#2563eb' : $variant === 'danger' ? '#b91c1c' : '#1f2937'};
  color: white; cursor: pointer;
  &:disabled { opacity: 0.6; cursor: not-allowed; }
`
const SmallButton = styled(Button)` padding: 4px 8px; font-size: 12px; `
const Body = styled.div`
  padding: 16px; display: grid; grid-template-columns: 1.2fr 1fr; gap: 16px; overflow: auto;
`
const Card = styled.div`
  background: #1f2937; border: 1px solid #374151; border-radius: 8px; padding: 14px; min-width: 0;
`
const Label = styled.label` display: block; font-size: 12px; color: #9ca3af; margin-bottom: 6px; `
const TextArea = styled.textarea`
  width: 100%; min-height: 120px; background: #111827; color: #e5e7eb; border: 1px solid #4b5563; border-radius: 6px; padding: 10px; box-sizing: border-box;
`
const Input = styled.input`
  width: 100%; background: #111827; color: #e5e7eb; border: 1px solid #4b5563; border-radius: 6px; padding: 8px 10px; box-sizing: border-box;
`
const Row = styled.div` display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 10px; `
const Meta = styled.div` font-size: 12px; color: #9ca3af; margin-top: 6px; word-break: break-word; `
const Pre = styled.pre`
  white-space: pre-wrap; word-break: break-word; background: #111827; border: 1px solid #374151; border-radius: 6px; padding: 10px; margin: 8px 0 0; max-height: 240px; overflow: auto; font-size: 12px;
`
const ErrorBox = styled.div`
  margin-top: 10px; color: #fecaca; background: #7f1d1d33; border: 1px solid #7f1d1d; border-radius: 6px; padding: 10px; font-size: 13px;
`
const InfoBox = styled.div`
  margin-top: 10px; color: #bfdbfe; background: #1e3a5f55; border: 1px solid #1e40af; border-radius: 6px; padding: 10px; font-size: 13px;
`
const HistoryItem = styled.button<{ $active?: boolean }>`
  width: 100%; text-align: left; padding: 8px; margin-top: 8px; border-radius: 6px; border: 1px solid ${({ $active }) => $active ? '#60a5fa' : '#374151'};
  background: ${({ $active }) => $active ? '#1e3a5f' : '#111827'}; color: #e5e7eb; cursor: pointer;
`
const Badge = styled.span<{ $tone?: string }>`
  display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; margin-left: 8px;
  background: ${({ $tone }) => $tone === 'ok' ? '#14532d' : $tone === 'warn' ? '#78350f' : '#374151'}; color: #e5e7eb;
`

function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitive)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = k.toLowerCase()
    if (['state','code_verifier','client_secret','access_token','refresh_token','authorization','token'].includes(key)) {
      out[k] = '[REDACTED]'
    } else if (key === 'authorize_url' && typeof v === 'string') {
      out[k] = summarizeUrl(v)
    } else {
      out[k] = redactSensitive(v)
    }
  }
  return out
}

function formatArgs(value: unknown): string {
  try { return JSON.stringify(redactSensitive(value ?? {}), null, 2) } catch { return String(value) }
}
function summarizeUrl(raw?: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '-'
  try { const url = new URL(raw); return `${url.protocol}//${url.host}${url.pathname}` } catch { return '(invalid URL)' }
}
function statusLabel(status: AgentHitlState['status']): string {
  const map: Record<string, string> = {
    idle: t('agent.noRun'),
    running: t('agent.running'),
    waiting_human: t('agent.waitingHuman'),
    waiting_client: t('agent.waitingClient'),
    completed: t('agent.completed'),
    failed: t('agent.failed'),
    max_iterations: t('agent.maxIterations'),
    cancelled: t('agent.cancelled'),
  }
  return map[status] || String(status)
}
function formatExpiry(expiresAt: number | null | undefined): string {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return '-'
  const ms = expiresAt > 1e12 ? expiresAt : expiresAt * 1000
  return new Date(ms).toLocaleString()
}
function formatRemaining(expiresAt: number | null | undefined, nowMs: number): string {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return ''
  const ms = expiresAt > 1e12 ? expiresAt : expiresAt * 1000
  const totalSeconds = Math.max(0, Math.ceil((ms - nowMs) / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}
function decisionLabel(decision: AgentDecision): string {
  const map: Record<AgentDecision, string> = {
    approve: t('agent.approve'),
    reject: t('agent.reject'),
    cancel: t('agent.cancel'),
    authorization_completed: t('agent.authCompleted'),
    mark_completed: t('agent.markCompleted'),
    confirm_retry: t('agent.confirmRetry'),
  }
  return map[decision]
}
function decisionVariant(decision: AgentDecision): 'primary' | 'danger' | 'ghost' {
  if (decision === 'reject' || decision === 'cancel') return 'danger'
  return 'primary'
}
function stateErrorHint(message: string): string {
  if (/Figma OAuth configuration error/i.test(message)) {
    return '请检查 FIGMA_CLIENT_ID / FIGMA_CLIENT_SECRET / FIGMA_REDIRECT_URI / ALLOWED_SCOPES 配置。'
  }
  if (/Interrupted by server restart/i.test(message)) {
    return '服务端重启导致运行中断；waiting 状态仅在启用 AGENT_RUN_STORE_* 持久化时可恢复。'
  }
  return ''
}
async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text) } catch { /* ignore */ }
}

export default function AgentPage({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<AgentHitlState>(() => loadAgentHitlState())
  const [query, setQuery] = useState('列出当前可用工具并说明你能做什么')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [decisionBusy, setDecisionBusy] = useState('')
  const [polling, setPolling] = useState(true)
  const [showRaw, setShowRaw] = useState(false)
  const [authInfo, setAuthInfo] = useState<AgentAuthStatus | null>(null)
  const [authNotice, setAuthNotice] = useState('')
  const [clientBusy, setClientBusy] = useState('')
  const [localCaps, setLocalCaps] = useState<LocalAgentCapabilities>({ capabilities: [], categories: {} })
  const [nowMs, setNowMs] = useState(() => Date.now())
  const refreshingRef = useRef(false)

  useEffect(() => { persistAgentHitlState(state) }, [state])

  const refresh = async (runId = state.runId, sessionId = state.sessionId) => {
    if (!runId && !sessionId) return
    if (refreshingRef.current) return
    refreshingRef.current = true
    try {
      const run = runId ? await getAgentRun(runId) : await getAgentSessionStatus(sessionId)
      setState((prev) => reduceRunResponse(prev, run))
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
    } finally {
      refreshingRef.current = false
    }
  }

  useEffect(() => { if (state.runId) void refresh(state.runId, state.sessionId) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!polling || !state.runId || !shouldPollStatus(state.status)) return
    let cancelled = false
    let timer = 0
    let attempt = 0
    const tick = async () => {
      if (cancelled) return
      await refresh(state.runId, state.sessionId)
      if (cancelled) return
      attempt += 1
      const delay = Math.min(2000 + attempt * 500, 5000)
      timer = window.setTimeout(() => { void tick() }, delay)
    }
    timer = window.setTimeout(() => { void tick() }, 1500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [polling, state.status, state.runId, state.sessionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const pending = state.pending
  const pendingKind = getPendingKind(pending)
  const pendingClient = state.pendingClient
  const pendingClientKind = getPendingKind(pendingClient)
  const allowedDecisions = getAllowedDecisions(pendingKind)
  const pendingExpired = isPendingExpired(pending, nowMs)
  const clientExpired = isPendingExpired(pendingClient, nowMs)
  const canDecide = (pendingId?: string, decision?: AgentDecision) =>
    Boolean(pendingId && canSubmitDecision(state, pendingId, decision) && !decisionBusy && !pendingExpired)
  const executionId = String(pendingClient?.execution_id || pendingClient?.pending_id || '')
  const canRunClient = Boolean(executionId && canSubmitClientResult(state, executionId) && !clientBusy && !clientExpired)
  const categories = localCaps.categories ?? {}
  const enabledCategories = Object.keys(categories).filter((key) => (categories[key] || []).length > 0)
  const requiredCapability = String(pendingClient?.required_capability || '')
  const pendingClientTool = String(pendingClient?.tool || '')
  const capabilityAllowed = (() => {
    if (!requiredCapability && !pendingClientTool) return false
    if (Object.prototype.hasOwnProperty.call(categories, requiredCapability)) {
      return (categories[requiredCapability] || []).includes(pendingClientTool)
    }
    return localCaps.capabilities.includes(requiredCapability || pendingClientTool)
  })()

  useEffect(() => {
    if (!pending?.expires_at && !pendingClient?.expires_at) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [pending?.expires_at, pendingClient?.expires_at])

  useEffect(() => {
    const provider = pending?.provider ? String(pending.provider) : ''
    if (!provider || pendingKind !== 'mcp_auth_required') { setAuthInfo(null); return }
    void (async () => {
      try { setAuthInfo(await getAgentAuthStatus(provider)) }
      catch { setAuthInfo(null) }
    })()
  }, [pending?.provider, pendingKind, state.runId])

  useEffect(() => {
    if (state.status !== 'waiting_client') return
    void (async () => {
      try { setLocalCaps(await getAgentLocalCapabilities()) }
      catch { /* ignore */ }
    })()
  }, [state.status, state.runId])

  const onStart = async () => {
    setBusy(true)
    try {
      const run = await createAgentRun({ query, session_id: state.sessionId || undefined, start_agent: 'qa' })
      setState((prev) => reduceRunResponse(prev, run, query))
      setFeedback('')
      setAuthNotice('')
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
    } finally { setBusy(false) }
  }

  const onCancelRun = async () => {
    if (!state.runId) return
    setBusy(true)
    try {
      const run = await cancelAgentRun(state.runId)
      setState((prev) => reduceRunResponse(prev, run))
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
      const status = getAgentErrorStatus(error)
      if (status === 409 || status === 404) await refresh()
    } finally { setBusy(false) }
  }

  const submitDecision = async (decision: AgentDecision, pendingAction: AgentPendingAction | null) => {
    const pendingId = pendingAction?.pending_id || ''
    if (!pendingId) return
    const kind = getPendingKind(pendingAction)
    if (!isDecisionAllowed(kind, decision)) {
      setState((prev) => reduceAgentError(prev, new Error(`当前 ${kind || 'pending'} 不支持决策 ${decision}`)))
      return
    }
    if (isPendingExpired(pendingAction)) {
      setState((prev) => reduceAgentError(prev, new Error('当前待处理操作已过期，请刷新状态')))
      await refresh()
      return
    }
    setDecisionBusy(`${decision}:${pendingId}`)
    try {
      if (decision === 'authorization_completed' && pendingAction?.provider) {
        const auth = await getAgentAuthStatus(String(pendingAction.provider))
        setAuthInfo(auth)
        if (auth.status !== 'connected') {
          throw Object.assign(new Error('授权尚未完成，请先在浏览器完成授权后再继续。'), { status: 400, code: 'provider_not_authorized' })
        }
      }
      const req = buildDecisionRequest(state, decision, pendingId, feedback || undefined)
      const run = await submitAgentDecision(req.runId, req.payload)
      setState((prev) => reduceRunResponse(prev, run))
      if (decision !== 'authorization_completed') setFeedback('')
    } catch (error) {
      const status = getAgentErrorStatus(error)
      const message = getAgentErrorMessage(error)
      const providerNotAuthorized = decision === 'authorization_completed' && status === 409 && /not authorized/i.test(message)
      setState((prev) => reduceAgentError(prev, error))
      if (providerNotAuthorized) setAuthInfo((prev) => ({ ...(prev || { provider: String(pendingAction?.provider || '') }), status: 'missing' }))
      if (status === 409 || status === 404 || providerNotAuthorized) await refresh()
    } finally { setDecisionBusy('') }
  }

  const openAuth = async () => {
    if (!pending?.authorize_url || !pending.provider) return
    try { await window.desktop.openAgentAuthUrl(pending.authorize_url, String(pending.provider)) }
    catch (error) { setState((prev) => reduceAgentError(prev, error)) }
  }

  const revokeAuth = async () => {
    const provider = pending?.provider ? String(pending.provider) : ''
    if (!provider) return
    if (!window.confirm('仅删除本地凭证；请到 Provider 的 authorized apps 页面断开远端授权。继续？')) return
    try {
      await revokeAgentAuth(provider)
      setAuthInfo((prev) => ({ ...(prev || { provider }), status: 'missing', scope: '' }))
      setAuthNotice('本地凭证已删除。远端授权不会自动撤销，请到 Provider 的 authorized apps 页面手动断开。')
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
    }
  }

  const runClientExecution = async (mode: 'execute' | 'reject') => {
    if (!pendingClient || !executionId) return
    setClientBusy(mode)
    try {
      const tool = typeof pendingClient.tool === 'string' ? pendingClient.tool : undefined
      const task = typeof pendingClient.task === 'string' ? pendingClient.task : undefined
      if (mode === 'execute') {
        if (!capabilityAllowed) {
          const error = `local capability not enabled: ${requiredCapability || pendingClientTool || '(unknown)'}`
          const run = await submitAgentClientResult(state.runId, {
            session_id: state.sessionId,
            execution_id: executionId,
            success: false,
            error,
          })
          setState((prev) => reduceRunResponse(prev, run))
          return
        }
        const local = await executeAgentLocal({
          run_id: state.runId,
          session_id: state.sessionId,
          execution_id: executionId,
          tool,
          task,
          arguments: pendingClient.arguments,
          required_capability: requiredCapability || tool,
        })
        const run = await submitAgentClientResult(state.runId, {
          session_id: state.sessionId,
          execution_id: executionId,
          success: local.success !== false,
          data: local.data,
          ...(local.success === false ? { error: local.error || 'local execution failed' } : {}),
        })
        setState((prev) => reduceRunResponse(prev, run))
      } else {
        const run = await submitAgentClientResult(state.runId, {
          session_id: state.sessionId,
          execution_id: executionId,
          success: false,
          error: feedback || 'User rejected local execution',
        })
        setState((prev) => reduceRunResponse(prev, run))
        setFeedback('')
      }
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
      const status = getAgentErrorStatus(error)
      if (status === 409 || status === 404) await refresh()
    } finally {
      setClientBusy('')
    }
  }

  const newSession = () => { setState(initialAgentHitlState); setFeedback(''); setAuthInfo(null); setAuthNotice('') }
  const argsText = useMemo(() => formatArgs(pending?.arguments), [pending?.arguments])
  const clientArgsText = useMemo(() => formatArgs(pendingClient?.arguments), [pendingClient?.arguments])
  const rawText = useMemo(() => formatArgs(pending), [pending])
  const canCancelRun = Boolean(state.runId && ['running', 'waiting_human', 'waiting_client'].includes(String(state.status)) && !busy)

  return (
    <Page>
      <Header>
        <Title>{t('agent.title')}</Title>
        <Button onClick={() => void refresh()} disabled={busy}>{t('agent.refresh')}</Button>
        <Button onClick={() => setPolling((v) => !v)}>{polling ? t('agent.pausePolling') : t('agent.resumePolling')}</Button>
        {canCancelRun && <Button $variant="danger" onClick={() => void onCancelRun()}>{t('agent.cancelRun')}</Button>}
        <Button onClick={newSession}>{t('agent.newSession')}</Button>
        <Button onClick={onClose}>{t('app.back')}</Button>
      </Header>
      <Body>
        <Card>
          <Label>{t('agent.query')}</Label>
          <TextArea value={query} onChange={(e) => setQuery(e.target.value)} />
          <Row>
            <Button $variant="primary" onClick={() => void onStart()} disabled={busy || !query.trim()}>
              {busy ? t('agent.starting') : t('agent.startRun')}
            </Button>
          </Row>
          <Meta>{t('agent.session')}: {state.sessionId || '-'} {state.sessionId && <SmallButton onClick={() => void copyText(state.sessionId)}>{t('agent.copy')}</SmallButton>}</Meta>
          <Meta>{t('agent.run')}: {state.runId || '-'} {state.runId && <SmallButton onClick={() => void copyText(state.runId)}>{t('agent.copy')}</SmallButton>}</Meta>
          <Meta>{t('agent.status')}: {statusLabel(state.status)}{state.currentAgent ? ` / ${state.currentAgent}` : ''}</Meta>
          <Meta>{t('agent.lastUpdated')}: {state.lastUpdatedAt ? new Date(state.lastUpdatedAt).toLocaleTimeString() : '-'}</Meta>
          {state.runState?.iteration_count !== undefined && (
            <Meta>{t('agent.iterations')}: {state.runState.iteration_count}/{state.runState.max_iterations ?? '-'}</Meta>
          )}
          {state.stateError && (
            <InfoBox>
              {state.stateError}
              {stateErrorHint(state.stateError) && <div style={{ marginTop: 6 }}>{stateErrorHint(state.stateError)}</div>}
            </InfoBox>
          )}
          {state.error && <ErrorBox>
            {state.error}
            <div style={{ marginTop: 6, color: '#fca5a5' }}>{getRecoveryHint(state.errorCode ? { status: state.errorStatus, code: state.errorCode, message: state.error } : { status: state.errorStatus, message: state.error })}</div>
            <Row>
              {state.errorStatus === 404 && <SmallButton onClick={newSession}>{t('agent.newRun')}</SmallButton>}
              {(state.errorStatus === 409 || state.errorStatus === 422) && <SmallButton onClick={() => void refresh()}>{t('agent.refreshStatus')}</SmallButton>}
            </Row>
          </ErrorBox>}

          <Label style={{ marginTop: 14 }}>{t('agent.history')}</Label>
          {state.history.length === 0 && <Meta>{t('agent.noHistory')}</Meta>}
          {state.history.map((item) => (
            <HistoryItem key={item.runId} $active={item.runId === state.runId} onClick={() => { setState((prev) => ({ ...prev, runId: item.runId, sessionId: item.sessionId })); void refresh(item.runId, item.sessionId) }}>
              <div style={{ fontSize: 12, color: '#93c5fd' }}>{item.status} <span style={{ color: '#9ca3af' }}>{new Date(item.updatedAt).toLocaleTimeString()}</span></div>
              <div style={{ fontSize: 12, marginTop: 4, wordBreak: 'break-all' }}>{item.runId}</div>
              {item.query && <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 4 }}>{item.query}</div>}
            </HistoryItem>
          ))}
        </Card>

        <Card>
          <Label>{t('agent.pending')}</Label>
          {!pending && !pendingClient && !isClientExecutionPending(pending) && <Meta>{t('agent.noPending')}</Meta>}

          {pendingClient && (
            <>
              <Meta>
                {describePendingAction(pendingClient)} ({pendingClientKind || '-'})
                {executionId && <SmallButton style={{ marginLeft: 8 }} onClick={() => void copyText(executionId)}>{t('agent.copyExecutionId')}</SmallButton>}
              </Meta>
              <Meta>{t('agent.toolCapability')}: {requiredCapability || pendingClientTool || '-'}</Meta>
              <Meta>{t('agent.task')}: {String(pendingClient.task || '-')}</Meta>
              <Meta>{t('agent.executionLocation')}: {String(pendingClient.execution_location || 'client')}</Meta>
              <Meta>{t('agent.resumeStrategy')}: {String(pendingClient.resume_strategy || '-')}</Meta>
              <Meta>{t('agent.expiresAt')}: {pendingClient.expires_at == null ? t('agent.noExpiry') : `${formatExpiry(pendingClient.expires_at)} (${clientExpired ? t('agent.expired') : `${t('agent.expiresIn')} ${formatRemaining(pendingClient.expires_at, nowMs)}`})`}</Meta>
              <Meta>{t('agent.enabledCapabilities')}: {enabledCategories.length ? `${enabledCategories.join(', ')} (${localCaps.capabilities.join(', ')})` : `(${t('agent.none')})`}</Meta>
              <Label style={{ marginTop: 10 }}>{t('agent.arguments')}</Label>
              <Pre>{clientArgsText}</Pre>
              <Label style={{ marginTop: 10 }}>{t('agent.feedback')}</Label>
              <Input value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder={t('agent.rejectPlaceholder')} />
              <Row>
                <Button $variant="primary" disabled={!canRunClient || !capabilityAllowed} onClick={() => void runClientExecution('execute')}>
                  {clientBusy === 'execute' ? t('agent.decisionSubmitting') : t('agent.executeAndReturn')}
                </Button>
                <Button $variant="danger" disabled={!executionId || !!clientBusy || state.status !== 'waiting_client' || clientExpired} onClick={() => void runClientExecution('reject')}>
                  {clientBusy === 'reject' ? t('agent.decisionSubmitting') : t('agent.rejectLocal')}
                </Button>
              </Row>
              {!capabilityAllowed && (
                <Meta style={{ color: '#fca5a5' }}>{t('agent.capabilityNotEnabled')}</Meta>
              )}
              {clientExpired && <Meta style={{ color: '#fca5a5' }}>{t('agent.expiredHint')}</Meta>}
              <Meta style={{ marginTop: 8 }}>{t('agent.localExecutionHint')}</Meta>
            </>
          )}

          {pending && (
            <>
              <Meta>
                {describePendingAction(pending)} ({pendingKind || '-'})
                {pending.pending_id && <SmallButton style={{ marginLeft: 8 }} onClick={() => void copyText(String(pending.pending_id))}>{t('agent.copyPendingId')}</SmallButton>}
              </Meta>
              <Meta>{t('agent.provider')}: {String(pending.provider || '-')}
                {authInfo?.status && <Badge $tone={authInfo.status === 'connected' ? 'ok' : authInfo.status === 'missing' || authInfo.status === 'expired' ? 'warn' : undefined}>{authInfo.status}</Badge>}
              </Meta>
              {authInfo && (
                <Meta>
                  {t('agent.authScope')}: {String(authInfo.scope || '-')} / {t('agent.tokenType')}: {String(authInfo.token_type || '-')}
                  {' / '}{t('agent.authExpires')}: {formatExpiry(authInfo.expires_at)}
                  {authInfo.user_id_string ? ` / ${t('agent.authUser')}: ${authInfo.user_id_string}` : ''}
                </Meta>
              )}
              <Meta>{t('agent.tool')}: {String(pending.tool || '-')}</Meta>
              <Meta>{t('agent.task')}: {String(pending.task || '-')}</Meta>
              <Meta>{t('agent.safety')}: {String(pending.safety || '-')}</Meta>
              <Meta>{t('agent.scope')}: {formatArgs(pending.scope)}</Meta>
              <Meta>{t('agent.resumeStrategy')}: {String(pending.resume_strategy || '-')}</Meta>
              <Meta>{t('agent.expiresAt')}: {pending.expires_at == null ? t('agent.noExpiry') : `${formatExpiry(pending.expires_at)} (${pendingExpired ? t('agent.expired') : `${t('agent.expiresIn')} ${formatRemaining(pending.expires_at, nowMs)}`})`}</Meta>
              {pending.authorize_url && <Meta>URL: {summarizeUrl(pending.authorize_url)}</Meta>}

              {pendingKind === 'operation_approval' && (
                <>
                  <Label style={{ marginTop: 10 }}>{t('agent.operationApproval')}</Label>
                  <Meta>{t('agent.effect')}: {String(pending.effect || pending.operation?.effect || '-')}</Meta>
                  <Meta>{t('agent.fingerprint')}: {String(pending.arguments_fingerprint || pending.operation?.arguments_fingerprint || '-')}</Meta>
                  <Meta>{t('agent.schemaVersion')}: {String(pending.tool_schema_version || pending.operation?.tool_schema_version || '-')}</Meta>
                  <Pre>{formatArgs(pending.operation)}</Pre>
                </>
              )}

              {pendingKind === 'write_outcome_confirmation' && (
                <>
                  <Label style={{ marginTop: 10 }}>{t('agent.writeOutcome')}</Label>
                  <Meta>{t('agent.correlationId')}: {String(pending.request_correlation_id || '-')}</Meta>
                  <Meta style={{ color: '#fca5a5' }}>{t('agent.writeOutcomeHint')}</Meta>
                </>
              )}

              {pendingKind === 'mcp_auth_required' && String(pending.provider || '').toLowerCase() === 'figma' && (
                <Meta>{t('agent.figmaAuthHint')}</Meta>
              )}
              {authNotice && <InfoBox>{authNotice}</InfoBox>}

              <Label style={{ marginTop: 10 }}>{t('agent.arguments')}</Label>
              <Pre>{argsText}</Pre>
              <Row>
                <SmallButton onClick={() => setShowRaw((v) => !v)}>{showRaw ? t('agent.hideRaw') : t('agent.showRaw')}</SmallButton>
                {pendingKind === 'mcp_auth_required' && String(pending.provider || '').toLowerCase() === 'figma' && authInfo?.status === 'connected' && (
                  <SmallButton onClick={() => void revokeAuth()}>{t('agent.revokeLocal')}</SmallButton>
                )}
              </Row>
              {showRaw && <Pre>{rawText}</Pre>}

              <Label style={{ marginTop: 10 }}>{t('agent.feedback')}</Label>
              <Input value={feedback} onChange={(e) => setFeedback(e.target.value)} />

              <Row>
                {pendingKind === 'mcp_auth_required' && (
                  <Button $variant="primary" disabled={!pending.authorize_url} onClick={() => void openAuth()}>{t('agent.openAuth')}</Button>
                )}
                {allowedDecisions.map((decision) => (
                  <Button
                    key={decision}
                    $variant={decisionVariant(decision)}
                    disabled={!canDecide(pending.pending_id, decision)}
                    onClick={() => void submitDecision(decision, pending)}
                  >
                    {decisionBusy === `${decision}:${pending.pending_id}` ? t('agent.decisionSubmitting') : decisionLabel(decision)}
                  </Button>
                ))}
                {allowedDecisions.length === 0 && (
                  <Meta>{t('agent.unknownPending')}</Meta>
                )}
              </Row>
              {pendingExpired && <Meta style={{ color: '#fca5a5' }}>{t('agent.expiredHint')}</Meta>}
            </>
          )}
        </Card>
      </Body>
    </Page>
  )
}
