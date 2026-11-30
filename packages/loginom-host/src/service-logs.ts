import { Flock } from "@opencode/util/flock"
import { join } from "node:path"
import { retainedLogs, SIDECAR_LOG_BYTES } from "./local-logs"

const QUEUE_BYTES = 1024 * 1024
const LOCK_STALE_MS = 3000

export function retainedServiceLogs(root: string, maxBytes = SIDECAR_LOG_BYTES) {
  const logs = retainedLogs(root, maxBytes, [], "service")
  const dropped = new Map<string, number>()
  let pending: { target: string; line: string }[] = []
  let queuedBytes = 0
  let active: Promise<void> | undefined

  const flush = () => {
    return (active ??= drain())
  }

  const drop = (target: string) => dropped.set(target, (dropped.get(target) ?? 0) + 1)

  async function drain() {
    try {
      let retry = true
      do {
        try {
          await Flock.withLock(
            "service-logs",
            async () => {
              logs.prune()
              const batch = pending
              pending = []
              queuedBytes = 0

              for (const [target, count] of dropped) logs.append(target, `[${count} entries dropped]`)
              dropped.clear()
              for (const { target, line } of batch) logs.append(target, line)
            },
            {
              dir: join(root, ".service-log-retention"),
              baseDelayMs: 5,
              maxDelayMs: 100,
              staleMs: LOCK_STALE_MS,
              timeoutMs: 5000,
            },
          )
          retry = true
        } catch {
          for (const entry of pending) drop(entry.target)
          pending = []
          queuedBytes = 0
          // Give a transiently unavailable journal one more chance to record the loss.
          if (!retry || dropped.size === 0) return
          retry = false
        }
      } while (pending.length > 0 || dropped.size > 0)
    } finally {
      active = undefined
    }
  }

  return {
    append(target: string, line: string) {
      const size = Buffer.byteLength(line) + 1
      if (queuedBytes + size > QUEUE_BYTES) drop(target)
      else {
        pending.push({ target, line })
        queuedBytes += size
      }
      void flush()
    },
    prune: flush,
    flush: () => active ?? Promise.resolve(),
  }
}
