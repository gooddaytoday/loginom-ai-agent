import { expect, mock, test } from "bun:test"
import { createComponent, createRoot, createSignal } from "solid-js"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import type { Data } from "@/runtime/server/data"
import type { ServerSDK } from "@/runtime/server/client"

mock.module("@/runtime/i18n/language", () => ({ useLanguage: () => ({ t: (key: string) => key }) }))

const { createServerSyncContext } = await import("@/runtime/server/sync")

test("the server's home folder is known once the app has connected", async () => {
  const [status, setStatus] = createSignal<"connecting" | "connected">("connecting")
  const client = new QueryClient()

  const sdk = {
    scope: "local",
    connection: { status },
    event: { listen: () => () => {} },
    api: {
      config: { get: async () => [] },
      location: {
        get: async () => ({ directory: "/root", project: { id: "home", directory: "/root" } }),
      },
      project: { list: async () => [] },
      worktree: {},
    },
  } as unknown as ServerSDK

  const root = createRoot((dispose) => {
    let sync!: ReturnType<typeof createServerSyncContext>
    createComponent(QueryClientProvider, {
      client,
      get children() {
        return createComponent(() => {
          sync = createServerSyncContext(sdk, {} as Data)

          return undefined
        }, {})
      },
    })

    return { sync, dispose }
  })

  await new Promise((resolve) => setTimeout(resolve, 20))
  setStatus("connected")
  await new Promise((resolve) => setTimeout(resolve, 50))

  expect(root.sync.data.path.home).toBe("/root")
  root.dispose()
})
