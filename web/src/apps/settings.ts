// System Settings, on Osota UI. Every change applies immediately, as on macOS.
import { formatPattern, loadSettings as loadCalendarSettings, saveSettings as saveCalendarSettings, type CalendarSettings } from '../calendar/format'
import {
  defaultDesktopSettings, loadDesktopSettings, saveDesktopSettings, wallpapers, type DesktopSettings, type Wallpaper,
  loadWebApps, parseWebApp, saveWebApps, webAppsEvent,
} from '../desktop-settings'
import { defaultSettings as defaultCalendarSettings } from '../calendar/format'
import { request, type AppContext, type AppInstance } from '../shared'
import { windowLayouts } from '../window-layout'
import {
  Button, Color, ColorPicker, CommandMenu, ForEach, Form, Group, HStack, Image, KeyboardShortcutLabel, LabeledContent, mount as mountView,
  Picker, ScrollView, Section, Slider, Spacer, state, Text, TextField, Toggle, type View, VStack,
} from '../ui'
import { Button as GlassButton, Glass } from '../ui/glisse'

type Pane = 'general' | 'appearance' | 'dock' | 'webapps' | 'network' | 'datetime' | 'keyboard'
type NetworkConfig = {
  hostname: string
  interfaces: { name: string; addresses: string[] }[]
  dns: {
    source: string
    nameservers: string[]
    searchDomains: string[]
    linkServers?: string
    linkDomains?: string
    error?: string
  }
}
const panes: { id: Pane; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'appearance', label: 'Appearance', icon: 'square.on.square' },
  { id: 'dock', label: 'Desktop & Dock', icon: 'desktopcomputer' },
  { id: 'webapps', label: 'Web Apps', icon: 'square.and.arrow.up' },
  { id: 'network', label: 'Network', icon: 'network' },
  { id: 'datetime', label: 'Date & Time', icon: 'clock' },
  { id: 'keyboard', label: 'Keyboard', icon: 'keyboard' },
]
const accents = [
  { name: 'Moss', value: '#375d4d' }, { name: 'Blue', value: '#3a6ea5' }, { name: 'Purple', value: '#6b5b95' },
  { name: 'Orange', value: '#b5651d' }, { name: 'Red', value: '#a8473a' }, { name: 'Graphite', value: '#555b61' },
]
const weekdays = [0, 1, 6].map(day => ({
  value: String(day),
  label: new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(new Date(2026, 10, 29 + day)),
}))
const clockPresets = ['EEE MMM d  h:mm a', 'h:mm a', 'E h:mm', 'E, d MMM H:mm', 'yyyy-MM-dd HH:mm']
const shortcuts: [string, string][] = [
  ['⌘K', 'Search apps'],
  ['⌘S', 'Save (Text Editor, Notes)'],
  ['⇧⌘S', 'Save a copy (Text Editor)'],
  ['⇧⌘N', 'New folder (Files)'],
  ['⌘O', 'Open the selected item (Files)'],
  ['F2', 'Rename (Files)'],
  ['⌘⌫', 'Delete (Files)'],
  ['⌘X  ⌘C  ⌘V', 'Cut, copy and paste files (Files)'],
  ['⌘N', 'New event (Calendar)'],
  ['◀ ▶  ▲ ▼', 'Month and year (Calendar)'],
  ['H J K L', 'Day and week (Calendar)'],
  ['Space', 'Today (Calendar)'],
  ['W  .  P', 'Week numbers, locations, pin (Calendar)'],
]

function SettingsSection(title: string, ...rows: View[]) {
  return Section(title, VStack({ spacing: 0, alignment: 'leading' }, ...rows.map(row =>
    VStack({ spacing: 0, alignment: 'leading' }, row.frame({ maxWidth: Infinity })).className('settings-row'),
  )).className('settings-rows')).className('settings-group')
}

export function mount(host: HTMLElement, _context: AppContext): AppInstance {
  const pane = state<Pane>('general')
  const showDetail = state(false)
  const desktop = state<DesktopSettings>(loadDesktopSettings())
  const calendar = state<CalendarSettings>(loadCalendarSettings())
  const now = state(new Date())
  const websites = state(loadWebApps())
  const websiteName = state('')
  const websiteUrl = state('')
  const websiteError = state('')
  const networkConfig = state<NetworkConfig | undefined>(undefined)
  const networkStatus = state('')
  const networkLoading = state(false)
  const networkRequest = new AbortController()

  async function refreshNetwork() {
    if (networkLoading.value) return
    networkLoading.value = true
    networkStatus.value = 'Reading server network settings…'
    try {
      networkConfig.value = await request<NetworkConfig>('/api/network', { signal: networkRequest.signal })
      networkStatus.value = ''
    } catch (error) {
      if (!networkRequest.signal.aborted) {
        networkStatus.value = error instanceof Error ? error.message : 'Could not read the server network settings.'
      }
    } finally {
      networkLoading.value = false
    }
  }

  function selectPane(id: Pane) {
    const changed = pane.value !== id
    pane.value = id
    showDetail.value = true
    if (changed) {
      const scroll = host.querySelector('.settings-scroll')
      if (scroll) scroll.scrollTop = 0
    }
    if (host.querySelector('.settings-back')?.getClientRects().length) {
      host.querySelector<HTMLElement>('.settings-title')?.focus({ preventScroll: true })
    }
    if (id === 'network' && !networkConfig.value) void refreshNetwork()
  }

  function showSections() {
    showDetail.value = false
    host.querySelector<HTMLElement>('.settings-pane[aria-current="page"]')?.focus({ preventScroll: true })
  }

  const setDesktop = (change: Partial<DesktopSettings>) => {
    desktop.value = { ...loadDesktopSettings(), ...change }
    saveDesktopSettings(desktop.value)
  }
  const setCalendar = (change: Partial<CalendarSettings>) => {
    calendar.value = { ...loadCalendarSettings(), ...change }
    saveCalendarSettings(calendar.value)
  }
  const bind = <T>(get: () => T, set: (value: T) => void) => ({ get, set })

  const general = () => Form(
    SettingsSection('About',
      LabeledContent('Desktop', 'Osota'),
      LabeledContent('Browser', browserName()),
      LabeledContent('Connection', connectionName()),
      LabeledContent('Screen', `${screen.width} × ${screen.height} @ ${devicePixelRatio}×`),
    ),
    SettingsSection('Storage',
      LabeledContent('Files and Terminal', 'Workspace on the Linux host'),
      LabeledContent('Notes', 'Osota data folder on the host'),
      LabeledContent('Calendar', 'Workspace/.osota/calendar.json'),
      LabeledContent('Settings', 'This browser'),
    ),
  )

  const appearance = () => Form(
    SettingsSection('Accent colour',
      HStack({ spacing: 8 },
        ...accents.map(accent => Button(Text(''), () => setDesktop({ accent: accent.value }))
          .buttonStyle('plain')
          .background(accent.value)
          .accessibilityLabel(accent.name)
          .help(accent.name)
          .accessibilityAddTraits('isSelected', () => desktop.value.accent === accent.value)
          .className('settings-swatch')),
        ColorPicker('Custom accent colour', bind(() => desktop.value.accent, accent => setDesktop({ accent }))),
      ).className('settings-colors'),
    ),
    SettingsSection('Wallpaper',
      Group(...(Object.keys(wallpapers) as Wallpaper[]).map(id => VStack({ spacing: 4 },
        Button(Text(''), () => setDesktop({ wallpaper: id }))
          .buttonStyle('plain')
          .accessibilityLabel(`${wallpapers[id].label} wallpaper`)
          .accessibilityAddTraits('isSelected', () => desktop.value.wallpaper === id)
          .attribute('style', `background: ${wallpapers[id].css} center / cover`)
          .className('settings-wallpaper'),
        Text(wallpapers[id].label).font('caption').foregroundStyle(Color.secondary),
      ))).className('settings-wallpapers'),
    ),
    SettingsSection('Transparency',
      Toggle('Reduce transparency', bind(() => desktop.value.reduceTransparency, reduceTransparency => setDesktop({ reduceTransparency }))),
    ),
  )

  const dock = () => Form(
    SettingsSection('Dock',
      HStack({ spacing: 12 },
        Text('Icon size'),
        Slider(bind(() => desktop.value.dockIconSize, size => setDesktop({ dockIconSize: Math.round(size) })), [32, 64], 2)
          .accessibilityLabel('Dock icon size').frame({ maxWidth: Infinity }),
        Text(() => `${desktop.value.dockIconSize} px`).font('caption').foregroundStyle(Color.secondary),
      ),
    ),
    SettingsSection('Windows',
      Toggle('Snap windows to edges', bind(() => desktop.value.snapWindows, snapWindows => setDesktop({ snapWindows }))),
    ),
  )

  const addWebsite = () => {
    const app = parseWebApp(websiteName.value, websiteUrl.value)
    if (!app) {
      websiteError.value = 'Enter a name and a full HTTP or HTTPS address without login credentials.'
      return
    }
    const saved = loadWebApps()
    if (saved.some(item => item.url === app.url)) {
      websiteError.value = 'That address is already in Web Apps.'
      return
    }
    if (!saveWebApps([...saved, app])) {
      websiteError.value = 'This browser could not save the shortcut.'
      return
    }
    websiteName.value = ''
    websiteUrl.value = ''
    websiteError.value = ''
  }

  const webapps = () => Form(
    SettingsSection('Add a website',
      VStack({ alignment: 'leading', spacing: 8 },
        Text('Shortcuts appear in the launcher and dock and open in a new browser tab.')
          .font('caption').foregroundStyle(Color.secondary),
        TextField('App name', websiteName.binding).attribute('maxlength', '60').frame({ maxWidth: Infinity }),
        TextField('Website URL', websiteUrl.binding).attribute('inputmode', 'url').attribute('spellcheck', 'false')
          .onKeyPress(({ key, event }) => {
            if (key !== 'Enter' || event.isComposing) return 'ignored'
            addWebsite()
            return 'handled'
          }).frame({ maxWidth: Infinity }),
        GlassButton('Add Web App', addWebsite, { variant: 'filled' }),
        Text(() => websiteError.value).accessibilityAddTraits('updatesFrequently').font('caption').className('os-error')
          .hidden(() => !websiteError.value),
      ),
    ),
    SettingsSection('Saved websites',
      VStack({ alignment: 'leading', spacing: 8 },
        Text('No saved websites').foregroundStyle(Color.secondary).hidden(() => websites.value.length > 0),
        ForEach(() => websites.value, app => HStack({ spacing: 8 },
          VStack({ alignment: 'leading', spacing: 2 },
            Text(app.label).lineLimit(1).fontWeight(600),
            Text(app.url).lineLimit(1).font('caption').foregroundStyle(Color.secondary).help(app.url),
          ).frame({ maxWidth: Infinity }),
          Button('Remove', () => {
            if (!saveWebApps(loadWebApps().filter(item => item.url !== app.url))) {
              websiteError.value = 'This browser could not remove the shortcut.'
              return
            }
            websiteError.value = ''
            host.querySelector<HTMLInputElement>('input[aria-label="App name"]')?.focus()
          }, { role: 'destructive' }).accessibilityLabel(`Remove ${app.label}`),
        ).frame({ maxWidth: Infinity })),
      ),
    ),
  )

  const network = () => VStack({ alignment: 'leading', spacing: 12 },
    Text(() => networkStatus.value).accessibilityAddTraits('updatesFrequently')
      .hidden(() => !networkStatus.value),
    Form(
      SettingsSection('Server',
        LabeledContent('Hostname', Text(() => networkConfig.value?.hostname ?? '')),
        ForEach(() => networkConfig.value?.interfaces ?? [], item =>
          VStack({ alignment: 'leading', spacing: 2 },
            Text(item.name).fontWeight(600),
            Text(item.addresses.join(', ')).monospaced().className('network-detail'),
          ).frame({ maxWidth: Infinity })),
      ),
      SettingsSection('DNS',
        LabeledContent('Resolver source', Text(() => networkConfig.value?.dns.source ?? '').className('network-detail')),
        LabeledContent('Nameservers', Text(() => networkConfig.value?.dns.nameservers.join(', ') || 'None listed').className('network-detail')),
        LabeledContent('Search domains', Text(() => networkConfig.value?.dns.searchDomains.join(', ') || 'None listed').className('network-detail')),
        Text(() => networkConfig.value?.dns.error ?? '').hidden(() => !networkConfig.value?.dns.error),
        Text('Per-interface nameservers').fontWeight(600).hidden(() => !networkConfig.value?.dns.linkServers),
        Text(() => networkConfig.value?.dns.linkServers ?? '').className('network-detail').monospaced()
          .hidden(() => !networkConfig.value?.dns.linkServers),
        Text('Per-interface DNS domains').fontWeight(600).hidden(() => !networkConfig.value?.dns.linkDomains),
        Text(() => networkConfig.value?.dns.linkDomains ?? '').className('network-detail').monospaced()
          .hidden(() => !networkConfig.value?.dns.linkDomains),
      ),
    ).hidden(() => !networkConfig.value),
  )

  const datetime = () => Form(
    SettingsSection('Menu bar clock',
      HStack({ spacing: 8 },
        TextField('Clock format', bind(() => calendar.value.clockPattern, clockPattern => setCalendar({ clockPattern })))
          .monospaced().frame({ maxWidth: Infinity }),
        Text(() => formatPattern(calendar.value.clockPattern, now.value) || ' ').fontWeight(600),
      ).className('settings-clock'),
      HStack({ spacing: 4 }, ...clockPresets.map(pattern =>
        Button(pattern, () => setCalendar({ clockPattern: pattern })).font('caption'))).className('settings-presets'),
      Text('y year · M month · d day · E weekday · h/H hour · m minute · a AM/PM · w week · D day of year · \'text\' literal')
        .font('caption').foregroundStyle(Color.secondary),
    ),
    SettingsSection('Calendar',
      LabeledContent('Week starts on', Picker('Week starts on',
        bind(() => String(calendar.value.firstDay), day => setCalendar({ firstDay: Number(day) })), weekdays)),
      Toggle('Show week numbers', bind(() => calendar.value.showWeeks, showWeeks => setCalendar({ showWeeks }))),
      Toggle('Show event locations', bind(() => calendar.value.showLocations, showLocations => setCalendar({ showLocations }))),
    ),
  )

  const keyboard = () => Form(
    SettingsSection('Shortcuts',
      ...shortcuts.map(([keys, action]) => LabeledContent(action, Text(keys).monospaced().className('settings-keys'))),
    ),
    SettingsSection('Window layouts',
      ...windowLayouts.flat().flatMap(({ label, shortcut }) => shortcut ? [LabeledContent(label, KeyboardShortcutLabel(shortcut))] : []),
    ),
    Text('Each app’s shortcuts also appear beside its commands in the menu bar. Chrome keeps ⌘N, ⌘T and ⌘W for itself.')
      .font('caption').foregroundStyle(Color.secondary),
  )

  const pages: Record<Pane, () => View> = { general, appearance, dock, webapps, network, datetime, keyboard }
  const sidebar = Glass(ScrollView('vertical', ...panes.map(item =>
    Button(HStack({ spacing: 8 },
      Image({ systemName: item.icon }).className('settings-pane-icon').attribute('data-pane', item.id),
      Text(item.label), Spacer(), Image({ systemName: 'chevron.right' }).className('settings-pane-chevron'),
    ), () => selectPane(item.id)).buttonStyle('plain')
      .attribute('aria-current', () => pane.value === item.id ? 'page' : null)
      .className('settings-pane'),
  )).className('settings-sections')).className('settings-sidebar')
    .attribute('role', 'navigation').accessibilityLabel('Settings sections')

  const detail = VStack({ spacing: 0 },
    HStack({ spacing: 8 },
      GlassButton(Image({ systemName: 'chevron.left' }), showSections).accessibilityLabel('All settings').className('settings-back'),
      Text(() => panes.find(item => item.id === pane.value)!.label).font('title').accessibilityAddTraits('isHeader')
        .attribute('aria-level', '2').attribute('tabindex', '-1').className('settings-title'),
      Spacer(),
      GlassButton('Refresh', () => { void refreshNetwork() }).disabled(() => networkLoading.value).hidden(() => pane.value !== 'network'),
    ).className('settings-heading'),
    ScrollView('vertical', ...panes.map(item => pages[item.id]().hidden(() => pane.value !== item.id).frame({ maxWidth: Infinity })))
      .className('settings-scroll'),
  ).className('settings-detail')

  const view = Group(Group(sidebar, detail).className('settings-split')
    .attribute('data-show-detail', () => showDetail.value ? '' : null)).className('os-surface settings-app')
  const { dispose } = mountView(host, view)

  // Keep this window in step with changes made elsewhere (calendar popover, another Settings window).
  const refresh = () => { desktop.value = loadDesktopSettings(); calendar.value = loadCalendarSettings() }
  window.addEventListener('osota-desktop-settings', refresh)
  window.addEventListener('osota-calendar-settings', refresh)
  const refreshWebApps = () => { websites.value = loadWebApps() }
  window.addEventListener(webAppsEvent, refreshWebApps)
  const tick = window.setInterval(() => { now.value = new Date() }, 30_000)

  const commands = [
    CommandMenu('View',
      ...panes.map(item => Button(item.label, () => selectPane(item.id))),
    ),
    CommandMenu('Defaults',
      Button('Reset Appearance and Dock', () => saveDesktopSettings({ ...defaultDesktopSettings })),
      Button('Reset Date & Time', () => saveCalendarSettings({ ...defaultCalendarSettings })),
    ),
  ]

  return {
    commands,
    dispose() {
      networkRequest.abort()
      window.removeEventListener('osota-desktop-settings', refresh)
      window.removeEventListener('osota-calendar-settings', refresh)
      window.removeEventListener(webAppsEvent, refreshWebApps)
      window.clearInterval(tick)
      dispose()
    },
  }
}

function browserName() {
  const brand = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands
    .find(item => !/not.?a.?brand|chromium/iu.test(item.brand))
  if (brand) return `${brand.brand} ${brand.version}`
  const match = /(Edg|Firefox|Chrome|Version)\/(\d+)/u.exec(navigator.userAgent)
  return match ? `${{ Edg: 'Edge', Version: 'Safari' }[match[1]!] ?? match[1]} ${match[2]}` : 'Unknown'
}

function connectionName() {
  const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const protocol = entry?.nextHopProtocol
  return protocol === 'h3' ? 'HTTP/3 (QUIC)' : protocol === 'h2' ? 'HTTP/2' : protocol ? protocol.toUpperCase() : 'Unknown'
}
