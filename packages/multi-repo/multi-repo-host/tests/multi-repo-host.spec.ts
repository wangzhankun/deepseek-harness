import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as MultiRepoHost from '../src/index.ts'

describe('@deepseek-ai/dsh-multi-repo-host runtime plugin', () => {
  it('registers the multi-repo host system-prompt section', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt, { persona: '' })
    await MultiRepoHost.apply(ctx)
    // Settle the injected registration.
    await new Promise(resolve => setTimeout(resolve, 0))
    const assembly = await ctx.systemPrompt.assemble()
    const section = assembly.sections.find(entry => entry.name === 'bundle:multi-repo-host')
    expect(section?.text).toContain('you are the main agent for that task')
    expect(section?.text).toContain('action "run"')
    await ctx.fiber.dispose()
  })

  it('declares the expected plugin shape', () => {
    expect(MultiRepoHost.name).toBe('multi-repo-host')
    expect(MultiRepoHost.inject).toEqual(['systemPrompt'])
    expect(typeof MultiRepoHost.apply).toBe('function')
  })
})
