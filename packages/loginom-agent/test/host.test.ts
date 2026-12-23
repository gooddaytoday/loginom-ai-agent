import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ServiceHost } from "../src/host"

test("an unready Host does not prevent an empty package inventory", async () => {
  const data = await mkdtemp(join(tmpdir(), "loginom-inventory-"))
  try {
    await ServiceHost.start({
      data,
      connect: async () => { throw new Error("Host unavailable") },
    })
    expect(await ServiceHost.packageInventory()).toEqual([])
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

test("«Открыть чат» still works when the conversation's folder was unloaded, «Остановить» is only for its own", async () => {
  const data = await mkdtemp(join(tmpdir(), "loginom-panel-"))
  const messages: ((event: { data: unknown }) => void)[] = []
  const click = async (action: string) => {
    for (const listener of messages) listener({ data: { event: "window.panel", data: { sessionID: "ses_1", action } } })
    await Bun.sleep(5)
  }
  const heard: string[] = []
  const folder = (name: string, owns: boolean) =>
    ServiceHost.windows.onPanelAction(async (_, action, adopted) => {
      if (!adopted && !owns) return false
      heard.push(`${name}:${action}`)
      return true
    })
  try {
    await ServiceHost.start({
      data,
      connect: async () => ({
        port: {
          postMessage: () => {},
          on: (_: string, listener: (event: { data: unknown }) => void) => void messages.push(listener),
          start: () => {},
        },
        close: async () => {},
      }),
    })
    while (!ServiceHost.connected()) await Bun.sleep(1)
    const other = folder("other", false)
    const own = folder("own", true)
    await click("chat")
    await click("stop")
    expect(heard).toEqual(["own:chat", "own:stop"])

    own()
    await click("chat")
    await click("stop")
    expect(heard).toEqual(["own:chat", "own:stop", "other:chat"])
    other()
    await click("chat")
    expect(heard).toHaveLength(3)
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})
