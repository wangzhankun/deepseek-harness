import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkflowRunId } from '@deepseek-ai/dsh-workflow'
import { createMultiRepoRecorder, renderResult } from '../src/index.ts'
import type { MultiRepoRunResult } from '../src/types.ts'

/** A minimal session stub: append records every event it receives. */
function fakeSession(appendImpl: (type: string, data: unknown) => void): { append: (type: string, data: unknown) => void } {
  return { append: appendImpl }
}

describe('createMultiRepoRecorder', () => {
  it('appends run-start, agent-start/end, and run-end for an active run', async () => {
    const ctx = new Context()
    const appended: { type: string; data: unknown }[] = []
    const session = fakeSession((type, data) => appended.push({ type, data }))
    const recorder = createMultiRepoRecorder(ctx)
    const runId = WorkflowRunId('run-1')
    const run = { id: runId, meta: { name: 'multi-repo-waves', description: 'waves' } }
    recorder.start(session as never, run as never)

    // agent-start with a phase
    ctx.emit('workflow/agent-start', { id: runId, meta: run.meta }, { seq: 1, label: 'contract', phase: 'contract', childId: SessionId('child-1') })
    // agent-start without a phase
    ctx.emit('workflow/agent-start', { id: runId, meta: run.meta }, { seq: 2, label: 'api', childId: SessionId('child-2') })
    ctx.emit('workflow/agent-end', { id: runId, meta: run.meta }, { seq: 1, label: 'contract', childId: SessionId('child-1'), outcome: 'completed' })

    recorder.finish(runId, 'completed')

    const types = appended.map(a => a.type)
    expect(types).toEqual([
      'tool-workflow/run-start',
      'tool-workflow/agent-start',
      'tool-workflow/agent-start',
      'tool-workflow/agent-end',
      'tool-workflow/run-end',
    ])
    // The phase is included when present and omitted when undefined.
    const startWithoutPhase = appended[2]!.data as { phase?: string }
    expect('phase' in startWithoutPhase).toBe(false)
    const startWithPhase = appended[1]!.data as { phase?: string }
    expect(startWithPhase.phase).toBe('contract')
  })

  it('ignores workflow events for runs it did not start', () => {
    const ctx = new Context()
    let appended = 0
    const session = fakeSession(() => { appended += 1 })
    const recorder = createMultiRepoRecorder(ctx)
    const other = WorkflowRunId('other-run')
    // Never call recorder.start: every event for `other` finds no active run.
    void session
    ctx.emit('workflow/agent-start', { id: other, meta: { name: 'x', description: 'x' } }, { seq: 1, label: 'x', childId: SessionId('c') })
    ctx.emit('workflow/agent-end', { id: other, meta: { name: 'x', description: 'x' } }, { seq: 1, label: 'x', childId: SessionId('c'), outcome: 'completed' })
    // Finish on a never-started run is a no-op (the active map is empty).
    recorder.finish(other, 'completed')
    expect(appended).toBe(0)
    void recorder
  })

  it('disables durable recording after a run-start append fails', () => {
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const session = fakeSession(() => { throw new Error('session closed') })
    const recorder = createMultiRepoRecorder(ctx)
    const runId = WorkflowRunId('run-2')
    recorder.start(session as never, { id: runId, meta: { name: 'x', description: 'x' } } as never)
    // The failed run-start append means the run never enters `active`, so a later agent-start is a no-op.
    ctx.emit('workflow/agent-start', { id: runId, meta: { name: 'x', description: 'x' } }, { seq: 1, label: 'x', childId: SessionId('c') })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disabled durable record after tool-workflow/run-start append failed'))
    warn.mockRestore()
  })

  it('disables durable recording after an agent-start append fails', () => {
    const ctx = new Context()
    let calls = 0
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    // The first append (run-start) succeeds; the second (agent-start) fails.
    const session = fakeSession(() => {
      calls += 1
      if (calls === 2) throw new Error('append failed')
    })
    const recorder = createMultiRepoRecorder(ctx)
    const runId = WorkflowRunId('run-3')
    recorder.start(session as never, { id: runId, meta: { name: 'x', description: 'x' } } as never)
    ctx.emit('workflow/agent-start', { id: runId, meta: { name: 'x', description: 'x' } }, { seq: 1, label: 'x', childId: SessionId('c') })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disabled durable record after tool-workflow/agent-start append failed'))
    warn.mockRestore()
  })

  it('disables durable recording after an agent-end append fails', () => {
    const ctx = new Context()
    let calls = 0
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    // run-start (#1) and agent-start (#2) succeed; agent-end (#3) fails.
    const session = fakeSession(() => {
      calls += 1
      if (calls === 3) throw new Error('append failed')
    })
    const recorder = createMultiRepoRecorder(ctx)
    const runId = WorkflowRunId('run-4')
    recorder.start(session as never, { id: runId, meta: { name: 'x', description: 'x' } } as never)
    ctx.emit('workflow/agent-start', { id: runId, meta: { name: 'x', description: 'x' } }, { seq: 1, label: 'x', childId: SessionId('c') })
    ctx.emit('workflow/agent-end', { id: runId, meta: { name: 'x', description: 'x' } }, { seq: 1, label: 'x', childId: SessionId('c'), outcome: 'completed' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disabled durable record after tool-workflow/agent-end append failed'))
    warn.mockRestore()
  })
})

describe('renderResult', () => {
  it('renders passed repos with no failing section', () => {
    const result: MultiRepoRunResult = {
      rounds: 1,
      perRepo: [{ repoId: 'api', output: 'ok' }],
      failing: [],
    }
    expect(renderResult(result, 1000)).toBe('Multi-repo run settled after 1 round.\n1/1 repo(s) passed cross-repo validation.')
  })
})
