import { describe, expect, it } from 'vitest'
import { parseBranch, parseDirty, runGit, validateRunArgs } from '../src/index.ts'
import type { MultiRepoArgsView } from '../src/types.ts'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'

const resolved = { subagentProvider: 'spawn', inspectMaxBytes: 65_536, inspectStderrMaxBytes: 8_192, subprocessGraceMs: 5_000, resultMaxChars: 16_384 }

describe('parseBranch', () => {
  it('returns the short branch from a tracking line', () => {
    expect(parseBranch('## main...origin/main\n')).toBe('main')
  })
  it('falls back to the first line when the branch group is empty', () => {
    expect(parseBranch('## \n')).toBe('## ')
  })
  it('returns the first line verbatim when it is not a branch line', () => {
    expect(parseBranch('not a branch line\n')).toBe('not a branch line')
    expect(parseBranch('##')).toBe('##')
  })
  it('returns an empty string for empty input', () => {
    expect(parseBranch('')).toBe('')
  })
})

describe('parseDirty', () => {
  it('is clean when only the branch line is present', () => {
    expect(parseDirty('## main\n')).toBe(false)
  })
  it('is dirty when any porcelain line follows the branch line', () => {
    expect(parseDirty('## main\n M file.ts\n')).toBe(true)
    expect(parseDirty('## main\n?? untracked\n')).toBe(true)
  })
  it('is clean for an empty status', () => {
    expect(parseDirty('')).toBe(false)
  })
})

describe('validateRunArgs', () => {
  const valid: MultiRepoArgsView = {
    action: 'run',
    plan: 'A plan.',
    contract: { kind: 'openapi', content: 'contract' },
    repoAssignments: [{ repoId: 'api', task: 'do it' }],
  }
  it('narrows a valid run args set', () => {
    const out = validateRunArgs(valid)
    expect(out.plan).toBe('A plan.')
    expect(out.contract).toEqual({ kind: 'openapi', content: 'contract' })
    expect(out.assignments).toEqual([{ repoId: 'api', task: 'do it' }])
  })
  it('rejects an empty plan', () => {
    expect(() => validateRunArgs({ ...valid, plan: '   ' })).toThrow('non-empty plan')
  })
  it('rejects a contract missing kind or content', () => {
    expect(() => validateRunArgs({ ...valid, contract: { kind: 'openapi' } })).toThrow('contract with kind and content')
    expect(() => validateRunArgs({ ...valid, contract: { content: 'c' } })).toThrow('contract with kind and content')
    expect(() => validateRunArgs({ ...valid, contract: { kind: 'openapi', content: 5 as unknown as string } })).toThrow('contract with kind and content')
  })
  it('rejects an empty assignments list', () => {
    expect(() => validateRunArgs({ ...valid, repoAssignments: [] })).toThrow('at least one repo assignment')
    expect(() => validateRunArgs({ ...valid, repoAssignments: undefined as unknown as never })).toThrow('at least one repo assignment')
  })
  it('rejects an assignment missing a repoId or task', () => {
    expect(() => validateRunArgs({ ...valid, repoAssignments: [{ task: 'do it' }] })).toThrow('requires a repoId and a non-empty task')
    expect(() => validateRunArgs({ ...valid, repoAssignments: [{ repoId: 'api', task: '  ' }] })).toThrow('requires a repoId and a non-empty task')
  })
})

describe('runGit', () => {
  const signal = new AbortController().signal

  it('returns stdout on a zero exit', async () => {
    const subprocess = {
      spawn(): SubprocessHandle {
        return {
          done: Promise.resolve({ exitCode: 0, signal: null }),
          collected: {
            stdout: { readFrom: () => ({ text: 'output\n' }) },
            stderr: { readFrom: () => ({ text: '' }) },
          },
        } as never
      },
    }
    expect(await runGit(subprocess, '/cwd', ['status'], resolved as never, signal)).toBe('output\n')
  })

  it('throws when git exits nonzero', async () => {
    const subprocess = {
      spawn(): SubprocessHandle {
        return {
          done: Promise.resolve({ exitCode: 1, signal: null }),
          collected: {
            stdout: { readFrom: () => ({ text: '' }) },
            stderr: { readFrom: () => ({ text: 'boom' }) },
          },
        } as never
      },
    }
    await expect(runGit(subprocess, '/cwd', ['status'], resolved as never, signal)).rejects.toThrow('git failed')
  })

  it('throws when there is no collected output', async () => {
    const subprocess = {
      spawn(): SubprocessHandle {
        return {
          done: Promise.resolve({ exitCode: 0, signal: null }),
          collected: { stdout: undefined, stderr: undefined },
        } as never
      },
    }
    await expect(runGit(subprocess, '/cwd', ['status'], resolved as never, signal)).rejects.toThrow('no collected output')
  })

  it('throws when the process never settles', async () => {
    const subprocess = {
      spawn(): SubprocessHandle {
        return {
          done: Promise.reject(new Error('done rejected')),
          collected: {
            stdout: { readFrom: () => ({ text: '' }) },
            stderr: { readFrom: () => ({ text: '' }) },
          },
        } as never
      },
    }
    await expect(runGit(subprocess, '/cwd', ['status'], resolved as never, signal)).rejects.toThrow('failed to spawn')
  })

  it('throws when spawn itself throws (and the signal was not aborted)', async () => {
    const subprocess = {
      spawn(): SubprocessHandle { throw new Error('spawn refused') },
    }
    await expect(runGit(subprocess, '/cwd', ['status'], resolved as never, signal)).rejects.toThrow('could not start git')
  })

  it('throws before spawning when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const subprocess = {
      spawn(): SubprocessHandle { throw new Error('unreached') },
    }
    await expect(runGit(subprocess, '/cwd', ['status'], resolved as never, controller.signal)).rejects.toThrow('aborted before completion')
  })
})
