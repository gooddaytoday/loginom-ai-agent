import { describe, expect, test } from "bun:test"
import { applyEnvProxy, assertProxyUrls, serializeSidecarError, SidecarStartError } from "./proxy-env"

describe("sidecar proxy error redaction", () => {
  const secret = "fixture-proxy-secret"
  const badUrl = `http://operator:${secret}@proxy.invalid:badport`

  test("assertProxyUrls reports only variable name and ERR_INVALID_URL without leaking URL credentials", () => {
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
      const env: NodeJS.ProcessEnv = { [key]: badUrl }
      const caught = (() => {
        try {
          assertProxyUrls(env)
          return undefined
        } catch (error) {
          return error
        }
      })()
      expect(caught).toBeInstanceOf(Error)
      const serialized = serializeSidecarError(caught)
      expect(serialized.message).toContain(key)
      expect(serialized.message).toContain("ERR_INVALID_URL")
      expect(serialized.message).not.toContain(secret)
      expect(serialized.message).not.toContain("proxy.invalid")
      expect(serialized.stack ?? "").not.toContain(secret)
      expect(serialized.stack ?? "").not.toContain("proxy.invalid")
    }
  })

  test("applyEnvProxy sanitizes proxy config errors from setGlobalProxyFromEnv", () => {
    const caught = (() => {
      try {
        applyEnvProxy({ HTTPS_PROXY: "http://proxy.test:8080" }, () => {
          throw Object.assign(new Error(`Bad proxy http://operator:${secret}@proxy.invalid:8080`), {
            code: "ERR_PROXY_INVALID_CONFIG",
          })
        })
        return undefined
      } catch (error) {
        return error
      }
    })()
    expect(caught).toBeInstanceOf(Error)
    const serialized = serializeSidecarError(caught)
    expect(serialized.message).toContain("ERR_PROXY_INVALID_CONFIG")
    expect(serialized.message).not.toContain(secret)
    expect(serialized.message).not.toContain("proxy.invalid")
    expect(serialized.stack ?? "").not.toContain(secret)
    expect(serialized.stack ?? "").not.toContain("proxy.invalid")

    const reconstructed = new SidecarStartError("error", serialized.message)
    if (serialized.stack) reconstructed.stack = serialized.stack
    expect(reconstructed.message).not.toContain(secret)
    expect(reconstructed.stack ?? "").not.toContain(secret)
  })

  test("applyEnvProxy logs non-config errors without throwing or leaking credentials", () => {
    const warnings: Array<{ message: string; code: string }> = []
    expect(() =>
      applyEnvProxy(
        { HTTP_PROXY: "http://proxy.test:8080" },
        () => {
          throw new Error(`Unexpected failure for ${badUrl}`)
        },
        (message, code) => {
          warnings.push({ message, code })
        },
      ),
    ).not.toThrow()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.message).toBe("failed to load proxy environment")
    expect(warnings[0]?.code).not.toContain(secret)
    expect(warnings[0]?.code).not.toContain("proxy.invalid")
  })
})
