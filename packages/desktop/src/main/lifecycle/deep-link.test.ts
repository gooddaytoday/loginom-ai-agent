import { expect, test } from "bun:test"
import { desktopScheme } from "@loginom-ai-agent/product"
import { protocolUrls, startupUrls } from "./deep-link"

const cases = [
  { channel: "prod", platform: "win32", scheme: "loginom-ai-agent", commandLineStartup: true },
  { channel: "beta", platform: "win32", scheme: "loginom-ai-agent-beta", commandLineStartup: true },
  { channel: "dev", platform: "win32", scheme: "loginom-ai-agent-dev", commandLineStartup: true },
  { channel: "dev", platform: "linux", scheme: "loginom-ai-agent", commandLineStartup: true },
  { channel: "dev", platform: "darwin", scheme: "loginom-ai-agent", commandLineStartup: false },
] as const

test.each(cases)(
  "$channel on $platform accepts its protocol links",
  ({ channel, platform, scheme, commandLineStartup }) => {
    const links = ["loginom-ai-agent", "loginom-ai-agent-beta", "loginom-ai-agent-dev", "opencode"].map(
      (name) => `${name}://dashboard?id=1&action=create`,
    )
    const argv = ["loginom-ai-agent", ...links]
    const link = `${scheme}://dashboard?id=1&action=create`
    const registered = desktopScheme(channel, platform)

    expect(protocolUrls(argv, registered)).toEqual([link])
    expect(startupUrls(argv, platform, registered)).toEqual(commandLineStartup ? [link] : [])
  },
)
