import type { EngineInterface, SessionInfo } from 'claude-code'

/**
 * What differs by operating system: where Claude Code keeps its files, how a file is
 * searched or deleted, and how a link opens. The engine runs the commands; the mod has
 * no file deletion of its own.
 */
export type Os = 'windows' | 'macos' | 'linux' | 'wsl'

let osCache: Os | undefined
let dirCache: string | undefined

async function home($: EngineInterface): Promise<string> {
  return ((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '').replace(/\\/g, '/')
}

/** `$.session.info()`, or nothing where this build (or a test host) lacks it or it fails. */
export async function sessionInfo($: EngineInterface): Promise<SessionInfo | undefined> {
  try {
    // a host without it throws here, inside the try
    return await $.session.info()
  } catch {
    return undefined
  }
}

export async function osOf($: EngineInterface): Promise<Os> {
  if (osCache) return osCache
  const told = (await sessionInfo($))?.platform
  if (told === 'windows' || told === 'macos' || told === 'linux' || told === 'wsl') return (osCache = told)
  // not told: a drive letter in the home folder means Windows
  return (osCache = /^[A-Za-z]:/.test(await home($)) ? 'windows' : 'linux')
}

/** Claude Code's own folder (~/.claude, or wherever CLAUDE_CONFIG_DIR put it), forward slashes. */
export async function claudeDir($: EngineInterface): Promise<string> {
  if (dirCache) return dirCache
  const transcript = ((await sessionInfo($))?.transcriptPath ?? '').replace(/\\/g, '/')
  const at = transcript.lastIndexOf('/projects/')
  return (dirCache = at > 0 ? transcript.slice(0, at) : `${await home($)}/.claude`)
}

/** A path as the operating system's own commands take it. */
const native = (os: Os, path: string) => (os === 'windows' ? path.replace(/\//g, '\\') : path)

/** The lines of a file holding any of `needles` (fixed strings), without reading it whole. */
export async function grepLines($: EngineInterface, path: string, needles: string[], timeoutMs = 15_000): Promise<string> {
  const os = await osOf($)
  const argv =
    os === 'windows'
      ? ['findstr', '/L', ...needles.map(n => `/C:${n}`), native(os, path)]
      : ['grep', '-F', ...needles.flatMap(n => ['-e', n]), path]
  const r = await $.process.run(argv, { timeoutMs })
  return r.stdout
}

/** Deletes one file; true when it is gone. */
export async function removeFile($: EngineInterface, path: string): Promise<boolean> {
  const os = await osOf($)
  const argv = os === 'windows' ? ['cmd', '/c', 'del', '/f', '/q', native(os, path)] : ['rm', '-f', path]
  const r = await $.process.run(argv, { timeoutMs: 10_000 }).catch(() => undefined)
  return !!r && r.exitCode === 0 && !(await $.fs.exists(path).catch(() => true))
}

/** Deletes a folder and everything in it. */
export async function removeDir($: EngineInterface, path: string): Promise<void> {
  const os = await osOf($)
  const argv = os === 'windows' ? ['cmd', '/c', 'rmdir', '/s', '/q', native(os, path)] : ['rm', '-rf', path]
  await $.process.run(argv, { timeoutMs: 20_000 }).catch(() => undefined)
}

/** Opens an https link in the system browser. */
export async function openUrl($: EngineInterface, url: string): Promise<void> {
  if (!/^https:\/\/[^\s"'&|<>^]+$/.test(url)) throw new Error('not a plain https link')
  const os = await osOf($)
  const argv =
    os === 'windows' ? ['cmd', '/c', 'start', '', url] : os === 'wsl' ? ['cmd.exe', '/c', 'start', '', url] : os === 'macos' ? ['open', url] : ['xdg-open', url]
  const r = await $.process.run(argv, { timeoutMs: 10_000 })
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `exit ${r.exitCode}`)
}
