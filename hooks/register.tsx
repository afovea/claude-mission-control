import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register, RenderChildren } from 'claude-code'

import type {
  AgentRow,
  Board,
  BranchRow,
  CheckRow,
  MergedRow,
  PrRow,
  SessionRow,
  Setup,
} from '../types'

const PANE = 'mission-control'
const TITLE = 'Mission control'

const FAST_MS = 15_000 // sessions, subagents, local checks: cheap
const SLOW_MS = 60_000 // GitHub and the merge queue: network
const RECENT_MS = 2 * 24 * 60 * 60 * 1000 // older branches with no PR count as abandoned
const BRANCH_CAP = 8
const MERGED_KEPT = 5
const MERGED_SHOWN = 3
const FINISHED_AGENT_MS = 60 * 60 * 1000
const ERROR_CAP = 160
const MIN_WIDTH = 20
const FETCH_TIMEOUT_MS = 120_000

const SESSIONS_SERVER = 'ccd_session_mgmt'
const QUEUE_CONFIG = 'merge-queue.config.json'
const SLOW_SOURCES = ['PRs:', 'merged:', 'branches:', 'queue:']
const LIVE = new Set(['pending', 'running', 'waiting'])
const FAILING = new Set(['FAILURE', 'ERROR', 'TIMED_OUT'])
const PENDING = new Set(['PENDING', 'IN_PROGRESS', 'QUEUED'])
const MERGE_STATES: Record<string, string> = {
  DIRTY: 'conflicts',
  BLOCKED: 'blocked',
  UNSTABLE: 'checks failing',
  CLEAN: 'ready',
  HAS_HOOKS: 'ready',
}
const GITHUB_ONLY = 'conflicts on GitHub only'
const NEEDS_FIX = new Set(['conflicts', 'checks failing'])
// A branch name safe to hand git as an argument: never an option.
const SAFE_BRANCH = /^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/
const SAFE_REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const GITHUB_REMOTE = /github\.com[:/]+([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/

const NOT_GIT = 'Needs a git repository: this folder is not in one (or git is not installed).'
const NO_GH = 'Needs the GitHub CLI: install gh, then run gh auth login.'
const GH_SIGNED_OUT = 'Needs gh signed in: run gh auth login.'
const NO_REMOTE =
  'Needs a GitHub repository: origin is not on GitHub. Set the repository option to owner/name.'
const NO_BASE = 'Needs the base branch: set the baseBranch option.'

const POSIX_CHECK =
  /^\s*(\S+)\s.*?(\S+)\/node_modules\/\.bin\/(vitest|tsc|eslint)(?:\s+([a-z]+))?/
// Windows has no `ps -Ao`: the same list comes from PowerShell, one line per
// node.exe as "<elapsed seconds> <command line>", where npm's shims run
// node_modules\.bin\..\<package>\<entry>. Encoded, so no quoting reaches it:
//   Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
//     '{0} {1}' -f [int]((Get-Date) - $_.CreationDate).TotalSeconds, $_.CommandLine }
const WINDOWS_PS =
  'RwBlAHQALQBDAGkAbQBJAG4AcwB0AGEAbgBjAGUAIABXAGkAbgAzADIAXwBQAHIAbwBjAGUAcwBzACAALQBGAGkAbAB0AGUAcgAgACIATgBhAG0AZQA9ACcAbgBvAGQAZQAuAGUAeABlACcAIgAgAHwAIABGAG8AcgBFAGEAYwBoAC0ATwBiAGoAZQBjAHQAIAB7ACAAJwB7ADAAfQAgAHsAMQB9ACcAIAAtAGYAIABbAGkAbgB0AF0AKAAoAEcAZQB0AC0ARABhAHQAZQApACAALQAgACQAXwAuAEMAcgBlAGEAdABpAG8AbgBEAGEAdABlACkALgBUAG8AdABhAGwAUwBlAGMAbwBuAGQAcwAsACAAJABfAC4AQwBvAG0AbQBhAG4AZABMAGkAbgBlACAAfQA='
const WINDOWS_CHECK =
  /^\s*(\d+)\s.*?(\S+)\/node_modules\/(?:\.bin\/\.\.\/)?(vitest\/vitest\.mjs|typescript\/bin\/tsc|eslint\/bin\/eslint\.js)(?:\s+([a-z]+))?/

const EMPTY: Board = {
  setup: { needs: {} },
  sessions: [],
  agents: [],
  prs: [],
  merged: [],
  branches: [],
  checks: [],
  queue: [],
  errors: [],
  updatedAt: 0,
}

// Session-scoped: survives a reload, not a new session.
const board = atom({ plugin: 'mission-control', key: 'board' } as const, EMPTY, {
  shape: 'board-3',
})

const BRIEF_TEXT =
  'Brief me from Mission control: which sessions and PRs in this project need me now, and what each is waiting on. Only sessions whose folder is in this project, as the Mission control pane lists them; leave other projects out. Read the recent transcripts of idle ones that are not finished. Most urgent first, a line each.'
const TOOL_DESCRIPTION =
  'Open the Mission control pane (sessions, subagents, PRs, merges) beside the chat. Call it when the user asks to open or show Mission control or the dashboard.'

type $ = EngineInterface

// ---------------------------------------------------------------- config

type QueueMode = 'auto' | 'on' | 'off'
type Config = {
  repository?: string
  checkout?: string
  baseBranch?: string
  mergeQueue: QueueMode
  mergeQueueCommand: string
  mergeQueueDashboard?: string
}

function readConfig(options: PluginOptions): Config {
  const text = (key: string): string | undefined => {
    const value = options[key]
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  }
  const repository = text('repository')
  const baseBranch = text('baseBranch')
  const mode = text('mergeQueue')
  // A pane links only to https: and http://localhost addresses.
  const dashboard = text('mergeQueueDashboard')?.replace(
    /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?=[:/]|$)/i,
    'http://localhost',
  )
  return {
    ...(repository && SAFE_REPO.test(repository) ? { repository } : {}),
    ...(text('checkout') ? { checkout: slashed(text('checkout') ?? '') } : {}),
    ...(baseBranch && SAFE_BRANCH.test(baseBranch) ? { baseBranch } : {}),
    mergeQueue: mode === 'on' || mode === 'off' ? mode : 'auto',
    mergeQueueCommand: text('mergeQueueCommand') ?? 'mq',
    ...(dashboard && /^(?:https:\/\/|http:\/\/localhost(?=[:/]|$))/i.test(dashboard)
      ? { mergeQueueDashboard: dashboard }
      : {}),
  }
}

let config: Config = readConfig({})

// What the pane resolved about its project. Module-scoped: a reload (a changed
// option included) detects again.
type Project = {
  root: string
  // The folders whose sessions and checks belong to this project.
  scopes: string[]
  checkout?: string
  login?: string
  setup: Setup
}

let detected: Promise<Project> | undefined
let lastProject: Project | undefined
const inFlight: { fast?: Promise<void>; full?: Promise<void> } = {}

// ---------------------------------------------------------------- helpers

// A command that ran and exited non-zero; any other rejection means it could
// not be started at all (not installed).
class Exit extends Error {}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? ''
}

function cut(text: string, width: number): string {
  const room = Math.max(1, width)
  return text.length <= room ? text : `${text.slice(0, room - 1)}…`
}

function ago(ms: number): string {
  if (!(ms >= 60_000)) return 'now'
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`
  return `${Math.floor(ms / 86_400_000)}d`
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path)
}

// Forward slashes, no trailing slash; Windows paths compare case-blind.
function slashed(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/(.)\/$/, '$1')
}

function comparable(path: string): string {
  const clean = slashed(path)
  return isWindowsPath(clean) ? clean.toLowerCase() : clean
}

function isUnder(path: string, root: string): boolean {
  const p = comparable(path)
  const r = comparable(root)
  return p === r || p.startsWith(r.endsWith('/') ? r : `${r}/`)
}

async function run($: $, argv: string[], timeoutMs?: number): Promise<string> {
  const result = await $.process.run(argv, timeoutMs ? { timeoutMs } : undefined)
  if (result.exitCode !== 0) {
    throw new Exit(
      firstLine(result.stderr) || firstLine(result.stdout) || `${argv[0]} exited ${result.exitCode}`,
    )
  }
  return result.stdout
}

async function attempt($: $, argv: string[]): Promise<string | undefined> {
  try {
    const out = (await run($, argv)).trim()
    return out === '' ? undefined : out
  } catch {
    return undefined
  }
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '')
}

function isLive(agent: AgentRow): boolean {
  return LIVE.has(agent.status)
}

function isDone(session: SessionRow): boolean {
  const state = session.prState?.toUpperCase()
  return !session.isRunning && (state === 'MERGED' || state === 'CLOSED')
}

function isQueued(queue: readonly string[], pr: number): boolean {
  return queue.some(line => line.includes(`#${pr} `))
}

function behind(setup: Setup): string {
  return `behind ${setup.base ?? 'base'}`
}

function isQueueable(setup: Setup, state: string): boolean {
  return state === 'ready' || state === behind(setup) || state === GITHUB_ONLY
}

function needsWork(b: Board, pr: PrRow): boolean {
  return NEEDS_FIX.has(pr.state) && !isQueued(b.queue, pr.number)
}

function glance(b: Board): string {
  const running = b.sessions.filter(s => s.isRunning).length
  const live = b.agents.filter(isLive).length
  const work = b.prs.filter(pr => needsWork(b, pr)).length
  const parts = [
    `${count(running, 'session', 'sessions')} running`,
    count(live, 'subagent', 'subagents'),
  ]
  if (!b.setup.needs.github) {
    parts.push(
      count(b.prs.length, 'open PR', 'open PRs') + (work > 0 ? ` (${work} need work)` : ''),
    )
  }
  if (b.branches.length > 0) {
    parts.push(count(b.branches.length, 'branch with no PR', 'branches with no PR'))
  }
  if (b.checks.length > 0) parts.push(count(b.checks.length, 'check run', 'check runs'))
  return parts.join(' · ')
}

// ---------------------------------------------------------------- the project

// The main clone (its worktrees share its branches): the folder above the
// common .git, else the work tree's own top level.
async function mainCheckout($: $, root: string): Promise<string | undefined> {
  const out = await attempt($, [
    'git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel',
  ])
  if (!out) return undefined
  const [common = '', top = ''] = lines(out).map(slashed)
  if (common.endsWith('/.git')) return common.slice(0, -'/.git'.length)
  return top || undefined
}

async function originRepo($: $, checkout: string, hasGh: boolean): Promise<string | undefined> {
  const url = await attempt($, ['git', '-C', checkout, 'remote', 'get-url', 'origin'])
  const m = url ? GITHUB_REMOTE.exec(url) : null
  if (m) return `${m[1]}/${m[2]}`
  if (!hasGh) return undefined
  // gh knows other remotes and GitHub hosts git's URL does not show plainly.
  const viewed = await attempt($, ['gh', 'repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
  return viewed && SAFE_REPO.test(viewed) ? viewed : undefined
}

async function hasCommand($: $, command: string, isWindows: boolean): Promise<boolean> {
  const argv = isWindows ? ['where', command] : ['sh', '-c', 'command -v "$1"', 'sh', command]
  return (await attempt($, argv)) !== undefined
}

async function readQueueConfig($: $, checkout: string): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await $.fs.read(`${checkout}/${QUEUE_CONFIG}`)
    const parsed: unknown = JSON.parse(typeof text === 'string' ? text : '')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return undefined
  }
}

// Whether the queue refuses a PR whose description lacks a "Reviewed:" line.
function wantsReviewNote(queueConfig: Record<string, unknown> | undefined): boolean {
  const submit = queueConfig?.submit
  return (
    queueConfig?.requireReviewNote === true ||
    (typeof submit === 'object' && submit !== null && 'requireReviewNote' in submit &&
      submit.requireReviewNote === true)
  )
}

async function baseBranch(
  $: $,
  checkout: string | undefined,
  repo: string | undefined,
  hasGh: boolean,
  queueConfig: Record<string, unknown> | undefined,
): Promise<string | undefined> {
  const safe = (name: string | undefined) => (name && SAFE_BRANCH.test(name) ? name : undefined)
  if (config.baseBranch) return config.baseBranch
  const integration = queueConfig?.integrationBranch
  if (typeof integration === 'string' && safe(integration)) return integration
  if (checkout) {
    const flow = safe(await attempt($, ['git', '-C', checkout, 'config', '--get', 'gitflow.branch.develop']))
    if (flow) return flow
    const head = await attempt($, ['git', '-C', checkout, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
    const fromHead = safe(head?.replace(/^origin\//, ''))
    if (fromHead) return fromHead
  }
  if (repo && hasGh) {
    return safe(
      await attempt($, ['gh', 'repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name']),
    )
  }
  return undefined
}

async function detect($: $): Promise<Project> {
  const root = slashed(await $.session.root())
  const isWindows = isWindowsPath(root)
  const needs: Setup['needs'] = {}

  const checkout = config.checkout ?? (await mainCheckout($, root))
  if (!checkout) needs.git = NOT_GIT

  let login: string | undefined
  try {
    login = (await run($, ['gh', 'api', 'user', '--jq', '.login'])).trim() || undefined
  } catch (err) {
    needs.github = !(err instanceof Exit)
      ? NO_GH
      : /auth login|not logged|authenticat/i.test(message(err))
        ? GH_SIGNED_OUT
        : `Needs GitHub: gh says ${cut(message(err), 100)}`
  }
  const hasGh = login !== undefined
  const repo = config.repository ?? (checkout ? await originRepo($, checkout, hasGh) : undefined)
  if (!repo && !needs.github) needs.github = checkout ? NO_REMOTE : NOT_GIT

  let queue: Setup['queue']
  let queueConfig: Record<string, unknown> | undefined
  if (config.mergeQueue !== 'off') {
    queueConfig = checkout ? await readQueueConfig($, checkout) : undefined
    const isOn =
      config.mergeQueue === 'on' ||
      (queueConfig !== undefined && (await hasCommand($, config.mergeQueueCommand, isWindows)))
    if (isOn) {
      queue = {
        command: config.mergeQueueCommand,
        ...(config.mergeQueueDashboard ? { dashboard: config.mergeQueueDashboard } : {}),
        wantsReviewNote: wantsReviewNote(queueConfig),
      }
    } else {
      queueConfig = undefined
    }
  }

  const base = await baseBranch($, checkout, repo, hasGh, queueConfig)
  if (!base) needs.base = NO_BASE

  const scopes = checkout && !isUnder(root, checkout) ? [checkout, root] : [checkout ?? root]
  return {
    root,
    scopes,
    ...(checkout ? { checkout } : {}),
    ...(login ? { login } : {}),
    setup: {
      ...(repo ? { repo } : {}),
      ...(base ? { base } : {}),
      ...(queue ? { queue } : {}),
      needs,
    },
  }
}

function isComplete(p: Project): boolean {
  return Object.keys(p.setup.needs).length === 0
}

// Detects once per load; a full refresh tries again while something is missing.
function project($: $, isFull: boolean): Promise<Project> {
  if (!detected || (isFull && lastProject && !isComplete(lastProject))) {
    const started = detect($)
    detected = started
    started.then(
      p => {
        if (detected === started) lastProject = p
      },
      () => {
        if (detected === started) detected = undefined
      },
    )
  }
  return detected
}

// ---------------------------------------------------------------- sources

async function loadSessions($: $, p: Project): Promise<SessionRow[]> {
  const answer = await $.mcp.call(SESSIONS_SERVER, 'list_sessions', { limit: 100 })
  const block = answer.content.find(one => one.type === 'text')
  const text = block && 'text' in block && typeof block.text === 'string' ? block.text : ''
  if (answer.isError || !text.trimStart().startsWith('[')) throw new Error(text || 'no answer')
  const list = JSON.parse(text) as Array<Record<string, unknown>>
  return list
    .filter(s => typeof s.cwd === 'string' && p.scopes.some(scope => isUnder(String(s.cwd), scope)))
    .map(s => ({
      id: String(s.sessionId),
      title: String(s.title ?? s.sessionId),
      isRunning: Boolean(s.isRunning),
      ...(typeof s.prNumber === 'number' ? { pr: s.prNumber } : {}),
      ...(typeof s.prState === 'string' ? { prState: s.prState } : {}),
      lastActivityAt: Date.parse(String(s.lastActivityAt)) || 0,
    }))
}

async function loadAgents($: $): Promise<AgentRow[]> {
  return (await $.agent.list()).map(a => ({
    id: a.id,
    label: a.description,
    type: a.type,
    status: a.status,
    startTime: a.startTime,
  }))
}

function parseElapsed(text: string): number | undefined {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text)
  if (!m) return undefined
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = m
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
}

async function loadChecks($: $, p: Project, now: number): Promise<CheckRow[]> {
  const root = p.scopes[0] ?? p.root
  const isWindows = isWindowsPath(root)
  const out = isWindows
    ? await run($, ['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', WINDOWS_PS])
    : await run($, ['ps', '-Ao', 'etime=,command='])
  const rootLength = slashed(root).length
  const rows = new Map<string, CheckRow>()
  for (const raw of lines(out)) {
    const line = isWindows ? slashed(raw.replace(/"/g, '')) : raw
    const m = (isWindows ? WINDOWS_CHECK : POSIX_CHECK).exec(line)
    if (!m) continue
    const [, elapsedText = '', dir = '', entry = '', sub] = m
    if (!isUnder(dir, root)) continue
    const elapsed = isWindows ? Number(elapsedText) * 1000 : parseElapsed(elapsedText)
    if (elapsed === undefined || Number.isNaN(elapsed)) continue
    const tool = entry.startsWith('typescript') ? 'tsc' : (entry.split('/')[0] ?? entry)
    const below = slashed(dir).slice(rootLength + 1)
    const folder = below.split('/')[0] || (slashed(root).split('/').pop() ?? root)
    const label = tool === 'vitest' && sub ? `vitest ${sub}` : tool
    const id = `${folder} ${label}`
    const startedAt = now - elapsed
    const seen = rows.get(id)
    if (!seen || startedAt < seen.startedAt) rows.set(id, { label, folder, startedAt })
  }
  return [...rows.values()]
}

type GhCheck = { conclusion?: string; status?: string; state?: string }
type GhPr = {
  number: number
  title: string
  author?: { login?: string }
  headRefName?: string
  isDraft?: boolean
  mergeStateStatus?: string
  statusCheckRollup?: GhCheck[] | null
  mergedAt?: string
}

function prState(pr: GhPr, setup: Setup): string {
  const checks = pr.statusCheckRollup ?? []
  if (pr.isDraft) return 'draft'
  if (checks.some(c => FAILING.has(String(c.conclusion || c.state || '')))) return 'checks failing'
  if (checks.some(c => PENDING.has(String(c.status || c.state || '')))) return 'checks running'
  const merge = String(pr.mergeStateStatus ?? 'unknown')
  if (merge === 'BEHIND') return behind(setup)
  return MERGE_STATES[merge] ?? merge.toLowerCase()
}

async function loadPrs($: $, p: Project, repo: string): Promise<PrRow[]> {
  const out = await run($, [
    'gh', 'pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json',
    'number,title,author,headRefName,isDraft,mergeStateStatus,statusCheckRollup',
  ])
  const rows: PrRow[] = (JSON.parse(out) as GhPr[])
    .filter(pr => pr.author?.login === p.login)
    .map(pr => ({
      number: pr.number,
      title: pr.title,
      state: prState(pr, p.setup),
      ...(pr.headRefName ? { branch: pr.headRefName } : {}),
    }))
  if (p.checkout && p.setup.base) await markGithubOnly($, rows, p.checkout, p.setup.base)
  return rows
}

// GitHub ignores a repository's merge drivers (merge=union, say), so it can
// report conflicts git itself never meets. Check each with git.
async function markGithubOnly($: $, rows: PrRow[], checkout: string, base: string): Promise<void> {
  const conflicted = rows.filter(
    (pr): pr is PrRow & { branch: string } =>
      pr.state === 'conflicts' && pr.branch !== undefined && SAFE_BRANCH.test(pr.branch),
  )
  if (conflicted.length === 0) return
  try {
    await run(
      $,
      ['git', '-C', checkout, 'fetch', '-q', 'origin', base, ...conflicted.map(pr => pr.branch)],
      FETCH_TIMEOUT_MS,
    )
  } catch {
    return // leave the states as GitHub reports them
  }
  await Promise.all(
    conflicted.map(async pr => {
      try {
        const result = await $.process.run([
          'git', '-C', checkout, `--attr-source=origin/${base}`, 'merge-tree', '--write-tree',
          '--name-only', `origin/${base}`, `origin/${pr.branch}`,
        ])
        if (result.exitCode === 0) pr.state = GITHUB_ONLY
      } catch {
        // could not run: keep GitHub's word
      }
    }),
  )
}

async function loadMerged($: $, p: Project, repo: string): Promise<MergedRow[]> {
  const out = await run($, [
    'gh', 'pr', 'list', '--repo', repo, '--state', 'merged', '--limit', '30', '--json',
    'number,title,author,mergedAt',
  ])
  return (JSON.parse(out) as GhPr[])
    .filter(pr => pr.author?.login === p.login)
    .map(pr => ({ number: pr.number, title: pr.title, mergedAt: Date.parse(String(pr.mergedAt)) || 0 }))
    .sort((a, b) => b.mergedAt - a.mergedAt)
    .slice(0, MERGED_KEPT)
}

async function loadBranches(
  $: $,
  checkout: string,
  repo: string,
  base: string,
  now: number,
): Promise<BranchRow[]> {
  const [local, remote, prs] = await Promise.all([
    run($, [
      'git', '-C', checkout, 'for-each-ref', `--no-merged=origin/${base}`, '--sort=-committerdate',
      '--format=%(refname:short)%09%(committerdate:unix)', 'refs/heads',
    ]),
    run($, ['git', '-C', checkout, 'for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin']),
    run($, ['gh', 'pr', 'list', '--repo', repo, '--state', 'all', '--limit', '300', '--json', 'headRefName']),
  ])
  const pushed = new Set(lines(remote).map(line => line.trim()))
  const withPr = new Set((JSON.parse(prs) as GhPr[]).map(pr => pr.headRefName))
  const rows: BranchRow[] = []
  for (const line of lines(local)) {
    const [name = '', unix = ''] = line.split('\t')
    const committedAt = Number(unix) * 1000
    if (!name || !(now - committedAt <= RECENT_MS) || withPr.has(name)) continue
    rows.push({ name, committedAt, isPushed: pushed.has(name) })
  }
  return rows
}

async function loadQueue($: $, p: Project, command: string): Promise<string[]> {
  const args = [command, ...(p.setup.repo ? ['--project', p.setup.repo] : []), 'status']
  // On Windows an npm-installed command is a .cmd shim, which only a shell can start.
  const argv = isWindowsPath(p.root) ? ['cmd', '/d', '/s', '/c', ...args] : args
  return lines((await run($, argv)).trim())
}

// ---------------------------------------------------------------- refresh

async function refresh($: $, isFull: boolean): Promise<void> {
  const [p, now] = await Promise.all([project($, isFull), $.clock.now()])
  const { repo, base, queue: q, needs } = p.setup
  const hasGithub = repo !== undefined && !needs.github
  const errors: string[] = []
  let sessionsNeed: string | undefined
  const take = async <T,>(name: string, load: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await load()
    } catch (err) {
      errors.push(cut(`${name}: ${message(err)}`, ERROR_CAP))
      return undefined
    }
  }
  const slow = <T,>(
    name: string,
    isReady: boolean,
    load: () => Promise<T>,
  ): Promise<T | undefined> => (isFull && isReady ? take(name, load) : Promise.resolve(undefined))

  const [sessions, agents, checks, prs, merged, branches, queue] = await Promise.all([
    loadSessions($, p).catch((err: unknown) => {
      sessionsNeed = `Needs the Claude desktop app's session list (${cut(firstLine(message(err)), 80)}).`
      return undefined
    }),
    take('subagents', () => loadAgents($)),
    take('checks', () => loadChecks($, p, now)),
    slow('PRs', hasGithub, () => loadPrs($, p, repo ?? '')),
    slow('merged', hasGithub, () => loadMerged($, p, repo ?? '')),
    slow('branches', hasGithub && p.checkout !== undefined && base !== undefined, () =>
      loadBranches($, p.checkout ?? '', repo ?? '', base ?? '', now),
    ),
    slow('queue', q !== undefined, () => loadQueue($, p, q?.command ?? '')),
  ])
  const updatedAt = await $.clock.now()

  await update($, board, old => ({
    setup: {
      ...p.setup,
      needs: { ...p.setup.needs, ...(sessionsNeed ? { sessions: sessionsNeed } : {}) },
    },
    sessions: sessions ?? (sessionsNeed ? [] : old.sessions),
    agents: agents ?? old.agents,
    checks: checks ?? old.checks,
    prs: prs ?? (hasGithub ? old.prs : []),
    merged: merged ?? (hasGithub ? old.merged : []),
    branches: branches ?? (hasGithub ? old.branches : []),
    queue: queue ?? (q ? old.queue : []),
    errors: isFull
      ? errors
      : [...errors, ...old.errors.filter(err => SLOW_SOURCES.some(s => err.startsWith(s)))],
    updatedAt,
  }))
}

// Starts a refresh without waiting; one of each kind at a time.
function kick($: $, isFull: boolean): Promise<void> {
  const kind = isFull ? 'full' : 'fast'
  const running = inFlight[kind]
  if (running) return running
  const started = refresh($, isFull)
    .catch(() => undefined)
    .finally(() => {
      if (inFlight[kind] === started) inFlight[kind] = undefined
    })
  inFlight[kind] = started
  return started
}

function open($: $) {
  return $.ui.open({ id: PANE, title: TITLE })
}

// ---------------------------------------------------------------- actions

// Hands a job to Claude in this chat. Not awaited: it resolves only when
// Claude's turn starts. `consent` makes the turn the person's, as they pressed.
function send($: $, text: string, pressed: string): void {
  $.ui.toast('Sent to Claude in this chat')
  $.prompt
    .submit({ text, consent: `Pressed "${pressed}" in the Mission control pane` })
    .then(
      result => {
        if (result.drop !== undefined) $.ui.toast(`Could not send it: ${result.drop}`)
      },
      err => $.ui.toast(`Could not send it: ${message(err)}`),
    )
}

function fixText(pr: PrRow, setup: Setup): string {
  const branch = pr.branch ?? '<its branch>'
  const base = setup.base ?? '<the base branch>'
  const see = `See the real conflicting files with \`git merge-tree --write-tree --name-only origin/${base} origin/${branch}\`.`
  const q = setup.queue
  if (!q) {
    return `PR #${pr.number} "${pr.title}" shows "${pr.state}". ${see} Have the session that owns the branch fix it (start a session only if none owns it): resolve, run the related checks and push. Do not merge it on GitHub.`
  }
  return `PR #${pr.number} "${pr.title}" shows "${pr.state}" and is not in the merge queue. Check \`${q.command} status ${pr.number}\` first and act on any bounce reason it gives. ${see} Have the session that owns the branch fix it (start a session only if none owns it): resolve, run the related checks, push, then submit it with ${q.command}. Never push to a PR while the queue holds it, and do not merge it on GitHub.`
}

function queueText(pr: PrRow, setup: Setup): string {
  const q = setup.queue
  const command = q?.command ?? 'the merge queue command'
  const text = `Submit PR #${pr.number} "${pr.title}" to the merge queue with ${command}${q?.wantsReviewNote ? ', once you have checked its description has the Reviewed: line' : ''}.`
  return pr.state === GITHUB_ONLY
    ? `${text} Its "conflicts" are only in files the repo union-merges, which the queue merges itself: do not merge ${setup.base ?? 'the base branch'} into it first.`
    : text
}

function catchUpText(session: SessionRow): string {
  return `Catch me up on the session "${session.title}" (${session.id}): read its recent transcript and tell me in a few lines what it did, where it stands and whether it is waiting on me.`
}

async function archiveDone($: $): Promise<void> {
  const done = (await read($, board)).sessions.filter(isDone)
  const results = await Promise.allSettled(
    done.map(s =>
      $.mcp.call(SESSIONS_SERVER, 'archive_session', {
        session_id: s.id,
        reason: `PR #${s.pr} ${(s.prState ?? '').toLowerCase()}`,
      }),
    ),
  )
  const archived = results.filter(r => r.status === 'fulfilled' && !r.value.isError).length
  $.ui.toast(
    `Archived ${archived} of ${done.length} finished sessions (the sidebar's archive keeps them)`,
  )
  void kick($, false)
}

async function stopAgent($: $, agent: AgentRow): Promise<void> {
  try {
    const result = await $.tool.call({ tool: 'TaskStop', task_id: agent.id })
    $.ui.toast(result.deny !== undefined ? `Could not stop it: ${result.deny}` : `Stopped: ${agent.label}`)
  } catch (err) {
    $.ui.toast(`Could not stop it: ${message(err)}`)
  }
  void kick($, false)
}

function branchPath(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/')
}

// ---------------------------------------------------------------- hooks

type Action =
  | { key: string; label: string; href: string }
  | { key: string; label: string; onPress: () => void }

export const register: Register = (on, options) => {
  config = readConfig(options)

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'mission', description: 'Open the mission control pane' })
    await $.tool.register({ name: 'open', description: TOOL_DESCRIPTION, isDeferred: true })
    void open($)
    void kick($, true)
    $.clock.every(FAST_MS, () => void kick($, false))
    $.clock.every(SLOW_MS, () => void kick($, true))
    return result
  })

  on('command.run', { command: 'mission' }, async $ => {
    await open($)
    void kick($, true)
    return { text: 'Mission control opened.' }
  })

  on('tool.call', { tool: /^mcp__mission-control__open$/ }, async $ => {
    const { isPlaced } = await open($)
    void kick($, true)
    return {
      result: isPlaced
        ? 'Mission control is open.'
        : 'Opened, but no surface is drawing it right now; /mission opens it too.',
    }
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // A subagent's turn: show it finished now, not on the next tick.
    if (e.agentId) void kick($, false)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const b = await read($, board)
    const now = await $.clock.now()
    const w = Math.max(MIN_WIDTH, e.props.bodyColumns)
    const { setup } = b
    const { repo, base, queue: q, needs } = setup

    if (e.props.placement === 'widget') {
      return <Text>{b.updatedAt === 0 ? 'Loading…' : glance(b)}</Text>
    }

    const row = (
      mark: string,
      text: string,
      tail: string,
      isDim = false,
      actions: Action[] = [],
    ) => (
      <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
        <Box flexShrink={1}>
          <Text dimColor={isDim}>
            {mark} {text}
            {'  '}
            <Text dimColor>{tail}</Text>
          </Text>
        </Box>
        <Box flexDirection="row" flexShrink={0} columnGap={1}>
          {actions.map(action =>
            'href' in action ? (
              <Link key={action.key} href={action.href} label={action.label} />
            ) : (
              <Button key={action.key} label={action.label} onPress={action.onPress} />
            ),
          )}
        </Box>
      </Box>
    )

    const section = (heading: string, ...children: RenderChildren[]) => (
      <Box flexDirection="column" marginTop={1}>
        <Text bold>{heading}</Text>
        {children}
      </Box>
    )

    const note = (text: string) => <Text dimColor>{text}</Text>
    const isLoaded = b.updatedAt !== 0
    const githubNeed = isLoaded ? needs.github : undefined
    const branchNeed = isLoaded ? (needs.git ?? needs.github ?? needs.base) : undefined

    // Sessions
    const done = b.sessions.filter(isDone)
    const active = b.sessions
      .filter(s => !isDone(s))
      .sort(
        (a, c) => Number(c.isRunning) - Number(a.isRunning) || c.lastActivityAt - a.lastActivityAt,
      )
    const sessionRows = active.map(s =>
      row(
        s.isRunning ? '●' : '○',
        s.title,
        (s.pr !== undefined
          ? `#${s.pr}${s.prState ? ` ${s.prState.toLowerCase()}` : ''} · `
          : '') + (s.isRunning ? 'working' : `idle ${ago(now - s.lastActivityAt)}`),
        false,
        [
          {
            key: `catchup-${s.id}`,
            label: 'Catch up',
            onPress: () => send($, catchUpText(s), 'Catch up'),
          },
        ],
      ),
    )

    // Subagents
    const agents = b.agents.filter(a => isLive(a) || now - a.startTime < FINISHED_AGENT_MS)
    const liveAgents = b.agents.filter(isLive)

    // Not in a PR yet
    const branches = b.branches.slice(0, BRANCH_CAP)
    const moreBranches = b.branches.length - branches.length

    const merges = b.merged
      .slice(0, MERGED_SHOWN)
      .map(m => row('✓', `#${m.number} ${m.title}`, `merged ${ago(now - m.mergedAt)} ago`, true))

    return (
      <Box flexDirection="column">
        <Text dimColor>
          {isLoaded
            ? `${glance(b)} · updated ${ago(now - b.updatedAt)} ago`
            : 'Loading…'}
        </Text>

        {section(
          'Sessions',
          sessionRows,
          needs.sessions
            ? note(needs.sessions)
            : active.length === 0 && note('No other sessions.'),
          done.length > 0 &&
            row('✓', `${done.length} idle with merged or closed PRs`, '', true, [
              {
                key: 'archive-done',
                label: `Archive ${done.length}`,
                onPress: () => void archiveDone($),
              },
            ]),
        )}

        {section(
          'Subagents here',
          agents.map(a =>
            row(
              isLive(a) ? '●' : '✓',
              `${a.type}: ${a.label}`,
              `${a.status} · ${ago(now - a.startTime)}`,
              !isLive(a),
              isLive(a)
                ? [{ key: `stop-${a.id}`, label: 'Stop', onPress: () => void stopAgent($, a) }]
                : [],
            ),
          ),
          agents.length === 0 && note('None.'),
        )}

        {section(
          'Not in a PR yet',
          b.checks.map(c =>
            row('●', `${c.label} in ${c.folder}`, `running ${ago(now - c.startedAt)}`),
          ),
          branches.map(br =>
            row(
              '○',
              br.name,
              `${br.isPushed ? 'pushed' : 'local only'} · last commit ${ago(now - br.committedAt)}`,
              false,
              br.isPushed && repo && base
                ? [
                    {
                      key: `compare-${br.name}`,
                      label: 'Diff',
                      href: `https://github.com/${repo}/compare/${branchPath(base)}...${branchPath(br.name)}`,
                    },
                  ]
                : [],
            ),
          ),
          moreBranches > 0 && note(`+${moreBranches} more`),
          branchNeed
            ? note(`Branches: ${branchNeed}`)
            : b.checks.length === 0 && b.branches.length === 0 && note('Nothing.'),
        )}

        {section(
          'Your open PRs',
          b.prs.map(pr => {
            const queued = isQueued(b.queue, pr.number)
            const queueable = isQueueable(setup, pr.state)
            const fine = queued || queueable
            const actions: Action[] = [
              {
                key: `open-${pr.number}`,
                label: 'Open',
                href: `https://github.com/${repo}/pull/${pr.number}`,
              },
            ]
            const isBeingFixed = liveAgents.some(a => a.label.includes(`#${pr.number}`))
            if (NEEDS_FIX.has(pr.state) && !queued && !isBeingFixed) {
              actions.push({
                key: `fix-${pr.number}`,
                label: 'Fix',
                onPress: () => send($, fixText(pr, setup), 'Fix'),
              })
            }
            if (q && queueable && !queued) {
              actions.push({
                key: `queue-${pr.number}`,
                label: 'Queue',
                onPress: () => send($, queueText(pr, setup), 'Queue'),
              })
            }
            return row(
              fine ? '✓' : '!',
              `#${pr.number} ${pr.title}`,
              pr.state + (queued ? ' · in the queue' : ''),
              fine,
              actions,
            )
          }),
          githubNeed ? note(githubNeed) : b.prs.length === 0 && note('None.'),
        )}

        {q
          ? section(
              'Merge queue',
              q.dashboard && (
                <Box flexDirection="row">
                  <Link key="queue-dashboard" href={q.dashboard} label="Dashboard" />
                </Box>
              ),
              b.queue.map(line => <Text>{cut(line, w)}</Text>),
              merges,
              githubNeed && note(`Recent merges: ${githubNeed}`),
            )
          : section(
              'Recently merged',
              merges,
              githubNeed ? note(githubNeed) : b.merged.length === 0 && note('None.'),
            )}

        {b.errors.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            {b.errors.map(err => (
              <Text dimColor>⚠ {cut(err, w - 2)}</Text>
            ))}
          </Box>
        )}

        <Box flexDirection="row" marginTop={1} columnGap={1}>
          <Button
            key="brief"
            label="What needs me?"
            variant="primary"
            onPress={() => send($, BRIEF_TEXT, 'What needs me?')}
          />
          <Button key="refresh" label="Refresh" onPress={() => void kick($, true)} />
        </Box>
      </Box>
    )
  })
}
