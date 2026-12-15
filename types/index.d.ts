export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

export type MainLoop = {
  model: string
  effort?: string
  steps: number
  turns: number
  lastTurnMs?: number
  totalTurnMs: number
  tokens: Tokens
  /** Tokens per answering model id, main loop and subagents together. */
  byModel: Record<string, Tokens>
  /** Tool calls of the main loop, by tool name. */
  tools: Record<string, number>
}

export type Usage = {
  contextPercent?: number
  contextTokens?: number
  window: number
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]
  costUsd?: number
  /** When these figures were measured (ms), live or restored. */
  measuredAt?: number
  /** Read back from an earlier session: the rate limits are the account's, the rest only when the session is the same. */
  isRestored?: boolean
  isRefreshing?: boolean
}

export type AgentRow = {
  id: string
  type: string
  description: string
  status: string
  model?: string
  effort?: string
  parentId?: string
  workflowRun?: string
  background: boolean
  steps: number
  tokens: Tokens
  tools: number
  lastTool?: string
  startedAt: number
  endedAt?: number
}

export type ArtifactRef = {
  url: string
  title: string
  /** `session` for one published in this session; `mine` or `shared` from the claude.ai listing. */
  owner: string
  updated?: string
}

export type Artifacts = {
  session: ArtifactRef[]
  cloud: ArtifactRef[]
  fetchedAt?: number
  isLoading: boolean
  error?: string
}

/** A Claude Code session running on this machine now (from ~/.claude/sessions). */
export type LiveSession = {
  sessionId: string
  name: string
  cwd: string
  status: string
  kind: string
  startedAt: number
  isThis: boolean
  /** The session's /color, read from its transcript; absent for the default. */
  color?: string
}

/** A session recorded for this project folder (a transcript under ~/.claude/projects). */
export type RecentSession = {
  id: string
  title: string
  /** `custom` (/rename), `ai` (auto title), `prompt` (its first prompt), `none` */
  titleSource: string
  mtimeMs: number
  sizeBytes: number
  prompts?: number
  /** No prompt and no answer in the transcript; unknown (absent) when it was too large to read whole. */
  isEmpty?: boolean
  costUsd?: number
  linesAdded?: number
  linesRemoved?: number
  models: string[]
  /** The session's /color (red, blue, ...); absent for the default. */
  color?: string
  /** Started by `claude -p` or an SDK, not typed into; unknown (absent) when the transcript was too large to read whole. */
  isHeadless?: boolean
}

export type Sessions = {
  live: LiveSession[]
  recent: RecentSession[]
  project: string
  fetchedAt?: number
  isLoading: boolean
  error?: string
  /** The live session whose message box is open. */
  messageTo: string | null
  isShowingAll: boolean
  /** Words a session's title, id or model must all hold; empty for none. */
  query?: string
  /** Which recorded sessions show: `all`, `typed` (interactive) or `headless` (claude -p); mirrored to $.store. */
  kind?: string
  /** Ids of the pinned sessions: listed first, never offered for clean up; mirrored to $.store. */
  pinned?: string[]
}

/** What Claude is doing now, for the pane's motion. */
export type Activity = {
  isBusy: boolean
  /** Counts up every animation tick while busy. */
  frame: number
  since?: number
  lastSignalAt?: number
  lastTool?: string
}

export type Calendar = {
  /** `YYYY-MM`; empty for the current month. */
  month: string
  /** `YYYY-MM-DD` of the day whose sessions are listed. */
  selected?: string
}

export type Cleanup = {
  /** Ids of the sessions clean up offers, set once the person asked; null while closed. */
  pending: string[] | null
  /** The offered ids ticked for deletion; the person can tick and untick each. */
  picked?: string[]
  /** Why each id is offered: `empty`, `claude -p`, `one prompt`. */
  reasons?: Record<string, string>
  isRunning: boolean
}

/** A meter animation: each meter eases from `from` to its measured value over a few frames. */
export type Ease = {
  /** Displayed percent per meter key (`ctx`, `five_hour`, ...) when the change arrived. */
  from: Record<string, number>
  /** 0 at the change; the animation is over at the last frame. */
  frame: number
}

declare module 'claude-code' {
  interface PluginState {
    'session-hud': {
      main: MainLoop
      usage: Usage | null
      agents: AgentRow[]
      artifacts: Artifacts
      sessions: Sessions
      /** Section keys folded shut; mirrored to $.store so it survives sessions. */
      folded: string[]
      /** Per limit (`context`, `five_hour`, ...): the highest alert threshold already toasted. */
      alerts: Record<string, number>
      /** The last control's outcome, shown under the controls. */
      notice: string | null
      /** Name of the colour theme (see themes.ts); mirrored to $.store. */
      theme: string
      activity: Activity
      calendar: Calendar
      cleanup: Cleanup
      ease: Ease
      /** Show finished subagents in full instead of folding them into one line. */
      showDone: boolean
      /** Bumped by a timer when time alone changes the drawing (a finished agent's flash ends). */
      nudge: number
    }
  }
}
