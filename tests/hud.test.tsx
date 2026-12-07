import type { On, SessionMeasureInput } from 'claude-code'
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
  options: ['default', 'sonnet', 'opus', 'haiku', 'opus[1m]'],
  provider: { plugin: 'engine', tier: 'core' },
  isLocked: false,
} as const

/** list_artifacts as the claude-artifacts MCP server answers it. */
const CLOUD = JSON.stringify({
  artifacts: [
    { slug: 's1', title: 'MVP Plan', rel: 'mine', updated_at: '2026-10-14T10:00:00Z', url: 'https://claude.ai/artifact/abc123' },
    { slug: 's2', title: 'Team Roadmap', rel: 'shared', updated_at: '2026-10-01T10:00:00Z', url: 'https://claude.ai/artifact/def456' },
  ],
})

/** The built-in Artifact tool's listing, for sessions without that server. */
const LISTING = [
  '2 artifacts, published by you or shared with you:',
  '- (mine) MVP Plan — https://claude.ai/artifact/abc123 — updated 2026-10-14',
  '- (shared) Team Roadmap — https://claude.ai/artifact/def456 — updated 2026-10-01',
].join(String.fromCharCode(10))

test('shows model, effort, usage and agents on every surface', async ($, on) => {
  const clock = mock.clock(on)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('session.measure', (_$, e) => ({ changed: [...e.changed] }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'agent-1' }))
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'ok',
      stopReason: 'end_turn',
      toolUses: [],
      usage: {
        model: e.model,
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_input_tokens: 5000,
        cache_creation_input_tokens: 0,
      },
    }
  })

  await $.session.measure({
    context: { tokens: 84000, window: 200000, percent: 42 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 17 },
      { kind: 'seven_day', percentUsed: 63 },
    ],
    cost: { usd: 0.5 },
    changed: ['context', 'rateLimits', 'cost'],
  })
  // the meters ease in over half a second
  await clock.advance(1000)
  await clock.settle()

  for await (const _ of $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'claude-opus-5-5',
    effort: 'medium',
    messageCount: 1,
  })) {
    // drain
  }

  await $.agent.spawn({
    tool_use_id: 'tu1',
    prompt: 'find things',
    description: 'Find config readers',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'session-hud', surface, ...PANE })
    expect(await ui.find({ type: 'Text', text: 'Opus-5.5' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'med' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '5h' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'week' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /63%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /42%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /17%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Find config readers' })).toBeDefined()
    await ui.unmount()
  }
})

test('switches model and effort, lists and reviews artifacts', async ($, on) => {
  mock.clock(on)
  const effortArgs: string[] = []
  const modelValues: unknown[] = []
  const prompts: string[] = []
  const filled: string[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('config.set', (_$, e) => (modelValues.push(e.value), { value: e.value }))
  on('command.run', { command: 'effort' }, (_$, e) => (effortArgs.push(e.args), { text: `Set effort level to ${e.args}` }))
  on('prompt.submit', (_$, e) => (prompts.push(e.text), { text: e.text }))
  // the review request goes in the prompt box for the person to edit or send
  on('prompt.fill', (_$, e) => (filled.push(e.text), { isFilled: true }))
  on('mcp.call', { server: 'claude-artifacts', tool: 'list_artifacts' }, () => ({
    // as the server answers: a notice block about content by others, then the listing
    value: {
      content: [
        { type: 'text' as const, text: '<artifact-content-authored-by-others/>' + String.fromCharCode(10) + 'This result includes Artifact content written by people other than the user.' },
        { type: 'text' as const, text: CLOUD },
      ],
      isError: false,
    },
  }))
  // the built-in tool is gone where the server replaced it
  on('tool.call', { tool: 'Artifact' }, () => {
    throw new Error('no tool named "Artifact" in this session')
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'session-hud', surface, ...PANE })
    await ui.press({ key: 'art-refresh' })
    expect(await ui.find({ key: 'model:sonnet' })).toBeDefined()
    expect(await ui.find({ key: 'model:opus[1m]' })).toBeUndefined()
    expect(await ui.find({ key: 'model:default' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /Configuration/ })).toBeDefined()

    await ui.press({ key: 'effort:high' })
    await ui.press({ key: 'model:sonnet' })
    expect(await ui.find({ type: 'Text', text: /Set effort level to high|Model → sonnet/ })).toBeDefined()

    expect(await ui.find({ type: 'Text', text: 'MVP Plan' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Team Roadmap' })).toBeDefined()
    await ui.press({ key: 'review:mine:https://claude.ai/artifact/abc123' })
    await ui.unmount()
  }

  expect(effortArgs).toEqual(['high', 'high'])
  expect(modelValues).toEqual(['sonnet', 'sonnet'])
  expect(prompts).toEqual([])
  expect(filled.length).toBe(2)
  expect(filled[0]).toContain('https://claude.ai/artifact/abc123')
})

test('falls back to the built-in Artifact tool, and says so when neither is there', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  let hasTool = true
  on('mcp.call', () => {
    throw new Error('no MCP server named "claude-artifacts"')
  })
  on('tool.call', { tool: 'Artifact' }, () => {
    // the real engine's words when the server replaced the tool
    if (!hasTool) return { deny: 'no tool named "Artifact" in this session' }
    return { result: LISTING as never, text: LISTING }
  })

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'art-refresh' })
  expect(await ui.find({ type: 'Text', text: 'MVP Plan' })).toBeDefined()

  hasTool = false
  await ui.press({ key: 'art-refresh' })
  expect(await ui.find({ type: 'Text', text: /No artifacts tool in this session/ })).toBeDefined()
  await ui.unmount()
})

test('remembers an artifact published through the claude-artifacts server', async ($, on) => {
  mock.clock(on)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  const answer = JSON.stringify({ slug: 'x', version: 'v1', url: 'https://claude.ai/artifact/new789' })
  on('tool.call', { tool: 'mcp__claude-artifacts__publish_version' }, () => ({ result: { content: [{ type: 'text', text: answer }] } as never }))

  await $.tool.call({ tool: 'mcp__claude-artifacts__publish_version', title: 'Release notes', content: '<!DOCTYPE html>' })
  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'Release notes' })).toBeDefined()
  await ui.unmount()
})

const HOME = 'C:/Users/me'
const LIVE_THIS = { sessionId: 'this-id', name: 'acme-tools-a9', cwd: 'D:/Tools/acme-tools', status: 'busy', kind: 'interactive', startedAt: 0 }
const LIVE_OTHER = { sessionId: 'other-id', name: 'web-app-k2', cwd: 'D:/Projects/web-app', status: 'idle', kind: 'interactive', startedAt: 0 }
const rows = (...os: object[]) => os.map(o => JSON.stringify(o)).join(String.fromCharCode(10))
const FILES: Record<string, string> = {
  [`${HOME}/.claude/sessions/1.json`]: JSON.stringify(LIVE_THIS),
  [`${HOME}/.claude/sessions/2.json`]: JSON.stringify(LIVE_OTHER),
  [`${HOME}/.claude/projects/D--Tools-acme-tools/old-id.jsonl`]: rows(
    { type: 'user', message: { content: 'set up the CI runner' } },
    { type: 'ai-title', aiTitle: 'CI runner setup' },
    { type: 'custom-title', customTitle: 'ci-setup' },
    { type: 'cost-state', totalCostUSD: 0.4, totalLinesAdded: 12, totalLinesRemoved: 3, modelUsage: { 'claude-opus-5-5': {} } },
  ),
  [`${HOME}/.claude/projects/D--Tools-acme-tools/this-id.jsonl`]: rows({ type: 'user', message: { content: 'build the hud' } }),
}
const entry = (name: string, mtimeMs: number) => ({ name, kind: 'file' as const, size: 100, mtimeMs, isLink: false })

test('lists live and recorded sessions, resumes and messages them', async ($, on) => {
  mock.clock(on)
  const filled: string[] = []
  const sent: { to: unknown; text: string }[] = []
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.id', () => ({ value: 'this-id' }))
  on('session.root', () => ({ value: 'D:/Tools/acme-tools' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('env.get', () => ({ value: HOME }))
  on('fs.list', (_$, e) =>
    ({
      value: String(e.path).endsWith('sessions')
        ? [entry('1.json', 1), entry('2.json', 2)]
        : [entry('old-id.jsonl', 1000), entry('this-id.jsonl', 2000)],
    }),
  )
  on('fs.read', (_$, e) => ({ value: FILES[String(e.path).split(String.fromCharCode(92)).join('/')] ?? '' }))
  on('prompt.fill', (_$, e) => (filled.push(e.text), { isFilled: true }))
  on('session.send', (_$, e) => (sent.push({ to: e.to, text: e.text }), { isDelivered: true }))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'session-hud', surface, ...PANE })
    await ui.press({ key: 'ses-refresh' })
    expect(await ui.find({ type: 'Text', text: 'web-app-k2' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'ci-setup' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '+12' })).toBeDefined()
    expect(await ui.find({ key: 'resume:this-id' })).toBeUndefined()
    expect(await ui.find({ key: 'msg:this-id' })).toBeUndefined()

    await ui.press({ key: 'resume:old-id' })
    await ui.press({ key: 'msg:other-id' })
    await ui.input({ key: 'msg-input:other-id', text: 'pull main please' })
    expect(await ui.find({ type: 'Text', text: /Sent to web-app-k2/ })).toBeDefined()
    await ui.unmount()
  }

  expect(filled).toEqual(['/resume old-id', '/resume old-id'])
  expect(sent.map(s => s.text)).toEqual(['pull main please', 'pull main please'])
})

test('picks up a rename and a /color while the pane is open', async ($, on) => {
  const clock = mock.clock(on)
  const transcript = `${HOME}/.claude/projects/D--Tools-acme-tools/old-id.jsonl`
  const files: Record<string, string> = {
    [transcript]: rows({ type: 'user', message: { content: 'set up the CI runner' } }, { type: 'ai-title', aiTitle: 'CI runner setup' }),
  }
  let mtime = 1000
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.id', () => ({ value: 'this-id' }))
  on('session.root', () => ({ value: 'D:/Tools/acme-tools' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('env.get', () => ({ value: HOME }))
  on('fs.list', (_$, e) => ({ value: String(e.path).endsWith('sessions') ? [] : [entry('old-id.jsonl', mtime)] }))
  on('fs.read', (_$, e) => ({ value: files[String(e.path).split(String.fromCharCode(92)).join('/')] ?? '' }))
  on('tool.call', { tool: 'Artifact' }, () => ({ result: LISTING as never, text: LISTING }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'session-hud', title: 'Session HUD', isShown: true, isFocused: false, isPlaced: true }] }))

  await $.command.run({ command: 'hud', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  await clock.settle()

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'CI runner setup' })).toBeDefined()

  // the person runs /rename and /color red in that session: rows land in its transcript
  files[transcript] += String.fromCharCode(10) + rows({ type: 'custom-title', customTitle: 'ci-v2' }, { type: 'agent-color', agentColor: 'red' })
  mtime = 2000
  await clock.advance(20_000)
  await clock.settle()

  const titles = await ui.findAll({ type: 'Text', text: 'ci-v2' })
  expect(titles.length).toBeGreaterThan(0)
  expect(titles.some(t => t.props.color === 'red')).toBe(true)
  await ui.unmount()
})

const baseHooks = (on: On) => {
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('session.measure', (_$, e) => ({ changed: [...e.changed] }))
}

const measure = (percent: number, fiveHour: number): SessionMeasureInput => ({
  context: { tokens: percent * 2000, window: 200000, percent },
  rateLimits: [{ kind: 'five_hour', percentUsed: fiveHour, resetsAt: '2026-10-17T15:00:00.000Z' }],
  cost: { usd: 1.25 },
  changed: ['context', 'rateLimits'],
})

test('folds a section, shows its summary, and remembers it in the store', async ($, on) => {
  mock.clock(on)
  const stored: Record<string, unknown> = {}
  on('store.get', (_$, e) => ({ value: stored[e.key] }))
  on('store.set', (_$, e) => ((stored[e.key] = e.value), { value: undefined }))
  baseHooks(on)
  await $.session.measure({ ...measure(42, 17), changed: ['context'] })

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /200\.0k/ })).toBeDefined()
  await ui.press({ key: 'fold:limits' })
  expect(await ui.find({ type: 'Text', text: /200\.0k/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /ctx 42% · 5h 17% · \$1\.25/ })).toBeDefined()
  expect(stored.folded).toEqual(['limits'])
  await ui.press({ key: 'fold:limits' })
  expect(await ui.find({ type: 'Text', text: /200\.0k/ })).toBeDefined()
  expect(stored.folded).toEqual([])
  await ui.unmount()
})

test('toasts each limit threshold once and offers compaction near a full context', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-10-17T13:00:00.000Z') })
  baseHooks(on)
  const toasts: string[] = []
  let compactions = 0
  on('ui.toast', (_$, e) => (toasts.push(e.text), { value: undefined }))
  on('session.compact', () => (compactions++, { skip: 'nothing to compact in a test' }))

  await $.session.measure(measure(40, 82))
  await $.session.measure(measure(41, 85))
  await $.session.measure(measure(42, 91))
  expect(toasts).toEqual(['⚠ 5h limit at 82%, resets in 2h00m', '⚠ 5h limit at 91%, resets in 2h00m'])

  await $.session.measure(measure(86, 91))
  expect(toasts.length).toBe(3)
  expect(toasts[2]).toContain('Context 86% full')

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  await ui.press({ key: 'compact' })
  expect(compactions).toBe(1)
  expect(await ui.find({ type: 'Text', text: /Not compacted: nothing to compact/ })).toBeDefined()

  // a compaction brings the context back down, which re-arms its alert
  await $.session.measure(measure(30, 91))
  expect(await ui.find({ key: 'compact' })).toBeUndefined()
  await $.session.measure(measure(88, 91))
  expect(toasts.length).toBe(4)
  await ui.unmount()
})

test('shows a model or effort changed outside the HUD at once', async ($, on) => {
  mock.clock(on)
  let model = 'claude-opus-5-5'
  let effortLevel = 'medium'
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.model', () => ({ value: model }))
  on('config.list', () => ({ value: [MODEL_ROW] }))
  on('settings.read', () => ({ value: { effortLevel } }))
  on('command.run', { command: 'effort' }, (_$, e) => ((effortLevel = e.args), { text: `Set effort level to ${e.args}` }))
  on('command.run', { command: 'model' }, (_$, e) => ((model = `claude-${e.args}-5-5`), { text: `Set model to ${e.args}` }))

  const ui = await $.ui.mount({ plugin: 'session-hud', surface: 'terminal', ...PANE })
  const presentation = { isFullscreen: true, columns: 120 }
  await $.command.run({ command: 'model', args: 'sonnet', origin: { kind: 'composer' }, presentation })
  await $.command.run({ command: 'effort', args: 'high', origin: { kind: 'composer' }, presentation })
  expect(await ui.find({ type: 'Text', text: 'Sonnet-5.5' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'high' })).toBeDefined()
  await ui.unmount()
})
