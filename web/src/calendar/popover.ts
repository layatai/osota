// Osota Calendar: a menu bar calendar ported from Itsycal (MIT, © Sanjay Madan, github.com/sfsam/itsycal).
// Original Osota look; the behavior follows Itsycal: month grid with optional ISO week numbers,
// an agenda under it, quick event entry, and Itsycal's keyboard navigation.
import { APIError, json, request, withQuery } from '../shared'
import { desktopSettingsEvent } from '../desktop-settings'
import {
  Button, Color, DatePicker, Divider, ForEach, HStack, Image, Menu, mount, Spacer, state, Text, TextField, Toggle, VStack,
} from '../ui'
import {
  addDays, addMonths, dayKey, formatPattern, isoWeek, loadSettings, monthGrid, parseDay, saveSettings, type CalendarSettings,
} from './format'
import './calendar.css'

export type CalendarEvent = { id: string; title: string; date: string; allDay: boolean; start: string; end: string; location: string }
const storePath = '.osota/calendar.json'
const storeURL = withQuery('/api/file', { path: storePath, location: 'Workspace' })
const agendaDays = 7
const weekdayName = (date: Date, style: 'short' | 'narrow') => new Intl.DateTimeFormat(undefined, { weekday: style }).format(date)
const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
const monthTitle = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
const agendaTitle = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })

let open: { close(): void } | undefined

/** Opens the calendar under `anchor`, or closes it if it is already open. */
export function toggleCalendar(anchor: HTMLElement) {
  if (open) open.close()
  else open = show(anchor)
}

function show(anchor: HTMLElement) {
  const settings = state<CalendarSettings>(loadSettings())
  const today = state(dayKey(new Date()))
  const selected = state(today.value)
  const events = state<CalendarEvent[]>([])
  const message = state<string | undefined>(undefined)
  const pinned = state(false)
  const adding = state(false)
  const editingClock = state(false)
  const draft = { title: state(''), date: state(today.value), allDay: state(false), start: state('09:00'), end: state('10:00'), location: state('') }
  const clockPattern = state(settings.value.clockPattern)
  let repeat = ''

  // Merge onto the stored settings, not this popover's copy, so changes made in Settings survive.
  const update = (change: Partial<CalendarSettings>) => {
    settings.value = { ...loadSettings(), ...change }
    saveSettings(settings.value)
  }
  const eventsOn = (key: string) => events.value
    .filter(event => event.date === key)
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start))

  // ---- Storage: a versioned JSON file in the workspace, retried on conflicting writes.
  async function read(): Promise<{ items: CalendarEvent[]; version: string }> {
    try {
      const doc = await request<{ content: string; version: string }>(storeURL)
      const parsed = JSON.parse(doc.content) as { events?: CalendarEvent[] }
      return { items: parsed.events ?? [], version: doc.version }
    } catch (error) {
      if (error instanceof APIError && error.status === 404) return { items: [], version: '' }
      throw error
    }
  }
  async function load() {
    try {
      events.value = (await read()).items
      message.value = undefined
    } catch (error) {
      message.value = errorText(error)
    }
  }
  async function change(apply: (items: CalendarEvent[]) => CalendarEvent[]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { items, version } = await read()
      const next = apply(items)
      if (!version) await request(withQuery('/api/folder', { path: '.osota', location: 'Workspace' }), { method: 'POST' }).catch(() => {})
      try {
        await request(storeURL, json('PUT', { content: JSON.stringify({ events: next }, null, 2) + '\n', version }))
        events.value = next
        message.value = undefined
        return
      } catch (error) {
        if (!(error instanceof APIError && error.status === 409)) throw error
      }
    }
    throw new Error('The calendar changed elsewhere. Try again.')
  }
  const run = (work: () => Promise<void>) => void work().catch(error => { message.value = errorText(error) })

  function startEvent() {
    draft.title.value = ''
    draft.date.value = selected.value
    draft.allDay.value = false
    draft.start.value = '09:00'
    draft.end.value = '10:00'
    draft.location.value = ''
    adding.value = true
  }
  /** "HH:MM" one hour after `time`, capped at 23:59. */
  const hourAfter = (time: string) => {
    const [h, m] = time.split(':').map(Number)
    const minutes = Math.min(23 * 60 + 59, h! * 60 + m! + 60)
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  }
  const canAdd = () => !!draft.title.value.trim() && !!draft.date.value && (draft.allDay.value || !!draft.start.value)
  function addEvent() {
    const title = draft.title.value.trim()
    if (!canAdd()) return
    // A timed event needs a start; a missing or earlier end becomes an hour after it.
    if (!draft.allDay.value && (!draft.end.value || draft.end.value <= draft.start.value)) draft.end.value = hourAfter(draft.start.value)
    const event: CalendarEvent = {
      id: crypto.randomUUID(), title, date: draft.date.value, allDay: draft.allDay.value,
      start: draft.allDay.value ? '' : draft.start.value, end: draft.allDay.value ? '' : draft.end.value, location: draft.location.value.trim(),
    }
    adding.value = false
    selected.value = event.date
    run(() => change(items => [...items, event]))
  }
  const removeEvent = (event: CalendarEvent) => run(() => change(items => items.filter(item => item.id !== event.id)))

  // ---- Navigation, as in Itsycal.
  const move = (to: Date) => { selected.value = dayKey(to); focusSelected() }
  const focusSelected = () => requestAnimationFrame(() =>
    root.querySelector<HTMLElement>(`[data-day="${selected.value}"]`)?.focus({ preventScroll: true }))
  function keydown(event: KeyboardEvent) {
    if (adding.value || editingClock.value || (event.target as Element).closest('input, textarea, select, dialog')) return
    if (event.metaKey && event.key.toLowerCase() === 'n') { event.preventDefault(); startEvent(); return }
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (/^\d$/u.test(event.key)) { repeat = (repeat + event.key).slice(-3); return }
    const times = Math.max(1, Number(repeat) || 1)
    const day = parseDay(selected.value)
    const steps: Record<string, () => Date> = {
      ArrowLeft: () => event.shiftKey ? addDays(day, -times) : addMonths(day, -times),
      ArrowRight: () => event.shiftKey ? addDays(day, times) : addMonths(day, times),
      ArrowUp: () => event.shiftKey ? addDays(day, -7 * times) : addMonths(day, -12 * times),
      ArrowDown: () => event.shiftKey ? addDays(day, 7 * times) : addMonths(day, 12 * times),
      h: () => addDays(day, -times), l: () => addDays(day, times),
      k: () => addDays(day, -7 * times), j: () => addDays(day, 7 * times),
      H: () => addMonths(day, -times), L: () => addMonths(day, times),
      K: () => addMonths(day, -12 * times), J: () => addMonths(day, 12 * times),
      ' ': () => new Date(),
    }
    const step = steps[event.key]
    repeat = ''
    if (step) {
      event.preventDefault()
      move(step())
    } else if (event.key === 'w') update({ showWeeks: !settings.value.showWeeks })
    else if (event.key === '.') update({ showLocations: !settings.value.showLocations })
    else if (event.key === 'p') pinned.value = !pinned.value
    else if (event.key === 'Escape') { event.preventDefault(); close() }
  }

  // ---- View
  const header = HStack({ spacing: 2 },
    Text(() => monthTitle.format(parseDay(selected.value))).font('headline').accessibilityAddTraits('isHeader'),
    Spacer(),
    Button('‹', () => move(addMonths(parseDay(selected.value), -1))).buttonStyle('plain').accessibilityLabel('Previous month').className('calendar-nav'),
    Button('●', () => move(new Date())).buttonStyle('plain').accessibilityLabel('Today').help('Today (Space)').className('calendar-nav calendar-today-button'),
    Button('›', () => move(addMonths(parseDay(selected.value), 1))).buttonStyle('plain').accessibilityLabel('Next month').className('calendar-nav'),
  ).frame({ maxWidth: Infinity }).padding(4, 'bottom')

  const weekdays = HStack({ spacing: 0 },
    ForEach(() => {
      const days = monthGrid(parseDay(selected.value), settings.value.firstDay).slice(0, 7)
      return [...(settings.value.showWeeks ? [null] : []), ...days]
    }, day => Text(day ? weekdayName(day, 'narrow') : '').className(day ? 'calendar-weekday' : 'calendar-weekday calendar-week-number')
      .accessibilityLabel(day ? weekdayName(day, 'short') : 'Week')),
  ).frame({ maxWidth: Infinity }).className('calendar-row')

  const weeks = VStack({ spacing: 0 },
    ForEach(() => {
      // Rows build untracked, so read everything they show here to rebuild when it changes.
      void events.value
      void today.value
      const days = monthGrid(parseDay(selected.value), settings.value.firstDay)
      return Array.from({ length: 6 }, (_, i) => days.slice(i * 7, i * 7 + 7))
    }, week => HStack({ spacing: 0 },
      settings.value.showWeeks ? Text(String(isoWeek(week[3]!))).className('calendar-week-number').accessibilityLabel(`Week ${isoWeek(week[3]!)}`) : null,
      ...week.map(day => {
        const key = dayKey(day)
        const month = parseDay(selected.value).getMonth()
        const count = eventsOn(key).length
        return Button(String(day.getDate()), () => { selected.value = key })
          .buttonStyle('plain')
          .attribute('data-day', key)
          .attribute('tabindex', key === selected.value ? '0' : '-1')
          .accessibilityLabel(`${longDate.format(day)}${count ? `, ${count} ${count === 1 ? 'event' : 'events'}` : ''}`)
          .accessibilityAddTraits('isSelected', key === selected.value)
          .className(['calendar-day',
            day.getMonth() !== month ? 'calendar-day--outside' : '',
            key === today.value ? 'calendar-day--today' : '',
            key === selected.value ? 'calendar-day--selected' : '',
            count ? 'calendar-day--events' : '',
            day.getDay() === 0 || day.getDay() === 6 ? 'calendar-day--weekend' : ''].filter(Boolean).join(' '))
      }),
    ).frame({ maxWidth: Infinity }).className('calendar-row')),
  ).frame({ maxWidth: Infinity }).attribute('role', 'grid').accessibilityLabel('Month')
    // The grid rebuilds when the month, events or settings change; keep keyboard focus on the selected day.
    .onChange(() => [selected.value, events.value, settings.value.firstDay, settings.value.showWeeks, today.value], () => {
      if (!adding.value && !editingClock.value && !root.querySelector('input:focus, .calendar-agenda :focus, .calendar-footer :focus')) focusSelected()
    })

  const agenda = VStack({ alignment: 'leading', spacing: 8 },
    ForEach(() => {
      const first = parseDay(selected.value)
      return Array.from({ length: agendaDays }, (_, i) => addDays(first, i))
        .map(day => ({ day, items: eventsOn(dayKey(day)) }))
        .filter((entry, i) => i === 0 || entry.items.length)
    }, ({ day, items }) => VStack({ alignment: 'leading', spacing: 2 },
      Text(relativeDay(day, today.value)).font('caption').fontWeight(600).foregroundStyle(Color.secondary),
      items.length ? null : Text('No events').font('callout').foregroundStyle(Color.secondary),
      ...items.map(event => HStack({ spacing: 8, alignment: 'top' },
        VStack({ alignment: 'leading', spacing: 0 },
          Text(event.title).fontWeight(600).lineLimit(1),
          Text(event.allDay ? 'all-day' : `${event.start}${event.end ? ` – ${event.end}` : ''}`).font('caption').foregroundStyle(Color.secondary),
          Text(event.location).font('caption').foregroundStyle(Color.secondary).lineLimit(1)
            .hidden(() => !event.location || !settings.value.showLocations),
        ).frame({ maxWidth: Infinity, alignment: 'leading' }),
        Button(Image({ systemName: 'xmark' }), () => removeEvent(event)).buttonStyle('plain')
          .accessibilityLabel(`Delete ${event.title}`).help('Delete event').className('calendar-delete'),
      ).frame({ maxWidth: Infinity }).className('calendar-event')
        .contextMenu(() => [{ label: 'Delete Event', danger: true, action: () => removeEvent(event) }], 'Event')),
    ).frame({ maxWidth: Infinity })),
  ).frame({ maxWidth: Infinity }).className('calendar-agenda')

  const footer = HStack({ spacing: 4 },
    Button(Image({ systemName: 'plus' }), startEvent).buttonStyle('plain').accessibilityLabel('New event').help('New event (⌘N)').className('calendar-nav'),
    Button(() => pinned.value ? 'Pinned' : 'Pin', () => { pinned.value = !pinned.value })
      .buttonStyle('plain').help('Keep the calendar open (P)').className('calendar-pin')
      .accessibilityAddTraits('isSelected', () => pinned.value),
    Spacer(),
    Text(() => message.value ?? '').font('caption').foregroundStyle('#8a3f34').lineLimit(1).hidden(() => !message.value),
    Menu(Image({ systemName: 'gear' }), () => [
      { label: `${settings.value.showWeeks ? '✓ ' : ''}Show Week Numbers`, action: () => update({ showWeeks: !settings.value.showWeeks }) },
      { label: `${settings.value.showLocations ? '✓ ' : ''}Show Locations`, action: () => update({ showLocations: !settings.value.showLocations }) },
      null,
      ...[0, 1, 6].map(day => ({
        label: `${settings.value.firstDay === day ? '✓ ' : ''}Week Starts on ${weekdayName(new Date(2026, 10, 29 + day), 'short')}`,
        action: () => update({ firstDay: day }),
      })),
      null,
      { label: 'Menu Bar Clock Format…', action: () => { clockPattern.value = settings.value.clockPattern; editingClock.value = true } },
      { label: 'Refresh Events', action: () => void load() },
    ]).accessibilityLabel('Calendar settings').className('calendar-nav'),
  ).frame({ maxWidth: Infinity }).className('calendar-footer')

  const eventSheet = () => VStack({ alignment: 'leading', spacing: 8 },
    Text('New Event').font('title2').accessibilityAddTraits('isHeader'),
    TextField('Title', draft.title.binding).onSubmit(addEvent).frame({ maxWidth: Infinity }),
    HStack({ spacing: 8 }, DatePicker('Date', draft.date.binding), Spacer(), Toggle('All-day', draft.allDay.binding)).frame({ maxWidth: Infinity }),
    HStack({ spacing: 8 },
      DatePicker('Starts', { get: () => draft.start.value, set: start => {
        // Like Calendar: moving the start keeps the end after it.
        draft.start.value = start
        if (start && draft.end.value <= start) draft.end.value = hourAfter(start)
      } }, { displayedComponents: 'hourAndMinute' }),
      Text('to').foregroundStyle(Color.secondary),
      DatePicker('Ends', draft.end.binding, { displayedComponents: 'hourAndMinute' }),
    ).hidden(() => draft.allDay.value),
    TextField('Location', draft.location.binding).onSubmit(addEvent).frame({ maxWidth: Infinity }),
    HStack({ spacing: 8 },
      Spacer(),
      Button('Cancel', () => { adding.value = false }, { role: 'cancel' }),
      Button('Add Event', addEvent).buttonStyle('borderedProminent').disabled(() => !canAdd()),
    ).frame({ maxWidth: Infinity }),
  ).padding(16)

  const clockSheet = () => VStack({ alignment: 'leading', spacing: 8 },
    Text('Menu Bar Clock').font('title2').accessibilityAddTraits('isHeader'),
    TextField('Pattern', clockPattern.binding).monospaced().frame({ maxWidth: Infinity }),
    Text(() => formatPattern(clockPattern.value, new Date()) || ' ').font('headline'),
    Text('y year · M month · d day · E weekday · h/H hour · m minute · a AM/PM · w week · D day of year · \'text\' literal')
      .font('caption').foregroundStyle(Color.secondary),
    HStack({ spacing: 4 }, ...['h:mm', 'E h:mm a', 'EEE MMM d  h:mm a', 'E, d-MMM H:mm', '\'W\'w'].map(preset =>
      Button(preset, () => { clockPattern.value = preset }).font('caption'))).frame({ maxWidth: Infinity, alignment: 'leading' }),
    HStack({ spacing: 8 },
      Spacer(),
      Button('Cancel', () => { editingClock.value = false }, { role: 'cancel' }),
      Button('Done', () => { update({ clockPattern: clockPattern.value.trim() || 'h:mm a' }); editingClock.value = false }).buttonStyle('borderedProminent'),
    ).frame({ maxWidth: Infinity }),
  ).padding(16)

  const view = VStack({ spacing: 8 }, header, weekdays, weeks, Divider(), agenda, Divider(), footer)
    .padding(12)
    .sheet(adding.binding, eventSheet)
    .sheet(editingClock.binding, clockSheet)
    .onKeyPress(({ event }) => { keydown(event); return 'ignored' })

  const root = document.createElement('div')
  root.className = 'calendar-popover os-surface'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', 'Calendar')
  document.body.append(root)
  const mounted = mount(root, view)
  function position() {
    const rect = anchor.getBoundingClientRect()
    const above = rect.top > window.innerHeight / 2
    root.style.top = above ? 'auto' : `${Math.round(rect.bottom + 6)}px`
    root.style.bottom = above ? `${Math.round(window.innerHeight - rect.top + 6)}px` : 'auto'
    root.style.maxHeight = `${Math.max(0, (above ? rect.top : window.innerHeight - rect.bottom) - 14)}px`
    root.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`
  }
  position()
  anchor.setAttribute('aria-expanded', 'true')

  const outside = (event: PointerEvent) => {
    const target = event.target as Node
    if (!pinned.value && !root.contains(target) && !anchor.contains(target) && !(target as Element).closest?.('.context-menu')) close()
  }
  const midnight = window.setInterval(() => { const now = dayKey(new Date()); if (now !== today.value) today.value = now }, 60_000)
  const syncSettings = () => { settings.value = loadSettings() }
  window.addEventListener('osota-calendar-settings', syncSettings)
  window.addEventListener(desktopSettingsEvent, position)
  window.addEventListener('resize', position)
  document.addEventListener('pointerdown', outside, true)
  function close() {
    window.removeEventListener('osota-calendar-settings', syncSettings)
    window.removeEventListener(desktopSettingsEvent, position)
    window.removeEventListener('resize', position)
    document.removeEventListener('pointerdown', outside, true)
    window.clearInterval(midnight)
    mounted.dispose()
    root.remove()
    anchor.setAttribute('aria-expanded', 'false')
    anchor.focus({ preventScroll: true })
    open = undefined
  }

  void load()
  focusSelected()
  return { close }
}

function relativeDay(day: Date, today: string) {
  const offset = Math.round((day.getTime() - parseDay(today).getTime()) / 86_400_000)
  if (offset === 0) return 'Today'
  if (offset === 1) return 'Tomorrow'
  if (offset === -1) return 'Yesterday'
  return agendaTitle.format(day)
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The calendar could not be updated.'
}
