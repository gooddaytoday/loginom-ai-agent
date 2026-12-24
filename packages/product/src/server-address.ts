// What an administrator may write into the file of the closed contour: addresses and model names. Apart from its reader,
// so the window where they are entered checks them by the same rule.

/** A model server of the company. Keys never lie here: every user of the computer can read the file. */
export type ModelServer = { readonly address: string; readonly ids: readonly string[] }

// The URL parser lets a mask, quotes and shell characters through.
const hostname = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/

/** The address of a server the app connects to, with its path; credentials, a query or a mask make it unusable. */
export function serverAddress(value: unknown) {
  // `{env:…}` and `{file:…}` have a meaning in the settings of a provider.
  if (typeof value !== "string" || value.length > 2_048 || /[{}]/.test(value)) return undefined
  const url = URL.parse(value)
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined
  if (url.username || url.password || url.search || url.hash || !hostname.test(url.hostname)) return undefined
  return url
}

/** The origin of an address an administrator or a settings form may allow; a path is not one. */
export function originOf(value: unknown) {
  const url = serverAddress(value)
  return url?.pathname === "/" ? url.origin : undefined
}

/** Every origin the fields open, each once. */
export function origins(fields: {
  readonly loginom?: string
  readonly models?: readonly ModelServer[]
  readonly allowed?: readonly string[]
}) {
  const servers = [fields.loginom, ...(fields.models ?? []).map((model) => model.address)]
  return [...new Set([...servers.flatMap((address) => serverAddress(address)?.origin ?? []), ...(fields.allowed ?? [])])]
}

export const isModelName = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f#{}]/.test(value)
