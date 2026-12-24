import { atom, read, update } from 'claude-code'
import type { Color, EngineInterface, ModelUsage, Register, RenderChildren, Timer } from 'claude-code'

import type { Activity, AgentRow, ArtifactRef, Artifacts, Calendar, Cleanup, Ease, LiveSession, MainLoop, RecentSession, Sessions, Tokens, Usage } from '../types'
import { openUrl } from './platform'
import { deleteSessions, findCleanup, readLive, readRecent } from './sessions'
import type { ReadMode } from './sessions'
import { PALETTES, SPINNER, THEME_NAMES, baseModel, choiceName, familyOf, fullName, modelChoices, otherVersions, paletteOf, sweep } from './themes'
import type { Family, Palette } from './themes'

const PANE = 'session-hud'
const TITLE = 'Session HUD'
const ZERO: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const DONE = new Set(['completed', 'failed', 'killed'])
const LABEL = 11

const EMPTY_MAIN: MainLoop = {
  model: '',
  steps: 0,
  turns: 0,
  totalTurnMs: 0,
  tokens: ZERO,
  byModel: {},
  tools: {},
}

const main = atom({ plugin: 'session-hud', key: 'main' } as const, EMPTY_MAIN)
const usage = atom({ plugin: 'session-hud', key: 'usage' } as const, null)
const agents = atom({ plugin: 'session-hud', key: 'agents' } as const, [])
const EMPTY_ARTIFACTS: Artifacts = { session: [], cloud: [], isLoading: false }
const artifacts = atom({ plugin: 'session-hud', key: 'artifacts' } as const, EMPTY_ARTIFACTS)
const notice = atom({ plugin: 'session-hud', key: 'notice' } as const, null)
const EMPTY_SESSIONS: Sessions = { live: [], recent: [], project: '', isLoading: false, messageTo: null, isShowingAll: false }
const sessions = atom({ plugin: 'session-hud', key: 'sessions' } as const, EMPTY_SESSIONS)
/** Recent sessions drawn before "show all". */
const RECENT_FIRST = 10
const folded = atom({ plugin: 'session-hud', key: 'folded' } as const, [])
const theme = atom({ plugin: 'session-hud', key: 'theme' } as const, 'default')
const EMPTY_ACTIVITY: Activity = { isBusy: false, frame: 0 }
const activity = atom({ plugin: 'session-hud', key: 'activity' } as const, EMPTY_ACTIVITY)
const EMPTY_CALENDAR: Calendar = { month: '' }
const calendar = atom({ plugin: 'session-hud', key: 'calendar' } as const, EMPTY_CALENDAR)
const EMPTY_CLEANUP: Cleanup = { pending: null, isRunning: false }
const cleanup = atom({ plugin: 'session-hud', key: 'cleanup' } as const, EMPTY_CLEANUP)
const alerts = atom({ plugin: 'session-hud', key: 'alerts' } as const, {})
/** At rest: a frame past any animation's last (a stored value has to be plain JSON). */
const EMPTY_EASE: Ease = { from: {}, frame: 1000 }
const ease = atom({ plugin: 'session-hud', key: 'ease' } as const, EMPTY_EASE)
const showDone = atom({ plugin: 'session-hud', key: 'showDone' } as const, false)
const nudge = atom({ plugin: 'session-hud', key: 'nudge' } as const, 0)

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/
/** The MCP server that replaces the built-in Artifact tools in some sessions. */
const ARTIFACTS_SERVER = 'claude-artifacts'
/** The calls that publish an artifact: the built-in tool's, or the server's. */
const PUBLISH_TOOLS = /^(?:Artifact|mcp__claude-artifacts__(?:publish_version|publish_files|edit_version))$/
// "- (mine) Title — https://claude.ai/artifact/abc — updated 2026-10-14"
const LIST_LINE = /^- \((\w+)\) (.+?) — (https:\/\/claude\.ai\/\S+?)(?: — updated (\S+))?\s*$/

// ── palette: the theme's colours, set at the top of each draw ──
let P: Palette = paletteOf('default')
/** Reads as `C.model` etc. so the draw code stays as it was. */
const C = new Proxy({} as Palette, { get: (_t, key: string) => (P as Record<string, unknown>)[key] }) as Palette

const EFFORT: Record<string, { short: string; color: Color }> = {
  low: { short: 'low', color: 'success' },
  medium: { short: 'med', color: 'suggestion' },
  high: { short: 'high', color: 'warning' },
  xhigh: { short: 'xhigh', color: 'merged' },
  max: { short: 'max', color: 'error' },
}

const AGENT_COLORS: Color[] = ['ide', 'merged', 'autoAccept', 'planMode', 'remember', 'permission', 'suggestion', 'bashBorder']

const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5h',
  seven_day: 'week',
  seven_day_opus: 'week·opus',
  seven_day_sonnet: 'week·snt',
  spend_limit: 'spend',
}

// ── formatting ──
const add = (t: Tokens, u: ModelUsage): Tokens => ({
  input: t.input + u.input_tokens,
  output: t.output + u.output_tokens,
  cacheRead: t.cacheRead + u.cache_read_input_tokens,
  cacheWrite: t.cacheWrite + u.cache_creation_input_tokens,
})

const total = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite

const promptSide = (t: Tokens) => t.input + t.cacheRead + t.cacheWrite

const fmt = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : `${n}`

const short = fullName

const modelColor = (model: string): Color => {
  const family = familyOf(model)
  return family === undefined ? 'text' : P.families[family]
}

const effortColor = (level: string): Color =>
  level === 'low' ? P.good : level === 'medium' ? P.time : level === 'high' ? P.warn : level === 'xhigh' ? P.cacheRead : level === 'max' ? P.bad : 'text'

const effortOf = (effort: string | undefined) =>
  effort === undefined ? undefined : { short: EFFORT[effort]?.short ?? effort, color: effortColor(effort) }

const limitName = (kind: string) => LIMIT_NAMES[kind] ?? kind.replace(/_/g, ' ')

const dur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h${String(m % 60).padStart(2, '0')}m`
  return `${Math.floor(h / 24)}d${h % 24}h`
}

const bar = (percent: number, width: number) => {
  const full = Math.max(0, Math.min(width, Math.round((percent / 100) * width)))
  return ['█'.repeat(full), '░'.repeat(width - full)] as const
}

const tone = (percent: number): Color => (percent >= 90 ? P.bad : percent >= 70 ? P.warn : P.good)

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)

const agentColor = (type: string) => AGENT_COLORS[hash(type) % AGENT_COLORS.length] ?? 'text'

/** State written by an older version of the mod lacks newer fields: fill them. */
const readMain = async ($: EngineInterface): Promise<MainLoop> => ({ ...EMPTY_MAIN, ...(await read($, main)) })

const updateMain = ($: EngineInterface, fn: (m: MainLoop) => MainLoop) =>
  update($, main, m => fn({ ...EMPTY_MAIN, ...m }))

const patchAgent = ($: EngineInterface, id: string, fn: (a: AgentRow) => AgentRow) =>
  update($, agents, list => list.map(a => (a.id === id ? fn(a) : a)))

/** Pulls each agent's live status from the engine into our rows. */
/** How long a finished agent's row stays lit before it settles (and folds away). */
const FLASH_MS = 2500

const syncAgents = async ($: EngineInterface) => {
  let hasEnded = false
  const live = await $.agent.list()
  const now = await $.clock.now()
  await update($, agents, list => {
    const byId = new Map(list.map(a => [a.id, a]))
    for (const info of live) {
      const had = byId.get(info.id)
      const row: AgentRow = had ?? {
        id: info.id,
        type: info.type,
        description: info.description,
        status: info.status,
        parentId: info.parentId,
        background: false,
        steps: 0,
        tokens: ZERO,
        tools: 0,
        startedAt: now,
      }
      const isEnding = DONE.has(info.status) && row.endedAt === undefined
      if (isEnding) hasEnded = true
      byId.set(info.id, { ...row, status: info.status, endedAt: isEnding ? now : row.endedAt })
    }
    return [...byId.values()].slice(-100)
  })
  // redraw once the ✓ flash is over, so the row settles even while nothing else changes
  if (hasEnded) $.clock.after(FLASH_MS + 50, () => void update($, nudge, n => n + 1))
}

/** A tool result's text, whether the engine relayed it as `text` or left it in `result`. */
const textOf = (r: { text?: string; result?: unknown }): string => {
  if (typeof r.text === 'string') return r.text
  const v = r.result
  if (typeof v === 'string') return v
  return blocksText(v)
}

/** The text of a string, a list of content blocks, or an MCP result's `content`. */
const blocksText = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(b => (b && typeof b === 'object' && 'text' in b ? String(b.text) : '')).join(String.fromCharCode(10))
  if (v && typeof v === 'object' && Array.isArray((v as { content?: unknown }).content)) return blocksText((v as { content: unknown[] }).content)
  return v === undefined ? '' : JSON.stringify(v)
}

const say = ($: EngineInterface, text: string) => update($, notice, () => text)

const updateArtifacts = ($: EngineInterface, fn: (a: Artifacts) => Artifacts) =>
  update($, artifacts, a => fn({ ...EMPTY_ARTIFACTS, ...a }))

type CloudListing = { artifacts?: Record<string, unknown>[] }

/**
 * The claude-artifacts server's list_artifacts answer: `{ artifacts: [{ title, url, rel, updated_at }] }`.
 * The server may put other blocks around it (a notice that some content is by others), so each
 * text block is tried on its own, then the JSON object is cut out of the whole text.
 */
const parseCloudJson = (blocks: unknown[]): ArtifactRef[] => {
  const texts = blocks.map(b => blocksText([b]))
  const whole = texts.join(String.fromCharCode(10))
  const start = whole.indexOf('{')
  const candidates = [...texts, start >= 0 ? whole.slice(start, whole.lastIndexOf('}') + 1) : '']
  const listing = candidates.reduce<CloudListing | undefined>((found, text) => {
    if (found || !text.trim().startsWith('{')) return found
    try {
      const o = JSON.parse(text) as CloudListing
      return Array.isArray(o.artifacts) ? o : undefined
    } catch {
      return undefined
    }
  }, undefined)
  if (!listing) throw new Error(`list_artifacts answered in an unknown shape: ${whole.slice(0, 120)}`)
  return (listing.artifacts ?? []).flatMap(a =>
    typeof a.url === 'string' && typeof a.title === 'string'
      ? [{
          owner: a.rel === 'mine' ? 'mine' : 'shared',
          title: a.title,
          url: a.url,
          updated: typeof a.updated_at === 'string' ? a.updated_at.slice(0, 10) : undefined,
        }]
      : [],
  )
}

/** The built-in Artifact tool's list answer: one "- (mine) Title — url — updated day" line each. */
const parseCloudLines = (text: string): ArtifactRef[] =>
  text.split('\n').flatMap(line => {
    const hit = LIST_LINE.exec(line.trim())
    return hit ? [{ owner: hit[1] ?? 'mine', title: hit[2] ?? '', url: hit[3] ?? '', updated: hit[4] }] : []
  })

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * The person's claude.ai artifacts (own and shared): from the claude-artifacts MCP server where
 * the session has it, else from the built-in Artifact tool, which that server replaces.
 */
const listCloud = async ($: EngineInterface): Promise<ArtifactRef[]> => {
  let first: string
  try {
    const r = await $.mcp.call(ARTIFACTS_SERVER, 'list_artifacts', { limit: 25 })
    if (r.isError) throw new Error(blocksText(r.content).slice(0, 160) || 'list_artifacts failed')
    // the server answered: a listing it cannot be read from is its error, not a reason to try the old tool
    return parseCloudJson(r.content)
  } catch (err) {
    first = messageOf(err)
    if (/unknown shape/.test(first)) throw err
  }
  try {
    const r = await $.tool.call({ tool: 'Artifact', action: 'list', scope: 'all', limit: 25 })
    const text = textOf(r)
    if (r.isError || r.deny !== undefined) throw new Error(r.deny ?? text.slice(0, 160))
    return parseCloudLines(text)
  } catch (err) {
    // neither is in this session: say so plainly rather than echo the engine's tool error
    const second = messageOf(err)
    throw new Error(/no tool named/i.test(second) ? `No artifacts tool in this session (${first})` : second)
  }
}

const refreshCloud = async ($: EngineInterface) => {
  await updateArtifacts($, a => ({ ...a, isLoading: true, error: undefined }))
  try {
    const cloud = await listCloud($)
    const fetchedAt = await $.clock.now()
    await updateArtifacts($, a => ({ ...a, cloud, fetchedAt, isLoading: false }))
  } catch (err) {
    await updateArtifacts($, a => ({ ...a, isLoading: false, error: messageOf(err) }))
  }
}

const openArtifact = async ($: EngineInterface, url: string) => {
  try {
    // the Artifact tool has no open action: hand the link to the system browser
    if (!/^https:\/\/claude\.ai\//.test(url)) throw new Error('not a claude.ai link')
    await openUrl($, url)
    await say($, `Opened ${url}`)
  } catch (err) {
    await say($, `Could not open: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * Puts a review request in the prompt for the person to edit or send; a surface with no prompt
 * box to fill sends it as it stands.
 */
const reviewArtifact = async ($: EngineInterface, a: ArtifactRef) => {
  const text =
    `Review the artifact "${a.title}" (${a.url}). Read it first (the claude-artifacts read_artifact tool, or the Artifact tool where that server is missing), ` +
    `then report on its content, correctness, structure and design, and list concrete changes worth making. ` +
    `Do not republish it unless I ask.`
  const { isFilled } = await $.prompt.fill({ text, mode: 'replace' }).catch(() => ({ isFilled: false }))
  if (isFilled) return say($, `Review request for "${a.title}" is in the prompt: edit it or press Enter`)
  await $.prompt.submit({ text })
  await say($, `Asked Claude to review "${a.title}"`)
}

// ── models: what each alias in the configuration stands for ──
const ALIASES_KEY = 'aliases'

const loadAliases = async ($: EngineInterface): Promise<Record<string, string>> => {
  const saved = await $.store.get(ALIASES_KEY).catch(() => undefined)
  return saved && typeof saved === 'object' ? (saved as Record<string, string>) : {}
}

/** The Model setting is an alias (`opus`) and the session says which model that is: remember it. */
const learnAlias = async ($: EngineInterface) => {
  const [rows, id] = await Promise.all([$.config.list(), $.session.model()])
  const value = rows.find(r => r.key === 'model')?.value
  if (typeof value !== 'string') return
  const alias = baseModel(value)
  const resolved = baseModel(id ?? '')
  if (alias !== familyOf(alias) || alias !== familyOf(resolved) || resolved === alias) return
  const known = await loadAliases($)
  if (known[alias] !== resolved) await $.store.set(ALIASES_KEY, { ...known, [alias]: resolved })
}

const CHECK_KEY = 'aliasCheck'
const AUTO_KEY = 'aliasAutoCheck'
const CHECK_EVERY = 86_400_000
let isChecking = false

type AliasCheck = { at: number; version: string }

const lastCheck = async ($: EngineInterface): Promise<AliasCheck | undefined> => {
  const saved = (await $.store.get(CHECK_KEY).catch(() => undefined)) as AliasCheck | undefined
  return typeof saved?.at === 'number' ? saved : undefined
}

const isAutoCheck = async ($: EngineInterface) => (await $.store.get(AUTO_KEY).catch(() => undefined)) !== false

const toggleAutoCheck = async ($: EngineInterface) => {
  await $.store.set(AUTO_KEY, !(await isAutoCheck($)))
  await update($, nudge, n => n + 1)
}

/**
 * Asks each alias the Model row offers for a tiny reply: the result names the model it
 * resolved to, so the newest ones show without any setting. These are real requests, so
 * unless `isForced` it runs once a day or after a Claude Code update, and not when switched off.
 * Only a check some alias answered counts as done.
 */
const refreshAliases = async ($: EngineInterface, isForced = false) => {
  if (isChecking) return
  isChecking = true
  try {
    const now = await $.clock.now()
    const version = await $.session.version().then(v => v.version).catch(() => '')
    if (!isForced) {
      if (!(await isAutoCheck($))) return
      const last = await lastCheck($)
      if (last && last.version === version && now - last.at < CHECK_EVERY) return
    }
    const row = (await $.config.list()).find(r => r.key === 'model')
    const offered = modelChoices(row?.options ?? []).map(baseModel).filter(o => o === familyOf(o))
    const found = await Promise.all(
      offered.map(async alias => {
        const r = await $.model.complete({ model: alias, prompt: 'Reply with: ok', maxTokens: 64, effort: 'low' }).catch(() => undefined)
        return r?.isAnswered && r.model ? { [alias]: baseModel(r.model) } : undefined
      }),
    )
    const answered = found.filter(f => f !== undefined)
    if (answered.length === 0) {
      if (isForced) await say($, 'No model alias answered: versions not updated')
      return
    }
    await $.store.set(ALIASES_KEY, Object.assign(await loadAliases($), ...answered))
    await $.store.set(CHECK_KEY, { at: now, version })
    if (isForced) await say($, `Model versions updated (${answered.length} of ${offered.length})`)
    await update($, nudge, n => n + 1)
  } finally {
    isChecking = false
  }
}

/** Alias → model id: what was seen, under what the environment pins. */
const aliasIds = async ($: EngineInterface): Promise<Record<string, string>> => {
  const pinned: Record<Family, string | undefined> = {
    haiku: await $.env.get('ANTHROPIC_DEFAULT_HAIKU_MODEL').catch(() => undefined),
    sonnet: await $.env.get('ANTHROPIC_DEFAULT_SONNET_MODEL').catch(() => undefined),
    opus: await $.env.get('ANTHROPIC_DEFAULT_OPUS_MODEL').catch(() => undefined),
    fable: await $.env.get('ANTHROPIC_DEFAULT_FABLE_MODEL').catch(() => undefined),
  }
  const set = Object.fromEntries(Object.entries(pinned).filter(([, id]) => id))
  return { ...(await loadAliases($)), ...(set as Record<string, string>) }
}

/** A full id the Model row does not list: `/model` takes it, and answers for itself. */
const setVersion = async ($: EngineInterface, id: string) => {
  const r = await $.command.run({ command: 'model', args: id })
  await syncConfig($)
  await say($, ('text' in r && typeof r.text === 'string' && r.text) || `Model → ${id}`)
}

const setModel = async ($: EngineInterface, model: string) => {
  const r = await $.config.set({ key: 'model', value: model })
  if (r.deny === undefined) await syncConfig($)
  await say($, r.deny !== undefined ? `Model not changed: ${r.deny}` : `Model → ${model} (from the next request)`)
}

const setEffort = async ($: EngineInterface, level: string) => {
  const r = await $.command.run({ command: 'effort', args: level })
  await updateMain($, m => ({ ...m, effort: level }))
  await say($, ('text' in r && typeof r.text === 'string' && r.text) || `Effort → ${level}`)
}

/**
 * Re-reads the model and effort after something outside the HUD changed them (/model,
 * /effort, the /config menu), so Configuration shows it now, not after the next request.
 */
const syncConfig = async ($: EngineInterface) => {
  const [model, settings] = await Promise.all([$.session.model(), $.settings.read().catch(() => ({}))])
  const level = (settings as Record<string, unknown>).effortLevel
  await learnAlias($).catch(() => {})
  await updateMain($, m => ({
    ...m,
    model: model || m.model,
    effort: typeof level === 'string' && level ? level : m.effort,
  }))
}

// ── folding: which sections are shut, kept across sessions ──
const FOLD_KEY = 'folded'

const loadFolded = async ($: EngineInterface) => {
  const saved = await $.store.get(FOLD_KEY).catch(() => undefined)
  if (Array.isArray(saved)) await update($, folded, () => saved.filter((k): k is string => typeof k === 'string'))
}

const toggleFold = async ($: EngineInterface, key: string) => {
  const now = await read($, folded)
  const next = now.includes(key) ? now.filter(k => k !== key) : [...now, key]
  await update($, folded, () => next)
  await $.store.set(FOLD_KEY, next)
}

// ── usage: kept between sessions, refreshable ──
const USAGE_KEY = 'usage'

type SavedUsage = { usage: Usage; sessionId: string }

const saveUsage = async ($: EngineInterface, u: Usage) => {
  const sessionId = await $.session.id().catch(() => '')
  await $.store.set(USAGE_KEY, { usage: u, sessionId } satisfies SavedUsage).catch(() => undefined)
}

/**
 * On reopening: the rate limits belong to the account, so they come back (a window whose reset
 * has passed starts over at 0); the context and cost belong to a session, so only a resumed one gets them.
 */
const restoreUsage = async ($: EngineInterface) => {
  if ((await read($, usage)) !== null) return
  const saved = (await $.store.get(USAGE_KEY).catch(() => undefined)) as SavedUsage | undefined
  if (!saved?.usage || !Array.isArray(saved.usage.rateLimits)) return
  const now = await $.clock.now()
  const isSame = saved.sessionId !== '' && saved.sessionId === (await $.session.id().catch(() => ''))
  const old = saved.usage
  await update($, usage, () => ({
    window: old.window,
    contextPercent: isSame ? old.contextPercent : undefined,
    contextTokens: isSame ? old.contextTokens : undefined,
    costUsd: isSame ? old.costUsd : undefined,
    rateLimits: old.rateLimits.map(r =>
      r.resetsAt !== undefined && Date.parse(r.resetsAt) <= now ? { ...r, percentUsed: 0, resetsAt: undefined } : r,
    ),
    measuredAt: old.measuredAt,
    isRestored: true,
  }))
}

/** Reads the figures now, without waiting for the next turn. */
const refreshUsage = async ($: EngineInterface) => {
  await update($, usage, u => (u ? { ...u, isRefreshing: true } : u))
  try {
    const r = await $.session.usage()
    const now = await $.clock.now()
    const measured: Usage = {
      contextPercent: r.context.percent,
      contextTokens: r.context.tokens,
      window: r.context.window,
      rateLimits: r.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
      costUsd: r.cost?.usd,
      measuredAt: now,
    }
    await startEase($, await read($, usage), measured)
    await update($, usage, () => measured)
    await saveUsage($, measured)
    await checkAlerts($, measured)
    await say($, 'Usage refreshed')
  } catch (err) {
    await update($, usage, u => (u ? { ...u, isRefreshing: false } : u))
    await say($, `Usage not refreshed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// ── meter motion: a new measurement eases in rather than jumps ──
const EASE_FRAMES = 8
const EASE_MS = 60
let easeTimer: Timer | undefined

const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3

/** Each meter's percent, by the key the meter is drawn under. */
const percentsOf = (u: Usage | null): Record<string, number> =>
  u === null ? {} : { ctx: u.contextPercent ?? 0, ...Object.fromEntries(u.rateLimits.map(r => [r.kind, r.percentUsed])) }

/** What a meter shows now: on its way from `from` to `to`, or at `to` once the frames are done. */
const eased = (e: Ease, key: string, to: number) => {
  const from = e.from[key]
  if (from === undefined || !(e.frame < EASE_FRAMES)) return to
  return from + (to - from) * easeOut(e.frame / EASE_FRAMES)
}

/** Starts the meters moving from what they show now toward `after`. */
const startEase = async ($: EngineInterface, before: Usage | null, after: Usage) => {
  const was = percentsOf(before)
  const to = percentsOf(after)
  if (!Object.keys(to).some(k => (was[k] ?? 0) !== to[k])) return
  const now = { ...EMPTY_EASE, ...(await read($, ease)) }
  // mid-animation, start from where each bar stands, not where it was headed
  const from = Object.fromEntries(Object.keys(to).map(k => [k, eased(now, k, was[k] ?? 0)]))
  await update($, ease, () => ({ from, frame: 0 }))
  easeTimer ??= $.clock.every(EASE_MS, () => void easeTick($))
}

const easeTick = async ($: EngineInterface) => {
  const e = { ...EMPTY_EASE, ...(await read($, ease)) }
  if (!(e.frame < EASE_FRAMES)) {
    easeTimer?.cancel()
    easeTimer = undefined
    return
  }
  await update($, ease, x => ({ ...EMPTY_EASE, ...x, frame: x.frame + 1 }))
}

// ── alerts: a toast as each threshold is first crossed ──
const THRESHOLDS: Record<string, readonly number[]> = { context: [85] }
const RATE_THRESHOLDS = [80, 90] as const

/** The highest threshold `percent` has reached (0 for none). */
const reached = (percent: number, steps: readonly number[]) =>
  steps.reduce((top, step) => (percent >= step ? step : top), 0)

const checkAlerts = async ($: EngineInterface, u: Usage) => {
  const seen = { ...(await read($, alerts)) }
  const now = await $.clock.now()
  const items = [
    { kind: 'context', percent: u.contextPercent ?? 0, resetsAt: undefined as string | undefined },
    ...u.rateLimits.map(r => ({ kind: r.kind, percent: r.percentUsed, resetsAt: r.resetsAt })),
  ]
  for (const item of items) {
    const top = reached(item.percent, THRESHOLDS[item.kind] ?? RATE_THRESHOLDS)
    if (top > (seen[item.kind] ?? 0)) {
      const left = item.resetsAt ? Date.parse(item.resetsAt) - now : NaN
      $.ui.toast(
        item.kind === 'context'
          ? `⚠ Context ${item.percent}% full: compact it from the HUD or run /compact`
          : `⚠ ${limitName(item.kind)} limit at ${item.percent}%${Number.isFinite(left) ? `, resets in ${dur(left)}` : ''}`,
      )
    }
    // dropping back below (a window reset, a compaction) re-arms the alert
    seen[item.kind] = top
  }
  await update($, alerts, () => seen)
}

const compactNow = async ($: EngineInterface) => {
  await say($, 'Compacting the conversation…')
  try {
    const r = await $.session.compact()
    await say($, r.skip !== undefined ? `Not compacted: ${r.skip}` : 'Conversation compacted')
  } catch (err) {
    await say($, `Not compacted: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const updateSessions = ($: EngineInterface, fn: (s: Sessions) => Sessions) =>
  update($, sessions, s => fn({ ...EMPTY_SESSIONS, ...s }))

/**
 * Live sessions on this machine, then every session recorded for this project folder.
 * `quick` is the background refresh: no "loading" flash, and big transcripts are searched,
 * not read (see READ_LIMIT in sessions.ts).
 */
const refreshSessions = async ($: EngineInterface, mode: ReadMode = 'full') => {
  if (mode === 'full') await updateSessions($, s => ({ ...s, isLoading: true, error: undefined }))
  try {
    const [thisId, root] = await Promise.all([$.session.id(), $.session.root()])
    const [live, recent] = await Promise.all([readLive($, thisId), readRecent($, root, mode)])
    const fetchedAt = await $.clock.now()
    const project = root.split(/[\\/]/).filter(Boolean).pop() ?? root
    await updateSessions($, s => ({ ...s, live, recent, project, fetchedAt, isLoading: false, error: undefined }))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await updateSessions($, s => ({ ...s, isLoading: false, error }))
  }
}

/** How often the Sessions section re-reads while the pane is open: renames and /color show up. */
const POLL_MS = 20_000
let poll: Timer | undefined

const pollTick = async ($: EngineInterface) => {
  const isUp = (await $.ui.panes()).some(p => p.id === PANE)
  if (!isUp) {
    poll?.cancel()
    poll = undefined
    pin?.cancel()
    pin = undefined
    return
  }
  await refreshSessions($, 'quick')
}

/**
 * The pinned strip is placed at the scroll offset the pane was drawn at. A scroll the person
 * makes redraws the pane, but one the engine makes itself (following the end, a clamp) does
 * not, so while the pane sits scrolled a light timer redraws it to catch up.
 */
const PIN_MS = 1_000
let pin: Timer | undefined
/** The scroll offset of the last drawing; module state, written while drawing, read by the timer. */
let drawnOffset = 0

const pinTick = async ($: EngineInterface) => {
  if (drawnOffset <= 1) return
  const isUp = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE)
  if (isUp) await update($, nudge, n => n + 1)
}

const startPolling = ($: EngineInterface) => {
  if (!poll) poll = $.clock.every(POLL_MS, () => void pollTick($))
  if (!pin) pin = $.clock.every(PIN_MS, () => void pinTick($))
}

/** /color's names as the terminal draws them; the ones it has no name for as hex. */
const SESSION_COLORS: Record<string, Color> = {
  red: 'red',
  blue: 'blue',
  green: 'green',
  yellow: 'yellow',
  cyan: 'cyan',
  purple: 'magenta',
  magenta: 'magenta',
  orange: '#ff8700',
  pink: '#ff5fd7',
}

const sessionColor = (color: string | undefined): Color | undefined =>
  color === undefined ? undefined : (SESSION_COLORS[color] ?? color)

const resumeSession = async ($: EngineInterface, r: RecentSession) => {
  const { isFilled } = await $.prompt.fill({ text: `/resume ${r.id}`, mode: 'replace' })
  await say($, isFilled ? `Press Enter to resume "${r.title}"` : `Run: claude --resume ${r.id}`)
}

// ── session filter: words to match and the kind to show ──
const KIND_KEY = 'sessionKind'
const KINDS = [
  { key: 'all', label: 'all' },
  { key: 'typed', label: 'typed' },
  { key: 'headless', label: 'claude -p' },
] as const

/** Every word of the query, in any case, is in the session's title, id or one of its models. */
const matches = (query: string, ...fields: (string | undefined)[]) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = fields.filter(Boolean).join(' ').toLowerCase()
  return words.every(w => hay.includes(w))
}

const isKind = (kind: string, r: RecentSession) =>
  kind === 'typed' ? r.isHeadless !== true : kind === 'headless' ? r.isHeadless === true : true

const setKind = async ($: EngineInterface, kind: string) => {
  await updateSessions($, s => ({ ...s, kind, isShowingAll: false }))
  await $.store.set(KIND_KEY, kind).catch(() => undefined)
}

const loadKind = async ($: EngineInterface) => {
  const saved = await $.store.get(KIND_KEY).catch(() => undefined)
  if (typeof saved === 'string' && KINDS.some(k => k.key === saved)) await updateSessions($, s => ({ ...s, kind: saved }))
}

// ── pinned sessions: listed first, and clean up leaves them alone ──
const PIN_KEY = 'pinnedSessions'

const loadPinned = async ($: EngineInterface) => {
  const saved = await $.store.get(PIN_KEY).catch(() => undefined)
  if (Array.isArray(saved)) await updateSessions($, s => ({ ...s, pinned: saved.filter((v): v is string => typeof v === 'string') }))
}

const togglePin = async ($: EngineInterface, id: string) => {
  await updateSessions($, s => {
    const pinned = s.pinned ?? []
    return { ...s, pinned: pinned.includes(id) ? pinned.filter(p => p !== id) : [...pinned, id] }
  })
  const now = (await read($, sessions)).pinned ?? []
  await $.store.set(PIN_KEY, now).catch(() => undefined)
}

const messageSession = async ($: EngineInterface, to: LiveSession, text: string) => {
  if (!text.trim()) return
  const r = await $.session.send({ to: { sessionId: to.sessionId }, text })
  await updateSessions($, s => ({ ...s, messageTo: null }))
  await say($, r.isDelivered ? `Sent to ${to.name}` : `Not sent to ${to.name}: ${r.reason}`)
}

// ── motion: a frame counter that runs only while Claude works ──
const FRAME_MS = 200
/** A turn that sends no signal for this long is taken as over (an interrupt raises no event). */
const STALE_MS = 10 * 60_000
let ticker: Timer | undefined

const startWorking = async ($: EngineInterface, tool?: string) => {
  const now = await $.clock.now()
  await update($, activity, a => ({
    ...EMPTY_ACTIVITY,
    ...a,
    isBusy: true,
    since: a.isBusy ? a.since : now,
    lastSignalAt: now,
    lastTool: tool ?? a.lastTool,
  }))
  if (ticker) return
  ticker = $.clock.every(FRAME_MS, () => void tick($))
}

const stopWorking = async ($: EngineInterface) => {
  ticker?.cancel()
  ticker = undefined
  await update($, activity, a => ({ ...EMPTY_ACTIVITY, ...a, isBusy: false, since: undefined, lastTool: undefined }))
}

// ── stop: end the running turn, or a background agent ──
/** The id of the main conversation's running turn, from its `turn.start`. */
let runningTurn: string | undefined

const stopTurn = async ($: EngineInterface) => {
  const id = runningTurn
  if (id === undefined) {
    await stopWorking($)
    return say($, 'Nothing is running to stop')
  }
  runningTurn = undefined
  try {
    await $.turn.abort({ turnId: id })
    await stopWorking($)
    await say($, 'Stopped the running turn')
  } catch (err) {
    await say($, `Could not stop the turn: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const stopAgent = async ($: EngineInterface, a: AgentRow) => {
  try {
    const r = await $.tool.call({ tool: 'TaskStop', task_id: a.id })
    if (r.deny !== undefined || r.isError) throw new Error(r.deny ?? (textOf(r).slice(0, 120) || 'refused'))
    await syncAgents($)
    await say($, `Stopped ${a.type}: ${a.description}`)
  } catch (err) {
    await say($, `Could not stop ${a.type}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const tick = async ($: EngineInterface) => {
  const [a, now, panes] = await Promise.all([read($, activity), $.clock.now(), $.ui.panes().catch(() => [])])
  const isStale = now - (a.lastSignalAt ?? now) > STALE_MS
  if (!a.isBusy || isStale) return stopWorking($)
  // nothing to draw while the pane is closed: leave the frame where it is
  if (!panes.some(p => p.id === PANE)) return
  await update($, activity, x => ({ ...x, frame: x.frame + 1 }))
}

// ── theme ──
const THEME_KEY = 'theme'

const loadTheme = async ($: EngineInterface) => {
  const saved = await $.store.get(THEME_KEY).catch(() => undefined)
  if (typeof saved === 'string' && saved in PALETTES) await update($, theme, () => saved)
}

const setTheme = async ($: EngineInterface, name: string) => {
  await update($, theme, () => name)
  await $.store.set(THEME_KEY, name)
}

// ── quick actions ──
type QuickAction =
  | { key: string; label: string; hint: string; kind: 'compact' }
  | { key: string; label: string; hint: string; kind: 'fill'; text: string }
  | { key: string; label: string; hint: string; kind: 'send'; text: string }

/** Edit this list to change the Quick actions section, then run /reload-plugins. */
const QUICK: QuickAction[] = [
  { key: 'compact', label: 'compact', hint: 'free up context', kind: 'compact' },
  { key: 'clear', label: '/clear', hint: 'start over', kind: 'fill', text: '/clear' },
  { key: 'resume', label: '/resume', hint: 'pick up an old session', kind: 'fill', text: '/resume' },
  { key: 'rewind', label: '/rewind', hint: 'undo to an earlier turn', kind: 'fill', text: '/rewind' },
  { key: 'cost', label: '/cost', hint: 'what this session has spent', kind: 'fill', text: '/cost' },
  { key: 'context', label: '/context', hint: 'what fills the window', kind: 'fill', text: '/context' },
  { key: 'sum', label: 'summarize', hint: 'ask for a summary of the work so far', kind: 'send', text: 'Summarize what we have done in this session so far, in a few bullets.' },
  { key: 'next', label: 'what is left', hint: 'ask for the remaining steps', kind: 'send', text: 'List what is still left to do, most important first.' },
  { key: 'review', label: 'review changes', hint: 'ask for a review of the last edits', kind: 'send', text: 'Review the changes you made in this session for bugs and anything missed.' },
]

const runQuick = async ($: EngineInterface, a: QuickAction) => {
  if (a.kind === 'compact') return compactNow($)
  if (a.kind === 'send') {
    await $.prompt.submit({ text: a.text })
    return say($, `Sent: ${a.label}`)
  }
  const { isFilled } = await $.prompt.fill({ text: a.text, mode: 'replace' })
  return say($, isFilled ? `Press Enter to run ${a.text}` : `Run: ${a.text}`)
}

// ── calendar: sessions by the day they were last worked on ──
const pad2 = (n: number) => String(n).padStart(2, '0')
const dayKey = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
const monthKey = (ms: number) => dayKey(ms).slice(0, 7)
const shiftMonth = (key: string, by: number) => {
  const [y = 0, m = 1] = key.split('-').map(Number)
  const d = new Date(y, m - 1 + by, 1)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

const updateCalendar = ($: EngineInterface, fn: (c: Calendar) => Calendar) =>
  update($, calendar, c => fn({ ...EMPTY_CALENDAR, ...c }))

// ── clean up: delete the sessions with nothing in them ──
const updateCleanup = ($: EngineInterface, fn: (c: Cleanup) => Cleanup) =>
  update($, cleanup, c => fn({ ...EMPTY_CLEANUP, ...c }))

const askCleanup = async ($: EngineInterface) => {
  await refreshSessions($)
  const ses = { ...EMPTY_SESSIONS, ...(await read($, sessions)) }
  const [thisId, now] = await Promise.all([$.session.id(), $.clock.now()])
  const found = findCleanup(ses.recent, ses.live, now, ses.pinned ?? []).filter(f => f.session.id !== thisId)
  if (found.length === 0) {
    await updateCleanup($, () => EMPTY_CLEANUP)
    return say($, 'Nothing to clean up: no empty sessions or short claude -p runs')
  }
  await updateCleanup($, c => ({
    ...c,
    pending: found.map(f => f.session.id),
    picked: found.filter(f => f.isPicked).map(f => f.session.id),
    reasons: Object.fromEntries(found.map(f => [f.session.id, f.reason])),
  }))
}

const togglePick = ($: EngineInterface, id: string) =>
  updateCleanup($, c => {
    const picked = c.picked ?? c.pending ?? []
    return { ...c, picked: picked.includes(id) ? picked.filter(p => p !== id) : [...picked, id] }
  })

const runCleanup = async ($: EngineInterface) => {
  const c = { ...EMPTY_CLEANUP, ...(await read($, cleanup)) }
  // a state from before picking existed has no `picked`: everything offered was to go
  const ids = c.picked ?? c.pending ?? []
  if (ids.length === 0) return say($, 'Nothing ticked to delete')
  await updateCleanup($, x => ({ ...x, isRunning: true }))
  const root = await $.session.root()
  const pinned = { ...EMPTY_SESSIONS, ...(await read($, sessions)) }.pinned ?? []
  const gone = await deleteSessions($, root, ids, pinned)
  await updateCleanup($, () => EMPTY_CLEANUP)
  await refreshSessions($)
  await say($, gone === ids.length ? `Deleted ${gone} session${gone === 1 ? '' : 's'}` : `Deleted ${gone} of ${ids.length} sessions`)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'hud',
      description: 'Show model, effort, usage and agent workflows in a pane',
    })
    const model = await $.session.model()
    await updateMain($, m => (m.model ? m : { ...m, model }))
    await learnAlias($).catch(() => {})
    await loadFolded($)
    await loadTheme($)
    await loadKind($)
    await loadPinned($)
    await restoreUsage($)
    // a reload starts the module over with the pane still up: pick the polling back up
    const isUp = await $.ui
      .panes()
      .then(panes => panes.some(p => p.id === PANE))
      .catch(() => false)
    if (isUp) startPolling($)

    return next(e)
  })

  on('command.run', { command: 'hud' }, async $ => {
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE })
    void refreshCloud($)
    void refreshSessions($)
    void refreshAliases($).catch(() => {})
    startPolling($)

    return {
      text: isPlaced
        ? 'Session HUD opened.'
        : 'Session HUD is queued; it shows once the terminal has room for a pane.',
    }
  })

  // Every model request: its model, effort and what it cost, main loop or subagent.
  on('turn.step', async function* ($, e, next) {
    await startWorking($)
    const result = yield* next(e)
    const effort = e.effort === undefined ? undefined : String(e.effort)
    const u = result.usage
    const model = u?.model ?? e.model

    await updateMain($, m => ({
      ...m,
      ...(e.agentId === undefined
        ? { model, effort, steps: m.steps + 1, tokens: u ? add(m.tokens, u) : m.tokens }
        : {}),
      byModel: u ? { ...m.byModel, [model]: add(m.byModel[model] ?? ZERO, u) } : m.byModel,
    }))

    if (e.agentId === undefined) {
    } else {
      await patchAgent($, e.agentId, a => ({
        ...a,
        model,
        effort,
        steps: a.steps + 1,
        tokens: u ? add(a.tokens, u) : a.tokens,
      }))
    }

    return result
  })

  on('session.measure', async ($, e, next) => {
    const measured: Usage = {
      contextPercent: e.context.percent,
      contextTokens: e.context.tokens,
      window: e.context.window,
      rateLimits: e.rateLimits.map(r => ({
        kind: r.kind,
        percentUsed: r.percentUsed,
        resetsAt: r.resetsAt,
      })),
      costUsd: e.cost?.usd,
    }
    measured.measuredAt = await $.clock.now()
    await startEase($, await read($, usage), measured)
    await update($, usage, () => measured)
    await saveUsage($, measured)
    await checkAlerts($, measured)

    return next(e)
  })

  // Claude starts work: the pane's motion begins at the prompt, before the first request returns.
  on('prompt.submit', async ($, e, next) => {
    await startWorking($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // Model or effort changed outside the HUD: show it at once.
  on('command.run', { command: 'model' }, async ($, e, next) => {
    const result = await next(e)
    await syncConfig($)
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'effort' }, async ($, e, next) => {
    const result = await next(e)
    await syncConfig($)
    return result
  }).catch(($, e, next) => next(e))

  on('config.set', { key: 'model' }, async ($, e, next) => {
    const result = await next(e)
    await syncConfig($)
    return result
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (result.agentId === undefined) return result

    const row: AgentRow = {
      id: result.agentId,
      type: e.subagentType,
      description: e.description,
      status: 'running',
      model: result.model,
      parentId: e.parentAgentId,
      workflowRun: e.workflow?.runId,
      background: e.background,
      steps: 0,
      tokens: ZERO,
      tools: 0,
      startedAt: await $.clock.now(),
    }
    await update($, agents, list => [...list.filter(a => a.id !== row.id), row].slice(-100))

    return result
  }).catch(($, e, next) => next(e))

  // Artifacts this session publishes: keep each one's link for the Artifacts section.
  on('tool.call', { tool: PUBLISH_TOOLS }, async ($, e, next) => {
    const result = await next(e)
    const input = e as Record<string, unknown>
    // the built-in tool also lists, reads and uploads assets; the server's matched tools all publish
    const isPublish = e.tool !== 'Artifact' || ((input.action ?? 'publish') === 'publish' && !input.asset)
    const url = isPublish && !result.isError ? ARTIFACT_URL.exec(textOf(result))?.[0] : undefined
    if (url) {
      const title =
        (typeof input.title === 'string' && input.title) ||
        (typeof input.artifact_title === 'string' && input.artifact_title) ||
        (typeof input.file_path === 'string' && input.file_path.split(/[\\/]/).pop()?.replace(/\.(html|md)$/, '')) ||
        url
      const ref: ArtifactRef = { url, title, owner: 'session', updated: new Date(await $.clock.now()).toISOString().slice(0, 10) }
      await updateArtifacts($, a => ({ ...a, session: [ref, ...a.session.filter(s => s.url !== url)].slice(0, 30) }))
    }

    return result
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    if (next.origin.plugin === $.plugin.name) {
      // the HUD's own Artifact list/open calls are not the session's tool use
    } else if (e.agentId === undefined) {
      await updateMain($, m => ({ ...m, tools: { ...m.tools, [e.tool]: (m.tools[e.tool] ?? 0) + 1 } }))
      await startWorking($, e.tool)
    } else {
      const id = e.agentId
      await patchAgent($, id, a => ({ ...a, tools: a.tools + 1, lastTool: e.tool }))
      await startWorking($, e.tool)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // The main conversation's turn id, for the stop button.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) runningTurn = e.turnId
    return next(e)
  }).catch(($, e, next) => next(e))

  // The person pressed Esc or Ctrl+C: the pane stops moving at once.
  on('session.stop', async ($, e, next) => {
    runningTurn = undefined
    await stopWorking($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      runningTurn = undefined
      await stopWorking($)
      await updateMain($, m => ({
        ...m,
        turns: m.turns + 1,
        lastTurnMs: e.durationMs,
        totalTurnMs: m.totalTurnMs + e.durationMs,
      }))
    }
    await syncAgents($)

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    P = paletteOf(await read($, theme))
    const elements = $.ui.resolve(e)
    const { Box, Text, Button } = elements
    // Input is not in every surface's table (mobile has none): no message box there
    const Input = 'Input' in elements ? elements.Input : undefined
    const m = await readMain($)
    const arts: Artifacts = { ...EMPTY_ARTIFACTS, ...(await read($, artifacts)) }
    const said = await read($, notice)
    const ses: Sessions = { ...EMPTY_SESSIONS, ...(await read($, sessions)) }
    const modelRow = (await $.config.list()).find(r => r.key === 'model')
    const modelChoice = typeof modelRow?.value === 'string' ? modelRow.value : undefined
    const modelOptions = modelChoices(modelRow?.options ?? [])
    const resolved = await aliasIds($)
    const settings = (await $.settings.read().catch(() => ({}))) as { modelSettings?: object; availableModels?: unknown }
    const allowed = Array.isArray(settings.availableModels) ? settings.availableModels.filter(v => typeof v === 'string') : []
    const versions = otherVersions(
      [
        ...Object.keys(settings.modelSettings ?? {}),
        ...(allowed as string[]),
        ...Object.values(resolved),
        ...Object.keys(m.byModel),
        ...ses.recent.flatMap(r => r.models),
      ],
      modelOptions.map(o => choiceName(o, resolved[baseModel(o)])),
      modelChoice && baseModel(modelChoice),
    )
    const checked = await lastCheck($)
    const isAuto = await isAutoCheck($)
    const u = await read($, usage)
    const list = await read($, agents)
    const act: Activity = { ...EMPTY_ACTIVITY, ...(await read($, activity)) }
    const cal: Calendar = { ...EMPTY_CALENDAR, ...(await read($, calendar)) }
    const clean: Cleanup = { ...EMPTY_CLEANUP, ...(await read($, cleanup)) }
    const themeName = await read($, theme)
    const motion: Ease = { ...EMPTY_EASE, ...(await read($, ease)) }
    const isShowingDone = await read($, showDone)
    await read($, nudge)
    const now = await $.clock.now()
    const spin = SPINNER[act.frame % SPINNER.length] ?? '●'
    const { startedAt } = await $.session.usage()
    const cols = e.props.bodyColumns || e.viewport?.columns || 60
    const width = Math.max(10, Math.min(36, cols - LABEL - 24))

    // ── building blocks ──
    const shut = new Set(await read($, folded))
    /** A section: its header folds it (press it); folded, `summary` stands in for the body. */
    const section = (key: string, title: string, color: Color, body: RenderChildren[], aside?: string, summary?: string) => {
      const isFolded = shut.has(key)
      const side = isFolded ? (summary ?? aside) : aside
      return (
        <Box key={key} flexDirection="column">
          <Box>
            <Button key={`fold:${key}`} plain onPress={() => void toggleFold($, key)}>
              <Text color={color} bold>
                {isFolded ? '▸' : '▾'} {title}
              </Text>
            </Button>
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="truncate-end">
                {side && <Text dimColor={!isFolded}>  {side}</Text>}
                <Text color={C.rule}> {'─'.repeat(Math.max(0, cols - title.length - (side ? side.length + 2 : 0) - 6))}</Text>
              </Text>
            </Box>
          </Box>
          {!isFolded && (
            <Box flexDirection="column" paddingLeft={2} marginTop={1}>
              {body}
            </Box>
          )}
        </Box>
      )
    }

    const row = (key: string, label: string, value: RenderChildren) => (
      <Box key={key}>
        <Box width={LABEL} flexShrink={0}>
          <Text dimColor>{label}</Text>
        </Box>
        <Text wrap="truncate-end">{value}</Text>
      </Box>
    )

    const isEasing = motion.frame < EASE_FRAMES
    const meter = (key: string, label: string, percent: number, extra?: RenderChildren) => {
      const shown = eased(motion, key, percent)
      const [full, rest] = bar(shown, width)
      // crossing into another tone (70%, 90%) lights the figure up while the bar moves
      const from = motion.from[key]
      const isCrossing = isEasing && from !== undefined && tone(from) !== tone(percent)
      return row(
        key,
        label,
        <Text>
          <Text color={tone(shown)}>{full}</Text>
          <Text color={C.rule}>{rest}</Text>
          <Text color={tone(shown)} bold inverse={isCrossing && motion.frame % 2 === 0}>{` ${String(Math.round(shown)).padStart(3)}%`}</Text>
          {extra}
        </Text>,
      )
    }

    const sep = <Text color={C.rule}>  │  </Text>

    // ── Configuration ──
    const effort = effortOf(m.effort)
    const elapsed = now - startedAt
    const configBody = [
      row(
        'model',
        'model',
        <Text>
          <Text color={modelColor(m.model)} bold>{short(m.model || '…')}</Text>
          {sep}
          <Text dimColor>effort </Text>
          <Text color={effort?.color ?? 'inactive'} bold>{effort?.short ?? 'n/a'}</Text>
          {modelChoice && <Text dimColor>{`  (setting: ${modelChoice})`}</Text>}
        </Text>,
      ),
      ...(modelOptions.length > 0
        ? [
            <Box key="pick-model" marginTop={1}>
              <Box width={LABEL} flexShrink={0}>
                <Text dimColor>set model</Text>
              </Box>
              <Box flexWrap="wrap" columnGap={1}>
                {modelOptions.map(opt => (
                  <Button
                    key={`model:${opt}`}
                    label={choiceName(opt, resolved[baseModel(opt)])}
                    variant={opt === modelChoice ? 'primary' : undefined}
                    dimColor={opt !== modelChoice}
                    onPress={() => void setModel($, opt)}
                  />
                ))}
              </Box>
            </Box>,
          ]
        : []),
      ...(versions.length > 0
        ? [
            <Box key="pick-version">
              <Box width={LABEL} flexShrink={0}>
                <Text dimColor>versions</Text>
              </Box>
              <Box flexWrap="wrap" columnGap={1}>
                {versions.map(id => (
                  <Button
                    key={`version:${id}`}
                    label={fullName(id)}
                    variant={id === modelChoice ? 'primary' : undefined}
                    dimColor={id !== modelChoice}
                    onPress={() => void setVersion($, id)}
                  />
                ))}
              </Box>
            </Box>,
          ]
        : []),
      ...(modelOptions.length > 0
        ? [
            <Box key="model-check">
              <Box width={LABEL} flexShrink={0}>
                <Text dimColor>models</Text>
              </Box>
              <Box flexWrap="wrap" columnGap={1}>
                <Text dimColor>{checked ? `checked ${dur(Math.max(0, now - checked.at))} ago` : 'not checked yet'}</Text>
                <Button key="models-refresh" label="refresh" onPress={() => void refreshAliases($, true)} />
                <Button key="models-auto" label={`daily check: ${isAuto ? 'on' : 'off'}`} dimColor={!isAuto} onPress={() => void toggleAutoCheck($)} />
              </Box>
            </Box>,
          ]
        : []),
      <Box key="pick-effort" marginBottom={1}>
        <Box width={LABEL} flexShrink={0}>
          <Text dimColor>set effort</Text>
        </Box>
        <Box flexWrap="wrap" columnGap={1}>
          {EFFORT_LEVELS.map(level => (
            <Button
              key={`effort:${level}`}
              label={EFFORT[level]?.short ?? level}
              variant={level === m.effort ? 'primary' : undefined}
              dimColor={level !== m.effort}
              onPress={() => void setEffort($, level)}
            />
          ))}
        </Box>
      </Box>,
      <Box key="pick-theme" marginBottom={1}>
        <Box width={LABEL} flexShrink={0}>
          <Text dimColor>theme</Text>
        </Box>
        <Box flexWrap="wrap" columnGap={1}>
          {THEME_NAMES.map(name => (
            <Button
              key={`theme:${name}`}
              label={PALETTES[name]?.label ?? name}
              variant={name === themeName ? 'primary' : undefined}
              dimColor={name !== themeName}
              onPress={() => void setTheme($, name)}
            />
          ))}
        </Box>
      </Box>,
      ...(said ? [row('notice', '', <Text color="suggestion">↳ {said}</Text>)] : []),
    ]

    // ── Limits ──
    const limitsBody: RenderChildren[] = [
      <Box key="usage-head" columnGap={2}>
        <Text dimColor>
          {u?.isRefreshing
            ? 'refreshing…'
            : u?.measuredAt !== undefined
              ? `${u.isRestored ? 'restored from last session, ' : ''}measured ${dur(now - u.measuredAt)} ago`
              : 'not measured yet'}
        </Text>
        <Button key="usage-refresh" label="refresh" hotkey="u" dimColor onPress={() => void refreshUsage($)} />
      </Box>,
    ]
    if (u === null) {
      limitsBody.push(<Text key="none" dimColor>No measurement yet: it arrives after the first turn.</Text>)
    } else {
      limitsBody.push(
        meter(
          'ctx',
          'context',
          u.contextPercent ?? 0,
          <Text dimColor>{`  ${fmt(u.contextTokens ?? 0)} / ${fmt(u.window)}`}</Text>,
        ),
      )
      if ((u.contextPercent ?? 0) >= (THRESHOLDS.context?.[0] ?? 85)) {
        limitsBody.push(
          <Box key="compact-row" columnGap={2}>
            <Box width={LABEL} flexShrink={0}>
              <Text> </Text>
            </Box>
            <Text color="warning">context nearly full</Text>
            <Button key="compact" label="compact now" hotkey="c" variant="primary" onPress={() => void compactNow($)} />
          </Box>,
        )
      }
      for (const r of u.rateLimits) {
        const left = r.resetsAt ? Date.parse(r.resetsAt) - now : NaN
        limitsBody.push(
          meter(
            r.kind,
            limitName(r.kind),
            r.percentUsed,
            Number.isFinite(left) && <Text color={C.time}>{`  ↻ ${dur(left)}`}</Text>,
          ),
        )
      }
      if (u.costUsd !== undefined) {
        const perHour = elapsed > 60_000 ? u.costUsd / (elapsed / 3_600_000) : undefined
        limitsBody.push(
          row(
            'cost',
            'cost',
            <Text>
              <Text color={C.cost} bold>${u.costUsd.toFixed(2)}</Text>
              {perHour !== undefined && <Text dimColor>{`  ≈ $${perHour.toFixed(2)}/h`}</Text>}
              {m.turns > 0 && <Text dimColor>{`  ·  $${(u.costUsd / m.turns).toFixed(3)}/turn`}</Text>}
            </Text>,
          ),
        )
      }
    }

    // What a folded Usage or Configuration header shows in place of its body.
    const usageSummary =
      u === null
        ? undefined
        : [
            `ctx ${u.contextPercent ?? 0}%`,
            ...u.rateLimits.map(r => `${limitName(r.kind)} ${r.percentUsed}%`),
            ...(u.costUsd !== undefined ? [`$${u.costUsd.toFixed(2)}`] : []),
          ].join(' · ')
    const configSummary = [short(m.model || '…'), effortOf(m.effort)?.short].filter(Boolean).join(' · ')

    // ── Tokens ──
    const t = m.tokens
    const hit = promptSide(t) > 0 ? Math.round((t.cacheRead / promptSide(t)) * 100) : undefined
    const models = Object.entries(m.byModel).sort((a, b) => total(b[1]) - total(a[1]))
    const allTokens = models.reduce((s, [, v]) => s + total(v), 0)
    const subTokens = list.reduce((s, a) => s + total(a.tokens), 0)
    const tokensBody = [
      row(
        'io',
        'main',
        <Text>
          <Text color={C.input}>↑ {fmt(t.input)}</Text>
          <Text dimColor> in</Text>
          {sep}
          <Text color={C.output}>↓ {fmt(t.output)}</Text>
          <Text dimColor> out</Text>
        </Text>,
      ),
      row(
        'cache',
        'cache',
        <Text>
          <Text color={C.cacheRead}>⟲ {fmt(t.cacheRead)}</Text>
          <Text dimColor> read</Text>
          {sep}
          <Text color={C.cacheWrite}>✎ {fmt(t.cacheWrite)}</Text>
          <Text dimColor> write</Text>
          {hit !== undefined && (
            <Text>
              {sep}
              <Text color={tone(100 - hit)}>{hit}%</Text>
              <Text dimColor> hit</Text>
            </Text>
          )}
        </Text>,
      ),
      ...(subTokens > 0
        ? [row('sub', 'subagents', <Text><Text color={C.workflow}>{fmt(subTokens)}</Text><Text dimColor> tokens</Text></Text>)]
        : []),
      ...models.map(([id, v]) => {
        const share = allTokens > 0 ? Math.round((total(v) / allTokens) * 100) : 0
        const [full, rest] = bar(share, Math.min(12, width))
        return row(
          `m:${id}`,
          short(id).slice(0, LABEL - 1),
          <Text>
            <Text color={modelColor(id)}>{full}</Text>
            <Text color={C.rule}>{rest}</Text>
            <Text color={modelColor(id)}>{` ${fmt(total(v))}`}</Text>
            <Text dimColor>{` (${share}%) · ↓${fmt(v.output)}`}</Text>
          </Text>,
        )
      }),
    ]

    // ── Tools ──
    const tools = Object.entries(m.tools).sort((a, b) => b[1] - a[1])
    const toolCount = tools.reduce((s, [, n]) => s + n, 0)
    const toolsBody =
      tools.length === 0
        ? [<Text key="none" dimColor>No tool calls yet.</Text>]
        : [
            <Box key="tools" flexWrap="wrap" columnGap={2}>
              {tools.slice(0, 12).map(([name, n]) => (
                <Text key={name}>
                  <Text color={C.tool}>{name}</Text>
                  <Text dimColor> ×</Text>
                  <Text bold>{n}</Text>
                </Text>
              ))}
            </Box>,
          ]

    // ── Agents ──
    const ids = new Set(list.map(a => a.id))
    const children = (parent?: string) =>
      list.filter(a => (parent === undefined ? !a.parentId || !ids.has(a.parentId) : a.parentId === parent))

    /** Just finished: the row stays lit for FLASH_MS. */
    const isFresh = (a: AgentRow) => a.endedAt !== undefined && now - a.endedAt < FLASH_MS
    const hasLiveBelow = (a: AgentRow): boolean => list.some(c => c.parentId === a.id && (!DONE.has(c.status) || hasLiveBelow(c)))
    /** Finished well, flash over, nothing under it still running: folded away unless asked for. */
    const isQuiet = (a: AgentRow) => a.status === 'completed' && !isFresh(a) && !hasLiveBelow(a)
    const isShown = (a: AgentRow) => isShowingDone || !isQuiet(a)

    const agentLine = (a: AgentRow, depth: number) => {
      const isDone = DONE.has(a.status)
      const isBad = a.status === 'failed' || a.status === 'killed'
      const isLit = isDone && isFresh(a)
      const mark = isDone ? (isBad ? '✗' : '✓') : a.status === 'running' ? spin : '◌'
      const markColor: Color = isBad ? P.bad : isDone ? P.good : P.pulse
      const pad = '  '.repeat(depth)
      const ae = effortOf(a.effort)
      // only a background agent is a task of its own; a foreground one ends with the turn (stop above)
      const canStop = a.background && !isDone

      return (
        <Box key={a.id} flexDirection="column" marginBottom={1}>
          <Box columnGap={1}>
          <Box flexGrow={1} flexShrink={1}>
          <Text wrap="truncate-end">
            {pad}
            <Text color={markColor} inverse={isLit} bold={isLit}>{isLit ? ` ${mark} ` : `${mark} `}</Text>
            {isLit && <Text> </Text>}
            <Text color={agentColor(a.type)} bold>{a.type}</Text>
            {a.background && <Text dimColor> bg</Text>}
            <Text dimColor>  </Text>
            <Text dimColor={isDone && !isLit}>{a.description}</Text>
            {isLit && <Text color={isBad ? P.bad : P.good} bold>{isBad ? `  ${a.status}` : '  done'}</Text>}
          </Text>
          </Box>
          {canStop && <Button key={`agent-stop:${a.id}`} label="stop" dimColor onPress={() => void stopAgent($, a)} />}
          </Box>
          <Text wrap="truncate-end">
            {pad}
            {'    '}
            {a.model && <Text color={modelColor(a.model)}>{short(a.model)}</Text>}
            {ae && <Text color={ae.color}> {ae.short}</Text>}
            <Text color={C.rule}> · </Text>
            <Text color={C.time}>{dur((a.endedAt ?? now) - a.startedAt)}</Text>
            <Text color={C.rule}> · </Text>
            <Text dimColor>{a.steps} req</Text>
            <Text color={C.rule}> · </Text>
            <Text color={C.tool}>{a.tools} tools</Text>
            <Text color={C.rule}> · </Text>
            <Text color={C.input}>↑{fmt(promptSide(a.tokens))}</Text>
            <Text color={C.output}> ↓{fmt(a.tokens.output)}</Text>
            {!isDone && a.lastTool && (
              <Text>
                <Text color={C.rule}> · </Text>
                <Text color={C.tool}>▸ {a.lastTool}</Text>
              </Text>
            )}
            {isDone && <Text dimColor> · {a.status}</Text>}
          </Text>
        </Box>
      )
    }

    const branch = (a: AgentRow, depth: number): ReturnType<typeof agentLine>[] =>
      isShown(a) ? [agentLine(a, depth), ...children(a.id).flatMap(c => branch(c, depth + 1))] : []
    const foldedCount = list.filter(isQuiet).length

    const roots = children(undefined)
    const runs = [...new Set(roots.map(a => a.workflowRun).filter(Boolean))] as string[]
    const running = list.filter(a => !DONE.has(a.status)).length
    const failed = list.filter(a => a.status === 'failed' || a.status === 'killed').length
    const done = list.length - running - failed

    const agentsBody =
      list.length === 0
        ? [<Text key="none" dimColor>No subagents yet.</Text>]
        : [
            <Text key="sum">
              <Text color="claude">● {running} running</Text>
              {sep}
              <Text color="success">✓ {done} done</Text>
              {sep}
              <Text color={failed ? 'error' : 'inactive'}>✗ {failed} failed</Text>
              {runs.length > 0 && (
                <Text>
                  {sep}
                  <Text color={C.workflow}>⧉ {runs.length} workflows</Text>
                </Text>
              )}
            </Text>,
            <Box key="gap" height={1} />,
            ...roots.filter(a => !a.workflowRun).flatMap(a => branch(a, 0)),
            ...(foldedCount > 0
              ? [
                  <Box key="agents-done-row" columnGap={2} marginBottom={1}>
                    <Text color={P.good} dimColor={!isShowingDone}>
                      {isShowingDone ? `✓ showing ${foldedCount} finished` : `✓ ${foldedCount} finished, folded`}
                    </Text>
                    <Button
                      key="agents-done"
                      label={isShowingDone ? 'fold them' : 'show'}
                      dimColor
                      onPress={() => void update($, showDone, v => !v)}
                    />
                  </Box>,
                ]
              : []),
            ...runs.map(run => {
              const members = roots.filter(a => a.workflowRun === run)
              const live = members.filter(a => !DONE.has(a.status)).length
              if (!isShowingDone && members.every(isQuiet)) return null
              return (
                <Box key={run} flexDirection="column">
                  <Text>
                    <Text color={C.workflow} bold>⧉ workflow {run.slice(0, 8)}</Text>
                    <Text dimColor>{`  ${members.length} agents · ${live} live`}</Text>
                  </Text>
                  {members.flatMap(a => branch(a, 1))}
                </Box>
              )
            }),
          ]

    // ── Artifacts ──
    const artifactLine = (a: ArtifactRef) => (
      <Box key={`a:${a.owner}:${a.url}`} columnGap={1}>
        <Box flexGrow={1} flexShrink={1}>
          <Text wrap="truncate-end">
            <Text color={a.owner === 'session' ? 'claude' : a.owner === 'mine' ? 'ide' : 'merged'}>◇ </Text>
            <Text bold>{a.title}</Text>
            {a.updated && <Text dimColor>{`  ${a.updated}`}</Text>}
            {a.owner === 'shared' && <Text color="merged"> shared</Text>}
          </Text>
        </Box>
        <Button key={`open:${a.owner}:${a.url}`} label="open" dimColor onPress={() => void openArtifact($, a.url)} />
        <Button key={`review:${a.owner}:${a.url}`} label="review" onPress={() => void reviewArtifact($, a)} />
      </Box>
    )

    const sessionUrls = new Set(arts.session.map(a => a.url))
    const cloudOnly = arts.cloud.filter(a => !sessionUrls.has(a.url))
    const artifactsBody: RenderChildren[] = [
      <Box key="art-session" flexDirection="column" marginBottom={1}>
        <Text color="claude">this session</Text>
        {arts.session.length === 0 ? (
          <Text dimColor>  nothing published yet</Text>
        ) : (
          arts.session.map(artifactLine)
        )}
      </Box>,
      <Box key="art-cloud" flexDirection="column">
        <Box columnGap={2}>
          <Text color="ide">claude.ai</Text>
          <Text dimColor>
            {arts.isLoading
              ? 'loading…'
              : arts.fetchedAt !== undefined
                ? `fetched ${dur(now - arts.fetchedAt)} ago`
                : 'not fetched'}
          </Text>
          <Button key="art-refresh" label="refresh" hotkey="r" dimColor onPress={() => void refreshCloud($)} />
        </Box>
        {arts.error && <Text color="error">  {arts.error}</Text>}
        {!arts.error && arts.fetchedAt !== undefined && cloudOnly.length === 0 && (
          <Text dimColor>  no other artifacts</Text>
        )}
        {cloudOnly.map(artifactLine)}
      </Box>,
    ]

    // ── Sessions ──
    const liveIds = new Set(ses.live.map(l => l.sessionId))
    const statusColor = (status: string): Color =>
      status === 'busy' ? P.warn : status === 'idle' ? P.good : status === 'waiting' ? 'permission' : 'inactive'

    const pins = new Set(ses.pinned ?? [])
    const liveLine = (l: LiveSession) => (
      <Box key={`live:${l.sessionId}`} flexDirection="column">
        <Box columnGap={1}>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="truncate-end">
              <Text color={statusColor(l.status)}>{l.status === 'busy' ? spin : '●'} </Text>
              {pins.has(l.sessionId) && <Text color={P.warn}>★ </Text>}
              <Text color={sessionColor(l.color) ?? (l.isThis ? 'claude' : 'ide')} bold>{l.name}</Text>
              {l.isThis && <Text color="claude"> this</Text>}
              <Text color={statusColor(l.status)}>{`  ${l.status}`}</Text>
              {l.kind && l.kind !== 'interactive' && <Text dimColor>{` ${l.kind}`}</Text>}
              <Text dimColor>{`  ${l.cwd}`}</Text>
            </Text>
          </Box>
          <Box width={8} flexShrink={0}>
            <Text color={C.time}>{dur(now - l.startedAt)}</Text>
          </Box>
          <Button
            key={`pin:${l.sessionId}`}
            label={pins.has(l.sessionId) ? 'unpin' : 'pin'}
            dimColor={!pins.has(l.sessionId)}
            onPress={() => void togglePin($, l.sessionId)}
          />
          {!l.isThis && Input && (
            <Button
              key={`msg:${l.sessionId}`}
              label={ses.messageTo === l.sessionId ? 'cancel' : 'msg'}
              dimColor
              onPress={() =>
                void updateSessions($, s => ({ ...s, messageTo: s.messageTo === l.sessionId ? null : l.sessionId }))
              }
            />
          )}
        </Box>
        {ses.messageTo === l.sessionId && Input && (
          <Box paddingLeft={2}>
            <Input
              key={`msg-input:${l.sessionId}`}
              placeholder={`message to ${l.name}`}
              submitLabel="send"
              autoFocus
              onSubmit={(text: string) => void messageSession($, l, text)}
            />
          </Box>
        )}
      </Box>
    )

    const recentLine = (r: RecentSession) => {
      const isThis = ses.live.some(l => l.isThis && l.sessionId === r.id)
      const isLive = liveIds.has(r.id)
      return (
        <Box key={`recent:${r.id}`} columnGap={1}>
          <Box flexGrow={1} flexShrink={1}>
            <Text wrap="truncate-end">
              {pins.has(r.id) && <Text color={P.warn}>★ </Text>}
              <Text color={sessionColor(r.color) ?? (isThis ? 'claude' : isLive ? 'success' : 'subtle')}>{isThis ? '◆ ' : isLive ? '● ' : '◇ '}</Text>
              <Text
                bold={r.titleSource === 'custom'}
                color={sessionColor(r.color)}
                dimColor={r.titleSource === 'none'}
                italic={r.titleSource === 'prompt'}
              >
                {r.title}
              </Text>
              {isThis && <Text color="claude"> this</Text>}
              {r.isHeadless && <Text color={C.rule}> -p</Text>}
              {r.prompts !== undefined && <Text dimColor>{`  ${r.prompts} prompt${r.prompts === 1 ? '' : 's'}`}</Text>}
            </Text>
          </Box>
          <Box width={9} flexShrink={0}>
            <Text color={C.time}>{`${dur(now - r.mtimeMs)} ago`.replace(/^0s ago$/, 'now')}</Text>
          </Box>
          <Box width={7} flexShrink={0}>
            <Text color={C.cost}>{r.costUsd === undefined ? '' : `$${r.costUsd.toFixed(2)}`}</Text>
          </Box>
          <Box width={13} flexShrink={0}>
            {r.linesAdded !== undefined ? (
              <Text>
                <Text color="diffAdded">{`+${r.linesAdded}`}</Text>
                <Text color="diffRemoved">{` −${r.linesRemoved ?? 0}`}</Text>
              </Text>
            ) : (
              <Text> </Text>
            )}
          </Box>
          <Button
            key={`pin:${r.id}`}
            label={pins.has(r.id) ? 'unpin' : 'pin'}
            dimColor={!pins.has(r.id)}
            onPress={() => void togglePin($, r.id)}
          />
          {isThis ? (
            <Box width={8} flexShrink={0}>
              <Text> </Text>
            </Box>
          ) : (
            <Button key={`resume:${r.id}`} label="resume" dimColor={isLive} onPress={() => void resumeSession($, r)} />
          )}
        </Box>
      )
    }

    const query = ses.query ?? ''
    const kind = ses.kind ?? 'all'
    const isFiltering = query.trim() !== '' || kind !== 'all'
    const kindCount = (k: string) => ses.recent.filter(r => isKind(k, r)).length
    const pinFirst = <T,>(id: (x: T) => string) => (a: T, b: T) => Number(pins.has(id(b))) - Number(pins.has(id(a)))
    const liveShown = ses.live.filter(l => matches(query, l.name, l.sessionId, l.cwd)).sort(pinFirst(l => l.sessionId))
    const filtered = ses.recent.filter(r => isKind(kind, r) && matches(query, r.title, r.id, ...r.models)).sort(pinFirst(r => r.id))
    // pinned sessions always show; the first RECENT_FIRST others follow
    const unpinned = filtered.filter(r => !pins.has(r.id))
    const shown = ses.isShowingAll ? filtered : [...filtered.filter(r => pins.has(r.id)), ...unpinned.slice(0, RECENT_FIRST)]
    const projectCost = ses.recent.reduce((s, r) => s + (r.costUsd ?? 0), 0)
    const sessionsBody: RenderChildren[] = [
      <Box key="ses-head" columnGap={2}>
        <Text dimColor>
          {ses.isLoading
            ? 'loading…'
            : ses.fetchedAt !== undefined
              ? `read ${dur(now - ses.fetchedAt)} ago`
              : 'not read yet'}
        </Text>
        <Button key="ses-refresh" label="refresh" hotkey="s" dimColor onPress={() => void refreshSessions($)} />
        <Button key="ses-cleanup" label="clean up" dimColor onPress={() => void askCleanup($)} />
      </Box>,
      <Box key="ses-filter-row" columnGap={1} flexWrap="wrap">
        <Box width={LABEL - 2} flexShrink={0}>
          <Text dimColor>filter</Text>
        </Box>
        {Input && (
          <Box width={Math.max(16, Math.min(32, cols - 50))} flexShrink={1}>
            <Input
              key="ses-filter"
              placeholder="title, id or model"
              value={query}
              submitLabel="filter"
              onInput={(text: string) => void updateSessions($, s => ({ ...s, query: text, isShowingAll: false }))}
              onSubmit={(text: string) => void updateSessions($, s => ({ ...s, query: text, isShowingAll: false }))}
            />
          </Box>
        )}
        {KINDS.map(k => (
          <Button
            key={`ses-kind:${k.key}`}
            label={`${k.label} ${kindCount(k.key)}`}
            variant={k.key === kind ? 'primary' : undefined}
            dimColor={k.key !== kind}
            onPress={() => void setKind($, k.key)}
          />
        ))}
        {isFiltering && (
          <Button
            key="ses-filter-clear"
            label="clear"
            dimColor
            onPress={() => void (async () => {
              await updateSessions($, s => ({ ...s, query: '' }))
              await setKind($, 'all')
            })()}
          />
        )}
      </Box>,
      ...(clean.pending !== null
        ? (() => {
            const picked = new Set(clean.picked ?? clean.pending)
            const byId = new Map(ses.recent.map(r => [r.id, r]))
            return [
              <Box key="ses-confirm" flexDirection="column" borderStyle="round" borderColor={P.warn} paddingX={1}>
                <Text color={P.warn} bold>
                  {clean.isRunning
                    ? `${spin} deleting…`
                    : `Delete ${picked.size} of ${clean.pending.length} session${clean.pending.length === 1 ? '' : 's'}? (press a row to tick or untick it)`}
                </Text>
                {clean.pending.map(id => {
                  const r = byId.get(id)
                  const isOn = picked.has(id)
                  return (
                    <Button key={`ses-pick:${id}`} plain onPress={() => void togglePick($, id)}>
                      <Text wrap="truncate-end" dimColor={!isOn}>
                        <Text color={isOn ? P.bad : C.rule}>{isOn ? '[x] ' : '[ ] '}</Text>
                        <Text>{r?.title ?? id.slice(0, 8)}</Text>
                        <Text color={C.time}>{`  ${clean.reasons?.[id] ?? 'empty'}`}</Text>
                        {r && <Text dimColor>{`  ${dur(now - r.mtimeMs)} ago · ${Math.max(1, Math.round(r.sizeBytes / 1024))} KB`}</Text>}
                      </Text>
                    </Button>
                  )
                })}
                {!clean.isRunning && (
                  <Box columnGap={1} marginTop={1}>
                    <Button key="ses-cleanup-yes" label={`delete ${picked.size}`} variant="primary" onPress={() => void runCleanup($)} />
                    <Button key="ses-cleanup-no" label="cancel" dimColor onPress={() => void updateCleanup($, () => EMPTY_CLEANUP)} />
                  </Box>
                )}
              </Box>,
            ]
          })()
        : []),
      ...(ses.error ? [<Text key="ses-err" color="error">{ses.error}</Text>] : []),
      <Box key="ses-live" flexDirection="column" marginTop={1}>
        <Text color="success">live</Text>
        {ses.live.length === 0 ? (
          <Text dimColor>  none found</Text>
        ) : liveShown.length === 0 ? (
          <Text dimColor>{`  none match "${query.trim()}"`}</Text>
        ) : (
          liveShown.map(liveLine)
        )}
      </Box>,
      <Box key="ses-recent" flexDirection="column" marginTop={1}>
        <Text>
          <Text color="ide">recent</Text>
          <Text dimColor>{`  in ${ses.project || 'this folder'}`}</Text>
          {projectCost > 0 && <Text color={C.cost}>{`  $${projectCost.toFixed(2)} total`}</Text>}
          {pins.size > 0 && <Text color={P.warn}>{`  ★ ${pins.size} pinned`}</Text>}
          {isFiltering && <Text color={P.heads.sessions}>{`  ${filtered.length} of ${ses.recent.length} match`}</Text>}
        </Text>
        {ses.fetchedAt !== undefined && ses.recent.length === 0 && <Text dimColor>  no sessions recorded</Text>}
        {ses.recent.length > 0 && filtered.length === 0 && <Text dimColor>  no session matches the filter</Text>}
        {shown.map(recentLine)}
        {unpinned.length > RECENT_FIRST && (
          <Box marginTop={1}>
            <Button
              key="ses-all"
              label={ses.isShowingAll ? 'show fewer' : `show all ${filtered.length}`}
              dimColor
              onPress={() => void updateSessions($, s => ({ ...s, isShowingAll: !s.isShowingAll }))}
            />
          </Box>
        )}
      </Box>,
    ]

    // ── Summary strip: what Claude is doing, and the figures that matter, pinned while scrolled ──
    type Seg = { text: string; color?: Color; bold?: boolean; dim?: boolean }
    const stripWidth = Math.max(10, cols - 2)
    const line = (key: string, segs: Seg[], width = stripWidth) => {
      const used = segs.reduce((n, g) => n + [...g.text].length, 0)
      return (
        <Text key={key} wrap="truncate-end">
          {segs.map((g, i) => (
            <Text key={`s${i}`} color={g.color} bold={g.bold} dimColor={g.dim}>
              {g.text}
            </Text>
          ))}
          {/* trailing blanks paint over what the pinned copy covers */}
          <Text>{' '.repeat(Math.max(0, width - used))}</Text>
        </Text>
      )
    }
    const [pre, head, post] = sweep(act.frame, 14)
    const activityLine: Seg[] = act.isBusy
      ? [
          { text: `${spin} working`, color: P.pulse, bold: true },
          { text: `  ${pre}`, color: P.trail },
          { text: head, color: P.pulse, bold: true },
          { text: post, color: P.trail },
          { text: `  ${act.lastTool ? `${act.lastTool} · ` : ''}${dur(now - (act.since ?? now))}`, dim: true },
        ]
      : [{ text: `◌ idle${m.lastTurnMs !== undefined ? ` · last turn ${dur(m.lastTurnMs)}` : ''}`, dim: true }]
    const bar5 = (key: string, percent: number): Seg[] => {
      const shown = eased(motion, key, percent)
      const [full, rest] = bar(shown, 5)
      return [
        { text: full, color: tone(shown) },
        { text: rest, color: C.rule },
        { text: ` ${Math.round(shown)}%`, color: tone(shown), bold: true },
      ]
    }
    const gap: Seg = { text: '  │  ', color: C.rule }
    const five = u?.rateLimits.find(r => r.kind === 'five_hour')
    const fiveLeft = five?.resetsAt ? Date.parse(five.resetsAt) - now : NaN
    const figuresLine: Seg[] = [
      { text: short(m.model || '…'), color: modelColor(m.model), bold: true },
      ...(effort ? [{ text: ` ${effort.short}`, color: effort.color }] : []),
      ...(u !== null
        ? [
            gap,
            { text: 'ctx ', dim: true },
            ...bar5('ctx', u.contextPercent ?? 0),
            ...(five
              ? [
                  gap,
                  { text: '5h ', dim: true },
                  ...bar5('five_hour', five.percentUsed),
                  ...(Number.isFinite(fiveLeft) ? [{ text: ` ↻${dur(fiveLeft)}`, color: C.time }] : []),
                ]
              : []),
            ...(u.costUsd !== undefined ? [gap, { text: `$${u.costUsd.toFixed(2)}`, color: C.cost, bold: true }] : []),
          ]
        : []),
      ...(running > 0 ? [gap, { text: `${spin} ${running} agent${running === 1 ? '' : 's'}`, color: P.pulse }] : []),
    ]
    const strip = (key: string) => [line(`${key}-act`, activityLine), line(`${key}-fig`, figuresLine)]
    // the pane's own copy: while Claude works, a stop button sits at the end of the first row
    const topStrip = [
      act.isBusy ? (
        <Box key="top-act" columnGap={1}>
          {line('top-act-text', activityLine, stripWidth - 8)}
          <Button key="stop-turn" label="stop" onPress={() => void stopTurn($)} />
        </Box>
      ) : (
        line('top-act', activityLine)
      ),
      line('top-fig', figuresLine),
    ]
    const offset = e.props.scroll?.offset ?? 0
    drawnOffset = offset
    // scrolled past the strip: a copy rides at the window's top row
    const pinned =
      offset > 1 ? (
        <Box key="pinned" position="absolute" top={offset} left={1} flexDirection="column">
          {strip('pin')}
          <Text color={C.rule}>{'─'.repeat(stripWidth)}</Text>
        </Box>
      ) : null

    // ── Quick actions ──
    const actionsBody: RenderChildren[] = [
      <Box key="quick" flexWrap="wrap" columnGap={1}>
        {QUICK.map(a => (
          <Button key={`quick:${a.key}`} label={a.label} dimColor={a.kind === 'fill'} onPress={() => void runQuick($, a)} />
        ))}
      </Box>,
      <Text key="quick-hint" dimColor>
        grey buttons put the command in the prompt for you to run; the others act at once
      </Text>,
    ]

    // ── Calendar: the days sessions in this folder were last worked on ──
    const month = cal.month || monthKey(now)
    const byDay = new Map<string, RecentSession[]>()
    for (const r of ses.recent) {
      const key = dayKey(r.mtimeMs)
      byDay.set(key, [...(byDay.get(key) ?? []), r])
    }
    const [calY = 1970, calM = 1] = month.split('-').map(Number)
    const first = new Date(calY, calM - 1, 1)
    const daysIn = new Date(calY, calM, 0).getDate()
    const lead = (first.getDay() + 6) % 7
    const today = dayKey(now)
    const inMonth = ses.recent.filter(r => monthKey(r.mtimeMs) === month)
    const monthCost = inMonth.reduce((sum, r) => sum + (r.costUsd ?? 0), 0)
    const levelColor = (n: number): Color => (n === 0 ? C.rule : n === 1 ? C.time : n < 4 ? C.output : C.cost)
    const levelMark = (n: number) => (n === 0 ? ' ' : n === 1 ? '▫' : n < 4 ? '▪' : '■')
    const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => i + 1)]
    while (cells.length % 7 !== 0) cells.push(null)
    const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7))
    const picked = cal.selected ? (byDay.get(cal.selected) ?? []) : []

    const calendarBody: RenderChildren[] = [
      <Box key="cal-nav" columnGap={1}>
        <Button key="cal-prev" label="◀" dimColor onPress={() => void updateCalendar($, c => ({ ...c, month: shiftMonth(month, -1), selected: undefined }))} />
        <Box width={18} flexShrink={0}>
          <Text bold>{`${MONTH_NAMES[calM - 1] ?? month} ${calY}`}</Text>
        </Box>
        <Button key="cal-next" label="▶" dimColor onPress={() => void updateCalendar($, c => ({ ...c, month: shiftMonth(month, 1), selected: undefined }))} />
        <Button key="cal-today" label="today" dimColor onPress={() => void updateCalendar($, c => ({ ...c, month: '', selected: today }))} />
        <Text dimColor>{`${inMonth.length} session${inMonth.length === 1 ? '' : 's'}`}</Text>
        {monthCost > 0 && <Text color={C.cost}>{`$${monthCost.toFixed(2)}`}</Text>}
      </Box>,
      <Box key="cal-days" marginTop={1}>
        {WEEKDAYS.map(d => (
          <Box key={d} width={5} flexShrink={0}>
            <Text dimColor>{d}</Text>
          </Box>
        ))}
      </Box>,
      ...weeks.map((week, w) => (
        <Box key={`cal-w${w}`}>
          {week.map((day, i) => {
            if (day === null) {
              return (
                <Box key={`cal-e${w}-${i}`} width={5} flexShrink={0}>
                  <Text> </Text>
                </Box>
              )
            }
            const key = `${month}-${pad2(day)}`
            const n = byDay.get(key)?.length ?? 0
            const isToday = key === today
            const isPicked = key === cal.selected
            return (
              <Box key={`cal-c${key}`} width={5} flexShrink={0}>
                <Button key={`day:${key}`} plain onPress={() => void updateCalendar($, c => ({ ...c, selected: c.selected === key ? undefined : key }))}>
                  <Text color={isToday ? P.pulse : levelColor(n)} bold={isToday || isPicked} underline={isPicked} dimColor={n === 0 && !isToday}>
                    {`${String(day).padStart(2)}${levelMark(n)}`}
                  </Text>
                </Button>
              </Box>
            )
          })}
        </Box>
      )),
      ...(cal.selected
        ? [
            <Box key="cal-day" flexDirection="column" marginTop={1}>
              <Text color={P.heads.calendar}>{cal.selected}</Text>
              {picked.length === 0 && <Text dimColor>  no sessions</Text>}
              {picked.map(r => (
                <Box key={`cal-r:${r.id}`} columnGap={1}>
                  <Box flexGrow={1} flexShrink={1}>
                    <Text wrap="truncate-end">
                      <Text color={sessionColor(r.color)}>{r.title}</Text>
                      {r.prompts !== undefined && r.prompts > 0 && <Text dimColor>{`  ${r.prompts} prompt${r.prompts === 1 ? '' : 's'}`}</Text>}
                      {r.isEmpty && <Text dimColor>  empty</Text>}
                    </Text>
                  </Box>
                  <Box width={7} flexShrink={0}>
                    <Text color={C.cost}>{r.costUsd === undefined ? '' : `$${r.costUsd.toFixed(2)}`}</Text>
                  </Box>
                  {!ses.live.some(l => l.isThis && l.sessionId === r.id) && (
                    <Button key={`cal-resume:${r.id}`} label="resume" dimColor onPress={() => void resumeSession($, r)} />
                  )}
                </Box>
              ))}
            </Box>,
          ]
        : []),
      <Text key="cal-note" dimColor>
        {`${ses.project || 'this folder'}: each session counts on the day it was last used  ·  ▫ 1  ▪ 2-3  ■ 4+`}
      </Text>,
    ]

    return (
      <Box flexDirection="column" gap={1} paddingX={1} paddingTop={1}>
        <Box key="strip" flexDirection="column">
          {topStrip}
        </Box>
        {section('actions', 'Quick actions', P.heads.actions!, actionsBody)}
        {section('limits', 'Usage', P.heads.limits!, limitsBody, undefined, usageSummary)}
        {section('tokens', 'Tokens', P.heads.tokens!, tokensBody, allTokens ? `${fmt(allTokens)} total` : undefined)}
        {section('tools', 'Tools', P.heads.tools!, toolsBody, toolCount ? `${toolCount} calls` : undefined)}
        {section('config', 'Configuration', P.heads.config!, configBody, undefined, configSummary)}
        {section('agents', 'Agents', P.heads.agents!, agentsBody, list.length ? `${list.length}` : undefined)}
        {section('calendar', 'Calendar', P.heads.calendar!, calendarBody, `${inMonth.length} in ${MONTH_NAMES[calM - 1]?.slice(0, 3) ?? month}`)}
        {section('sessions', 'Sessions', P.heads.sessions!, sessionsBody, isFiltering ? `${filtered.length} of ${ses.recent.length} shown` : `${ses.live.length} live · ${ses.recent.length} in folder`)}
        {section('artifacts', 'Artifacts', P.heads.artifacts!, artifactsBody, `${arts.session.length} session · ${arts.cloud.length} cloud`)}
        {pinned}
      </Box>
    )
  })
}
