import { expect, test } from "bun:test"
import { desktopScheme } from "@loginom-ai-agent/product"
import { captureOpenUrl, captureSecondInstance, protocolUrls, startupUrls, takeEarlyUrls } from "./deep-link"

const schemes = [
  ["prod", "loginom-ai-agent"],
  ["beta", "loginom-ai-agent-beta"],
  ["dev", "loginom-ai-agent-dev"],
] as const
const platforms = ["win32", "linux", "darwin"] as const

test.each(schemes)("%s accepts only its own links at cold and warm starts", (channel, scheme) => {
  const links = [...schemes.map(([, value]) => value), "opencode"].map(
    (name) => `${name}://dashboard?id=1&action=create`,
  )
  const argv = ["loginom-ai-agent", ...links]
  const link = `${scheme}://dashboard?id=1&action=create`
  const registered = desktopScheme(channel)

  expect(protocolUrls(argv, registered)).toEqual([link])
  for (const platform of platforms)
    expect(startupUrls(argv, platform, registered), platform).toEqual(platform === "darwin" ? [] : [link])
})

test("links arriving while Desktop starts reach the channel handler once", () => {
  let handled = 0
  const event = {
    preventDefault: () => {
      handled++
    },
  }
  const prod = "loginom-ai-agent://dashboard?id=1&action=create"
  const beta = "loginom-ai-agent-beta://dashboard?id=2&action=edit"

  const second = "loginom-ai-agent-beta://dashboard?id=3&action=create"
  captureOpenUrl(event, beta)
  captureSecondInstance(event, ["desktop", prod, second])

  expect(handled).toBe(1)
  expect(takeEarlyUrls(desktopScheme("beta"))).toEqual([beta, second])
  expect(takeEarlyUrls(desktopScheme("beta"))).toEqual([])
})
