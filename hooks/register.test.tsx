import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'loaded-instructions',
  component: 'Pane',
  requestId: 'loaded-instructions',
  props: {
    title: 'Instructions',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const f = (name: string, size = 100) => ({ name, kind: 'file', size, mtimeMs: 1, isLink: false })
const d = (name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })

// A small workdir: two repos with instructions, project + user skills, junk skipped.
const DISK: Record<string, unknown[]> = {
  '/work/ap': [f('CLAUDE.md', 40), f('AGENTS.md', 6000), d('.claude'), d('back'), d('front'), d('node_modules'), d('.git')],
  '/work/ap/.claude': [d('skills')],
  '/work/ap/.claude/skills': [d('deploy'), d('stale')],
  '/work/ap/.claude/skills/deploy': [f('SKILL.md', 900), d('scripts')],
  '/work/ap/.claude/skills/stale': [f('SKILL.md', 300)],
  '/work/ap/back': [f('CLAUDE.md', 800), d('.claude'), d('src')],
  '/work/ap/back/.claude': [d('rules')],
  '/work/ap/back/.claude/rules': [f('db.md', 400)],
  '/work/ap/back/src': [],
  '/work/ap/front': [f('AGENTS.md', 1200)],
  '/home/u/.claude': [d('skills')],
  '/home/u/.claude/skills': [d('browser')],
  '/home/u/.claude/skills/browser': [f('SKILL.md', 500)],
}

const setup = async ($: any, on: any, opened: unknown[] = []) => {
  on('command.register', () => ({ value: { command: 'instructions' } }))
  on('ui.open', (_: unknown, e: unknown) => {
    opened.push(e)

    return { value: { isPlaced: true } }
  })
  on('session.root', () => ({ value: '/work/ap' }))
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? '/home/u' : undefined }))
  on('fs.list', (_: unknown, e: { path: string }) => {
    if (e.path.includes('node_modules') || e.path.includes('.git')) throw new Error('walked into junk')

    return { value: DISK[e.path] ?? [] }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        window: 200000,
        breakdown: {
          memoryFiles: [
            { path: '/work/ap/CLAUDE.md', type: 'Project', tokens: 10 },
            { path: '/work/ap/AGENTS.md', type: 'Project', tokens: 1500 },
            { path: '/home/u/.claude/projects/x/memory/MEMORY.md', type: 'AutoMem', tokens: 9000 },
          ],
          skills: {
            totalSkills: 5,
            includedSkills: 5,
            tokens: 400,
            skillFrontmatter: [
              { name: 'deploy', source: 'projectSettings', tokens: 60 },
              { name: 'browser', source: 'userSettings', tokens: 40 },
              { name: 'superpowers:brainstorming', source: 'plugin', pluginName: 'superpowers', tokens: 120 },
              { name: 'superpowers:systematic-debugging', source: 'plugin', pluginName: 'superpowers', tokens: 100 },
              { name: 'init', source: 'built-in', tokens: 80 },
            ],
          },
        },
      },
    },
  }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('prompt.context', (_: unknown, e: any) => ({ blocks: e.blocks, instructionFiles: e.instructionFiles }))
  on('prompt.attachment', () => ({ text: 'same' }))

  await $.session.start({ cwd: '/work/ap', surface: 'desktop', isInteractive: true })
  await $.prompt.context({
    blocks: [{ name: 'claudeMd', text: '...' }],
    instructionFiles: [
      { path: '/work/ap/CLAUDE.md', kind: 'project', content: '@AGENTS.md' },
      { path: '/work/ap/AGENTS.md', kind: 'project', content: 'x'.repeat(400), parent: '/work/ap/CLAUDE.md' },
    ],
  })
  await $.prompt.attachment({
    type: 'nested_memory',
    text: 'Contents of /work/ap/back/CLAUDE.md (project instructions):\n\nhello',
    origin: { kind: 'engine' },
  } as never)
}

test('the command writes nothing to the chat and opens the pane', async ($, on) => {
  const opened: unknown[] = []
  await setup($, on, opened)
  opened.length = 0
  const out = (await $.command.run({ command: 'instructions', args: '' } as never)) as { text?: string }

  expect(out.text).toBeUndefined()
  expect(opened).toContainEqual(expect.objectContaining({ id: 'loaded-instructions', columns: 56 }))
})

test('the pane draws the tree with files and skills marked, on both surfaces', async ($, on) => {
  await setup($, on)
  await $.command.run({ command: 'instructions', args: '' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const text = async (re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text ?? ''

    expect(await text(/← @CLAUDE\.md/)).toMatch(/● +AGENTS\.md +project 1\.5k/)
    expect(await text(/◐ +CLAUDE\.md/)).toContain('nested')
    expect(await text(/\.claude\/skills\/$/)).toContain('├─ .claude/skills/')
    expect(await text(/◆ +deploy/)).toContain('skill 60')
    expect(await text(/◇ +stale/)).toContain('not loaded')
    expect(await text(/◆ +browser/)).toContain('skill 40')
    expect(await text(/○ +db\.md/)).toContain('not loaded')
    expect(await text(/brainstorming · /)).toBe('brainstorming · systematic-debugging')
    expect(await text(/built-in/)).toContain('1 · 80 tok')
    expect(await text(/skills ~/)).toContain('5 skills ~400')
    expect(await text(/src/)).toBe('')
    await ui.unmount()
  }
})

test('the widget lists what is loaded and opens on desktop start', async ($, on) => {
  const opened: unknown[] = []
  await setup($, on, opened)
  expect(opened).toContainEqual(expect.objectContaining({ placement: 'widget' }))
  opened.length = 0
  await $.command.run({ command: 'instructions', args: ' mini ' } as never)
  expect(opened).toContainEqual(expect.objectContaining({ placement: 'widget' }))

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement: 'widget', bodyColumns: 34 } })
    const text = async (re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text ?? ''

    expect(await text(/MEMORY\.md/)).toContain('memory/')
    expect(await text(/superpowers/)).toBe('◆ superpowers  2  220')
    expect(await text(/own \(on disk\)/)).toBe('◆ own (on disk)  2  100')
    expect(await text(/on disk, not/)).toBe('○ +3 on disk, not loaded')
    await ui.unmount()
  }
})
