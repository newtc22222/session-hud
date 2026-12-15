import type { EngineInterface } from 'claude-code'

import type { LiveSession, RecentSession } from '../types'
import { claudeDir, grepLines, removeDir, removeFile, sessionInfo } from './platform'

/**
 * How large a transcript is read whole (titles, colour, cost and the prompt count); a larger
 * one is searched (findstr, or grep off Windows) for the title, colour and cost rows only. A `full` read (the
 * pane opening, refresh) goes up to the fs read cap of 4 MiB; a `quick` one (the 20-second
 * background refresh) stops at 1 MiB, so it never re-reads a multi-megabyte transcript.
 */
const READ_LIMIT = { full: 4 * 1024 * 1024 - 1024, quick: 1024 * 1024 } as const

export type ReadMode = keyof typeof READ_LIMIT

type Parsed = Omit<RecentSession, 'id' | 'mtimeMs' | 'sizeBytes'>

/** Entrypoints of runs nobody typed into: `claude -p` (sdk-cli) and the SDKs. */
const HEADLESS = /^sdk/

/** Parsed transcripts by path, kept while the file's mtime and size stay the same. */
const cache = new Map<string, { mtimeMs: number; size: number; parsed: Parsed }>()

/** Claude Code's folder name for a project: every non-alphanumeric becomes `-`. */
export const projectFolder = (root: string) => root.replace(/[^a-zA-Z0-9]/g, '-')

/**
 * Where this project's transcripts are: beside this session's own transcript when the engine
 * names it (long paths get a folder name of another shape), else by the naming rule.
 */
async function projectDir($: EngineInterface, root: string): Promise<string> {
  const transcript = ((await sessionInfo($))?.transcriptPath ?? '').replace(/\\/g, '/')
  if (transcript.includes('/projects/')) return transcript.slice(0, transcript.lastIndexOf('/'))
  return `${await claudeDir($)}/projects/${projectFolder(root)}`
}

/** The rows of a transcript that carry a title, the colour or the cost. */
const TAGGED = ['custom-title', 'ai-title', 'cost-state', 'agent-color']

const record = (line: string): Record<string, unknown> | undefined => {
  try {
    const o: unknown = JSON.parse(line)
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const firstPrompt = (o: Record<string, unknown>): string | undefined => {
  if (o.type !== 'user' || o.isMeta === true) return undefined
  const msg = o.message as { content?: unknown } | undefined
  const content = msg?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map(b => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: string }).text ?? '') : '')).join(' ')
        : ''
  const clean = text.replace(/<[^>]+>[^<]*<\/[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  return clean && !clean.startsWith('/') ? clean.slice(0, 80) : undefined
}

/** Folds a transcript's rows into its title, cost, lines changed and models. */
const fold = (lines: Iterable<string>): Parsed => {
  let custom: string | undefined
  let ai: string | undefined
  let prompt: string | undefined
  let prompts = 0
  let hasAnswer = false
  let cost: Record<string, unknown> | undefined
  let color: string | undefined
  let entrypoint: string | undefined
  for (const line of lines) {
    if (!line) continue
    const o = record(line)
    if (!o) continue
    if (o.type === 'custom-title' && typeof o.customTitle === 'string') custom = o.customTitle
    else if (o.type === 'ai-title' && typeof o.aiTitle === 'string') ai = o.aiTitle
    else if (o.type === 'cost-state') cost = o
    else if (o.type === 'agent-color' && typeof o.agentColor === 'string') color = o.agentColor
    else if (o.type === 'assistant') hasAnswer = true
    else if (o.type === 'user') {
      if (typeof o.entrypoint === 'string') entrypoint ??= o.entrypoint
      const p = firstPrompt(o)
      if (p) {
        prompts += 1
        prompt ??= p
      }
    }
  }
  const title = custom ?? ai ?? prompt
  const usage = cost?.modelUsage
  return {
    title: title ?? '(untitled)',
    titleSource: custom ? 'custom' : ai ? 'ai' : prompt ? 'prompt' : 'none',
    prompts,
    isEmpty: prompts === 0 && !hasAnswer,
    costUsd: typeof cost?.totalCostUSD === 'number' ? cost.totalCostUSD : undefined,
    linesAdded: typeof cost?.totalLinesAdded === 'number' ? cost.totalLinesAdded : undefined,
    linesRemoved: typeof cost?.totalLinesRemoved === 'number' ? cost.totalLinesRemoved : undefined,
    models: usage && typeof usage === 'object' ? Object.keys(usage) : [],
    color: color && color !== 'default' ? color : undefined,
    isHeadless: entrypoint === undefined ? undefined : HEADLESS.test(entrypoint),
  }
}

async function parseTranscript(
  $: EngineInterface,
  path: string,
  size: number,
  mode: ReadMode,
  previous?: Parsed,
): Promise<Parsed> {
  if (size <= READ_LIMIT[mode]) {
    const text = await $.fs.read(path)
    return fold(text.split('\n'))
  }
  // Too large to read whole: pull only the rows that carry a title, the colour or the cost.
  const parsed = fold((await grepLines($, path, TAGGED)).split(/\r?\n/))
  // the search skips the prompts: keep the count from an earlier full read, when there was one
  return { ...parsed, prompts: previous?.prompts, isEmpty: undefined, isHeadless: previous?.isHeadless }
}

/** A session's latest /color, from the agent-color rows of its transcript (a search: no full read). */
async function sessionColor($: EngineInterface, base: string, cwd: string, sessionId: string): Promise<string | undefined> {
  if (!cwd) return undefined
  const path = `${base}/projects/${projectFolder(cwd)}/${sessionId}.jsonl`
  const out = await grepLines($, path, ['agent-color'], 10_000).catch(() => undefined)
  return out === undefined ? undefined : fold(out.split(/\r?\n/)).color
}

/** The sessions running on this machine, from their records in ~/.claude/sessions. */
export async function readLive($: EngineInterface, thisId: string): Promise<LiveSession[]> {
  const base = await claudeDir($)
  const dir = `${base}/sessions`
  const entries = await $.fs.list(dir).catch(() => [])
  const live: LiveSession[] = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
    const o = record(await $.fs.read(`${dir}/${entry.name}`).catch(() => ''))
    if (!o || typeof o.sessionId !== 'string') continue
    const cwd = typeof o.cwd === 'string' ? o.cwd : ''
    live.push({
      sessionId: o.sessionId,
      name: typeof o.name === 'string' ? o.name : o.sessionId.slice(0, 8),
      cwd,
      color: await sessionColor($, base, cwd, o.sessionId),
      status: typeof o.status === 'string' ? o.status : 'unknown',
      kind: typeof o.kind === 'string' ? o.kind : '',
      startedAt: typeof o.startedAt === 'number' ? o.startedAt : entry.mtimeMs,
      isThis: o.sessionId === thisId,
    })
  }
  return live.sort((a, b) => Number(b.isThis) - Number(a.isThis) || b.startedAt - a.startedAt)
}

/** Every session recorded for this project folder, newest first. */
export async function readRecent($: EngineInterface, root: string, mode: ReadMode): Promise<RecentSession[]> {
  const dir = await projectDir($, root)
  const entries = (await $.fs.list(dir).catch(() => [])).filter(
    e => e.kind === 'file' && e.name.endsWith('.jsonl'),
  )
  const recent: RecentSession[] = []
  for (const entry of entries) {
    const path = `${dir}/${entry.name}`
    const hit = cache.get(path)
    let parsed = hit && hit.mtimeMs === entry.mtimeMs && hit.size === entry.size ? hit.parsed : undefined
    if (!parsed) {
      parsed = await parseTranscript($, path, entry.size, mode, hit?.parsed).catch(() => hit?.parsed ?? fold([]))
      cache.set(path, { mtimeMs: entry.mtimeMs, size: entry.size, parsed })
    }
    recent.push({ id: entry.name.replace(/\.jsonl$/, ''), mtimeMs: entry.mtimeMs, sizeBytes: entry.size, ...parsed })
  }
  return recent.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** Transcripts this small and empty are safe to delete; a bigger one is never offered. */
const EMPTY_MAX_BYTES = 64 * 1024
/** A short headless run or a one-prompt session stays under this (the first request's context is ~0.5 MB). */
const SHORT_MAX_BYTES = 2 * 1024 * 1024
/** A one-prompt session typed by hand is offered only once it has sat this long. */
const STALE_MS = 3 * 86_400_000

export type CleanupReason = 'empty' | 'claude -p' | 'one prompt'

export type CleanupCandidate = { session: RecentSession; reason: CleanupReason; isPicked: boolean }

/**
 * The recorded sessions clean up offers, never a live one or one the person named with /rename:
 * - `empty`: no prompt and no answer (picked)
 * - `claude -p`: a headless run of up to 3 prompts, a smoke test or a scheduled job (picked)
 * - `one prompt`: a session typed by hand with one prompt, untouched for 3 days (offered, not picked)
 * A pinned session is never offered.
 */
export const findCleanup = (
  recent: RecentSession[],
  live: LiveSession[],
  now: number,
  pinned: readonly string[] = [],
): CleanupCandidate[] => {
  const keep = new Set([...live.map(l => l.sessionId), ...pinned])
  return recent.flatMap((r): CleanupCandidate[] => {
    if (keep.has(r.id) || r.titleSource === 'custom') return []
    if (r.isEmpty === true && r.sizeBytes <= EMPTY_MAX_BYTES) return [{ session: r, reason: 'empty', isPicked: true }]
    if (r.prompts === undefined || r.sizeBytes > SHORT_MAX_BYTES) return []
    if (r.isHeadless === true && r.prompts <= 3) return [{ session: r, reason: 'claude -p', isPicked: true }]
    if (r.isHeadless !== true && r.prompts <= 1 && now - r.mtimeMs >= STALE_MS) return [{ session: r, reason: 'one prompt', isPicked: false }]
    return []
  })
}

/** Folders under Claude Code's own where a session leaves files named by its id. */
const LEFTOVER_DIRS = ['file-history', 'session-env', 'security', 'todos']

/**
 * Deletes the transcripts of the given sessions of this project folder, then what each left
 * elsewhere: its folder of subagent and tool-result files beside the transcript, and the
 * entries named by its id in file-history, session-env, security and todos. Returns how
 * many transcripts went. Ids are checked against the folder's own listing and every path is
 * built from a listing entry holding the id, so nothing else can be named. An id in `keep`
 * (a pinned session) is skipped.
 */
export async function deleteSessions($: EngineInterface, root: string, ids: string[], keep: readonly string[] = []): Promise<number> {
  const dir = await projectDir($, root)
  const base = await claudeDir($)
  const listing = await $.fs.list(dir).catch(() => [])
  const files = new Set(listing.filter(e => e.kind === 'file').map(e => e.name))
  const dirs = new Set(listing.filter(e => e.kind === 'dir').map(e => e.name))
  const others = await Promise.all(
    LEFTOVER_DIRS.map(async name => ({ path: `${base}/${name}`, entries: await $.fs.list(`${base}/${name}`).catch(() => []) })),
  )
  let gone = 0
  for (const id of ids) {
    const name = `${id}.jsonl`
    if (!/^[\w-]{8,}$/.test(id) || !files.has(name) || keep.includes(id)) continue
    const path = `${dir}/${name}`
    cache.delete(path)
    if (!(await removeFile($, path))) continue
    gone += 1
    if (dirs.has(id)) await removeDir($, `${dir}/${id}`)
    for (const other of others) {
      for (const entry of other.entries) {
        if (!entry.name.includes(id)) continue
        const target = `${other.path}/${entry.name}`
        await (entry.kind === 'dir' ? removeDir($, target) : removeFile($, target))
      }
    }
  }
  return gone
}
