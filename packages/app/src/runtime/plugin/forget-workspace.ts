import type { OpenCodeClient } from "@opencode/client/promise"
import { pathKey } from "../../workspaces/path-key"

export function forgetWorkspace(projects: OpenCodeClient["experimental"]["project"], directory: string, hiddenOnly: boolean) {
  const key = pathKey(directory)
  const matches = (project: { canonical: string }) => pathKey(project.canonical) === key

  const forget = async () => {
    const signal = AbortSignal.timeout(5_000)
    const project = (await projects.list({ signal })).find(matches)

    if (!project) return true

    if (hiddenOnly && !project.experimental?.hidden) return false

    await projects.forget(
      { projectID: project.id, emptyDirectory: project.canonical, includeVisible: hiddenOnly ? undefined : true },
      { signal },
    )

    return !(await projects.list({ signal })).some(matches)
  }

  return forget().catch(forget)
}
