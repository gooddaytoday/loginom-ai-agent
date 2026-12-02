import type { OpenCodeClient } from "@opencode/client/promise"
import { pathKey } from "../../workspaces/path-key"

export function forgetWorkspace(projects: OpenCodeClient["experimental"]["project"], directory: string, hiddenOnly: boolean) {
  const key = pathKey(directory)
  const matches = (project: { canonical: string }) => pathKey(project.canonical) === key
  let target: Awaited<ReturnType<typeof projects.register>> | undefined

  const forget = async () => {
    const signal = AbortSignal.timeout(5_000)
    const listed = (await projects.list({ signal })).find(matches)

    if (target && !listed) return true

    if (target && listed && (target.id !== listed.id || target.time.created !== listed.time.created)) return false

    const project =
      listed ?? (await projects.register({ directory, experimental: hiddenOnly ? { hidden: true } : undefined }, { signal }))

    if (!matches(project) || (hiddenOnly && !project.experimental?.hidden)) return false

    target = project
    await projects.forget(
      {
        projectID: project.id,
        emptyDirectory: project.canonical,
        expectedCreatedAt: project.time.created,
        includeVisible: hiddenOnly ? undefined : true,
      },
      { signal },
    )

    return !(await projects.list({ signal })).some(matches)
  }

  return forget().catch(forget)
}
