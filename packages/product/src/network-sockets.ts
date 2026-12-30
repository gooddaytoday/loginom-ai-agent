import { Socket } from "node:net"

/**
 * Checks every TCP connection of this process before its name is looked up: Node's own sockets and, in Node and in Bun
 * alike, everything `node:http` opens. `refuse` returns the reason to stop, or the way to be told when the contour
 * excludes the address later. The returned function takes the check away.
 */
export function guardSockets(refuse: (host: string, port: number, end: (reason: Error) => void) => Error | (() => void)) {
  const original = Socket.prototype.connect
  // SAFETY: the wrapper passes on the very arguments it was called with, whichever overload they belong to.
  const connect = original as (this: Socket, ...args: unknown[]) => Socket
  const guarded = function (this: Socket, ...args: unknown[]) {
    const target = socketTarget(args)
    if (!target) return connect.apply(this, args)
    const verdict = refuse(target.host, target.port, (reason) => this.destroy(reason))
    if (verdict instanceof Error) {
      process.nextTick(() => this.destroy(verdict))
      return this
    }
    this.once("close", verdict)
    return connect.apply(this, args)
  }
  // SAFETY: the wrapper takes every overload's arguments and returns the socket, as `connect` does.
  Socket.prototype.connect = guarded as typeof original
  return () => {
    if (Socket.prototype.connect === guarded) Socket.prototype.connect = original
  }
}

// `connect` takes options, a port with a host, a path, or the array `net.connect` prepared from them.
export function socketTarget(args: readonly unknown[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const options: { path?: unknown; port?: unknown; host?: unknown } =
    typeof first === "object" && first !== null ? first : { port: first, host: args[1] }
  // A pipe or a Unix socket stays on this computer.
  if (options.path) return undefined
  const port = Number(options.port)
  if (!Number.isInteger(port)) return undefined
  return { host: typeof options.host === "string" && options.host ? options.host : "localhost", port }
}

export function hostAddress(host: string, port: number, scheme = "http") {
  return `${scheme}://${host.includes(":") && !host.startsWith("[") ? `[${host.split("%")[0]}]` : host}:${port}`
}
