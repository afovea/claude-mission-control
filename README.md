# Mission control

A Claude Code mod: a pane beside the chat that shows, for the project you are in,

- **Sessions**: your other Claude Code sessions whose folder is in this project, running or idle, with a *Catch up* button, and one button to archive those whose PR is merged or closed.
- **Subagents here**: this session's subagents, with a *Stop* button for live ones.
- **Not in a PR yet**: test, type-check and lint runs (vitest, tsc, eslint) going on in the project, and your recent branches that have no pull request, with a *Diff* link for pushed ones.
- **Your open PRs**: each with its state (checks running or failing, conflicts, behind the base branch, ready), an *Open* link and a *Fix* button that hands the job to Claude.
- **Recently merged**: your last merged pull requests.
- **Merge queue** (optional): the queue's status, a *Queue* button on ready PRs, and a dashboard link.

A *What needs me?* button asks Claude for a briefing on what is waiting on you. `/mission` opens the pane, and so does asking Claude to open Mission control.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install mission-control --marketplace afovea/claude-mission-control
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session).

From a shell:

```
claude plugin install mission-control --marketplace afovea/claude-mission-control
```

In the Claude desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `afovea/claude-mission-control`, then **Add plugin**.

## What it needs

- **git**, and a session whose folder is in a git repository.
- **The GitHub CLI** (`gh`), installed and signed in (`gh auth login`), for pull requests, merges and branches. The repository is found from the folder's `origin` remote.
- **The Claude desktop app** for the Sessions section: it reads the app's session list. In a terminal session that section says so and the rest still works.
- **Optionally, a merge queue**: a command that prints the queue when run as `<command> --project owner/name status` (by default `mq`).

When something is missing, the section that needs it says what to do instead of showing an error.

## Settings

Every setting is optional. Leave them empty and the pane works out the project from the session's folder.

| Setting | What it does |
| --- | --- |
| `repository` | `owner/name` on GitHub. Default: from the `origin` remote. |
| `checkout` | Absolute path of the repository's main clone. Default: the git repository the session's folder is in (its main clone, when the folder is a worktree). |
| `baseBranch` | The branch PRs merge into. Default: the merge queue's integration branch, then git flow's develop branch (`gitflow.branch.develop`), then `origin`'s default branch. |
| `mergeQueue` | `auto` (default): show the Merge queue section when the queue command is on your PATH and the repository has a `merge-queue.config.json`. `on`: always. `off`: never. |
| `mergeQueueCommand` | The merge queue command. Default `mq`. |
| `mergeQueueDashboard` | An `https://` or `http://localhost` address the Merge queue section links to. |

Change them in `/config`, or in `~/.claude/settings.json` under `pluginConfigs`.

## Platforms

Works on macOS, Linux and Windows. On Windows the running-checks list comes from PowerShell, and the queue command runs through `cmd`, so npm-installed `.cmd` shims work.

## Developing

```
claude plugin validate .
claude plugin test .
```

## Licence

MIT. See [LICENSE](LICENSE).
