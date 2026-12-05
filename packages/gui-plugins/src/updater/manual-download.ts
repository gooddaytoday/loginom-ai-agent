import { createHash } from "node:crypto"
import { addAbortListener } from "node:events"
import { createWriteStream } from "node:fs"
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises"
import { basename, join } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Product } from "@loginom-ai-agent/product"
import { UpdateHttpError, type UpdateSource } from "../update-feed"
import { updateRequest } from "../update-request"

export async function downloadInstaller(input: {
  directory: string
  url: string
  sha512: string
  signal: AbortSignal
  check: () => Promise<void>
  source: UpdateSource
  session: Electron.Session
  login: Parameters<typeof updateRequest>[3]
}) {
  const { directory, url, sha512, signal } = input
  signal.throwIfAborted()
  await mkdir(directory, { recursive: true })
  const folder = await mkdtemp(join(directory, Product.slug + "-"))
  const partial = join(folder, ".download")
  const installer = join(folder, basename(new URL(url).pathname))

  try {
    await input.check()
    const request = updateRequest(url, input.session, input.source, input.login)
    const cancel = addAbortListener(signal, () => request.abort())
    request.once("close", () => cancel[Symbol.dispose]())

    const response = await new Promise<Electron.IncomingMessage>((resolve, reject) => {
      request.once("abort", () => reject(new Error("LOGINOM_UPDATE_DOWNLOAD_ABORTED")))
      request.once("error", reject)
      request.once("response", resolve)
      request.setHeader("User-Agent", Product.slug)
      request.end()
    })

    if (response.statusCode !== 200) {
      request.abort()
      throw new UpdateHttpError(response.statusCode)
    }

    if (!(response instanceof Readable)) {
      request.abort()
      throw Error("LOGINOM_UPDATE_RESPONSE_INVALID")
    }

    const hash = createHash("sha512")

    const digest = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk)
        callback(null, chunk)
      },
    })

    await pipeline(response, digest, createWriteStream(partial, { mode: 0o600 }), { signal })

    if (hash.digest("base64") !== sha512) throw Error("LOGINOM_UPDATE_INSTALLER_HASH_INVALID")
    signal.throwIfAborted()
    await rename(partial, installer)
    await input.check()

    return installer
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    signal.throwIfAborted()
    throw error
  }
}
