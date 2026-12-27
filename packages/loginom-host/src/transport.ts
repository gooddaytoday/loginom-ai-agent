import { randomUUID } from "node:crypto"
import { hostException } from "./errors"

export type Port = {
  postMessage(value: unknown): void
  on(event: "message", listener: (event: { data: unknown }) => void): void
  start(): void
  onClose?(listener: () => void): void
}
export const DEFAULT_TRANSPORT_TIMEOUT_MS = 180_000
// connection.check runs knowledge start (120s), catalog list (120s), knowledge close/kill (10s),
// validation browser start (210s), validation close/kill (20s), and IPC/cleanup slack (10s).
export const CONNECTION_CHECK_TIMEOUT_MS = 490_000

export function transport(port: Port) {
  const state = { closed: false }
  const pending = new Map<
    string,
    {
      resolve(value: unknown): void
      reject(error: Error): void
      timer: ReturnType<typeof setTimeout>
      observe?(value: unknown): void
    }
  >()
  function close() {
    state.closed = true
    pending.forEach((request) => {
      clearTimeout(request.timer)
      request.reject(new Error("LOGINOM_HOST_CLOSED"))
    })
    pending.clear()
  }
  port.onClose?.(close)
  port.on("message", ({ data }) => {
    if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string") return
    const request = pending.get(data.id)
    if (!request) return
    pending.delete(data.id)
    clearTimeout(request.timer)
    request.observe?.(data)
    if ("error" in data) {
      request.reject(hostException(data))
      return
    }
    request.resolve("result" in data ? data.result : undefined)
  })
  port.start()
  return {
    request(
      method: string,
      input: unknown,
      timeout = method === "connection.check" ? CONNECTION_CHECK_TIMEOUT_MS : DEFAULT_TRANSPORT_TIMEOUT_MS,
      observe?: (value: unknown) => void,
    ) {
      if (state.closed) return Promise.reject(new Error("LOGINOM_HOST_CLOSED"))
      const id = randomUUID()
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error("LOGINOM_HOST_TIMEOUT"))
        }, timeout)
        pending.set(id, { resolve, reject, timer, observe })
        try {
          port.postMessage({ id, method, input })
        } catch {
          close()
        }
      })
    },
    close,
  }
}
