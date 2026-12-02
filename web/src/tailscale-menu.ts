// Device browsing and copy actions follow Omarchy’s MIT-licensed Tailscale panel.
import { readMenuSnapshot, type MenuReadStatus } from './shared'
import { Button, ForEach, HStack, mount, Spacer, state, Text, TextField, VStack } from './ui'
import './tailscale-menu.css'

type Device = { name: string; hostname?: string; dnsName?: string; addresses?: string[]; online: boolean }
type Tailnet = { state: string; self?: Device; devices: Device[]; exitNode?: { name: string; online: boolean } }

const connectionLabels: Record<string, string> = {
  running: 'Connected', starting: 'Connecting…', stopped: 'Disconnected',
  'needs-login': 'Sign-in required', 'needs-approval': 'Device approval required', unavailable: 'Status unavailable',
}

export function matchesDevice(device: Device, query: string): boolean {
  const term = query.trim().toLowerCase()
  return !term || [device.name, device.hostname, device.dnsName, ...(device.addresses ?? [])]
    .some(value => value?.toLowerCase().includes(term))
}

export function bindTailscale(menu: HTMLDetailsElement) {
  const host = menu.querySelector<HTMLElement>('.tailscale-panel')!
  const data = state<Tailnet | undefined>(undefined)
  const status = state<MenuReadStatus>('loading')
  const refresh = readMenuSnapshot<Tailnet>(menu, '/api/tailscale', (phase, value) => {
    if (phase === 'ready') data.value = value
    status.value = phase
  })
  const query = state('')
  const expanded = state<Device | null>(null)
  const copyMessage = state('')
  const matched = () => (data.value?.devices ?? []).filter(device => matchesDevice(device, query.value))
  const connection = () => status.value === 'error' ? '' : data.value?.state ?? ''
  const notice = () => status.value === 'loading' ? 'Reading Tailscale…' : status.value === 'error' ? 'Couldn’t read Tailscale status.' :
    data.value === undefined ? 'Tailscale status isn’t available in this preview.' : ''

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      copyMessage.value = `${label} copied.`
    } catch {
      copyMessage.value = 'Couldn’t copy. Check your browser’s clipboard permission.'
    }
  }

  function deviceRow(device: Device, own = false) {
    const fields: [string, string][] = []
    for (const address of device.addresses ?? []) fields.push([address.includes(':') ? 'IPv6' : 'IPv4', address])
    if (device.hostname) fields.push(['Hostname', device.hostname])
    if (device.dnsName) fields.push(['DNS name', device.dnsName])
    const label = own ? 'This host' : device.online ? 'Online' : 'Offline'
    return VStack({ spacing: 4, alignment: 'leading' },
      Button(HStack({ spacing: 8 }, Text(device.name), Spacer(), Text(label).className('tailnet-caption')), () => {
        expanded.value = expanded.value === device ? null : device
        copyMessage.value = ''
      }).buttonStyle('plain').className('tailnet-device').accessibilityLabel(`${device.name}, ${label}`)
        .attribute('aria-expanded', () => String(expanded.value === device)).disabled(fields.length === 0),
      VStack({ spacing: 4, alignment: 'leading' },
        ...fields.map(([kind, value]) => Button(HStack({ spacing: 8 },
          VStack({ spacing: 4, alignment: 'leading' }, Text(kind).className('tailnet-caption'), Text(value).className('tailnet-address')),
          Spacer(), Text('Copy').className('tailnet-copy-text'),
        ), () => void copy(value, kind)).buttonStyle('plain').accessibilityLabel(`Copy ${kind} for ${device.name}`)),
      ).className('tailnet-details').hidden(() => expanded.value !== device),
    ).className('tailnet-record')
  }

  host.replaceChildren()
  mount(host, VStack({ spacing: 8, alignment: 'leading' },
    HStack({ spacing: 8 }, Text('Tailscale').font('headline').accessibilityAddTraits('isHeader'), Spacer(),
      Button('Refresh', () => { copyMessage.value = ''; void refresh() }).buttonStyle('plain')
        .accessibilityLabel('Refresh Tailscale status').disabled(() => status.value === 'loading'),
    ).className('tailnet-header'),
    Text(() => connectionLabels[connection()] ?? '').className('tailnet-connection'),
    Text(notice).attribute('role', 'status').className('tailnet-caption'),
    ForEach(() => data.value?.self ? [data.value.self] : [], device => deviceRow(device, true)),
    Text(() => {
      const exit = data.value?.exitNode
      return exit ? `Exit node: ${exit.name}${exit.online ? '' : ' (offline)'}` : ''
    }).className('tailnet-caption'),
    TextField('Search devices', query.binding).className('tailnet-search').hidden(() => !data.value?.devices.length),
    Text(() => copyMessage.value).attribute('role', 'status').className('tailnet-caption'),
    Text(() => {
      if (!data.value || matched().length) return ''
      return data.value.devices.length ? 'No matching devices.' : 'No other devices.'
    }).className('tailnet-caption'),
    ForEach(matched, device => deviceRow(device)),
  ).className('tailnet-content').attribute('data-connection', connection))
}
