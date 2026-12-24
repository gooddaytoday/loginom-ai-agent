import { expect, test } from "bun:test"
import { once } from "node:events"
import { request } from "node:http"
import { connect, createServer, type Socket } from "node:net"
import { Effect } from "effect"
import { BrowserProxy } from "../src/proxy.js"
import { BrowserTunnel } from "../src/tunnel.js"

test("a tunnel ends as soon as its address is no longer allowed, and the others go on", async () => {
  const peers = new Set<Socket>()
  const server = createServer((socket) => {
    peers.add(socket)
    socket.on("error", () => undefined)
    socket.pipe(socket)
  })
  await once(server.listen(0, "127.0.0.1"), "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No TCP address")
  const tunnel = BrowserTunnel.make()
  const refused = new Set<string>()
  const opened: string[] = []
  const proxy = await BrowserProxy.make(
    {
      // The names stand for two servers; both answer on this computer.
      open: (target) => {
        opened.push(target.host)

        return Effect.runPromise(tunnel.open({ host: "127.0.0.1", port: address.port }))
      },
      read: (id) => Effect.runPromise(tunnel.read(id)),
      write: (id, data, end) => Effect.runPromise(tunnel.write(id, data, end)),
      close: (id) => Effect.runPromise(tunnel.close(id)),
    },
    (target) => !refused.has(target.host),
  )
  const authorization = `Basic ${btoa(`${proxy.credentials.username}:${proxy.credentials.password}`)}`
  const open = async (host: string) => {
    const socket = connect(proxy.port, proxy.host)
    await once(socket, "connect")
    socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: ${authorization}\r\n\r\n`)
    const [head]: Buffer[] = await once(socket, "data")

    return { socket, status: head!.toString().split("\r\n")[0]!.split(" ")[1] }
  }
  try {
    const cloud = await open("cloud.example")
    const loginom = await open("loginom.example")
    expect([cloud.status, loginom.status]).toEqual(["200", "200"])
    const ended = once(cloud.socket, "close")
    refused.add("cloud.example")
    proxy.recheck()
    await ended
    loginom.socket.write("still here")
    expect(String((await once(loginom.socket, "data"))[0])).toBe("still here")
    expect([...peers].filter((peer) => !peer.destroyed)).toHaveLength(1)

    expect((await open("cloud.example")).status).toBe("502")
    const plain = request({ host: proxy.host, port: proxy.port, path: "http://cloud.example/", headers: { "proxy-authorization": authorization } })
    plain.end()
    expect((await once(plain, "response"))[0].statusCode).toBe(502)
    expect(opened).toEqual(["cloud.example", "loginom.example"])
    loginom.socket.destroy()
  } finally {
    await proxy.close()
    tunnel.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 15_000)
