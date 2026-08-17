/**
 * multi-repo client contracts. One registration shares this package:
 *
 * - MultiRepoPanel fills the sidebar shell's `sidebar.multi-repo` hole —
 *   the whole browsing region (workspace list/create/delete + repo CRUD +
 *   contract/identity + worktree checkout + task submit).
 */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MultiRepoListSnapshot, MultiRepoWorkspaceView } from '@deepseek-ai/dsh-multi-repo-client-runtime'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** The multi-repo panel hole under the sidebar. */
    'sidebar.multi-repo': { kind: 'single'; scope: 'root' }
  }
}

/** One repo input row. */
export interface MultiRepoRepoInput {
  repoId: string
  path: string
  role: string
}

/**
 * Panel-private injected share (arrives via the register inject factory).
 * Data reads use the MultiRepoManager snapshot (the framework's global hook);
 * these are the Host actions the panel drives.
 */
export type MultiRepoPanelInjected = {
  /** Refresh the workspace list. */
  refresh: () => Promise<MultiRepoListSnapshot>
  /** Create a workspace with a title. */
  create: (title: string) => Promise<MultiRepoWorkspaceView>
  /** Delete a workspace. */
  delete: (workspaceId: string) => Promise<void>
  /** Add or replace a repo by id. */
  setRepo: (workspaceId: string, repo: MultiRepoRepoInput) => Promise<MultiRepoWorkspaceView>
  /** Remove a repo by id. */
  removeRepo: (workspaceId: string, repoId: string) => Promise<MultiRepoWorkspaceView>
  /** Set or clear the contract location. */
  setContract: (workspaceId: string, location: { repoId: string; path: string } | null) => Promise<MultiRepoWorkspaceView>
  /** Set or clear the git identity. */
  setIdentity: (workspaceId: string, identity: { name: string; email: string } | null) => Promise<MultiRepoWorkspaceView>
  /** Create a worktree named `name` in the repo at `repoPath` (idempotent). */
  createWorktree: (repoPath: string, name: string) => Promise<string>
  /** Remove a worktree named `name` from the repo at `repoPath` (idempotent). */
  removeWorktree: (repoPath: string, name: string) => Promise<void>
  /** List worktrees in the repo at `repoPath`. */
  listWorktrees: (repoPath: string) => Promise<readonly { path: string; main: boolean; branch: string | null; head: string | null }[]>
}

/** Full panel props: shell owner share + injected actions. */
export type MultiRepoPanelProps = PropsRuntime<'sidebar.multi-repo'>
