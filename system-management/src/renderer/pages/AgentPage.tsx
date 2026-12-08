import { useEffect, useMemo, useRef, useState } from 'react'
import styled from 'styled-components'
import { t } from '../i18n'
import {
  createAgentRun,
  getAgentRun,
  getAgentSessionStatus,
  submitAgentDecision,
  submitAgentClientResult,
  executeAgentLocal,
  getAgentLocalCapabilities,
  getAgentAuthStatus,
  getPendingKind,
  type AgentDecision,
  type AgentPendingAction,
} from '../services/agent-api'
import {
  buildDecisionRequest,
  canSubmitDecision,
  canSubmitClientResult,
  describePendingAction,
  getAgentErrorStatus,
  getRecoveryHint,
  initialAgentHitlState,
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
  const map: Record<string, string> = { idle: t('agent.noRun'), running: t('agent.running'), waiting_human: t('agent.waitingHuman'), waiting_client: t('agent.waitingClient'), completed: t('agent.completed'), failed: t('agent.failed'), max_iterations: t('agent.maxIterations'), cancelled: t('common.cancel') }
  return map[status] || String(status)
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
  const [authStatus, setAuthStatus] = useState<string>('')
  const [clientBusy, setClientBusy] = useState('')
  const [localCaps, setLocalCaps] = useState<string[]>([])
  const pollRef = useRef<number | null>(null)

  useEffect(() => { persistAgentHitlState(state) }, [state])

  const refresh = async (runId = state.runId, sessionId = state.sessionId) => {
    if (!runId && !sessionId) return
    try {
      const run = runId ? await getAgentRun(runId) : await getAgentSessionStatus(sessionId)
      setState((prev) => reduceRunResponse(prev, run))
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
    }
  }

  useEffect(() => { if (state.runId) void refresh(state.runId, state.sessionId) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pollRef.current) window.clearInterval(pollRef.current)
    if (!polling || !shouldPollStatus(state.status) || !state.runId) return
    pollRef.current = window.setInterval(() => { void refresh(state.runId, state.sessionId) }, 1500)
    return () => { if (pollRef.current) window.clearInterval(pollRef.current) }
  }, [polling, state.status, state.runId, state.sessionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const pending = state.pending
  const pendingKind = getPendingKind(pending)
  const pendingClient = state.pendingClient
  const pendingClientKind = getPendingKind(pendingClient)
  const canDecide = (pendingId?: string) => Boolean(pendingId && canSubmitDecision(state, pendingId) && !decisionBusy)
  const executionId = String(pendingClient?.execution_id || pendingClient?.pending_id || '')
  const canRunClient = Boolean(executionId && canSubmitClientResult(state, executionId) && !clientBusy)

  useEffect(() => {
    const provider = pending?.provider ? String(pending.provider) : ''
    if (!provider || pendingKind !== 'mcp_auth_required') { setAuthStatus(''); return }
    void (async () => {
      try { const s = await getAgentAuthStatus(provider); setAuthStatus(String(s.status || (s.connected ? 'connected' : 'unknown'))) }
      catch { setAuthStatus('unknown') }
    })()
  }, [pending?.provider, pendingKind, state.runId])

  useEffect(() => {
    if (state.status !== 'waiting_client') return
    void (async () => {
      try { const r = await getAgentLocalCapabilities(); setLocalCaps(Array.isArray(r.capabilities) ? r.capabilities : []) }
      catch { /* ignore */ }
    })()
  }, [state.status, state.runId])

  const onStart = async () => {
    setBusy(true)
    try {
      const run = await createAgentRun({ query, session_id: state.sessionId || undefined, start_agent: 'qa' })
      setState((prev) => reduceRunResponse(prev, run, query))
      setFeedback('')
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
    } finally { setBusy(false) }
  }

  const submitDecision = async (decision: AgentDecision, pendingAction: AgentPendingAction | null) => {
    const pendingId = pendingAction?.pending_id || ''
    if (!pendingId) return
    setDecisionBusy(`${decision}:${pendingId}`)
    try {
      if (decision === 'authorization_completed' && pendingAction?.provider) {
        const auth = await getAgentAuthStatus(String(pendingAction.provider))
        const connected = auth?.connected === true || auth?.status === 'connected'
        setAuthStatus(String(auth?.status || (connected ? 'connected' : 'unknown')))
        if (!connected) throw Object.assign(new Error('授权尚未完成，请先在浏览器完成授权后再继续。'), { status: 400 })
      }
      const req = buildDecisionRequest(state, decision, pendingId, feedback || undefined)
      const run = await submitAgentDecision(req.runId, req.payload)
      setState((prev) => reduceRunResponse(prev, run))
      if (decision !== 'authorization_completed') setFeedback('')
    } catch (error) {
      setState((prev) => reduceAgentError(prev, error))
      const status = getAgentErrorStatus(error)
      if (status === 409 || status === 404) await refresh()
    } finally { setDecisionBusy('') }
  }

  const openAuth = async () => {
    if (!pending?.authorize_url || !pending.provider) return
    try { await window.desktop.openAgentAuthUrl(pending.authorize_url, String(pending.provider)) }
    catch (error) { setState((prev) => reduceAgentError(prev, error)) }
  }

  const runClientExecution = async (mode: 'execute' | 'reject') => {
    if (!pendingClient || !executionId) return
    setClientBusy(mode)
    try {
      const tool = typeof pendingClient.tool === 'string' ? pendingClient.tool : undefined
      const task = typeof pendingClient.task === 'string' ? pendingClient.task : undefined
      const requiredCap = typeof (pendingClient as any).required_capability === 'string' ? (pendingClient as any).required_capability : tool
      if (mode === 'execute') {
        const allowed = requiredCap ? localCaps.includes(requiredCap) : false
        if (!allowed) {
          throw Object.assign(new Error(`本地能力未允许：${requiredCap || '(unknown)'}`), { status: 400, code: 'local_capability_not_allowed' })
        }
        const local = await executeAgentLocal({
          run_id: state.runId,
          session_id: state.sessionId,
          execution_id: executionId,
          tool,
          task,
          arguments: pendingClient.arguments,
          required_capability: requiredCap,
        })
        const run = await submitAgentClientResult(state.runId, {
          session_id: state.sessionId,
          execution_id: executionId,
          success: local.success !== false,
          data: local.data,
          ...(local.error ? { error: local.error } : {}),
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

  const newSession = () => { setState(initialAgentHitlState); setFeedback(''); setAuthStatus('') }
  const argsText = useMemo(() => formatArgs(pending?.arguments), [pending?.arguments])
  const rawText = useMemo(() => formatArgs(pending), [pending])

  return (
    <Page>
      <Header>
        <Title>{t('agent.title')}</Title>
        <Button onClick={() => void refresh()} disabled={busy}>{t('agent.refresh')}</Button>
        <Button onClick={() => setPolling((v) => !v)}>{polling ? '暂停轮询' : '继续轮询'}</Button>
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
          <Meta>{t('agent.session')}: {state.sessionId || '-'} {state.sessionId && <SmallButton onClick={() => void copyText(state.sessionId)}>复制</SmallButton>}</Meta>
          <Meta>{t('agent.run')}: {state.runId || '-'} {state.runId && <SmallButton onClick={() => void copyText(state.runId)}>复制</SmallButton>}</Meta>
          <Meta>{t('agent.status')}: {statusLabel(state.status)}{state.currentAgent ? ` / ${state.currentAgent}` : ''}</Meta>
          <Meta>最后更新: {state.lastUpdatedAt ? new Date(state.lastUpdatedAt).toLocaleTimeString() : '-'}</Meta>
          {state.error && <ErrorBox>
            {state.error}
            <div style={{ marginTop: 6, color: '#fca5a5' }}>{getRecoveryHint({ status: state.errorStatus, code: state.errorCode })}</div>
            <Row>
              {state.errorStatus === 404 && <SmallButton onClick={newSession}>新建任务</SmallButton>}
              {state.errorStatus === 409 && <SmallButton onClick={() => void refresh()}>刷新状态</SmallButton>}
            </Row>
          </ErrorBox>}

          <Label style={{ marginTop: 14 }}>历史 Run</Label>
          {state.history.length === 0 && <Meta>暂无历史。</Meta>}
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
          {!pending && !pendingClient && <Meta>{t('agent.noPending')}</Meta>}

          {pendingClient && (
            <>
              <Meta>
                {describePendingAction(pendingClient)} ({pendingClientKind || '-'})
                {executionId && <SmallButton style={{ marginLeft: 8 }} onClick={() => void copyText(executionId)}>复制 execution_id</SmallButton>}
              </Meta>
              <Meta>tool/capability: {String((pendingClient as any).required_capability || pendingClient.tool || '-')}</Meta>
              <Meta>{t('agent.task')}: {String(pendingClient.task || '-')}</Meta>
              <Meta>本地允许能力: {localCaps.length ? localCaps.join(', ') : '(未加载/无)'}</Meta>
              <Label style={{ marginTop: 10 }}>{t('agent.arguments')}</Label>
              <Pre>{formatArgs(pendingClient.arguments)}</Pre>
              <Label style={{ marginTop: 10 }}>{t('agent.feedback')}</Label>
              <Input value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="拒绝时可填写原因" />
              <Row>
                <Button $variant="primary" disabled={!canRunClient} onClick={() => void runClientExecution('execute')}>
                  {clientBusy === 'execute' ? t('agent.decisionSubmitting') : '执行并回传'}
                </Button>
                <Button $variant="danger" disabled={!executionId || !!clientBusy || state.status !== 'waiting_client'} onClick={() => void runClientExecution('reject')}>
                  {clientBusy === 'reject' ? t('agent.decisionSubmitting') : '拒绝本地执行'}
                </Button>
              </Row>
              <Meta style={{ marginTop: 8 }}>说明：仅执行本地白名单能力；执行结果会绑定 run/session/execution_id 回传。</Meta>
            </>
          )}

          {pending && (
            <>
              <Meta>
                {describePendingAction(pending)} ({pendingKind || '-'})
                {pending.pending_id && <SmallButton style={{ marginLeft: 8 }} onClick={() => void copyText(String(pending.pending_id))}>复制 pending_id</SmallButton>}
              </Meta>
              <Meta>{t('agent.provider')}: {String(pending.provider || '-')}
                {authStatus && <Badge $tone={authStatus === 'connected' ? 'ok' : authStatus === 'missing' ? 'warn' : undefined}>{authStatus}</Badge>}
              </Meta>
              <Meta>{t('agent.tool')}: {String(pending.tool || '-')}</Meta>
              <Meta>{t('agent.task')}: {String(pending.task || '-')}</Meta>
              <Meta>{t('agent.safety')}: {String(pending.safety || '-')}</Meta>
              <Meta>{t('agent.scopes')}: {formatArgs(pending.scopes)}</Meta>
              {pending.authorize_url && <Meta>URL: {summarizeUrl(pending.authorize_url)}</Meta>}

              <Label style={{ marginTop: 10 }}>{t('agent.arguments')}</Label>
              <Pre>{argsText}</Pre>
              <Row>
                <SmallButton onClick={() => setShowRaw((v) => !v)}>{showRaw ? '隐藏原始 pending' : '查看原始 pending'}</SmallButton>
              </Row>
              {showRaw && <Pre>{rawText}</Pre>}

              <Label style={{ marginTop: 10 }}>{t('agent.feedback')}</Label>
              <Input value={feedback} onChange={(e) => setFeedback(e.target.value)} />

              <Row>
                {pendingKind === 'tool_approval' && (
                  <>
                    <Button $variant="primary" disabled={!canDecide(pending.pending_id)} onClick={() => void submitDecision('approve', pending)}>
                      {decisionBusy ? t('agent.decisionSubmitting') : t('agent.approve')}
                    </Button>
                    <Button $variant="danger" disabled={!canDecide(pending.pending_id)} onClick={() => void submitDecision('reject', pending)}>
                      {t('agent.reject')}
                    </Button>
                  </>
                )}
                {pendingKind === 'mcp_auth_required' && (
                  <>
                    <Button $variant="primary" disabled={!pending.authorize_url} onClick={() => void openAuth()}>{t('agent.openAuth')}</Button>
                    <Button $variant="primary" disabled={!canDecide(pending.pending_id)} onClick={() => void submitDecision('authorization_completed', pending)}>
                      {decisionBusy ? t('agent.decisionSubmitting') : t('agent.authCompleted')}
                    </Button>
                    <Button $variant="danger" disabled={!canDecide(pending.pending_id)} onClick={() => void submitDecision('cancel', pending)}>
                      {t('agent.cancel')}
                    </Button>
                  </>
                )}
                {pendingKind !== 'tool_approval' && pendingKind !== 'mcp_auth_required' && (
                  <Button $variant="danger" disabled={!canDecide(pending.pending_id)} onClick={() => void submitDecision('cancel', pending)}>
                    {t('agent.cancel')}
                  </Button>
                )}
              </Row>
            </>
          )}
        </Card>
      </Body>
    </Page>
  )
}
