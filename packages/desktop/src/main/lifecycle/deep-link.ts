export const protocolUrls = (argv: readonly string[], scheme: string) =>
  argv.filter((arg) => arg.startsWith(`${scheme}://`))

const earlyOpenUrls: string[] = []

export function captureOpenUrl(event: { preventDefault(): void }, url: string) {
  event.preventDefault()
  earlyOpenUrls.push(url)
}

export function takeOpenUrls() {
  return earlyOpenUrls.splice(0)
}

// macOS delivers links through open-url. Linux and Windows receive them on the command line.
export const startupUrls = (argv: readonly string[], platform: NodeJS.Platform, scheme: string) =>
  platform === "linux" || platform === "win32" ? protocolUrls(argv, scheme) : []
