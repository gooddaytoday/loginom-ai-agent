import { OpenCode } from "@opencode/client/promise"
import { createData } from "@opencode/client/solid"
import { Slot, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import type { Entry } from "@opencode/plugin/gui/host"
import definition from "./index"
import { PackageChangesCard } from "./package-changes"
import { createReplacementRequests } from "./package-changes-replacements"

export function savedPackageCardFixture() {
  const sessionID = "ses_package_changes"
  const directory = "/repo"
  const copyPath = "/user/Копии агента/Продажи — правка агента.lgp"
  const path = "/user/Продажи — v2.lgp"
  const recordID = "1".repeat(64)
  let session: MountedSession | undefined

  const client = OpenCode.make({
    baseUrl: "http://127.0.0.1:4096",
    fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)

      if (url.pathname.endsWith("/status"))
        return Response.json({ output: { kind: "saved", path, name: "Продажи — v2.lgp", recordID } })

      if (url.pathname.endsWith("/undo-save")) {
        const body = await request.json()

        if (body.input?.sessionID === sessionID && body.input?.path === path && body.input?.recordID === recordID)
          return Response.json({ output: {} })
      }

      throw Error(`Unexpected request for ${url.pathname}`)
    }, { preconnect() {} }),
  })

  const setup: Plugin.Setup<typeof definition> = (ctx) => {
    session = {
      key: `sidecar\n${sessionID}`, id: sessionID, tab: sessionID, pending: false, location: undefined,
      visit: {}, directory, project: undefined, listedProject: undefined, local: true, background: [],
      server: {
        id: "sidecar", name: "Fixture", url: "http://127.0.0.1:4096", client, builtin: true, local: true,
        compatible: true, connected: true,
        data: createData({ api: () => client, directory, event: { on: () => () => {}, listen: () => () => {} } }),
      },
    }

    const replacements = createReplacementRequests()

    ctx.add(Slot, {
      at: "window.bottom",
      render: () => session && (
        <PackageChangesCard session={session} replacements={replacements} changes={{
          v: 1, sessionID, turnID: "msg_save", packageName: "Продажи.lgp", copyPath, originalPath: "/user/Продажи.lgp",
          revision: "9".repeat(64), edits: [],
        }} />
      ),
    })
  }

  const plugin: Entry = { ...definition, id: "package-changes-test", windowEntry: async () => ({ default: setup }) }

  return {
    plugin,
    sessions: () => ({ list: () => session ? [session] : [], current: () => session }),
  }
}
