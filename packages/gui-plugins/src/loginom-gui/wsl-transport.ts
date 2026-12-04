import { randomUUID } from "node:crypto"
import { addAbortListener } from "node:events"
import { rm } from "node:fs/promises"
import { Readable } from "node:stream"
import { Product } from "@loginom-ai-agent/product"
import { session } from "electron"
import { updateProxy } from "../update-proxy"
import { updateRequest } from "../update-request"
import { type readDesktopUpdateSettings, UpdateHttpError, UpdateTransportError, watchDesktopDownloads } from "../update-feed"
import { downloadWslRelease } from "./wsl-release"

type DownloadWatch = ReturnType<typeof watchDesktopDownloads>

type ReleaseInput = {
  version: string
  destination: string
  signal: AbortSignal
  systemProxyEnabled: boolean
  readSettings: () => ReturnType<typeof readDesktopUpdateSettings>
}

export function createWslReleaseDownloader() {
  const active = new Set<DownloadWatch>()
  const partition = "loginom-wsl-downloads-" + randomUUID()

  return (input: ReleaseInput) => fetchWslRelease(input, active, partition)
}

async function fetchWslRelease(input: ReleaseInput, active: Set<DownloadWatch>, partition: string) {
  const selected = await input.readSettings()
  const { sources } = selected

  if (!sources.length) throw Error("WSL_CLI_RELEASE_UNAVAILABLE")

  const transport = session.fromPartition(partition, { cache: false })
  const proxy = updateProxy(process.env, input.systemProxyEnabled)
  using watch = watchDesktopDownloads(input.readSettings, selected, input.signal, false)
  const { signal } = watch

  // Chromium gates each redirect of a manually followed request before sending it.
  if (!active.size)
    transport.webRequest.onBeforeRequest((_details, callback) => {
      void Promise.all(Array.from(active, (operation) => operation.check())).then(
        () => callback({ cancel: false }),
        () => callback({ cancel: true }),
      )
    })
  active.add(watch)

  try {
    await transport.setProxy(proxy.config)

    const digest = await downloadWslRelease({
      ...input,
      signal,
      sources,
      get: async (url, source) => {
        await watch.select(source)

        return new Promise<Response>((resolve, reject) => {
          const request = updateRequest(url, transport, source, (auth, callback) => {
            const selected = proxy.credentials(auth)

            if (selected) return callback(selected.username, selected.password)

            // SAFETY: Electron's login callback accepts zero arguments to cancel authentication.
            const cancel = callback as () => void
            cancel()
          })

          const cancel = addAbortListener(signal, () => {
            reject(signal.reason)
            request.abort()
          })

          request.once("close", () => cancel[Symbol.dispose]())
          request.on("error", (error) => {
            reject(error)
            request.abort()
          })
          request.on("response", (response) => {
            if (response.statusCode !== 200) {
              reject(new UpdateHttpError(response.statusCode))
              request.abort()

              return
            }

            // ClientRequest delivers a Node Readable at runtime.
            if (!(response instanceof Readable)) {
              reject(Error("WSL_CLI_DOWNLOAD_FAILED"))
              request.abort()

              return
            }

            // Electron can close the request while the Node response is still waiting for a body chunk.
            const cancelBody = addAbortListener(signal, () => response.destroy(signal.reason))
            response.once("close", () => cancelBody[Symbol.dispose]())
            response.once("end", () => cancelBody[Symbol.dispose]())
            response.once("aborted", () => {
              response.destroy(new UpdateTransportError("LOGINOM_UPDATE_FEED_CONNECTION_CLOSED"))
            })
            const body = Readable.toWeb(response)

            if (body instanceof ReadableStream) resolve(new Response(body))
            else {
              reject(Error("WSL_CLI_DOWNLOAD_FAILED"))
              request.abort()
            }
          })
          request.setHeader("Cache-Control", "no-cache")
          request.setHeader("User-Agent", Product.slug)
          request.end()
        })
      },
    })

    await watch.check()

    return digest
  } catch (error) {
    if (signal.aborted) {
      await rm(input.destination, { force: true })
      signal.throwIfAborted()
    }

    throw error
  } finally {
    active.delete(watch)

    if (!active.size) transport.webRequest.onBeforeRequest(null)
  }
}
