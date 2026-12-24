import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  component: 'Pane',
  requestId: 'session-hud',
  props: {
    title: 'Session HUD',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const MODEL_ROW = {
  key: 'model',
  label: 'Model',
  kind: 'choice',
  value: 'opus',
  options: ['default', 'fable', 'opus', 'sonnet', 'haiku', 'opus[1m]'],
  provider: { plugin: 'engine', tier: 'core' },
  isLocked: false,
} as const

const HOME = 'C:/Users/me'
const NL = String.fromCharCode(10)
const rows = (...os: object[]) => os.map(o => JSON.stringify(o)).join(NL)
const entry = (name: string, mtimeMs: number, size = 100) => ({ name, kind: 'file' as const, size, mtimeMs, isLink: false })
const DAY = 86_400_000
/** A path as a hook sees it, with forward slashes (the host hands over the OS's own). */
const norm = (p: unknown) => String(p).split(String.fromCharCode(92)).join('/')
const NOW = Date.parse('2026-11-16T12:00:00')

/** What $.agent.list answers; a test sets it. */
let agentsNow: object[] = []
let usageNow: object = { startedAt: 0, context: { window: 200000 }, rateLimits: [] }

const base = (on: On, config: { options?: string[]; env?: Record<string, string> } = {}) => {
  usageNow = { startedAt: 0, context: { window: 200000 }, rateLimits: [] }
  agentsNow = []
  on('session.usage', () => ({ value: usageNow as never }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.id', () => ({ value: 'this-id' }))
  on('session.root', () => ({ value: 'D:/Tools/proj' }))
  on('config.list', () => ({ value: [{ ...MODEL_ROW, options: config.options ?? MODEL_ROW.options }] }))
  on('env.get', (_$, e) => ({ value: config.env ? config.env[e.name] : e.name.startsWith('ANTHROPIC_') ? undefined : HOME }))
  on('session.measure', (_$, e) => ({ changed: [...e.changed] }))
  on('command.register', () => ({ value: undefined }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: agentsNow as never }))
}

const labels = async (ui: { findAll: (q: { type: 'Button' }) => Promise<{ key?: unknown; props: Record<string, unknown> }[]> }) =>
  (await ui.findAll({ type: 'Button' })).filter(b => /^(Haiku|Sonnet|Opus|Fable|Mythos)\b/i.test(String(b.props.label))).map(b => String(b.props.label))

test('offers every model the configuration lists, versions as the session resolved them', async ($, on) => {
  mock.clock(on)
  const stored: Record<string, unknown> = {}
  on('store.get', (_$, e) => ({ value: stored[e.key] }) as never)
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }) as never)
  base(on, {
    options: ['default', 'best', 'opusplan', 'mythos', 'opus', 'sonnet', 'sonnet[1m]', 'haiku', 'fable[1m]', 'claude-opus-4-6'],
    env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5-20251001' },
  })
  await $.session.start({ cwd: 'D:/Tools/proj' } as never)
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  // opus was the setting at start, so its version is known; sonnet's is not yet
  expect(await labels(ui)).toEqual(['Haiku-4.5', 'Sonnet', 'Opus-4.6', 'Opus-5.5', 'Fable 1M', 'mythos'])
  await ui.unmount()
})

test('offers other versions found in settings, and switches to one with /model', async ($, on) => {
  mock.clock(on)
  const asked: string[] = []
  base(on)
  on('settings.read', () => ({
    value: {
      modelSettings: { 'claude-opus-5-5': {}, 'claude-sonnet-5': {}, 'claude-sonnet-5-5[1m]': {} },
      availableModels: ['opus', 'claude-opus-4-6', 'claude-opus-4-1', 'claude-opus-5-5-20260101'],
    },
  }) as never)
  on('command.run', { command: 'model' }, (_$, e) => (asked.push(e.args), { text: `Set model to ${e.args}` }))
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  const other = (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith('version:'))
  expect(other.map(b => String(b.props.label))).toEqual(['Sonnet-5', 'Sonnet-5.5', 'Opus-4.6', 'Opus-5.5'])
  await ui.press({ key: 'version:claude-opus-5-5' })
  expect(asked).toEqual(['claude-opus-5-5'])
  await ui.unmount()
})

const checking = (on: On) => {
  const state = { asked: [] as string[], version: '2.1.358', isOffline: false, stored: {} as Record<string, unknown> }
  on('store.get', (_$, e) => ({ value: state.stored[e.key] }) as never)
  on('store.set', (_$, e) => ((state.stored[e.key] = e.value), { value: undefined }) as never)
  base(on)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.version', () => ({ value: { version: state.version } }) as never)
  const latest: Record<string, string> = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6', fable: 'claude-fable-5-2' }
  on('model.complete', (_$, e) => {
    state.asked.push(e.model)
    return { value: state.isOffline ? { isAnswered: false, reason: 'api-error', status: null, usage: {} } : { isAnswered: true, text: 'ok', model: latest[e.model], usage: {} } } as never
  })
  return state
}
const HUD = { command: 'hud', args: '', origin: { kind: 'composer' }, presentation: { isVerbose: false } } as never
const ALL = ['fable', 'haiku', 'opus', 'sonnet']
const NEWEST = ['Haiku-5.5', 'Sonnet-5.6', 'Opus-5.6', 'Fable-5.2']

test('opening the pane asks each alias which model it is: once a day, and again after an update', async ($, on) => {
  const clock = mock.clock(on)
  const state = checking(on)
  await $.command.run(HUD)
  await clock.settle()
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await labels(ui)).toEqual(NEWEST)
  expect(await ui.find({ type: 'Text', text: /checked/ })).toBeDefined()
  await $.command.run(HUD)
  await clock.settle()
  expect([...state.asked].sort()).toEqual(ALL)
  state.version = '2.1.400'
  await $.command.run(HUD)
  await clock.settle()
  expect(state.asked.length).toBe(8)
  await ui.unmount()
})

test('a check no alias answers is tried again at the next open', async ($, on) => {
  const clock = mock.clock(on)
  const state = checking(on)
  state.isOffline = true
  await $.command.run(HUD)
  await clock.settle()
  state.isOffline = false
  await $.command.run(HUD)
  await clock.settle()
  expect(state.asked.length).toBe(8)
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await labels(ui)).toEqual(NEWEST)
  await ui.unmount()
})

test('the automatic check can be switched off, and refresh still asks', async ($, on) => {
  const clock = mock.clock(on)
  const state = checking(on)
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'models-auto' })
  await $.command.run(HUD)
  await clock.settle()
  expect(state.asked).toEqual([])
  await ui.press({ key: 'models-refresh' })
  await clock.settle()
  expect([...state.asked].sort()).toEqual(ALL)
  expect(await labels(ui)).toEqual(NEWEST)
  await ui.unmount()
})

test('model buttons carry the full name, lowest level first', async ($, on) => {
  mock.clock(on)
  base(on)
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await labels(ui)).toEqual(['Haiku', 'Sonnet', 'Opus', 'Fable'])
  expect(await ui.find({ key: 'model:default' })).toBeUndefined()
  await ui.unmount()
})

test('a theme recolours the pane and is remembered', async ($, on) => {
  mock.clock(on)
  base(on)
  const stored: Record<string, unknown> = {}
  on('store.get', (_$, e) => ({ value: stored[e.key] }))
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }))

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'theme:neon' })
  expect(stored.theme).toBe('neon')
  const heads = await ui.findAll({ type: 'Text', text: /Usage/ })
  expect(heads.some(t => t.props.color === '#fffb00')).toBe(true)
  await ui.press({ key: 'theme:default' })
  expect(stored.theme).toBe('default')
  await ui.unmount()
})

const LIMITS = [
  { kind: 'five_hour', percentUsed: 61, resetsAt: '2026-11-16T15:00:00.000Z' },
  { kind: 'seven_day', percentUsed: 30, resetsAt: '2026-11-16T12:00:00.000Z' },
]

test('each measurement is saved for the next session', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-11-16T13:00:00.000Z') })
  base(on)
  const stored: Record<string, unknown> = {}
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }))

  await $.session.measure({
    context: { tokens: 84000, window: 200000, percent: 42 },
    rateLimits: LIMITS,
    cost: { usd: 2 },
    changed: ['context', 'rateLimits', 'cost'],
  })
  const saved = stored.usage as { sessionId: string; usage: { contextPercent: number; rateLimits: unknown[] } }
  expect(saved.sessionId).toBe('this-id')
  expect(saved.usage.contextPercent).toBe(42)
  expect(saved.usage.rateLimits.length).toBe(2)
})

test('a reopened session gets the account limits back, and usage can be refreshed', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-11-16T13:00:00.000Z') })
  base(on)
  const stored: Record<string, unknown> = {
    usage: {
      sessionId: 'older-session',
      usage: { window: 200000, contextPercent: 42, contextTokens: 84000, costUsd: 2, rateLimits: LIMITS, measuredAt: Date.parse('2026-11-16T10:00:00.000Z') },
    },
  }
  on('store.get', (_$, e) => ({ value: stored[e.key] }))
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }))

  await $.session.start({ cwd: 'D:/Tools/proj', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /61%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /restored from last session/ })).toBeDefined()
  // the weekly window reset an hour ago, so it starts over; the old session's context is not carried
  expect(await ui.find({ type: 'Text', text: /30%/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /42%/ })).toBeUndefined()

  usageNow = {
    startedAt: 0,
    context: { window: 200000, tokens: 10000, percent: 5 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 64 }],
  }
  await ui.press({ key: 'usage-refresh' })
  await clock.advance(1000)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /64%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /restored from last session/ })).toBeUndefined()
  await ui.unmount()
})

test('moves while Claude works and stops when the turn ends', async ($, on) => {
  const clock = mock.clock(on)
  base(on)
  on('ui.panes', () => ({ value: [{ id: 'session-hud', title: 'Session HUD', isShown: true, isFocused: false, isPlaced: true }] }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /idle/ })).toBeDefined()

  await $.prompt.submit({ text: 'do the thing', wait: false, origin: { kind: 'composer' } } as never)
  expect(await ui.find({ type: 'Text', text: /working/ })).toBeDefined()
  const before = await ui.findAll({ type: 'Text', text: /▰|▱/ })
  await clock.advance(1000)
  await clock.settle()
  const after = await ui.findAll({ type: 'Text', text: /▰|▱/ })
  expect(after.map(t => t.props.children).join()).not.toBe(before.map(t => t.props.children).join())

  await $.turn.complete({ turnId: 't1', answer: 'done', durationMs: 4000, isAborted: false, reason: 'answer' })
  expect(await ui.find({ type: 'Text', text: /idle/ })).toBeDefined()
  await ui.unmount()
})

test('a new measurement eases in, and lights up a figure that crosses into another tone', async ($, on) => {
  const clock = mock.clock(on)
  base(on)
  const measure = (percent: number) =>
    $.session.measure({ context: { tokens: percent * 2000, window: 200000, percent }, rateLimits: [], changed: ['context'] })
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await measure(10)
  await clock.advance(1000)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: / 10%/ })).toBeDefined()

  await measure(90)
  // at the change the bar still stands where it was, and the figure is lit (10% is green, 90% red)
  const lit = await ui.findAll({ type: 'Text', text: / 10%$/ })
  expect(lit.some(t => t.props.inverse === true)).toBe(true)
  await clock.advance(120)
  await clock.settle()
  const mid = await ui.findAll({ type: 'Text', text: /^ +\d+%$/ })
  expect(mid.some(t => { const n = Number(String(t.text).replace('%', '')); return n > 10 && n < 90 })).toBe(true)
  await clock.advance(1000)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: / 90%/ })).toBeDefined()
  const settled = await ui.findAll({ type: 'Text', text: / 90%$/ })
  expect(settled.every(t => t.props.inverse !== true)).toBe(true)
  await ui.unmount()
})

test('a finished agent flashes done, then folds into one line until asked for', async ($, on) => {
  const clock = mock.clock(on)
  base(on)
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'a1' }))
  agentsNow = [{ id: 'a1', type: 'Explore', description: 'Scan the repo', status: 'running' }]
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  await $.agent.spawn({
    tool_use_id: 'tu1',
    prompt: 'scan',
    description: 'Scan the repo',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
  })
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'Scan the repo' })).toBeDefined()

  agentsNow = [{ id: 'a1', type: 'Explore', description: 'Scan the repo', status: 'completed' }]
  await $.turn.complete({ turnId: 't1', agentId: 'a1', answer: 'done', durationMs: 1000, isAborted: false, reason: 'answer' } as never)
  expect(await ui.find({ type: 'Text', text: /  done$/ })).toBeDefined()

  await clock.advance(3000)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: 'Scan the repo' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /1 finished, folded/ })).toBeDefined()
  await ui.press({ key: 'agents-done' })
  expect(await ui.find({ type: 'Text', text: 'Scan the repo' })).toBeDefined()
  await ui.unmount()
})

test('the summary strip rides at the top of the window once the pane is scrolled', async ($, on) => {
  mock.clock(on)
  base(on)
  const at = (offset: number) => ({ ...PANE, props: { ...PANE.props, scroll: { offset, bodyRows: 40 } } })
  const top = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...at(0) })
  expect(await top.find({ key: 'pinned' })).toBeUndefined()
  expect(await top.find({ type: 'Text', text: /idle/ })).toBeDefined()
  await top.unmount()

  const down = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...at(30) })
  const pinned = await down.find({ key: 'pinned' })
  expect(pinned?.props.top).toBe(30)
  expect(pinned?.props.position).toBe('absolute')
  await down.unmount()
})

const TRANSCRIPTS: Record<string, string> = {
  [`${HOME}/.claude/projects/D--Tools-proj/old-id.jsonl`]: rows(
    { type: 'user', message: { content: 'plan the release' } },
    { type: 'assistant', message: { content: 'ok' } },
    { type: 'cost-state', totalCostUSD: 1.5, modelUsage: {} },
  ),
  [`${HOME}/.claude/projects/D--Tools-proj/today-id.jsonl`]: rows({ type: 'user', message: { content: 'fix the build' } }),
  [`${HOME}/.claude/projects/D--Tools-proj/blank-id.jsonl`]: rows({ type: 'summary', summary: 'x' }),
  [`${HOME}/.claude/projects/D--Tools-proj/cmd-only.jsonl`]: rows({ type: 'user', message: { content: '/effort high' } }),
  [`${HOME}/.claude/projects/D--Tools-proj/this-id.jsonl`]: rows({ type: 'summary', summary: 'x' }),
  // a `claude -p` smoke test: one prompt, one answer
  [`${HOME}/.claude/projects/D--Tools-proj/smoke-id.jsonl`]: rows(
    { type: 'user', entrypoint: 'sdk-cli', message: { content: 'Reply OK' } },
    { type: 'assistant', message: { content: 'OK' } },
  ),
  // a headless run the person named: never offered
  [`${HOME}/.claude/projects/D--Tools-proj/named-id.jsonl`]: rows(
    { type: 'user', entrypoint: 'sdk-cli', message: { content: 'weekly report' } },
    { type: 'custom-title', customTitle: 'weekly' },
  ),
  // typed by hand, one prompt, five days old: offered but not ticked
  [`${HOME}/.claude/projects/D--Tools-proj/stale-id.jsonl`]: rows(
    { type: 'user', entrypoint: 'cli', message: { content: 'what is this repo' } },
    { type: 'assistant', message: { content: 'a tool' } },
  ),
}
const MTIME: Record<string, number> = {
  'old-id.jsonl': NOW - 2 * DAY,
  'today-id.jsonl': NOW,
  'blank-id.jsonl': NOW - DAY,
  'cmd-only.jsonl': NOW - DAY,
  'this-id.jsonl': NOW,
  'smoke-id.jsonl': NOW - DAY,
  'named-id.jsonl': NOW - DAY,
  'stale-id.jsonl': NOW - 5 * DAY,
}

const withTranscripts = (on: On, deleted: string[]) => {
  base(on)
  on('fs.list', (_$, e) => {
    const path = norm(e.path)
    if (path.endsWith('/projects/D--Tools-proj'))
      return { value: [...Object.entries(MTIME).map(([name, t]) => entry(name, t)), { ...entry('smoke-id', NOW - DAY), kind: 'dir' as const }] }
    // what smoke-id left elsewhere under ~/.claude
    if (path.endsWith('/file-history')) return { value: [{ ...entry('smoke-id', NOW - DAY), kind: 'dir' as const }, { ...entry('keep-me-1', NOW), kind: 'dir' as const }] }
    if (path.endsWith('/security')) return { value: [entry('security_warnings_state_smoke-id.json', NOW - DAY)] }
    return { value: [] }
  })
  on('fs.read', (_$, e) => ({ value: TRANSCRIPTS[String(e.path).split(String.fromCharCode(92)).join('/')] ?? '' }))
  on('fs.exists', (_$, e) => ({ value: !deleted.some(d => String(e.path).endsWith(d)) }))
  on('process.run', (_$, e) => {
    const target = String(e.argv[e.argv.length - 1])
    deleted.push(target.split(String.fromCharCode(92)).pop() ?? '')
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })
}

test('the calendar counts sessions by day and lists the one picked', async ($, on) => {
  mock.clock(on, { now: NOW })
  withTranscripts(on, [])
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'ses-refresh' })
  expect(await ui.find({ type: 'Text', text: 'November 2026' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /8 sessions/ })).toBeDefined()

  await ui.press({ key: 'day:2026-11-14' })
  expect(await ui.find({ type: 'Text', text: 'plan the release' })).toBeDefined()
  await ui.press({ key: 'cal-prev' })
  expect(await ui.find({ type: 'Text', text: 'October 2026' })).toBeDefined()
  await ui.press({ key: 'cal-today' })
  expect(await ui.find({ type: 'Text', text: 'November 2026' })).toBeDefined()
  await ui.unmount()
})

test('clean up offers empty sessions and claude -p runs, ticked, and deletes what stays ticked', async ($, on) => {
  mock.clock(on, { now: NOW })
  const deleted: string[] = []
  withTranscripts(on, deleted)
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })

  await ui.press({ key: 'ses-cleanup' })
  expect(deleted).toEqual([])
  // blank-id, cmd-only (empty) and smoke-id (claude -p) ticked; stale-id offered unticked;
  // this-id is the running session, named-id was named with /rename
  expect(await ui.find({ type: 'Text', text: /Delete 3 of 4 sessions/ })).toBeDefined()
  expect(await ui.find({ key: 'ses-pick:named-id' })).toBeUndefined()
  expect(await ui.find({ key: 'ses-pick:this-id' })).toBeUndefined()
  await ui.press({ key: 'ses-pick:stale-id' })
  expect(await ui.find({ type: 'Text', text: /Delete 4 of 4 sessions/ })).toBeDefined()
  await ui.press({ key: 'ses-cleanup-no' })
  expect(deleted).toEqual([])

  await ui.press({ key: 'ses-cleanup' })
  await ui.press({ key: 'ses-pick:cmd-only' })
  await ui.press({ key: 'ses-cleanup-yes' })
  // smoke-id's folder of subagent files, its file history and its security state go with its transcript
  expect(deleted.sort()).toEqual(['blank-id.jsonl', 'security_warnings_state_smoke-id.json', 'smoke-id', 'smoke-id', 'smoke-id.jsonl'])
  await ui.unmount()
})

test('filters sessions by words and by kind, and remembers the kind', async ($, on) => {
  mock.clock(on, { now: NOW })
  withTranscripts(on, [])
  const stored: Record<string, unknown> = {}
  on('store.get', (_$, e) => ({ value: stored[e.key] }))
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }))
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'ses-refresh' })
  expect(await ui.find({ key: 'resume:old-id' })).toBeDefined()

  // any case, every word must be there
  await ui.input({ key: 'ses-filter', text: 'PLAN release', kind: 'change' })
  expect(await ui.find({ key: 'resume:old-id' })).toBeDefined()
  expect(await ui.find({ key: 'resume:today-id' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /1 of 8 match/ })).toBeDefined()

  await ui.input({ key: 'ses-filter', text: 'nothing like this', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /no session matches the filter/ })).toBeDefined()

  await ui.press({ key: 'ses-filter-clear' })
  await ui.press({ key: 'ses-kind:headless' })
  expect(await ui.find({ key: 'resume:smoke-id' })).toBeDefined()
  expect(await ui.find({ key: 'resume:named-id' })).toBeDefined()
  expect(await ui.find({ key: 'resume:old-id' })).toBeUndefined()
  expect(stored.sessionKind).toBe('headless')

  await ui.press({ key: 'ses-kind:typed' })
  expect(await ui.find({ key: 'resume:smoke-id' })).toBeUndefined()
  expect(await ui.find({ key: 'resume:stale-id' })).toBeDefined()
  await ui.unmount()
})

test('quick actions compact, fill the prompt, or send a prompt', async ($, on) => {
  mock.clock(on)
  base(on)
  const filled: string[] = []
  const sent: string[] = []
  let compactions = 0
  on('prompt.fill', (_$, e) => (filled.push(e.text), { isFilled: true }))
  on('prompt.submit', (_$, e) => (sent.push(e.text), { text: e.text }))
  on('session.compact', () => (compactions++, { skip: 'nothing to compact in a test' }))

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'quick:clear' })
  await ui.press({ key: 'quick:sum' })
  await ui.press({ key: 'quick:compact' })
  expect(filled).toEqual(['/clear'])
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('Summarize')
  expect(compactions).toBe(1)
  await ui.unmount()
})

test('off Windows it searches with grep and deletes with rm, under the folder the engine names', async ($, on) => {
  mock.clock(on, { now: NOW })
  const argvs: string[][] = []
  const base = '/home/me/.config/claude'
  const dir = `${base}/projects/-home-me-proj`
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.id', () => ({ value: 'this-id-0' }))
  on('session.root', () => ({ value: '/home/me/proj' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('env.get', () => ({ value: '/home/me' }))
  on('agent.list', () => ({ value: [] }))
  on('session.info', () => ({ value: { platform: 'linux', transcriptPath: `${dir}/this-id-0.jsonl`, isHosted: false } as never }))
  const gone = new Set<string>()
  on('fs.list', (_$, e) =>
    norm(e.path).endsWith('/projects/-home-me-proj')
      ? { value: [entry('blank-id-0.jsonl', NOW - DAY), entry('huge-id-0.jsonl', NOW - DAY, 9 * 1024 * 1024)] }
      : { value: [] },
  )
  on('fs.read', (_$, e) => ({ value: norm(e.path).endsWith('blank-id-0.jsonl') ? rows({ type: 'summary', summary: 'x' }) : '' }))
  // a Windows host hands '/home/...' over as 'C:\home\...': compare by file name
  on('fs.exists', (_$, e) => ({ value: !gone.has(norm(e.path).split('/').pop() ?? '') }))
  on('process.run', (_$, e) => {
    argvs.push([...e.argv])
    if (e.argv[0] === 'rm') gone.add(norm(e.argv[e.argv.length - 1]).split('/').pop() ?? '')
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'ses-refresh' })
  // the 9 MB transcript is searched, not read
  expect(argvs.some(a => a[0] === 'grep' && a.includes('-F') && a[a.length - 1] === `${dir}/huge-id-0.jsonl`)).toBe(true)
  await ui.press({ key: 'ses-cleanup' })
  await ui.press({ key: 'ses-cleanup-yes' })
  expect(argvs).toContainEqual(['rm', '-f', `${dir}/blank-id-0.jsonl`])
  expect(argvs.some(a => a[0] === 'cmd' || a[0] === 'findstr')).toBe(false)
  await ui.unmount()
})

test('a pinned session is listed first, remembered, and left alone by clean up', async ($, on) => {
  mock.clock(on, { now: NOW })
  const deleted: string[] = []
  withTranscripts(on, deleted)
  const stored: Record<string, unknown> = { pinnedSessions: ['old-id'] }
  on('store.get', (_$, e) => ({ value: stored[e.key] }))
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }))
  await $.session.start({ cwd: 'D:/Tools/proj', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'ses-refresh' })

  // pinned in an earlier session: marked, and counted
  expect(await ui.find({ type: 'Text', text: /1 pinned/ })).toBeDefined()
  expect(await ui.find({ key: 'pin:old-id' })).toBeDefined()
  const order = (await ui.findAll({ type: 'Box' })).map(b => String(b.key)).filter(k => k.startsWith('recent:'))
  expect(order[0]).toBe('recent:old-id')

  // pinning a claude -p run keeps it out of clean up
  await ui.press({ key: 'pin:smoke-id' })
  expect(stored.pinnedSessions).toEqual(['old-id', 'smoke-id'])
  await ui.press({ key: 'ses-cleanup' })
  expect(await ui.find({ key: 'ses-pick:smoke-id' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Delete 2 of 3 sessions/ })).toBeDefined()
  await ui.press({ key: 'ses-cleanup-no' })

  await ui.press({ key: 'pin:smoke-id' })
  expect(stored.pinnedSessions).toEqual(['old-id'])
  await ui.press({ key: 'ses-cleanup' })
  expect(await ui.find({ type: 'Text', text: /Delete 3 of 4 sessions/ })).toBeDefined()
  expect(deleted).toEqual([])
  await ui.unmount()
})

test('stop ends the running turn and a background agent, and the pane settles when Esc stops a turn', async ($, on) => {
  mock.clock(on)
  base(on)
  const aborted: string[] = []
  const stopped: unknown[] = []
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.abort', (_$, e) => (aborted.push(e.turnId), { value: undefined } as never))
  on('session.stop', (_$, e) => ({ isTurnRunning: e.isTurnRunning }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'bg1' }))
  on('tool.call', { tool: 'TaskStop' }, (_$, e) => (stopped.push((e as { task_id?: string }).task_id), { result: 'stopped' as never, text: 'stopped' }))
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })

  // nothing runs: no stop button
  expect(await ui.find({ key: 'stop-turn' })).toBeUndefined()
  await $.prompt.submit({ text: 'go', wait: false, origin: { kind: 'composer' } } as never)
  await $.turn.start({ text: 'go', turnId: 't9' })
  await ui.press({ key: 'stop-turn' })
  expect(aborted).toEqual(['t9'])
  expect(await ui.find({ type: 'Text', text: /Stopped the running turn/ })).toBeDefined()
  expect(await ui.find({ key: 'stop-turn' })).toBeUndefined()

  // Esc or Ctrl+C: the pane stops moving at once
  await $.prompt.submit({ text: 'again', wait: false, origin: { kind: 'composer' } } as never)
  expect(await ui.find({ key: 'stop-turn' })).toBeDefined()
  await $.session.stop({ isTurnRunning: true, source: 'user', via: 'terminal' })
  expect(await ui.find({ key: 'stop-turn' })).toBeUndefined()

  // a background agent has its own stop
  agentsNow = [{ id: 'bg1', type: 'Explore', description: 'Scan the repo', status: 'running' }]
  await $.agent.spawn({
    tool_use_id: 'tu1',
    prompt: 'scan',
    description: 'Scan the repo',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
  })
  await ui.press({ key: 'agent-stop:bg1' })
  expect(stopped).toEqual(['bg1'])
  expect(await ui.find({ type: 'Text', text: /Stopped Explore: Scan the repo/ })).toBeDefined()
  await ui.unmount()
})
