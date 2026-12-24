import type { Color } from 'claude-code'

/** One colour per kind of figure; a theme is a whole set of them. */
export type Palette = {
  label: string
  model: Color
  input: Color
  output: Color
  cacheRead: Color
  cacheWrite: Color
  cost: Color
  time: Color
  tool: Color
  workflow: Color
  rule: Color
  /** Status tones, low to high pressure. */
  good: Color
  warn: Color
  bad: Color
  /** Section headers, in the order the sections are drawn. */
  heads: Record<string, Color>
  /** Model colours by family. */
  families: Record<'haiku' | 'sonnet' | 'opus' | 'fable', Color>
  /** The working animation's colours. */
  pulse: Color
  trail: Color
}

const heads = (limits: Color, tokens: Color, tools: Color, config: Color, agents: Color, sessions: Color, artifacts: Color, calendar: Color, quick: Color): Palette['heads'] => ({
  actions: quick,
  limits,
  tokens,
  tools,
  config,
  agents,
  sessions,
  calendar,
  artifacts,
})

/** `default` keeps the terminal's own theme keys, so it follows light and dark. */
export const PALETTES: Record<string, Palette> = {
  default: {
    label: 'Default',
    model: 'claude',
    input: 'ide',
    output: 'success',
    cacheRead: 'merged',
    cacheWrite: 'warning',
    cost: 'autoAccept',
    time: 'suggestion',
    tool: 'bashBorder',
    workflow: 'planMode',
    rule: 'subtle',
    good: 'success',
    warn: 'warning',
    bad: 'error',
    heads: heads('warning', 'ide', 'bashBorder', 'claude', 'planMode', 'success', 'remember', 'suggestion', 'autoAccept'),
    families: { haiku: 'success', sonnet: 'ide', opus: 'claude', fable: 'merged' },
    pulse: 'claude',
    trail: 'subtle',
  },
  midnight: {
    label: 'Midnight',
    model: '#8aa4ff',
    input: '#6cb6ff',
    output: '#7ee2b8',
    cacheRead: '#b79cff',
    cacheWrite: '#ffd479',
    cost: '#7ee2b8',
    time: '#6cb6ff',
    tool: '#8fa3c7',
    workflow: '#b79cff',
    rule: '#3a4466',
    good: '#7ee2b8',
    warn: '#ffd479',
    bad: '#ff7a90',
    heads: heads('#ffd479', '#6cb6ff', '#8fa3c7', '#8aa4ff', '#b79cff', '#7ee2b8', '#ff9ad5', '#6cb6ff', '#7ee2b8'),
    families: { haiku: '#7ee2b8', sonnet: '#6cb6ff', opus: '#8aa4ff', fable: '#b79cff' },
    pulse: '#8aa4ff',
    trail: '#3a4466',
  },
  forest: {
    label: 'Forest',
    model: '#9bd37a',
    input: '#7fc8a9',
    output: '#c4e07a',
    cacheRead: '#a3c4a0',
    cacheWrite: '#e8c46a',
    cost: '#c4e07a',
    time: '#7fc8a9',
    tool: '#8aa88a',
    workflow: '#d4a373',
    rule: '#36503a',
    good: '#9bd37a',
    warn: '#e8c46a',
    bad: '#e5705e',
    heads: heads('#e8c46a', '#7fc8a9', '#8aa88a', '#9bd37a', '#d4a373', '#c4e07a', '#e0a2c0', '#7fc8a9', '#c4e07a'),
    families: { haiku: '#c4e07a', sonnet: '#7fc8a9', opus: '#9bd37a', fable: '#d4a373' },
    pulse: '#9bd37a',
    trail: '#36503a',
  },
  sunset: {
    label: 'Sunset',
    model: '#ff9966',
    input: '#ffb38a',
    output: '#ffd36b',
    cacheRead: '#ff8fb1',
    cacheWrite: '#ffe08a',
    cost: '#ffd36b',
    time: '#ffb38a',
    tool: '#d9a38c',
    workflow: '#ff8fb1',
    rule: '#5a3a3a',
    good: '#ffd36b',
    warn: '#ff9966',
    bad: '#ff5f6d',
    heads: heads('#ff9966', '#ffb38a', '#d9a38c', '#ff8fb1', '#ffd36b', '#ffb38a', '#ff8fb1', '#ffd36b', '#ff9966'),
    families: { haiku: '#ffd36b', sonnet: '#ffb38a', opus: '#ff9966', fable: '#ff8fb1' },
    pulse: '#ff9966',
    trail: '#5a3a3a',
  },
  neon: {
    label: 'Neon',
    model: '#ff2bd6',
    input: '#00e5ff',
    output: '#39ff14',
    cacheRead: '#b967ff',
    cacheWrite: '#fffb00',
    cost: '#39ff14',
    time: '#00e5ff',
    tool: '#05ffa1',
    workflow: '#ff2bd6',
    rule: '#40305a',
    good: '#39ff14',
    warn: '#fffb00',
    bad: '#ff3860',
    heads: heads('#fffb00', '#00e5ff', '#05ffa1', '#ff2bd6', '#b967ff', '#39ff14', '#ff2bd6', '#00e5ff', '#39ff14'),
    families: { haiku: '#39ff14', sonnet: '#00e5ff', opus: '#ff2bd6', fable: '#b967ff' },
    pulse: '#ff2bd6',
    trail: '#40305a',
  },
  mono: {
    label: 'Mono',
    model: 'text',
    input: 'text',
    output: 'text',
    cacheRead: 'text',
    cacheWrite: 'text',
    cost: 'text',
    time: 'text',
    tool: 'text',
    workflow: 'text',
    rule: 'subtle',
    good: 'text',
    warn: 'text',
    bad: 'error',
    heads: heads('text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text'),
    families: { haiku: 'text', sonnet: 'text', opus: 'text', fable: 'text' },
    pulse: 'text',
    trail: 'subtle',
  },
}

export const THEME_NAMES = Object.keys(PALETTES)

export const paletteOf = (name: string | undefined): Palette => PALETTES[name ?? ''] ?? PALETTES.default!

// ── models: full names, ordered by level ──

/** Lowest to highest. */
export const MODEL_LEVELS = ['haiku', 'sonnet', 'opus', 'fable'] as const
export type Family = (typeof MODEL_LEVELS)[number]

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const familyOf = (model: string): Family | undefined => MODEL_LEVELS.find(f => model.toLowerCase().includes(f))

/** `claude-opus-5-5[1m]` → `Opus-5.5`; `opus` → `Opus` (an alias names no version); unknown ids come back as they are. */
export const fullName = (model: string): string => {
  const id = model.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '')
  const modern = /^([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id)
  if (modern) return `${cap(modern[1]!)}-${modern[2]}${modern[3] ? `.${modern[3]}` : ''}`
  const legacy = /^(\d+)-(\d+)-([a-z]+)$/.exec(id)
  if (legacy) return `${cap(legacy[3]!)}-${legacy[1]}.${legacy[2]}`
  const family = familyOf(id)
  if (family && id === family) return cap(family)
  return id || model
}

/** Sorts model options lowest level first; unknown names go last, alphabetically. */
export const byLevel = (a: string, b: string): number => {
  const rank = (m: string) => {
    const f = familyOf(m)
    return f === undefined ? MODEL_LEVELS.length : MODEL_LEVELS.indexOf(f)
  }
  return rank(a) - rank(b) || a.localeCompare(b)
}

/** `/model` menu entries that pick a model for you rather than name one. */
const META_CHOICES = new Set(['default', 'best', 'opusplan'])
const LONG_CONTEXT = '[1m]'

export const baseModel = (model: string): string => model.replace(LONG_CONTEXT, '')

/** The models among the Model row's options, lowest level first; a [1m] variant only where its base is not offered. */
export const modelChoices = (options: readonly string[]): string[] =>
  options
    .filter(o => !META_CHOICES.has(baseModel(o)) && (!o.endsWith(LONG_CONTEXT) || !options.includes(baseModel(o))))
    .sort(byLevel)

/** A button's label: `id` is what the alias `option` stands for, where that is known. */
export const choiceName = (option: string, id: string | undefined): string =>
  fullName(id ?? baseModel(option)) + (option.endsWith(LONG_CONTEXT) ? ' 1M' : '')

/**
 * Model ids from `seen` worth a button of their own: one per version, the two newest of
 * each family, without those a button labelled in `shown` already stands for. `keep`
 * (the id the setting holds) stays however old it is.
 */
export const otherVersions = (seen: readonly string[], shown: readonly string[], keep?: string): string[] => {
  const byName = new Map<string, string>()
  for (const id of seen.map(baseModel).sort((a, b) => a.length - b.length)) {
    const name = fullName(id)
    if (id.startsWith('claude-') && familyOf(id) && !shown.includes(name) && !byName.has(name)) byName.set(name, id)
  }
  const ids = [...byName.values()].sort(byLevel)
  return ids.filter(id => id === keep || ids.filter(o => familyOf(o) === familyOf(id)).indexOf(id) >= ids.filter(o => familyOf(o) === familyOf(id)).length - 2)
}

// ── the working animation ──

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const

/** A bright cell sweeping back and forth across `width` cells: [before, head, after]. */
export const sweep = (frame: number, width: number): readonly [string, string, string] => {
  const span = Math.max(1, width - 1)
  const t = frame % (span * 2)
  const pos = t <= span ? t : span * 2 - t
  return ['▱'.repeat(pos), '▰', '▱'.repeat(Math.max(0, width - pos - 1))] as const
}
