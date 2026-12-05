export type SessionRow = {
  id: string
  title: string
  isRunning: boolean
  pr?: number
  prState?: string
  lastActivityAt: number
}

export type AgentRow = {
  id: string
  label: string
  type: string
  status: string
  startTime: number
}

export type PrRow = { number: number; title: string; state: string; branch?: string }

export type MergedRow = { number: number; title: string; mergedAt: number }

export type BranchRow = { name: string; committedAt: number; isPushed: boolean }

export type CheckRow = { label: string; folder: string; startedAt: number }

// What the pane found about the project it is in, and what a section still
// needs (a plain sentence) where it could not find it.
export type Setup = {
  repo?: string
  base?: string
  queue?: { command: string; dashboard?: string; wantsReviewNote: boolean }
  needs: { sessions?: string; git?: string; github?: string; base?: string }
}

export type Board = {
  setup: Setup
  sessions: SessionRow[]
  agents: AgentRow[]
  prs: PrRow[]
  merged: MergedRow[]
  branches: BranchRow[]
  checks: CheckRow[]
  queue: string[]
  errors: string[]
  updatedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'mission-control': { board: Shaped<Board> }
  }
}
