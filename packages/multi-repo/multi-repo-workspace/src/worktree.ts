/**
 * Git worktree service (`ctx.worktrees`): create, remove, and list per-task
 * worktrees in a registered repo. A worktree names a task: each repo gets its
 * own `git worktree add` under `<repo>/.dsh-worktrees/<name>`, so parallel
 * tasks (distinct names) do not interfere. This is the host primitive the
 * multi-repo orchestration tool and the host plugin's task-boot path resolve
 * per-repo cwd through.
 * @module @deepseek-ai/dsh-multi-repo-workspace/src/worktree
 */

import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type {
  SubprocessHandle,
  SubprocessSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'

/** One entry from `git worktree list --porcelain`. */
export interface WorktreeInfo {
  /** Absolute path of the worktree's working directory. */
  readonly path: string
  /** `true` for the main worktree (the repo's own checkout), `false` for linked worktrees. */
  readonly main: boolean
  /** Branch the worktree is on, when reported. */
  readonly branch: string | null
  /** Commit HEAD the worktree is at, when reported. */
  readonly head: string | null
}

/** Directory name under a repo holding its task worktrees. */
export const WORKTREE_DIR = '.dsh-worktrees'

/** Validate a worktree name: non-empty, normalized, no path separators (it becomes both branch + directory). */
function assertWorktreeName(name: string): void {
  if (name.length === 0 || name !== name.trim() || name.includes('/') || name.includes('\\')) {
    throw new Error(
      `multi-repo worktree name must be a non-empty normalized string with no path separators: ${JSON.stringify(name)}`,
    )
  }
  if (name === '.' || name === '..') {
    throw new Error(`multi-repo worktree name must not be a path alias: ${JSON.stringify(name)}`)
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    worktrees: WorktreeService
  }
}

/**
 * Runs `git` in a repo via raw subprocess and returns stdout, failing loud on a
 * nonzero exit. Mirrors the multi-repo tool's `runGit` shape: argv is never
 * shell-interpreted, `cwd` anchors the command, output is bounded.
 */
function runGit(
  subprocess: { spawn(spec: SubprocessSpawnSpec): SubprocessHandle },
  cwd: string,
  gitArgs: readonly string[],
  maxBytes: number,
  graceMs: number,
): Promise<string> {
  return (async (): Promise<string> => {
    let handle: SubprocessHandle
    try {
      const spec: SubprocessSpawnSpec = {
        argv: ['git', '-C', cwd, ...gitArgs],
        cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes },
          stderr: { maxBytes: 8_192 },
        },
        graceMs,
      }
      handle = subprocess.spawn(spec)
    } catch (error: unknown) {
      throw new Error(`multi-repo worktree could not start git (cwd ${cwd}): ${String(error)}`)
    }
    let outcome: { exitCode: number | null; signal: NodeJS.Signals | null }
    try {
      outcome = await handle.done
    } catch (error: unknown) {
      throw new Error(`multi-repo worktree git failed to spawn (cwd ${cwd}): ${String(error)}`)
    }
    const stdout = handle.collected.stdout?.readFrom(0)
    const stderr = handle.collected.stderr?.readFrom(0)
    if (stdout === undefined || stderr === undefined) {
      throw new Error(`multi-repo worktree git produced no collected output (cwd ${cwd})`)
    }
    if (outcome.exitCode !== 0) {
      throw new Error(
        `multi-repo worktree git failed (cwd ${cwd}, exit ${String(outcome.exitCode)}): ${stderr.text}`,
      )
    }
    return stdout.text
  })()
}

/** Parse `git worktree list --porcelain` output into structured entries. */
export function parseWorktreeList(porcelain: string): WorktreeInfo[] {
  const entries: WorktreeInfo[] = []
  let path: string | undefined
  let bare = false
  let branch: string | null = null
  let head: string | null = null
  const flush = (main: boolean): void => {
    if (path !== undefined) {
      entries.push({ path, main, branch, head })
    }
    path = undefined
    bare = false
    branch = null
    head = null
  }
  let isFirst = true
  for (const line of porcelain.split('\n')) {
    if (line.length === 0) {
      // The main worktree is the first entry; a bare repo has no main checkout.
      flush(isFirst && !bare)
      isFirst = false
      continue
    }
    if (line.startsWith('worktree ')) {
      path = line.slice('worktree '.length)
    } else if (line === 'bare') {
      bare = true
    } else if (line.startsWith('HEAD ')) {
      head = line.slice('HEAD '.length)
    } else if (line.startsWith('branch ')) {
      // `branch refs/heads/<name>` → keep the short name.
      const ref = line.slice('branch '.length)
      branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    }
  }
  flush(isFirst && !bare)
  return entries
}

/**
 * Git worktree service. Resolves `ctx.subprocess` (the local process-tree
 * provider) lazily at each call so the plugin loads without it; a method call
 * fails loud when the service is absent.
 */
export class WorktreeService extends Service {
  /** Per-stream output cap and subprocess terminate-escalation grace. */
  private static readonly MAX_BYTES = 65_536
  private static readonly GRACE_MS = 5_000

  constructor(ctx: Context) {
    super(ctx, 'worktrees')
  }

  private subprocess(): { spawn(spec: SubprocessSpawnSpec): SubprocessHandle } {
    const subprocess = this.ctx.get('subprocess')
    if (subprocess === undefined) {
      throw new Error('multi-repo worktree service needs the subprocess service')
    }
    return subprocess
  }

  /**
   * Create a worktree named `name` in the repo at `repoPath`, on a branch of
   * the same name. Idempotent: if the worktree already exists at the canonical
   * path, the existing path is returned without re-creating.
   * @param repoPath - Absolute path of the repo's main working tree.
   * @param name - Worktree/branch name (validated).
   * @returns the absolute path of the worktree's working directory.
   */
  async create(repoPath: string, name: string): Promise<string> {
    assertWorktreeName(name)
    const worktreePath = join(repoPath, WORKTREE_DIR, name)
    // Idempotent: an existing worktree at this path is reused. `list` is the
    // cheapest check and avoids a race-prone existence probe.
    const existing = await this.list(repoPath)
    if (existing.some(info => info.path === worktreePath)) return worktreePath
    const subprocess = this.subprocess()
    await runGit(
      subprocess,
      repoPath,
      ['worktree', 'add', '-b', name, worktreePath],
      WorktreeService.MAX_BYTES,
      WorktreeService.GRACE_MS,
    )
    return worktreePath
  }

  /**
   * Remove a worktree named `name` from the repo at `repoPath`, deleting its
   * branch. Idempotent: a missing worktree resolves without error.
   * @param repoPath - Absolute path of the repo's main working tree.
   * @param name - Worktree/branch name (validated).
   */
  async remove(repoPath: string, name: string): Promise<void> {
    assertWorktreeName(name)
    const worktreePath = join(repoPath, WORKTREE_DIR, name)
    const existing = await this.list(repoPath)
    if (!existing.some(info => info.path === worktreePath)) return
    const subprocess = this.subprocess()
    await runGit(
      subprocess,
      repoPath,
      ['worktree', 'remove', '--force', worktreePath],
      WorktreeService.MAX_BYTES,
      WorktreeService.GRACE_MS,
    )
    // Delete the branch created for this worktree; a branch still checked out
    // elsewhere rejects, which surfaces a real conflict rather than a silent leak.
    try {
      await runGit(
        subprocess,
        repoPath,
        ['branch', '-D', name],
        WorktreeService.MAX_BYTES,
        WorktreeService.GRACE_MS,
      )
    } catch {
      // A branch that no longer exists, or one still checked out, is not fatal
      // to worktree removal; the worktree itself is already gone.
    }
  }

  /**
   * List worktrees in the repo at `repoPath`.
   * @param repoPath - Absolute path of the repo's main working tree.
   * @returns the worktrees, including the main one.
   */
  async list(repoPath: string): Promise<WorktreeInfo[]> {
    const subprocess = this.subprocess()
    const porcelain = await runGit(
      subprocess,
      repoPath,
      ['worktree', 'list', '--porcelain'],
      WorktreeService.MAX_BYTES,
      WorktreeService.GRACE_MS,
    )
    return parseWorktreeList(porcelain)
  }
}

export default WorktreeService
