import { fileURLToPath } from "node:url"

export function resolveExternalURL(value: string) {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)

  if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") return url.href

  return undefined
}

/** A Windows network share, such as `\\server\folder`. Opening one connects to its server. */
export function networkShare(target: string, platform = process.platform) {
  return platform === "win32" && /^[\\/]{2}(?![?.][\\/](?!UNC[\\/]))/i.test(target)
}

export function resolveLocalFilePath(value: string) {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)

  if (url.protocol !== "file:" || url.hostname) return undefined

  try {
    return fileURLToPath(url)
  } catch {
    return undefined
  }
}
