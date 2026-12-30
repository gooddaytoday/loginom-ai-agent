import type { Event } from "electron"

export function protocolUrls(argv: readonly string[], scheme: string, platform = process.platform) {
  const urls = argv.filter((arg) => arg.startsWith(`${scheme}://`))

  if (platform !== "win32") return urls

  // Windows may add an empty path to a dashboard URL before passing it on the command line.
  const dashboard = `${scheme}://dashboard`

  return urls.map((url) => (url.startsWith(`${dashboard}/?`) ? dashboard + url.slice(dashboard.length + 1) : url))
}

const earlyArgs: string[] = []

export function captureOpenUrl(event: Pick<Event, "preventDefault">, url: string) {
  event.preventDefault()
  earlyArgs.push(url)
}

export function captureSecondInstance(_event: Pick<Event, "preventDefault">, argv: readonly string[]) {
  earlyArgs.push(...argv)
}

export function takeEarlyUrls(scheme: string) {
  return protocolUrls(earlyArgs.splice(0), scheme)
}

// macOS delivers links through open-url. Linux and Windows receive them on the command line.
export const startupUrls = (argv: readonly string[], platform: NodeJS.Platform, scheme: string) =>
  platform === "linux" || platform === "win32" ? protocolUrls(argv, scheme, platform) : []
