/**
 * Path canonicalization for multi-repo workspace identity and worktree roots.
 * @module @deepseek-ai/dsh-multi-repo-workspace/src/paths
 */

import { realpath } from 'node:fs/promises'

/**
 * Canonicalize a directory path via `fs.realpath`: trailing slashes, `..`
 * segments, and symlinks are all resolved. This is the ONE uniqueness canon of
 * the package — repo paths are stored canonicalized at registration so a repo
 * registered twice under different spellings of the same directory collides,
 * and the contract-repo lookup is string equality of canonicalized paths. A
 * path that does not exist rejects with the original `ENOENT`.
 * @param path - The path to canonicalize.
 * @returns the canonical absolute path.
 */
export async function realpathNormalize(path: string): Promise<string> {
  return await realpath(path)
}
