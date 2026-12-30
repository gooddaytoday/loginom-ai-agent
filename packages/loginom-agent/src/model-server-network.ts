import { modelServerSecretMinLength } from "@loginom-ai-agent/loginom-host/model-server-key"
import { NetworkGate } from "@loginom-ai-agent/product/network-gate"
import { Buffer } from "node:buffer"
import { lookup } from "node:dns/promises"
import { request as httpRequest, type IncomingMessage } from "node:http"
import { request as httpsRequest } from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"
import { HttpsProxyAgent } from "https-proxy-agent"
import { createCaseByteMatcher } from "../../loginom-runtime/client/lib/redact.mjs"

const blocked = new BlockList()
blocked.addSubnet("169.254.0.0", 16)
blocked.addSubnet("fe80::", 10, "ipv6")
blocked.addAddress("fd00:ec2::254", "ipv6")
blocked.addAddress("100.100.100.200")

const familyOf = (address: string) => (address.includes(":") ? "ipv6" : "ipv4")
const canTryNextAddress = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ECONNREFUSED" || error.code === "ENETUNREACH" || error.code === "EHOSTUNREACH")

const pinned =
  (address: string): LookupFunction =>
  (_host, options, callback) => {
    const family = address.includes(":") ? 6 : 4
    if (options.all) callback(null, [{ address, family }])
    else callback(null, address, family)
  }

function responseBody(incoming: IncomingMessage) {
  const chunks: AsyncIterator<Uint8Array> = incoming[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await chunks.next()
      if (chunk.done) controller.close()
      else controller.enqueue(chunk.value)
    },
    cancel() {
      incoming.destroy()
    },
  })
}

function proxyFor(url: URL) {
  // The closed contour connects directly.
  if (NetworkGate.closed()) return
  const env = (name: string) => process.env[name.toLowerCase()] || process.env[name]
  const unbracket = (host: string) => host.replace(/^\[|\]$/gu, "")
  const hostname = unbracket(url.hostname.toLowerCase())
  const port = url.port || (url.protocol === "https:" ? "443" : "80")
  if (
    env("NO_PROXY")
      ?.toLowerCase()
      .split(/[\s,]+/u)
      .some((rule) => {
        if (rule === "*") return true
        const match = /^([^:]+|\[[^\]]+\]):(\d+)$/u.exec(rule)
        if (match && match[2] !== port) return false
        const host = unbracket(match?.[1] ?? rule)
        if (host.startsWith("*")) return hostname.endsWith(host.slice(1))
        return host.startsWith(".") ? hostname.endsWith(host) : hostname === host
      })
  )
    return
  return env(url.protocol === "https:" ? "HTTPS_PROXY" : "HTTP_PROXY") || env("ALL_PROXY")
}

export async function resolveModelServer(input: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const url = new URL(input)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid model server protocol")
  const hostname = url.hostname.replace(/^\[|\]$/gu, "")
  const literal = isIP(hostname) !== 0
  const answers = literal ? [hostname] : (await lookup(hostname, { all: true })).map(({ address }) => address)
  signal.throwIfAborted()
  if (!answers.length) throw new Error("Could not resolve model server")
  if (answers.some((answer) => blocked.check(answer, familyOf(answer))))
    return { ok: false, issue: "modelServerAddressBlocked" } as const

  const send = url.protocol === "https:" ? httpsRequest : httpRequest
  return {
    ok: true,
    request: async (init: Request | RequestInit) => {
      const request = init instanceof Request ? init : new Request(url.href, init)
      const headers = Object.fromEntries(request.headers)
      const body = request.body ? new Uint8Array(await request.arrayBuffer()) : undefined
      const proxy = proxyFor(url)
      const proxyURL = proxy ? new URL(proxy) : undefined
      if (proxyURL && proxyURL.protocol !== "http:" && proxyURL.protocol !== "https:")
        throw new Error("Unsupported model server proxy protocol")
      const agent = proxyURL ? new HttpsProxyAgent(proxyURL) : false
      if (agent) agent.connectOpts.signal = request.signal

      const connect = (address: string) =>
        new Promise<Response>((resolve, reject) => {
          const outgoing = send(
            {
              // Named by its host, pinned to the address checked above: the closed contour allows names, not what they
              // resolve to.
              hostname: literal ? address : hostname,
              lookup: literal ? undefined : pinned(address),
              servername: literal ? undefined : hostname,
              port: url.port,
              path: `${url.pathname}${url.search}`,
              method: request.method,
              headers: { ...headers, host: url.host, "accept-encoding": "identity" },
              signal: request.signal,
              agent,
            },
            (incoming) => {
              const status = incoming.statusCode ?? 502
              if (status >= 300 && status < 400) {
                incoming.destroy()
                reject(new Error("Model server redirects are not allowed"))
                return
              }
              const headers = new Headers()
              for (const [name, values] of Object.entries(incoming.headers)) {
                for (const value of typeof values === "string" ? [values] : (values ?? [])) headers.append(name, value)
              }
              const noBody = request.method === "HEAD" || status === 204 || status === 205
              if (noBody) incoming.resume()
              resolve(new Response(noBody ? null : responseBody(incoming), { status, headers }))
            },
          )
          outgoing.on("error", reject)
          outgoing.end(body)
        })

      for (const [index, address] of answers.entries()) {
        try {
          return await connect(address)
        } catch (error) {
          if (index === answers.length - 1 || !canTryNextAddress(error)) throw error
        }
      }
      throw new Error("Could not reach model server")
    },
  } as const
}

function completeUTF8Length(bytes: Buffer) {
  let start = bytes.length - 1
  while (start >= 0 && bytes.length - start < 4 && (bytes[start] & 0xc0) === 0x80) start--
  if (start < 0) return bytes.length
  const first = bytes[start]
  const width = first >= 0xc2 && first <= 0xf4 ? first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4 : 1
  return bytes.length - start < width ? start : bytes.length
}

function redactBody(body: ReadableStream<Uint8Array>, key: string) {
  const variants = [...new Set([JSON.stringify(key).slice(1, -1), key])]
  const needles = variants.map((value) => Buffer.from(value))
  const prefixes = variants.map((value) =>
    [...value].map((character) => new RegExp("^" + RegExp.escape(character) + "$", "iu")),
  )
  const maxPrefix = Math.max(...prefixes.map((value) => value.length)) - 1
  const caseMatches = createCaseByteMatcher(variants)
  const mask = Buffer.from(new RegExp(RegExp.escape(key), "iu").test("[redacted]") ? "…" : "[redacted]")
  let pending: Buffer = Buffer.alloc(0)
  let coveredPrefix = 0
  let exactPrefix = 0

  function readyLength(bytes: Buffer) {
    const complete = completeUTF8Length(bytes)
    const tail = [...bytes.toString("utf8", Math.max(0, complete - 4 * maxPrefix), complete)].slice(-maxPrefix)
    for (let index = 0; index < tail.length; index++) {
      const length = tail.length - index
      const partial = prefixes.some((value) => {
        if (length >= value.length) return false
        for (let step = 0; step < length; step++) {
          if (!value[step].test(tail[index + step])) return false
        }
        return true
      })
      if (partial) return complete - Buffer.byteLength(tail.slice(index).join(""))
    }
    return complete
  }

  function write(bytes: Buffer, ready: number, stream: TransformStreamDefaultController<Uint8Array>) {
    if (!ready) {
      pending = bytes
      return
    }
    const exact: { start: number; end: number }[] = []
    let nextExact = Math.max(0, exactPrefix - ready)
    // Keep the original selection of exact matches, independently of any
    // case variant that intersects them.
    for (let offset = exactPrefix; offset < ready;) {
      let first = bytes.length
      let length = 0
      for (const needle of needles) {
        const found = bytes.indexOf(needle, offset)
        if (found < 0 || found >= first) continue
        first = found
        length = needle.length
      }
      if (first >= ready) break
      offset = first + length
      exact.push({ start: first, end: offset })
      nextExact = Math.max(nextExact, offset - ready)
    }

    const ranges = coveredPrefix ? [{ start: 0, end: coveredPrefix }] : []
    const matches = [...exact, ...caseMatches(bytes)].sort((a, b) => a.start - b.start)
    for (const span of matches) {
      const last = ranges.at(-1)
      if (last && span.start < last.end) last.end = Math.max(last.end, span.end)
      else ranges.push(span)
    }

    let offset = 0
    for (const span of ranges) {
      if (span.start >= ready) break
      if (span.start > offset) stream.enqueue(bytes.subarray(offset, span.start))
      if (!coveredPrefix || span.start > 0) stream.enqueue(mask)
      offset = span.end
    }
    if (offset < ready) stream.enqueue(bytes.subarray(offset, ready))
    // A match may span the cutoff. Keep the bounded suffix for comparisons
    // against the next chunk and remember which bytes already have a mask.
    coveredPrefix = Math.max(0, offset - ready)
    exactPrefix = nextExact
    pending = Buffer.from(bytes.subarray(ready))
  }

  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, stream) {
      const bytes = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk)
      write(bytes, readyLength(bytes), stream)
    },
    flush(stream) {
      write(pending, pending.length, stream)
    },
  }))
}

export const modelServerFetch = Object.assign(
  async (input: Request | string | URL, init?: RequestInit) => {
    const asked = input instanceof Request ? new Request(input, init) : new Request(input.toString(), init)
    // This transport does not use the guarded fetch, so it asks the gate before it even resolves the name.
    const contour = NetworkGate.admitNow(asked.url)
    const request = contour ? new Request(asked, { signal: AbortSignal.any([contour, asked.signal]) }) : asked
    const target = await resolveModelServer(request.url, request.signal)
    if (!target.ok) throw new Error("Model server address is not allowed")
    const reply = await target.request(request)
    const key = request.headers.get("authorization")?.match(/^Bearer (.+)$/iu)?.[1]
    if (!key || key.length < modelServerSecretMinLength || !reply.body) return reply

    const headers = new Headers(reply.headers)
    headers.delete("content-length")
    return new Response(redactBody(reply.body, key), { status: reply.status, statusText: reply.statusText, headers })
  },
  { preconnect: fetch.preconnect },
)
