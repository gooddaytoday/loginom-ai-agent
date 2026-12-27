import { describe, expect, test } from "bun:test"
import {
  assertBackgroundCliAvailable,
  backgroundCliExecutableName,
  supportsBackgroundServiceHelp,
} from "./background-cli-preflight"

describe("background CLI v2 preflight", () => {
  test("selects executable name per platform", () => {
    expect(backgroundCliExecutableName("win32")).toBe("loginom-ai-agent-cli.exe")
    expect(backgroundCliExecutableName("linux")).toBe("loginom-ai-agent-cli")
    expect(backgroundCliExecutableName("darwin")).toBe("loginom-ai-agent-cli")
  })

  test("fails before probing when bundled binary is missing in packaged build", async () => {
    const probed = { count: 0 }
    await expect(
      assertBackgroundCliAvailable({
        bundled: "/opt/app/resources/loginom-ai-agent-cli",
        packaged: true,
        exists: () => false,
        probeHelp: async () => {
          probed.count += 1
          return "service status start"
        },
      }),
    ).rejects.toThrow(/LOGINOM_AI_AGENT_SIDECAR_V2=1.*packaged.*loginom-ai-agent-cli.*v1/i)
    expect(probed.count).toBe(0)
  })

  test("fails before probing when binary is missing in unpackaged build", async () => {
    const probed = { count: 0 }
    await expect(
      assertBackgroundCliAvailable({
        bundled: "/dev/resources/loginom-ai-agent-cli",
        packaged: false,
        exists: () => false,
        probeHelp: async () => {
          probed.count += 1
          return "service status start"
        },
      }),
    ).rejects.toThrow(/LOGINOM_AI_AGENT_SIDECAR_V2=1.*unpackaged.*loginom-ai-agent-cli.*v1/i)
    expect(probed.count).toBe(0)
  })

  test("rejects current standalone CLI help lacking service subcommands", async () => {
    const standaloneHelp =
      "Loginom AI Agent CLI\n\nUsage: loginom-ai-agent-cli [options] [command]\n\n" +
      "Commands: run, providers (auth), models, loginom setup/check/status/cancel-pending/recover\n" +
      "          diagnostics export [--session <id>] [--output <path>] [--no-chat]\n"
    expect(supportsBackgroundServiceHelp(standaloneHelp)).toBe(false)
    await expect(
      assertBackgroundCliAvailable({
        bundled: "/opt/app/resources/loginom-ai-agent-cli",
        packaged: true,
        exists: () => true,
        probeHelp: async () => standaloneHelp,
      }),
    ).rejects.toThrow(/LOGINOM_AI_AGENT_SIDECAR_V2=1.*service status.*service start.*service get password.*v1/i)
  })

  test("accepts CLI advertising service status and start commands", async () => {
    const serviceHelp = "Usage: loginom-ai-agent-cli service <status|start|get password>\n"
    expect(supportsBackgroundServiceHelp(serviceHelp)).toBe(true)
    await expect(
      assertBackgroundCliAvailable({
        bundled: "/opt/app/resources/loginom-ai-agent-cli",
        packaged: true,
        exists: () => true,
        probeHelp: async () => serviceHelp,
      }),
    ).resolves.toBeUndefined()
  })

  test("surfaces explicit unavailability error when help probe fails", async () => {
    await expect(
      assertBackgroundCliAvailable({
        bundled: "/opt/app/resources/loginom-ai-agent-cli",
        packaged: true,
        exists: () => true,
        probeHelp: async () => {
          throw new Error("ENOEXEC")
        },
      }),
    ).rejects.toThrow(/LOGINOM_AI_AGENT_SIDECAR_V2=1.*service.*v1/i)
  })
})
