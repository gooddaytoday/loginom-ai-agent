export const protocolUrls = (argv: readonly string[], scheme: string) =>
  argv.filter((arg) => arg.startsWith(`${scheme}://`))

// macOS delivers links through open-url. Linux and Windows receive them on the command line.
export const startupUrls = (argv: readonly string[], platform: NodeJS.Platform, scheme: string) =>
  platform === "linux" || platform === "win32" ? protocolUrls(argv, scheme) : []
