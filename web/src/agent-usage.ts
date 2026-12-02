// Based on Omarchy’s MIT-licensed Agents panel; Osota reads its cache without running collectors.
import { request } from './shared'
import { Button, ForEach, Gauge, HStack, mount, Spacer, state, Text, VStack } from './ui'
import './agent-usage.css'

type Limit = { label: string; title?: string; percent: number; resetsAt?: string }
type Agent = {
  id: string; name: string; tierLabel?: string; updatedAt?: string; limits?: Limit[]; limitsStale?: boolean;
  balance?: { remaining: number; currency: string }; todaySessions?: number; todayTotalTokens?: number;
}

const counts = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const resetDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
const updateDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function resetLabel(value?: string, now = Date.now()): string {
  const date = value ? Date.parse(value) : NaN
  if (!Number.isFinite(date)) return ''
  return date <= now ? 'Reset due' : `Resets ${resetDate.format(date)}`
}

function meter(agent: Agent, limit: Limit) {
  const title = limit.title || limit.label
  const usage = `${Math.round(limit.percent * 100)}% used`
  return VStack({ spacing: 4, alignment: 'leading' },
    HStack({ spacing: 8 }, Text(title), Spacer(), Text(usage).className('agent-usage-number')).className('agent-usage-limit-label'),
    Gauge(limit.percent).accessibilityLabel(`${agent.name} ${title}: ${usage}`),
    limit.resetsAt ? Text(() => resetLabel(limit.resetsAt)).className('agent-usage-caption') : null,
  ).className('agent-usage-limit')
}

function provider(agent: Agent) {
  const balance = agent.balance && new Intl.NumberFormat(undefined, {
    style: 'currency', currency: agent.balance.currency,
  }).format(agent.balance.remaining)
  return VStack({ spacing: 8, alignment: 'leading' },
    HStack({ spacing: 8 }, Text(agent.name).font('headline').accessibilityAddTraits('isHeader'), Spacer(),
      agent.tierLabel ? Text(agent.tierLabel).className('agent-usage-caption') : null,
    ).className('agent-usage-provider-title'),
    ...(agent.limits ?? []).map(limit => meter(agent, limit)),
    balance ? Text(`${balance} remaining`) : null,
    agent.limitsStale ? Text('Last known limits').className('agent-usage-caption') : null,
    !agent.limits?.length && !balance ? Text('No limits reported').className('agent-usage-caption') : null,
  ).className('agent-usage-provider')
}

export function bindAgentUsage(menu: HTMLDetailsElement) {
  const host = menu.querySelector<HTMLElement>('.agents-panel')!
  const agents = state<Agent[]>([])
  const message = state('')
  const loading = state(false)
  let requestInFlight: AbortController | undefined

  async function reload() {
    if (loading.value) return
    const current = requestInFlight = new AbortController()
    loading.value = true
    message.value = 'Reading usage…'
    try {
      const items = await request<Agent[] | undefined>('/api/agent-usage', { signal: current.signal })
      if (current.signal.aborted) return
      agents.value = items ?? []
      message.value = items === undefined ? 'Agent usage isn’t configured on this host.' : items.length === 0 ? 'No agent usage recorded yet.' : ''
    } catch {
      if (!current.signal.aborted) message.value = 'Couldn’t read agent usage.'
    } finally {
      if (requestInFlight === current) loading.value = false
    }
  }

  host.replaceChildren()
  mount(host, VStack({ spacing: 8, alignment: 'leading' },
    HStack({ spacing: 8 }, Text('Agents').font('headline').accessibilityAddTraits('isHeader'), Spacer(),
      Button('Reload', () => void reload()).buttonStyle('plain').accessibilityLabel('Reload agent usage').disabled(() => loading.value),
    ).className('agent-usage-header'),
    Text(() => {
      const tokens = agents.value.reduce((sum, agent) => sum + (agent.todayTotalTokens ?? 0), 0)
      const sessions = agents.value.reduce((sum, agent) => sum + (agent.todaySessions ?? 0), 0)
      const parts = [tokens ? `${counts.format(tokens)} tokens` : '', sessions ? `${counts.format(sessions)} ${sessions === 1 ? 'session' : 'sessions'}` : ''].filter(Boolean)
      return parts.length ? `Today: ${parts.join(' · ')}` : ''
    }).className('agent-usage-summary'),
    Text(() => message.value).attribute('role', 'status').className('agent-usage-caption'),
    ForEach(() => agents.value, provider),
    Text(() => {
      const updated = Math.max(0, ...agents.value.map(agent => Date.parse(agent.updatedAt ?? '') || 0))
      return updated ? `Cache updated ${updateDate.format(updated)}` : ''
    }).className('agent-usage-caption'),
  ).className('agent-usage-content'))

  menu.addEventListener('toggle', () => {
    if (menu.open) void reload()
    else {
      requestInFlight?.abort()
      requestInFlight = undefined
      loading.value = false
    }
  })
  if (menu.open) void reload()
}
