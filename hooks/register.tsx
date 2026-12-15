import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { NestedFile, ScanFile, SkillInfo, StartFile, UsageFile } from '../types'

const PANE = 'loaded-instructions'
const TITLE = 'Instructions'

// Change a tag when that value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const startFiles = atom({ plugin: 'loaded-instructions', key: 'start' } as const, [], { shape: 'start-1' })
const nestedFiles = atom({ plugin: 'loaded-instructions', key: 'nested' } as const, [], { shape: 'nested-1' })
const usageFiles = atom({ plugin: 'loaded-instructions', key: 'usage' } as const, [], { shape: 'usage-1' })
const usageAt = atom({ plugin: 'loaded-instructions', key: 'usageAt' } as const, 0)
const scanFiles = atom({ plugin: 'loaded-instructions', key: 'scan' } as const, [], { shape: 'scan-2' })
const scanRoot = atom({ plugin: 'loaded-instructions', key: 'scanRoot' } as const, '')
const onlyLoaded = atom({ plugin: 'loaded-instructions', key: 'isOnlyLoaded' } as const, false)
const skillList = atom({ plugin: 'loaded-instructions', key: 'skills' } as const, [], { shape: 'skills-1' })
const homeDir = atom({ plugin: 'loaded-instructions', key: 'home' } as const, '')

// ---------- the files ----------

/** One instruction file the pane and the command show. */
type Row = {
  path: string
  dir: string
  name: string
  kind: string
  tokens?: number
  parent?: string
  isLoaded: boolean
  isNested: boolean
  isSkill: boolean
}

const HOME = /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/
const short = (path: string) => path.replace(HOME, '~')

const split = (path: string) => {
  const at = path.lastIndexOf('/')

  return at < 0 ? { dir: '.', name: path } : { dir: path.slice(0, at) || '/', name: path.slice(at + 1) }
}

/** Paths the engine names in an attachment's text: "Contents of <path> (...):". */
const pathsIn = (text: string) =>
  [...text.matchAll(/Contents of (\/[^\n]+?)(?: \([^)\n]*\))?:\s*\n/g)].map(m => m[1] ?? '').filter(Boolean)

const KINDS = ['managed', 'user', 'project', 'local', 'memory', 'nested', 'skill'] as const

const KIND_COLOR: Record<string, string> = {
  managed: 'permission',
  user: 'suggestion',
  project: 'claude',
  local: 'planMode',
  memory: 'remember',
  nested: 'warning',
  skill: 'suggestion',
}

/** A loaded skill's name matches a SKILL.md on disk by its own name, a directory scope before it or not. */
const skillMatches = (loaded: string, onDisk: string) => loaded === onDisk || loaded.endsWith(`:${onDisk}`)

/** Skills with a file of their own: the rest (plugins, built-in, MCP) are listed apart. */
const isFileSkill = (s: SkillInfo) => s.source === 'projectSettings' || s.source === 'userSettings'

const kindOf = (type: string) => (type.toLowerCase() === 'automem' ? 'memory' : type.toLowerCase())

/** Merges what the engine loaded with what lies on disk, keyed by path. */
const rowsOf = (
  start: readonly StartFile[],
  nested: readonly NestedFile[],
  usage: readonly UsageFile[],
  scan: readonly ScanFile[],
  skills: readonly SkillInfo[],
) => {
  const rows = new Map<string, Row>()
  const put = (path: string, fill: Partial<Row>) => {
    const was: Row = rows.get(path) ?? { path, ...split(path), kind: 'project', isLoaded: false, isNested: false, isSkill: false }
    const kept = Object.fromEntries(Object.entries(fill).filter(([, v]) => v !== undefined))
    rows.set(path, { ...was, ...kept })
  }
  for (const f of scan) {
    if (f.skill === undefined) {
      put(f.path, { tokens: Math.round(f.size / 4) })
      continue
    }
    // A skill shows as one leaf under its `.claude/skills/` folder, named by the skill.
    const name = f.skill
    const listed = skills.find(s => isFileSkill(s) && skillMatches(s.name, name))
    put(f.path, {
      dir: split(split(f.path).dir).dir,
      name,
      kind: 'skill',
      isSkill: true,
      isLoaded: listed !== undefined,
      tokens: listed?.tokens,
    })
  }
  for (const f of usage) put(f.path, { kind: kindOf(f.type), tokens: f.tokens, isLoaded: true })
  for (const f of start)
    put(f.path, {
      kind: f.kind,
      parent: f.parent,
      isLoaded: true,
      tokens: usage.some(u => u.path === f.path) ? undefined : Math.round(f.chars / 4),
    })
  for (const f of nested) put(f.path, { isNested: true, isLoaded: true })

  return [...rows.values()]
}

const tok = (n?: number) => (n === undefined ? '' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`)

// ---------- reading the disk ----------

const NAMES = new Set(['CLAUDE.md', 'AGENTS.md', 'CLAUDE.local.md'])
const SKIP = new Set([
  'node_modules', '.git', '.venv', 'venv', 'dist', 'build', '.next', '__pycache__',
  'target', 'vendor', 'coverage', '.turbo', '.cache', 'out',
])
const MAX_DEPTH = 3
const MAX_DIRS = 1500

/** Instruction files under `.claude/` of a directory: CLAUDE.md and rules/**.md. */
const scanDotClaude = async ($: EngineInterface, dir: string, found: ScanFile[]) => {
  const entries = await $.fs.list(dir).catch(() => [])
  for (const e of entries) {
    if (e.kind === 'file' && e.name === 'CLAUDE.md') found.push({ path: `${dir}/${e.name}`, size: e.size })
  }
  if (entries.some(e => e.kind === 'dir' && e.name === 'skills')) {
    const skills = (await $.fs.list(`${dir}/skills`).catch(() => [])).filter(e => e.kind === 'dir' || e.isLink)
    await Promise.all(
      skills.map(async sk => {
        const files = await $.fs.list(`${dir}/skills/${sk.name}`).catch(() => [])
        const md = files.find(f => f.kind === 'file' && f.name === 'SKILL.md')
        if (md) found.push({ path: `${dir}/skills/${sk.name}/SKILL.md`, size: md.size, skill: sk.name })
      }),
    )
  }
  if (!entries.some(e => e.kind === 'dir' && e.name === 'rules')) return
  let queue = [`${dir}/rules`]
  for (let depth = 0; depth < 3 && queue.length > 0; depth++) {
    const next: string[] = []
    for (const d of queue) {
      for (const e of await $.fs.list(d).catch(() => [])) {
        if (e.kind === 'dir') next.push(`${d}/${e.name}`)
        else if (e.kind === 'file' && e.name.endsWith('.md')) found.push({ path: `${d}/${e.name}`, size: e.size })
      }
    }
    queue = next
  }
}

/** Walks the workdir a few levels down for instruction files, loaded or not. */
const scanDisk = async ($: EngineInterface) => {
  try {
    const root = await $.session.root()
    const found: ScanFile[] = []
    let level = [root]
    let listed = 0
    for (let depth = 0; depth <= MAX_DEPTH && level.length > 0 && listed < MAX_DIRS; depth++) {
      const next: string[] = []
      for (let i = 0; i < level.length && listed < MAX_DIRS; i += 32) {
        const batch = level.slice(i, i + 32)
        listed += batch.length
        const lists = await Promise.all(batch.map(d => $.fs.list(d).catch(() => [])))
        await Promise.all(
          batch.map(async (dir, at) => {
            for (const e of lists[at] ?? []) {
              if (e.kind === 'file' && NAMES.has(e.name)) found.push({ path: `${dir}/${e.name}`, size: e.size })
              else if (e.kind === 'dir' && e.name === '.claude') await scanDotClaude($, `${dir}/.claude`, found)
              else if (e.kind === 'dir' && !e.name.startsWith('.') && !SKIP.has(e.name)) next.push(`${dir}/${e.name}`)
            }
          }),
        )
      }
      level = next
    }
    // The person's own: ~/.claude/CLAUDE.md, rules and skills.
    const home = (await $.env.get('HOME').catch(() => undefined)) ?? ''
    if (home && !root.startsWith(`${home}/.claude`)) await scanDotClaude($, `${home}/.claude`, found)
    await update($, scanFiles, () => found.sort((a, b) => a.path.localeCompare(b.path)))
    await update($, scanRoot, () => root)
    await update($, homeDir, () => home)
  } catch {
    // A refused read leaves the last scan in place.
  }
}

/** Asks the engine for the /context breakdown's memory files: estimated locally, no request. */
const refreshUsage = async ($: EngineInterface) => {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    const files = usage.context.breakdown?.memoryFiles
    if (!files) return
    await update($, usageFiles, () => files.map(f => ({ path: f.path, type: f.type, tokens: f.tokens })))
    const skills = usage.context.breakdown?.skills?.skillFrontmatter
    if (skills)
      await update($, skillList, () =>
        skills.map(s => ({ name: s.name, source: String(s.source), plugin: s.pluginName, tokens: s.tokens })),
      )
    await update($, usageAt, () => Date.now())
  } catch {
    // No session bound yet: the next turn tries again.
  }
}

const refreshAll = ($: EngineInterface) => Promise.all([refreshUsage($), scanDisk($)])

// ---------- the tree ----------

type Dir = { name: string; path: string; dirs: Map<string, Dir>; files: Row[]; hasLoaded: boolean }

/** One drawn line: the guide before it, then a directory or a file. */
type Line = { guide: string; dir?: Dir; file?: Row }

const treeOf = (rootPath: string, rows: Row[]) => {
  const root: Dir = { name: split(rootPath).name || rootPath, path: rootPath, dirs: new Map(), files: [], hasLoaded: false }
  for (const row of rows) {
    const parts = row.dir.slice(rootPath.length).split('/').filter(Boolean)
    let at = root
    for (const part of parts) {
      const path = `${at.path}/${part}`
      const child = at.dirs.get(part) ?? { name: part, path, dirs: new Map(), files: [], hasLoaded: false }
      at.dirs.set(part, child)
      at = child
    }
    at.files.push(row)
  }
  const mark = (d: Dir): boolean => {
    const inDirs = [...d.dirs.values()].map(mark).some(Boolean)
    d.hasLoaded = inDirs || d.files.some(f => f.isLoaded)

    return d.hasLoaded
  }
  mark(root)

  return root
}

/** Folds a chain of single-child directories into one line: `a/b/c/`. */
const fold = (d: Dir): Dir => {
  let at = d
  let name = d.name
  while (at.files.length === 0 && at.dirs.size === 1) {
    at = [...at.dirs.values()][0]!
    name = `${name}/${at.name}`
  }

  return { ...at, name }
}

const linesOf = (d: Dir, guide = ''): Line[] => {
  const files = [...d.files].sort((a, b) => Number(b.isLoaded) - Number(a.isLoaded) || a.name.localeCompare(b.name))
  const dirs = [...d.dirs.values()].map(fold).sort((a, b) => Number(b.hasLoaded) - Number(a.hasLoaded) || a.name.localeCompare(b.name))
  const items: Array<{ file?: Row; dir?: Dir }> = [...files.map(file => ({ file })), ...dirs.map(dir => ({ dir }))]
  const out: Line[] = []
  items.forEach((item, i) => {
    const isLast = i === items.length - 1
    out.push({ guide: guide + (isLast ? '└─ ' : '├─ '), ...item })
    if (item.dir) out.push(...linesOf(item.dir, guide + (isLast ? '   ' : '│  ')))
  })

  return out
}

/** Everything the pane and the command draw from. */
const viewOf = async ($: EngineInterface) => {
  const [start, nested, usage, scan, root, isOnly, at, skills] = await Promise.all([
    read($, startFiles), read($, nestedFiles), read($, usageFiles), read($, scanFiles),
    read($, scanRoot), read($, onlyLoaded), read($, usageAt), read($, skillList),
  ])
  const rootPath = root || (await $.session.root().catch(() => '/'))
  const all = rowsOf(start, nested, usage, scan, skills)
  const shown = isOnly ? all.filter(r => r.isLoaded) : all
  const inside = shown.filter(r => r.dir === rootPath || r.dir.startsWith(`${rootPath}/`))
  const outside = shown.filter(r => !inside.includes(r))
  const loaded = all.filter(r => r.isLoaded)
  const outsideDirs = [...new Set(outside.map(r => r.dir))].sort()

  // Skills with no file of their own here, by the plugin or the source that gives them.
  const onDisk = all.filter(r => r.isSkill && r.isLoaded)
  const loose = skills.filter(s => !(isFileSkill(s) && onDisk.some(r => skillMatches(s.name, r.name))))
  const groups = new Map<string, SkillInfo[]>()
  for (const s of loose) {
    const key = s.plugin ?? (s.source === 'projectSettings' ? 'project' : s.source === 'userSettings' ? 'user' : s.source)
    groups.set(key, [...(groups.get(key) ?? []), s])
  }
  const skillGroups = [...groups.entries()]
    .map(([name, list]) => ({ name, list, tokens: list.reduce((n, s) => n + s.tokens, 0) }))
    .sort((a, b) => b.list.length - a.list.length || a.name.localeCompare(b.name))
  const instructionTokens = loaded.filter(r => !r.isSkill).reduce((n, r) => n + (r.tokens ?? 0), 0)
  const skillTokens = skills.reduce((n, s) => n + s.tokens, 0)

  return {
    rootPath,
    isOnly,
    at,
    loaded,
    files: loaded.filter(r => !r.isSkill),
    notLoaded: all.length - loaded.length,
    total: instructionTokens + skillTokens,
    instructionTokens,
    skills,
    skillTokens,
    skillGroups,
    tree: linesOf(treeOf(rootPath, inside)),
    rootHasLoaded: inside.some(r => r.isLoaded),
    outside: outsideDirs.map(dir => ({ dir, files: outside.filter(r => r.dir === dir) })),
  }
}

// ---------- hooks ----------

/** Docked beside the chat, or as the small widget the desktop keeps beside it or in a corner. */
const open = ($: EngineInterface, asWidget = false) =>
  $.ui.open(asWidget ? { id: PANE, title: TITLE, placement: 'widget' } : { id: PANE, title: TITLE, columns: 56 })

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'instructions',
      description: 'Show the workdir tree with the instruction files that are loaded highlighted',
    })
    void refreshAll($)
    // The desktop keeps a glance of it in the column beside the chat from the start.
    if (e.surface === 'desktop' && e.isInteractive) void open($, true)

    return result
  })

  // The files behind the claudeMd block, once per conversation (and after a compaction or /clear).
  on('prompt.context', async ($, e, next) => {
    const result = await next(e)
    const files = result.instructionFiles ?? e.instructionFiles
    if (files) {
      await update($, startFiles, () =>
        files.map(f => ({ path: f.path, kind: f.kind, parent: f.parent, chars: f.content.length })),
      )
      await update($, nestedFiles, () => [])
    }

    return result
  })

  // A CLAUDE.md the engine attaches later, as the model reads files under its directory.
  on('prompt.attachment', { type: 'nested_memory' }, async ($, e, next) => {
    const result = await next(e)
    const paths = pathsIn(e.text)
    if (paths.length > 0) {
      await update($, nestedFiles, list => {
        const known = new Set(list.map(f => f.path))
        const added = paths.filter(p => !known.has(p)).map(path => ({ path, at: Date.now() }))

        return [...list, ...added].slice(-200)
      })
    }

    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    void refreshUsage($)

    return result
  })

  on('command.run', { command: 'instructions' }, async ($, e) => {
    await refreshAll($)
    void open($, /^(mini|widget|w)$/i.test(e.args.trim()))

    // The pane is the answer: nothing goes to the transcript.
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await viewOf($)

    // A bar of the loaded tokens, one coloured run per tier, skills last.
    const width = Math.max(10, Math.min(e.props.placement === 'widget' ? 28 : 48, e.props.bodyColumns - 2))
    const byKind = KINDS.map(kind => ({
      kind,
      tokens:
        kind === 'skill'
          ? v.skillTokens
          : v.files.filter(r => (r.isNested && !r.tokens ? 'nested' : r.kind) === kind).reduce((n, r) => n + (r.tokens ?? 0), 0),
    })).filter(k => k.tokens > 0)
    const cells = byKind.map(k => Math.max(1, Math.round((k.tokens / Math.max(1, v.total)) * width)))

    const bar = (
      <Box mono flexDirection="row">
        {byKind.map((k, i) => (
          <Text color={KIND_COLOR[k.kind]}>{'█'.repeat(cells[i] ?? 1)}</Text>
        ))}
      </Box>
    )

    const mark = (r: Row) => (r.isSkill ? (r.isLoaded ? '◆ ' : '◇ ') : r.isNested ? '◐ ' : r.isLoaded ? '● ' : '○ ')

    // The glance: no buttons (clicks may not reach a widget), what is loaded only.
    if (e.props.placement === 'widget') {
      const files = [...v.files].sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0))
      const fileSkills = v.loaded.filter(r => r.isSkill)
      const groups = [
        ...(fileSkills.length > 0 ? [{ name: 'own (on disk)', list: fileSkills, tokens: fileSkills.reduce((n, r) => n + (r.tokens ?? 0), 0) }] : []),
        ...v.skillGroups,
      ]
      const shownGroups = groups.slice(0, 6)

      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <Text>
              <Text bold>Instructions</Text>
              <Text dimColor>{`  ${v.files.length} · ~${tok(v.instructionTokens)}`}</Text>
            </Text>
            <Text>
              <Text bold>Skills</Text>
              <Text dimColor>{`  ${v.skills.length} · ~${tok(v.skillTokens)}`}</Text>
            </Text>
          </Box>
          {bar}
          <Box mono flexDirection="column">
            {files.map(r => (
              <Text wrap="truncate-end">
                <Text color={r.isNested ? 'warning' : KIND_COLOR[r.kind] ?? 'success'}>{mark(r)}</Text>
                <Text bold>{r.name}</Text>
                <Text dimColor>{`  ${split(r.dir).name || r.dir}/`}</Text>
                <Text dimColor>{r.tokens !== undefined ? `  ${tok(r.tokens)}` : ''}</Text>
              </Text>
            ))}
            {shownGroups.map(g => (
              <Text wrap="truncate-end">
                <Text color={KIND_COLOR.skill}>{'◆ '}</Text>
                <Text bold>{g.name}</Text>
                <Text dimColor>{`  ${g.list.length}  ${tok(g.tokens)}`}</Text>
              </Text>
            ))}
            {groups.length > shownGroups.length && <Text dimColor>{`◆ +${groups.length - shownGroups.length} more sources`}</Text>}
          </Box>
          {v.notLoaded > 0 && <Text dimColor>{`○ +${v.notLoaded} on disk, not loaded`}</Text>}
        </Box>
      )
    }

    const fileLine = (r: Row) =>
      r.isLoaded ? (
        <Text>
          <Text color={r.isSkill ? KIND_COLOR.skill : r.isNested ? 'warning' : 'success'}>{mark(r)}</Text>
          <Text bold backgroundColor="diffAddedDimmed">{` ${r.name} `}</Text>
          <Text color={KIND_COLOR[r.kind] ?? 'text'}>{` ${r.isNested ? 'nested' : r.kind}`}</Text>
          <Text dimColor>{r.tokens !== undefined ? ` ${tok(r.tokens)}` : ''}</Text>
          <Text color="subtle">{r.parent ? `  ← @${split(r.parent).name}` : ''}</Text>
        </Text>
      ) : (
        <Text dimColor>
          {mark(r)}
          {r.name}
          <Text italic>{'  not loaded'}</Text>
        </Text>
      )

    const dirLine = (d: Dir) => (d.hasLoaded ? <Text bold>{`${d.name}/`}</Text> : <Text dimColor>{`${d.name}/`}</Text>)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text>
            <Text bold color="success">{`${v.files.length} files`}</Text>
            <Text dimColor>{` ~${tok(v.instructionTokens)}  ·  `}</Text>
            <Text bold color={KIND_COLOR.skill}>{`${v.skills.length} skills`}</Text>
            <Text dimColor>{` ~${tok(v.skillTokens)}  ·  ${v.notLoaded} not loaded`}</Text>
          </Text>
          {bar}
          <Box flexDirection="row" gap={2} flexWrap="wrap">
            {byKind.map(k => (
              <Text>
                <Text color={KIND_COLOR[k.kind]}>■ </Text>
                <Text dimColor>{`${k.kind} ${tok(k.tokens)}`}</Text>
              </Text>
            ))}
          </Box>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Button
            onPress={async () => {
              await update($, onlyLoaded, x => !x)
            }}
          >
            {v.isOnly ? 'Show all' : 'Only loaded'}
          </Button>
          <Button
            onPress={async () => {
              await refreshAll($)
            }}
          >
            Refresh
          </Button>
        </Box>

        <Box flexDirection="column">
          <Text dimColor>WORKDIR</Text>
          <Box mono flexDirection="column">
            <Text bold={v.rootHasLoaded}>{`${short(v.rootPath)}/`}</Text>
            {v.tree.map(l => (
              <Text>
                <Text color="subtle">{l.guide}</Text>
                {l.dir ? dirLine(l.dir) : fileLine(l.file!)}
              </Text>
            ))}
            {v.tree.length === 0 && <Text dimColor>└─ nothing found yet: press Refresh</Text>}
          </Box>
        </Box>

        {v.outside.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor>OUTSIDE WORKDIR</Text>
            <Box mono flexDirection="column">
              {v.outside.map(g => (
                <Box flexDirection="column">
                  <Text bold>{`${short(g.dir)}/`}</Text>
                  {g.files.map((f, i) => (
                    <Text>
                      <Text color="subtle">{i === g.files.length - 1 ? '└─ ' : '├─ '}</Text>
                      {fileLine(f)}
                    </Text>
                  ))}
                </Box>
              ))}
            </Box>
          </Box>
        )}

        {v.skillGroups.length > 0 && (
          <Box flexDirection="column" gap={1}>
            <Text dimColor>SKILLS FROM PLUGINS, BUILT-IN AND MCP</Text>
            {v.skillGroups.map(g => (
              <Box flexDirection="column">
                <Text>
                  <Text color={KIND_COLOR.skill}>{'◆ '}</Text>
                  <Text bold>{g.name}</Text>
                  <Text dimColor>{`  ${g.list.length} · ${tok(g.tokens)} tok`}</Text>
                </Text>
                <Box paddingLeft={2}>
                  <Text dimColor>{g.list.map(sk => sk.name.replace(`${g.name}:`, '')).join(' · ')}</Text>
                </Box>
              </Box>
            ))}
          </Box>
        )}

        <Text dimColor>
          {'● loaded  ◐ loaded later  ◆ skill  ○ ◇ on disk, not loaded'}
          {v.at > 0 ? `  ·  tokens as of ${new Date(v.at).toLocaleTimeString()}` : ''}
        </Text>
      </Box>
    )
  })
}
