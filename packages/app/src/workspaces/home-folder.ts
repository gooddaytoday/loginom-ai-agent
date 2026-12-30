import { containsDirectory, getFilename } from "@opencode/util/path"
import { pathKey } from "./path-key"
import { workspaceDirectories, type WorkspaceProject } from "./paths"

/**
 * The person's home folder is never a project of theirs: the app's server runs there, so any request that names no
 * directory registers it. False while the home folder is unknown.
 */
export function isHomeFolder(directory: string | undefined, home: string) {
  return !!home && !!directory && pathKey(directory) === pathKey(home)
}

/** Projects as a person sees them: the home folder is neither one of them nor a checkout of one. */
export function withoutHomeFolder<T extends { worktree: string; sandboxes?: string[] }>(
  projects: readonly T[],
  home: string,
) {
  return projects
    .filter((project) => !isHomeFolder(project.worktree, home))
    .map((project) =>
      project.sandboxes?.some((sandbox) => isHomeFolder(sandbox, home))
        ? { ...project, sandboxes: project.sandboxes.filter((sandbox) => !isHomeFolder(sandbox, home)) }
        : project,
    )
}

/** The worktree and git details a conversation's header shows. The product shows neither. */
export function headerCheckout(
  product: boolean,
  project: (WorkspaceProject & { vcs?: unknown }) | undefined,
  directory: string | undefined,
) {
  if (product || !project || !directory) return { worktree: undefined, git: !product && !!project?.vcs }

  const root = workspaceDirectories(project).find((item) => containsDirectory(item, directory))

  return { worktree: root ? getFilename(root) : undefined, git: !!project.vcs }
}
