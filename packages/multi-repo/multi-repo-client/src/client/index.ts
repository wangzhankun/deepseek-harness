/**
 * Multi-repo client plugin, browser half. One registration: MultiRepoPanel
 * fills the sidebar shell's `sidebar.multi-repo` hole — the whole browsing
 * region (workspace list/create/delete + repo CRUD + contract/identity +
 * worktree checkout + task submit). It reads the MultiRepoManager snapshot
 * through the framework's global hooks and calls its methods.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type { MultiRepoManager } from '@deepseek-ai/dsh-multi-repo-client-runtime'
import type { MultiRepoPanelInjected } from './contract/slots.ts'
import { MultiRepoPanel } from './MultiRepoPanel.tsx'

export type {
  MultiRepoPanelInjected,
  MultiRepoPanelProps,
} from './contract/slots.ts'

/**
 * Required services (cordis fiber inject). The target slot is declared by
 * the ui-sidebar apply, whose activation order relative to this one is NOT
 * constrained; apply depends on the slot declaration through `slots.inject()`.
 */
export const inject = ['slots', 'multiRepo']

/**
 * Register the multi-repo panel once its slot declaration is on the ledger.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const manager: MultiRepoManager = ctx.multiRepo
  const injectFactory = (): MultiRepoPanelInjected => ({
    refresh: () => manager.refresh(),
    create: (title: string) => manager.create(title),
    delete: (workspaceId: string) => manager.delete(workspaceId as never),
    setRepo: (workspaceId: string, repo: { repoId: string; path: string; role: string }) =>
      manager.setRepo(workspaceId as never, repo),
    removeRepo: (workspaceId: string, repoId: string) => manager.removeRepo(workspaceId as never, repoId),
    setContract: (workspaceId: string, location: { repoId: string; path: string } | null) =>
      manager.setContract(workspaceId as never, location),
    setIdentity: (workspaceId: string, identity: { name: string; email: string } | null) =>
      manager.setIdentity(workspaceId as never, identity),
    createWorktree: (repoPath: string, name: string) => manager.createWorktree(repoPath, name),
    removeWorktree: (repoPath: string, name: string) => manager.removeWorktree(repoPath, name),
    listWorktrees: (repoPath: string) => manager.listWorktrees(repoPath),
  })
  ctx.slots.inject('sidebar.multi-repo', () => ctx.slots.register(
    {
      name: 'sidebar.multi-repo',
      inject: injectFactory,
    },
    MultiRepoPanel,
  ))
}
