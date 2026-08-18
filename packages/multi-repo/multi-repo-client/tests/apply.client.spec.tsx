// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-runtime/client'
import { apply, inject } from '../src/client/index.ts'
import type { MultiRepoPanelProps } from '../src/client/index.ts'
import { MultiRepoPanel } from '../src/client/MultiRepoPanel.tsx'

/** A minimal MultiRepoManager stub. */
function mockMultiRepo() {
  return {
    refresh: vi.fn(async () => ({ items: [], state: 'idle' as const, error: null })),
    create: vi.fn(),
    delete: vi.fn(),
    setRepo: vi.fn(),
    removeRepo: vi.fn(),
    setContract: vi.fn(),
    setIdentity: vi.fn(),
    createWorktree: vi.fn(),
    removeWorktree: vi.fn(),
    listWorktrees: vi.fn(),
  } as never
}

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('multiRepo', mockMultiRepo())
  return { ctx, slots: ctx.get('slots') as SlotRegistry }
}

/** Declare the multi-repo hole. */
function declare(slots: SlotRegistry): () => void {
  return slots.register({ name: 'root', children: { 'sidebar.multi-repo': { kind: 'single', scope: 'root' } } } as never, () => null)
}

describe('multi-repo-client apply', () => {
  it('declares the services it drives', () => {
    expect(inject).toEqual(['slots', 'multiRepo'])
  })

  it('registers the MultiRepoPanel for the sidebar.multi-repo hole', async () => {
    const b = await bench()
    declare(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    expect(b.slots.entries('sidebar.multi-repo')[0]!.component).toBe(MultiRepoPanel)
    const factory = b.slots.entries('sidebar.multi-repo')[0]!.inject as () => Record<string, unknown>
    const injected = factory()
    expect(typeof injected.refresh).toBe('function')
    expect(typeof injected.create).toBe('function')
    expect(typeof injected.delete).toBe('function')
    expect(typeof injected.setRepo).toBe('function')
    expect(typeof injected.createWorktree).toBe('function')
  })

  it('unregisters on teardown', async () => {
    const b = await bench()
    declare(b.slots)
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await fiber.dispose()
    expect(b.slots.entries('sidebar.multi-repo')).toHaveLength(0)
  })
})

describe('MultiRepoPanel', () => {
  it('renders the header and loading state', async () => {
    const injected: Record<string, unknown> = {
      refresh: async () => ({ items: [], state: 'idle' as const, error: null }),
      create: vi.fn(),
      delete: vi.fn(),
      setRepo: vi.fn(),
      removeRepo: vi.fn(),
      setContract: vi.fn(),
      setIdentity: vi.fn(),
      createWorktree: vi.fn(),
      removeWorktree: vi.fn(),
      listWorktrees: vi.fn(),
    }
    render(<MultiRepoPanel {...(injected as unknown as MultiRepoPanelProps)} />)
    expect(screen.getByTestId('multi-repo-panel')).toBeDefined()
    expect(screen.getByText('Multi-repo workspaces')).toBeDefined()
  })

  it('renders workspace items from the snapshot', async () => {
    const ws = {
      workspaceId: 'ws-1',
      title: 'fleet',
      repos: [{ repoId: 'api', path: '/r/api', role: 'api' }],
      contract: null,
      identity: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const injected: Record<string, unknown> = {
      refresh: async () => ({ items: [ws], state: 'idle' as const, error: null }),
      create: vi.fn(),
      delete: vi.fn(),
      setRepo: vi.fn(),
      removeRepo: vi.fn(),
      setContract: vi.fn(),
      setIdentity: vi.fn(),
      createWorktree: vi.fn(),
      removeWorktree: vi.fn(),
      listWorktrees: vi.fn(),
    }
    render(<MultiRepoPanel {...(injected as unknown as MultiRepoPanelProps)} />)
    // The workspace appears after the refresh resolves.
    await vi.waitFor(() => {
      expect(screen.getByText('fleet')).toBeDefined()
    })
  })
})
