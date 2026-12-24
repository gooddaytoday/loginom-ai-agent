import { expect, test } from "bun:test"
import { DesktopNetwork } from "@opencode/gui-plugins/desktop-network"
import { openExternalLink } from "./external-link"

const opened: string[] = []

const asked: { detail?: string }[] = []

const copied: string[] = []

const answer = { response: 0 }

const system = {
  open: async (url: string) => void opened.push(url),
  copy: async (text: string) => void copied.push(text),
  ask: async (options: { detail?: string }) => {
    asked.push(options)

    return answer
  },
}

test("the closed contour names a refused address without its path, copies it on request and opens listed ones", async () => {
  const network = await DesktopNetwork.start(async () => ({
    mode: "closed",
    allowed: ["https://loginom.example"],
    managed: true,
    policy: { state: "absent", file: "" },
  }))

  DesktopNetwork.install(network)

  try {
    expect(await openExternalLink("https://loginom.example/app/", system)).toBe(true)
    expect(await openExternalLink("mailto:admin@loginom.example", system)).toBe(true)
    expect(await openExternalLink("https://cloud.example/login?code=secret", system)).toBe(false)
    answer.response = 1
    expect(await openExternalLink("https://cloud.example/login?code=secret", system)).toBe(false)
    expect(opened).toEqual(["https://loginom.example/app/", "mailto:admin@loginom.example"])
    expect(asked.map((options) => options.detail?.includes("https://cloud.example"))).toEqual([true, true])
    expect(asked.some((options) => options.detail?.includes("secret"))).toBe(false)
    expect(copied).toEqual(["https://cloud.example/login?code=secret"])
  } finally {
    network.stop()
    DesktopNetwork.install(undefined)
  }
})
