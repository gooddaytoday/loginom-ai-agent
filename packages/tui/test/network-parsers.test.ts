import { afterEach, expect, test } from "bun:test"
import { destroyTreeSitterClient, getTreeSitterClient } from "@opentui/core"
import http from "node:http"
import type { AddressInfo } from "node:net"
import config from "../src/parsers-config"
import { registerNetworkParsers } from "../src/network-parsers"

// The worker keeps what it downloaded on disk, so every case names a language of its own.
afterEach(() => destroyTreeSitterClient())

async function host(filetype: string) {
  const connections = { count: 0 }
  const server = http.createServer((_, response) => response.writeHead(404).end())
  server.on("connection", () => connections.count++)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${filetype}`
  return {
    connections,
    parsers: [{ filetype, wasm: `${url}.wasm`, queries: { highlights: [`${url}.scm`] } }] as typeof config.parsers,
    [Symbol.dispose]: () => void server.close(),
  }
}

const contour = (state: { closed: boolean }) => {
  const listeners = new Set<() => void>()
  return {
    closed: () => state.closed,
    onClose: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    close() {
      state.closed = true
      for (const listener of listeners) listener()
    },
  }
}
const highlight = (filetype: string, code = "const a = 1") => getTreeSitterClient().highlightOnce(code, filetype)

test("the Internet downloads a grammar when its language appears", async () => {
  using files = await host("contour-online")
  registerNetworkParsers(contour({ closed: false }), files.parsers)
  await highlight("contour-online").catch(() => undefined)
  expect(files.connections.count).toBeGreaterThan(0)
})

test("the contour connects nowhere: such code stays plain, the grammars of the build still work", async () => {
  using files = await host("contour-closed")
  registerNetworkParsers(contour({ closed: true }), files.parsers)
  expect((await highlight("contour-closed")).highlights ?? []).toEqual([])
  expect((await highlight("typescript")).highlights?.length).toBeGreaterThan(0)
  expect(files.connections.count).toBe(0)
})

test("a contour that closes while the TUI is open downloads no further grammar", async () => {
  using files = await host("contour-tightened")
  const network = contour({ closed: false })
  registerNetworkParsers(network, files.parsers)
  await getTreeSitterClient().initialize()
  network.close()
  expect((await highlight("contour-tightened").catch(() => ({ highlights: [] }))).highlights ?? []).toEqual([])
  expect((await highlight("typescript")).highlights?.length).toBeGreaterThan(0)
  expect(files.connections.count).toBe(0)
})
