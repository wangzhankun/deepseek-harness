import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import WorktreeService, { WORKTREE_DIR } from '../src/worktree.ts'

/** Create a real git repo at a temp dir with one initial commit. */
async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mr-wt-'))
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
  spawnSync('git', ['config', 'user.name', 'test'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

/** Boot the worktree service over the local subprocess provider. */
async function harness() {
  const ctx = new Context()
  const fiber = await ctx.plugin(LocalSubprocessRuntime)
  const wf = await ctx.plugin(WorktreeService)
  return {
    ctx,
    worktrees: ctx.worktrees,
    async dispose() { await wf.dispose(); await fiber.dispose() },
  }
}

describe('WorktreeService', () => {
  let repos: string[] = []
  let h: Awaited<ReturnType<typeof harness>>
  afterEach(async () => {
    await h.dispose()
    await Promise.all(repos.map(repo => rm(repo, { recursive: true, force: true })))
    repos = []
  })

  it('creates a worktree named by the task, on a branch of the same name', async () => {
    const repo = await makeRepo(); repos.push(repo)
    h = await harness()
    const path = await h.worktrees.create(repo, 'add-health')
    expect(path).toBe(join(repo, WORKTREE_DIR, 'add-health'))
    // A real working tree exists there on its own branch.
    const branch = spawnSync('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD']).stdout.toString().trim()
    expect(branch).toBe('add-health')
  })

  it('create is idempotent: a second call with the same name returns the existing path', async () => {
    const repo = await makeRepo(); repos.push(repo)
    h = await harness()
    const first = await h.worktrees.create(repo, 'task-1')
    const second = await h.worktrees.create(repo, 'task-1')
    expect(second).toBe(first)
  })

  it('lists the main worktree plus linked ones', async () => {
    const repo = await makeRepo(); repos.push(repo)
    h = await harness()
    await h.worktrees.create(repo, 'task-a')
    const list = await h.worktrees.list(repo)
    expect(list.some(w => w.main)).toBe(true)
    expect(list.some(w => w.path === join(repo, WORKTREE_DIR, 'task-a'))).toBe(true)
  })

  it('removes a worktree and is idempotent for a missing one', async () => {
    const repo = await makeRepo(); repos.push(repo)
    h = await harness()
    await h.worktrees.create(repo, 'task-b')
    await h.worktrees.remove(repo, 'task-b')
    const list = await h.worktrees.list(repo)
    expect(list.some(w => w.path === join(repo, WORKTREE_DIR, 'task-b'))).toBe(false)
    // Removing again is a no-op.
    await expect(h.worktrees.remove(repo, 'task-b')).resolves.toBeUndefined()
  })

  it('rejects an invalid worktree name (empty, path separators)', async () => {
    const repo = await makeRepo(); repos.push(repo)
    h = await harness()
    await expect(h.worktrees.create(repo, '')).rejects.toThrow('must be a non-empty normalized string')
    await expect(h.worktrees.create(repo, 'has/slash')).rejects.toThrow('must be a non-empty normalized string')
    await expect(h.worktrees.create(repo, '..')).rejects.toThrow('must not be a path alias')
  })

  it('throws when the subprocess service is absent', async () => {
    const repo = await makeRepo(); repos.push(repo)
    const ctx = new Context()
    const wf = await ctx.plugin(WorktreeService)
    try {
      await expect(ctx.worktrees.create(repo, 'x')).rejects.toThrow('needs the subprocess service')
    } finally {
      await wf.dispose()
    }
  })
})
