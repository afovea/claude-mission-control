import { expect, mock, test } from 'claude-code/testing'
import type { Mounted } from 'claude-code/testing'
import type { AgentInfo, On, ProcessRunResult } from 'claude-code'

const ROOT = '/work/project'
const REPO = 'example-org/example-repo'
const NOW = Date.parse('2026-12-05T12:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PANE = {
  plugin: 'mission-control',
  component: 'Pane',
  requestId: 'mission-control',
  props: {
    title: 'Mission control',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const LONG_TITLE =
  'Resolve the clash between the settings page layout and the new notification system on the dashboard'

const SESSIONS = [
  {
    sessionId: 'local_running',
    title: 'Add settings page',
    cwd: `${ROOT}/.claude/worktrees/settings`,
    isRunning: true,
    prNumber: 401,
    prState: 'OPEN',
    lastActivityAt: new Date(NOW - 5 * MIN).toISOString(),
  },
  {
    sessionId: 'local_merged',
    title: 'Old header work',
    cwd: ROOT,
    isRunning: false,
    prNumber: 390,
    prState: 'MERGED',
    lastActivityAt: new Date(NOW - 3 * HOUR).toISOString(),
  },
  {
    sessionId: 'local_idle',
    title: 'Idle chat',
    cwd: ROOT,
    isRunning: false,
    lastActivityAt: new Date(NOW - 2 * HOUR).toISOString(),
  },
  {
    sessionId: 'local_other',
    title: 'Other project',
    cwd: '/work/other',
    isRunning: true,
    lastActivityAt: new Date(NOW).toISOString(),
  },
  {
    sessionId: 'local_lookalike',
    title: 'Lookalike project',
    cwd: '/work/project-two',
    isRunning: true,
    lastActivityAt: new Date(NOW).toISOString(),
  },
]

const ME = { login: 'me' }
const THEM = { login: 'someone-else' }
const OPEN_PRS = [
  {
    number: 399,
    title: LONG_TITLE,
    author: ME,
    headRefName: 'fix/settings-layout',
    isDraft: false,
    mergeStateStatus: 'DIRTY',
    statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
  },
  {
    number: 400,
    title: 'Log the notification decision',
    author: ME,
    headRefName: 'docs/notify-decision',
    isDraft: false,
    mergeStateStatus: 'DIRTY',
    statusCheckRollup: [],
  },
  {
    number: 401,
    title: 'Add settings page',
    author: ME,
    headRefName: 'feature/settings',
    isDraft: false,
    mergeStateStatus: 'BLOCKED',
    statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: '' }],
  },
  {
    number: 402,
    title: 'Queue held fix',
    author: ME,
    headRefName: 'fix/held',
    isDraft: false,
    mergeStateStatus: 'DIRTY',
    statusCheckRollup: [],
  },
  {
    number: 403,
    title: 'Rebase me',
    author: ME,
    headRefName: 'fix/behind',
    isDraft: false,
    mergeStateStatus: 'BEHIND',
    statusCheckRollup: [],
  },
  {
    number: 405,
    title: 'Someone else work',
    author: THEM,
    headRefName: 'feature/theirs',
    isDraft: false,
    mergeStateStatus: 'DIRTY',
    statusCheckRollup: [],
  },
]

const MERGED_PRS = [
  { number: 390, title: 'Old header work', author: ME, mergedAt: new Date(NOW - 2 * HOUR).toISOString() },
  { number: 388, title: 'Not mine', author: THEM, mergedAt: new Date(NOW - MIN).toISOString() },
  { number: 380, title: 'Older work', author: ME, mergedAt: new Date(NOW - DAY).toISOString() },
]

const unix = (ms: number) => String(Math.floor(ms / 1000))
const LOCAL_REFS = [
  `feature/local-try\t${unix(NOW - HOUR)}`,
  `feature/pushed-try\t${unix(NOW - 3 * HOUR)}`,
  `fix/settings-layout\t${unix(NOW - HOUR)}`,
  `feature/abandoned\t${unix(NOW - 5 * DAY)}`,
].join('\n')
const REMOTE_REFS = ['HEAD', 'develop', 'main', 'feature/pushed-try', 'fix/settings-layout'].join('\n')
const ALL_PRS = [...OPEN_PRS, ...MERGED_PRS].map(pr => ({ headRefName: 'headRefName' in pr ? pr.headRefName : 'x' }))

const PS = [
  `  14:05 node ${ROOT}/web/node_modules/.bin/vitest related --run src/a.ts`,
  `  14:02 sh -c ${ROOT}/web/node_modules/.bin/vitest related --run src/a.ts`,
  ` 01:02:03 node /elsewhere/proj/node_modules/.bin/tsc --noEmit`,
  `  00:30 npm exec vitest related`,
].join('\n')

const MQ = [
  'lease: host, heartbeat 5 s ago',
  'now: #402 on host since 2026-12-05T11:50:00Z, checks (attempt 1)',
  'queue:',
  '  1. #1413 fix/other [fix] (since 2026-12-05T11:55:00Z)',
  '',
].join('\n')

const QUEUE_CONFIG = { integrationBranch: 'develop', submit: { requireReviewNote: true } }

const agent = (fields: Partial<AgentInfo>) => fields as AgentInfo

const ok = (stdout: string, exitCode = 0): { value: ProcessRunResult } => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
const fail = (stderr: string): { value: ProcessRunResult } => ({
  value: { exitCode: 1, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

type World = {
  agents?: AgentInfo[]
  // The repository's merge-queue.config.json; absent: no such file.
  queueConfig?: Record<string, unknown>
  hasQueueCommand?: boolean
  isGit?: boolean
  origin?: string
  gh?: 'ok' | 'missing' | 'signed-out'
  hasSessionList?: boolean
}

type Recorded = {
  prompts: string[]
  toasts: string[]
  archived: string[]
  toolCalls: Array<Record<string, unknown>>
  argv: string[]
  // Commands (argv[0]) that fail from now on, with "<name>: lease lost".
  down: Set<string>
}

// Every engine source the pane reads, faked beneath the mod.
function fakeEngine(on: On, world: World = {}): Recorded {
  const queueConfig = 'queueConfig' in world ? world.queueConfig : QUEUE_CONFIG
  const {
    agents = AGENTS,
    hasQueueCommand = true,
    isGit = true,
    origin = `git@github.com:${REPO}.git`,
    gh = 'ok',
    hasSessionList = true,
  } = world
  const seen: Recorded = { prompts: [], toasts: [], archived: [], toolCalls: [], argv: [], down: new Set() }
  mock.clock(on, { now: NOW })
  on('session.root', () => ({ value: ROOT }))
  on('agent.list', () => ({ value: agents }))
  on('fs.read', (_, e, next) => {
    // The engine resolves the path first: C:\work\project\... on Windows.
    const path = e.path.replace(/\\/g, '/')
    if (path.endsWith(`${ROOT}/merge-queue.config.json`) && isGit && queueConfig) {
      return { value: JSON.stringify(queueConfig) }
    }
    return next(e) // no such file on disk: ENOENT
  })
  on('mcp.call', (_, e) => {
    if (e.tool === 'list_sessions') {
      if (!hasSessionList) throw new Error('MCP server "ccd_session_mgmt" is not connected')
      return { value: { isError: false, content: [{ type: 'text', text: JSON.stringify(SESSIONS) }] } }
    }
    seen.archived.push(String(e.args.session_id))
    return { value: { isError: false, content: [{ type: 'text', text: 'archived' }] } }
  })
  on('process.run', (_, e, next) => {
    const argv = e.argv.join(' ')
    const name = e.argv[0] ?? ''
    seen.argv.push(argv)
    if (seen.down.has(name)) {
      return { value: { exitCode: 2, stdout: '', stderr: `${name}: lease lost\nmore`, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    // A command that is not installed: the engine itself cannot start it.
    if (name === 'gh' && gh === 'missing') return next({ ...e, argv: ['no-such-command-for-this-test'] })
    if (name === 'gh' && gh === 'signed-out') {
      return fail('To get started with GitHub CLI, please run:  gh auth login')
    }
    if (name === 'git' && !isGit) return fail('fatal: not a git repository (or any of the parent directories): .git')
    if (argv.startsWith('ps ')) return ok(PS)
    if (argv.startsWith('sh -c command -v')) return hasQueueCommand ? ok('/usr/local/bin/mq\n') : fail('')
    if (argv.includes('rev-parse --path-format=absolute')) return ok(`${ROOT}/.git\n${ROOT}\n`)
    if (argv.includes('remote get-url origin')) return ok(`${origin}\n`)
    if (argv.includes('gitflow.branch.develop')) return fail('')
    if (argv.includes('symbolic-ref')) return ok('origin/main\n')
    if (argv.startsWith('gh api user')) return ok('me\n')
    if (argv.startsWith('gh repo view')) return fail('none of the git remotes point to a known GitHub host')
    if (argv.includes('--state open')) return ok(JSON.stringify(OPEN_PRS))
    if (argv.includes('--state merged')) return ok(JSON.stringify(MERGED_PRS))
    if (argv.includes('--state all')) return ok(JSON.stringify(ALL_PRS))
    if (argv.includes(' fetch ')) return ok('')
    if (argv.includes('merge-tree')) {
      // The decision-log PR merges cleanly under the repo's merge drivers.
      return ok('', argv.endsWith('origin/docs/notify-decision') ? 0 : 1)
    }
    if (argv.includes('refs/heads')) return ok(LOCAL_REFS)
    if (argv.includes('refs/remotes/origin')) return ok(REMOTE_REFS)
    if (argv.startsWith('mq ')) return ok(MQ)
    return fail(`unexpected ${argv}`)
  })
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    seen.prompts.push(e.text)
    return { text: e.text }
  })
  on('tool.call', (_, e) => {
    seen.toolCalls.push(e as unknown as Record<string, unknown>)
    return { result: {} }
  })
  return seen
}

const AGENTS = [
  agent({ id: 'a1', description: 'Map the header code', type: 'Explore', status: 'running', startTime: NOW - 4 * MIN }),
  agent({ id: 'a2', description: 'Read the routing docs', type: 'general-purpose', status: 'completed', startTime: NOW - 30 * MIN }),
  agent({ id: 'a3', description: 'Ancient job', type: 'Explore', status: 'completed', startTime: NOW - 2 * HOUR }),
]

const SURFACES = ['terminal', 'desktop'] as const

function reader<S extends 'terminal' | 'desktop'>(ui: Mounted<S, 'Pane'>) {
  return {
    text: async (pattern: RegExp) => (await ui.find({ type: 'Text', text: pattern }))?.text,
    // A Link keeps no key in the drawing: find it by its label.
    links: async (label: string) =>
      (await ui.findAll({ type: 'Link', text: label })).map(link => link.props.href),
  }
}

test('the pane finds the project, filters the rest and offers the right buttons', async ($, on) => {
  fakeEngine(on)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    const { text, links } = reader(ui)

    // Header
    expect(await text(/updated/)).toBe(
      '1 session running · 1 subagent · 5 open PRs (1 need work) · 2 branches with no PR · 1 check run · updated now ago',
    )

    // Sessions: tails, filtering, the done row
    expect(await text(/Add settings page {2}#401/)).toBe('● Add settings page  #401 open · working')
    expect(await text(/Idle chat/)).toBe('○ Idle chat  idle 2h')
    expect(await text(/Other project/)).toBeUndefined()
    expect(await text(/Lookalike project/)).toBeUndefined()
    expect(await text(/[●○] Old header work/)).toBeUndefined()
    expect(await text(/idle with merged/)).toBe('✓ 1 idle with merged or closed PRs  ')
    expect(await ui.find({ key: 'archive-done' })).toBeDefined()
    expect(await ui.find({ key: 'catchup-local_running' })).toBeDefined()
    expect(await ui.find({ key: 'catchup-local_merged' })).toBeUndefined()

    // Subagents
    expect(await text(/Map the header code/)).toBe('● Explore: Map the header code  running · 4m')
    expect(await text(/Read the routing docs/)).toBe('✓ general-purpose: Read the routing docs  completed · 30m')
    expect(await text(/Ancient job/)).toBeUndefined()
    expect(await ui.find({ key: 'stop-a1' })).toBeDefined()
    expect(await ui.find({ key: 'stop-a2' })).toBeUndefined()

    // Not in a PR yet: one check row, the branch tails
    expect(await ui.findAll({ type: 'Text', text: /vitest related in web/ })).toHaveLength(1)
    expect(await text(/vitest related in web/)).toBe('● vitest related in web  running 14m')
    expect(await text(/tsc in/)).toBeUndefined()
    expect(await text(/feature\/local-try/)).toBe('○ feature/local-try  local only · last commit 1h')
    expect(await text(/feature\/pushed-try/)).toBe('○ feature/pushed-try  pushed · last commit 3h')
    expect(await text(/feature\/abandoned/)).toBeUndefined()
    expect(await text(/○ fix\/settings-layout/)).toBeUndefined()
    // The base is the merge queue's integration branch.
    expect(await links('Diff')).toEqual([
      `https://github.com/${REPO}/compare/develop...feature/pushed-try`,
    ])

    // Open PRs: the long title whole, states and buttons
    expect(await text(/#399/)).toBe(`! #399 ${LONG_TITLE}  conflicts`)
    expect(await text(/#400/)).toBe('✓ #400 Log the notification decision  conflicts on GitHub only')
    expect(await text(/#401 Add/)).toBe('! #401 Add settings page  checks running')
    expect(await text(/#402/)).toBe('✓ #402 Queue held fix  conflicts · in the queue')
    expect(await text(/#403/)).toBe('✓ #403 Rebase me  behind develop')
    expect(await text(/#405/)).toBeUndefined()
    expect(await links('Open')).toEqual(
      [399, 400, 401, 402, 403].map(n => `https://github.com/${REPO}/pull/${n}`),
    )
    expect(await ui.find({ key: 'fix-399' })).toBeDefined()
    expect(await ui.find({ key: 'queue-399' })).toBeUndefined()
    expect(await ui.find({ key: 'fix-400' })).toBeUndefined()
    expect(await ui.find({ key: 'queue-400' })).toBeDefined()
    expect(await ui.find({ key: 'fix-401' })).toBeUndefined()
    expect(await ui.find({ key: 'queue-401' })).toBeUndefined()
    expect(await ui.find({ key: 'fix-402' })).toBeUndefined()
    expect(await ui.find({ key: 'queue-402' })).toBeUndefined()
    expect(await ui.find({ key: 'queue-403' })).toBeDefined()

    // Merge queue and recent merges
    expect(await text(/^Merge queue$/)).toBe('Merge queue')
    expect(await text(/^Recently merged$/)).toBeUndefined()
    expect(await links('Dashboard')).toEqual([])
    expect(await text(/^now: #402/)).toBe('now: #402 on host since 2026-12-05T11:50:00Z, checks (attempt 1)')
    expect(await text(/#390/)).toBe('✓ #390 Old header work  merged 2h ago')
    expect(await text(/#380/)).toBe('✓ #380 Older work  merged 1d ago')
    expect(await text(/#388/)).toBeUndefined()

    expect(await text(/⚠/)).toBeUndefined()
    expect(await text(/Needs/)).toBeUndefined()
    await ui.unmount()
  }
})

test('without a merge queue the pane shows recent merges and no Queue buttons', async ($, on) => {
  const seen = fakeEngine(on, { queueConfig: undefined })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    const { text, links } = reader(ui)

    expect(await text(/^Merge queue$/)).toBeUndefined()
    expect(await text(/^Recently merged$/)).toBe('Recently merged')
    expect(await text(/#390/)).toBe('✓ #390 Old header work  merged 2h ago')
    expect(await text(/^now: #402/)).toBeUndefined()
    // The base is origin's HEAD branch.
    expect(await links('Diff')).toEqual([`https://github.com/${REPO}/compare/main...feature/pushed-try`])
    expect(await text(/#403/)).toBe('✓ #403 Rebase me  behind main')
    expect(await text(/#402/)).toBe('! #402 Queue held fix  conflicts')
    expect(await ui.find({ key: 'queue-400' })).toBeUndefined()
    expect(await ui.find({ key: 'queue-403' })).toBeUndefined()
    expect(await ui.find({ key: 'fix-402' })).toBeDefined()
    expect(await text(/⚠/)).toBeUndefined()
    await ui.unmount()
  }
  expect(seen.argv.some(argv => argv.startsWith('mq '))).toBe(false)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'fix-399' })
  const fix = seen.prompts.at(-1) ?? ''
  expect(fix).toContain(`PR #399 "${LONG_TITLE}" shows "conflicts".`)
  expect(fix).toContain('git merge-tree --write-tree --name-only origin/main origin/fix/settings-layout')
  expect(fix).not.toContain('queue')
  await ui.unmount()
})

test('a queue config with no queue command on PATH leaves the queue out', async ($, on) => {
  fakeEngine(on, { hasQueueCommand: false })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Text', text: /^Recently merged$/ }))?.text).toBe('Recently merged')
  expect(await ui.find({ key: 'queue-400' })).toBeUndefined()
  await ui.unmount()
})

test(
  'options name the repository and base branch, and turn the queue on with a dashboard',
  {
    options: {
      repository: 'other-org/other-repo',
      baseBranch: 'trunk',
      mergeQueue: 'on',
      mergeQueueCommand: 'mq',
      mergeQueueDashboard: 'http://127.0.0.1:9999/',
    },
  },
  async ($, on) => {
    const seen = fakeEngine(on, { queueConfig: undefined, hasQueueCommand: false })
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'refresh' })
    const { text, links } = reader(ui)

    expect(await links('Diff')).toEqual([
      'https://github.com/other-org/other-repo/compare/trunk...feature/pushed-try',
    ])
    expect((await links('Open'))[0]).toBe('https://github.com/other-org/other-repo/pull/399')
    expect(await text(/#403/)).toBe('✓ #403 Rebase me  behind trunk')
    expect(await text(/^Merge queue$/)).toBe('Merge queue')
    expect(await links('Dashboard')).toEqual(['http://localhost:9999/'])
    expect(seen.argv).toContain('mq --project other-org/other-repo status')
    expect(seen.argv.some(argv => argv.includes('remote get-url'))).toBe(false)

    // No review note is asked for without the queue's config saying so.
    await ui.press({ key: 'queue-403' })
    expect(seen.prompts.at(-1)).toBe('Submit PR #403 "Rebase me" to the merge queue with mq.')
    await ui.unmount()
  },
)

test('the queue switched off stays off even where it is detected', { options: { mergeQueue: 'off' } }, async ($, on) => {
  const seen = fakeEngine(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Text', text: /^Recently merged$/ }))?.text).toBe('Recently merged')
  expect(seen.argv.some(argv => argv.startsWith('mq '))).toBe(false)
  // Without the queue its config does not choose the base: origin's HEAD does.
  expect((await ui.find({ type: 'Text', text: /#403/ }))?.text).toBe('✓ #403 Rebase me  behind main')
  await ui.unmount()
})

test('outside a git repository each GitHub section says what it needs', async ($, on) => {
  fakeEngine(on, { isGit: false })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    const { text } = reader(ui)

    const notGit = 'Needs a git repository: this folder is not in one (or git is not installed).'
    expect(await text(/^Branches:/)).toBe(`Branches: ${notGit}`)
    expect((await ui.findAll({ type: 'Text', text: notGit })).length).toBeGreaterThanOrEqual(2)
    expect(await text(/updated/)).toBe('1 session running · 1 subagent · 1 check run · updated now ago')
    // Sessions and subagents still draw.
    expect(await text(/Idle chat/)).toBe('○ Idle chat  idle 2h')
    expect(await text(/^Recently merged$/)).toBe('Recently merged')
    expect(await text(/⚠/)).toBeUndefined()
    await ui.unmount()
  }
})

test('without gh the GitHub sections say to install it', async ($, on) => {
  fakeEngine(on, { gh: 'missing' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const need = 'Needs the GitHub CLI: install gh, then run gh auth login.'
  expect((await ui.findAll({ type: 'Text', text: need })).length).toBe(3)
  expect((await ui.find({ type: 'Text', text: /^Branches:/ }))?.text).toBe(`Branches: ${need}`)
  expect(await ui.find({ type: 'Text', text: /⚠/ })).toBeUndefined()
  await ui.unmount()
})

test('with gh signed out the GitHub sections say to sign in', async ($, on) => {
  fakeEngine(on, { gh: 'signed-out', queueConfig: undefined })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  expect((await ui.findAll({ type: 'Text', text: 'Needs gh signed in: run gh auth login.' })).length).toBe(3)
  expect(await ui.find({ type: 'Text', text: /⚠/ })).toBeUndefined()
  await ui.unmount()
})

test('a remote that is not on GitHub asks for the repository option', async ($, on) => {
  fakeEngine(on, { origin: 'https://gitlab.example.com/team/app.git', queueConfig: undefined })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const need = 'Needs a GitHub repository: origin is not on GitHub. Set the repository option to owner/name.'
  expect((await ui.findAll({ type: 'Text', text: need })).length).toBe(3)
  expect(await ui.find({ type: 'Text', text: /⚠/ })).toBeUndefined()
  await ui.unmount()
})

test('without the desktop session list the Sessions section says so', async ($, on) => {
  fakeEngine(on, { hasSessionList: false })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ type: 'Text', text: /session list/ }))?.text).toMatch(
    /^Needs the Claude desktop app's session list \(/,
  )
  expect(await ui.find({ type: 'Text', text: /No other sessions/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /⚠/ })).toBeUndefined()
  // The rest still draws.
  expect((await ui.find({ type: 'Text', text: /#399/ }))?.text).toBe(`! #399 ${LONG_TITLE}  conflicts`)
  await ui.unmount()
})

test('on Windows the pane uses PowerShell, where and cmd, and compares paths case-blind', async ($, on) => {
  const WIN = 'D:\\Work\\Project'
  const seen: string[] = []
  mock.clock(on, { now: NOW })
  on('session.root', () => ({ value: WIN }))
  on('agent.list', () => ({ value: [] }))
  on('fs.read', (_, e, next) =>
    /merge-queue\.config\.json$/.test(e.path) ? { value: JSON.stringify(QUEUE_CONFIG) } : next(e),
  )
  on('mcp.call', () => ({
    value: {
      isError: false,
      content: [
        {
          type: 'text',
          text: JSON.stringify([
            { sessionId: 'w1', title: 'Lower-case drive', cwd: 'd:/work/project/.claude/worktrees/a', isRunning: true, lastActivityAt: new Date(NOW).toISOString() },
            { sessionId: 'w2', title: 'Backslashes', cwd: 'D:\\Work\\Project', isRunning: false, lastActivityAt: new Date(NOW - HOUR).toISOString() },
            { sessionId: 'w3', title: 'Elsewhere', cwd: 'D:\\Work\\Project-two', isRunning: true, lastActivityAt: new Date(NOW).toISOString() },
          ]),
        },
      ],
    },
  }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    seen.push(argv)
    if (argv.startsWith('powershell ')) {
      return ok(
        [
          '840 "C:\\Program Files\\nodejs\\node.exe" D:\\Work\\Project\\web\\node_modules\\.bin\\..\\vitest\\vitest.mjs related --run',
          '60 "C:\\Program Files\\nodejs\\node.exe" D:\\Work\\Project-two\\node_modules\\typescript\\bin\\tsc --noEmit',
        ].join('\r\n'),
      )
    }
    if (argv === 'where mq') return ok('C:\\tools\\mq.cmd\r\n')
    if (argv.includes('rev-parse --path-format=absolute')) return ok('D:/Work/Project/.git\nD:/Work/Project\n')
    if (argv.includes('remote get-url origin')) return ok(`https://github.com/${REPO}.git\n`)
    if (argv.startsWith('gh api user')) return ok('me\n')
    if (argv.startsWith('cmd /d /s /c mq ')) return ok(MQ)
    if (argv.startsWith('gh pr list')) return ok('[]')
    if (argv.includes('for-each-ref')) return ok('')
    return fail(`unexpected ${argv}`)
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const { text } = reader(ui)
  expect(await text(/Lower-case drive/)).toBe('● Lower-case drive  working')
  expect(await text(/Backslashes/)).toBe('○ Backslashes  idle 1h')
  expect(await text(/Elsewhere/)).toBeUndefined()
  expect(await text(/vitest related in web/)).toBe('● vitest related in web  running 14m')
  expect(await text(/tsc in/)).toBeUndefined()
  expect(await text(/^now: #402/)).toBe('now: #402 on host since 2026-12-05T11:50:00Z, checks (attempt 1)')
  expect(seen).toContain(`cmd /d /s /c mq --project ${REPO} status`)
  expect(seen.some(argv => argv.startsWith('ps '))).toBe(false)
  expect(await text(/⚠/)).toBeUndefined()
  await ui.unmount()
})

test('the pane hides Fix while a live subagent names the PR', async ($, on) => {
  fakeEngine(on, {
    agents: [
      agent({ id: 'a9', description: 'Fix #399 conflicts', type: 'general-purpose', status: 'running', startTime: NOW - MIN }),
    ],
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ key: 'fix-399' })).toBeUndefined()
  await ui.unmount()
})

test('a widget shows the one-line glance alone', async ($, on) => {
  fakeEngine(on)
  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await dock.press({ key: 'refresh' })
  await dock.unmount()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  const texts = await ui.findAll({ type: 'Text' })
  expect(texts).toHaveLength(1)
  expect(texts[0]?.text).toBe(
    '1 session running · 1 subagent · 5 open PRs (1 need work) · 2 branches with no PR · 1 check run',
  )
  await ui.unmount()
})

test('before the first refresh the header says Loading', async ($, on) => {
  mock.clock(on, { now: NOW })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Loading/ }))?.text).toBe('Loading…')
  expect(await ui.find({ type: 'Text', text: /Needs/ })).toBeUndefined()
  await ui.unmount()
})

test('the buttons hand Claude the jobs and act', async ($, on) => {
  const seen = fakeEngine(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  await ui.press({ key: 'catchup-local_idle' })
  expect(seen.prompts.at(-1)).toBe(
    'Catch me up on the session "Idle chat" (local_idle): read its recent transcript and tell me in a few lines what it did, where it stands and whether it is waiting on me.',
  )
  expect(seen.toasts.at(-1)).toBe('Sent to Claude in this chat')

  await ui.press({ key: 'fix-399' })
  const fix = seen.prompts.at(-1) ?? ''
  expect(fix).toContain(`PR #399 "${LONG_TITLE}" shows "conflicts" and is not in the merge queue.`)
  expect(fix).toContain('mq status 399')
  expect(fix).toContain('git merge-tree --write-tree --name-only origin/develop origin/fix/settings-layout')
  expect(fix).not.toContain('merge the latest develop')

  await ui.press({ key: 'queue-400' })
  expect(seen.prompts.at(-1)).toBe(
    'Submit PR #400 "Log the notification decision" to the merge queue with mq, once you have checked its description has the Reviewed: line. Its "conflicts" are only in files the repo union-merges, which the queue merges itself: do not merge develop into it first.',
  )

  await ui.press({ key: 'brief' })
  expect(seen.prompts.at(-1)).toBe(
    'Brief me from Mission control: which sessions and PRs in this project need me now, and what each is waiting on. Only sessions whose folder is in this project, as the Mission control pane lists them; leave other projects out. Read the recent transcripts of idle ones that are not finished. Most urgent first, a line each.',
  )

  await ui.press({ key: 'archive-done' })
  expect(seen.archived).toEqual(['local_merged'])
  expect(seen.toasts).toContain(
    "Archived 1 of 1 finished sessions (the sidebar's archive keeps them)",
  )

  await ui.press({ key: 'stop-a1' })
  const stop = seen.toolCalls.find(call => call.tool === 'TaskStop')
  expect(stop?.task_id).toBe('a1')
  expect(seen.toasts).toContain('Stopped: Map the header code')
  await ui.unmount()
})

test('a failing source keeps its last value and reports an error', async ($, on) => {
  const seen = fakeEngine(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'refresh' })

  seen.down.add('mq')
  await ui.press({ key: 'refresh' })

  expect((await ui.find({ type: 'Text', text: /⚠/ }))?.text).toBe('⚠ queue: mq: lease lost')
  // The queue keeps its last good lines, so #402 still reads as queued.
  expect((await ui.find({ type: 'Text', text: /#402/ }))?.text).toContain('in the queue')
  expect(await ui.find({ key: 'fix-402' })).toBeUndefined()
  await ui.unmount()
})

test('session start registers the command and tool and opens the pane', async ($, on) => {
  fakeEngine(on)
  const registered: string[] = []
  const opened: string[] = []
  on('command.register', (_, e) => {
    registered.push(`/${e.name}`)
    return { value: { command: e.name } }
  })
  on('tool.register', (_, e) => {
    registered.push(e.name)
    return { value: { tool: `mcp__mission-control__${e.name}` } }
  })
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })

  expect(registered).toEqual(['/mission', 'open'])
  expect(opened).toEqual(['mission-control'])
})
