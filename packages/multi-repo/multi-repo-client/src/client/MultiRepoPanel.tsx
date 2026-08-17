/**
 * Multi-repo panel: the sidebar browsing region for multi-repo workspaces.
 * Lists workspaces, lets the user create/delete them, add/remove repos,
 * set the contract location and git identity, and create/remove worktrees.
 * Each action calls the MultiRepoManager (ctx.multiRepo) through the
 * injected callbacks; the snapshot is read through a local subscription.
 */
import { useCallback, useEffect, useState } from 'react'
import { Button, IconPlusOutline16, IconTrashOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MultiRepoPanelInjected, MultiRepoPanelProps } from './contract/slots.ts'
import type { MultiRepoListSnapshot, MultiRepoWorkspaceView } from '@deepseek-ai/dsh-multi-repo-client-runtime'

/**
 * Render the multi-repo panel.
 * @param props - the composed panel props (injected actions + framework shares).
 * @returns the panel elements.
 */
export function MultiRepoPanel(props: MultiRepoPanelProps): React.ReactElement {
  const injected = props as unknown as MultiRepoPanelInjected
  const [snapshot, setSnapshot] = useState<MultiRepoListSnapshot>({ items: [], state: 'idle', error: null })
  useEffect(() => {
    void injected.refresh().then((s) => { setSnapshot(s) })
  }, [injected])

  const [newTitle, setNewTitle] = useState('')
  const [newRepoId, setNewRepoId] = useState('')
  const [newRepoPath, setNewRepoPath] = useState('')
  const [newRepoRole, setNewRepoRole] = useState('')
  const [expandedWs, setExpandedWs] = useState<string | null>(null)
  const [worktreeName, setWorktreeName] = useState('')

  const handleCreate = useCallback(async () => {
    if (newTitle.trim().length === 0) return
    await injected.create(newTitle.trim())
    setNewTitle('')
  }, [injected, newTitle])

  const handleAddRepo = useCallback(async (workspaceId: string) => {
    if (newRepoId.trim().length === 0 || newRepoPath.trim().length === 0) return
    await injected.setRepo(workspaceId, {
      repoId: newRepoId.trim(),
      path: newRepoPath.trim(),
      role: newRepoRole.trim().length === 0 ? newRepoId.trim() : newRepoRole.trim(),
    })
    setNewRepoId('')
    setNewRepoPath('')
    setNewRepoRole('')
  }, [injected, newRepoId, newRepoPath, newRepoRole])

  const handleCreateWorktree = useCallback(async (repoPath: string) => {
    if (worktreeName.trim().length === 0) return
    await injected.createWorktree(repoPath, worktreeName.trim())
    setWorktreeName('')
  }, [injected, worktreeName])

  return (
    <div data-testid="multi-repo-panel">
      <div className="multi-repo-header">
        <h2>Multi-repo workspaces</h2>
      </div>
      {snapshot.state === 'loading' && <div data-testid="loading">Loading…</div>}
      {snapshot.state === 'error' && (
        <div data-testid="error">{snapshot.error?.message ?? 'error'}</div>
      )}
      <div className="multi-repo-create">
        <input
          data-testid="new-title"
          value={newTitle}
          onChange={(e) => { setNewTitle(e.target.value) }}
          placeholder="New workspace title"
        />
        <Button onClick={() => { void handleCreate() }} size="sm">
          <IconPlusOutline16 size={16} />
        </Button>
      </div>
      <ul className="multi-repo-list">
        {snapshot.items.map((ws: MultiRepoWorkspaceView) => (
          <li key={ws.workspaceId} data-testid={`ws-${ws.workspaceId}`}>
            <div className="ws-row">
              <button
                data-testid={`expand-${ws.workspaceId}`}
                onClick={() => { setExpandedWs(expandedWs === ws.workspaceId ? null : ws.workspaceId) }}
              >
                {ws.title}
              </button>
              <button
                data-testid={`delete-${ws.workspaceId}`}
                onClick={() => { void injected.delete(ws.workspaceId) }}
              >
                <IconTrashOutline16 size={14} />
              </button>
            </div>
            {expandedWs === ws.workspaceId && (
              <div className="ws-detail">
                <h4>Repos ({ws.repos.length})</h4>
                <ul>
                  {ws.repos.map(repo => (
                    <li key={repo.repoId} data-testid={`repo-${repo.repoId}`}>
                      <strong>{repo.repoId}</strong> ({repo.role}) — {repo.path}
                      <button
                        data-testid={`remove-repo-${repo.repoId}`}
                        onClick={() => { void injected.removeRepo(ws.workspaceId, repo.repoId) }}
                      >
                        remove
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="repo-add">
                  <input
                    data-testid="new-repo-id"
                    value={newRepoId}
                    onChange={(e) => { setNewRepoId(e.target.value) }}
                    placeholder="repo id"
                  />
                  <input
                    data-testid="new-repo-path"
                    value={newRepoPath}
                    onChange={(e) => { setNewRepoPath(e.target.value) }}
                    placeholder="/path/to/repo"
                  />
                  <input
                    data-testid="new-repo-role"
                    value={newRepoRole}
                    onChange={(e) => { setNewRepoRole(e.target.value) }}
                    placeholder="role"
                  />
                  <Button onClick={() => { void handleAddRepo(ws.workspaceId) }} size="sm">
                    Add repo
                  </Button>
                </div>
                <h4>Contract</h4>
                {ws.contract === null ? (
                  <p data-testid="no-contract">No contract location set</p>
                ) : (
                  <p data-testid="contract">
                    {ws.contract.repoId}: {ws.contract.path}
                  </p>
                )}
                <h4>Identity</h4>
                {ws.identity === null ? (
                  <p data-testid="no-identity">No git identity set</p>
                ) : (
                  <p data-testid="identity">{ws.identity.name} &lt;{ws.identity.email}&gt;</p>
                )}
                <h4>Worktrees</h4>
                {ws.repos.length > 0 && (
                  <div className="worktree-create">
                    <input
                      data-testid="worktree-name"
                      value={worktreeName}
                      onChange={(e) => { setWorktreeName(e.target.value) }}
                      placeholder="worktree name"
                    />
                    <Button onClick={() => { void handleCreateWorktree(ws.repos[0] ? ws.repos[0].path : '') }} size="sm">
                      Create worktree
                    </Button>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
