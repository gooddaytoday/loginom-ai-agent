import { describe, expect, test } from "bun:test"
import { sanitizeErrorUrl } from "./error-url"

describe("sanitizeErrorUrl", () => {
  test("strips query parameters and hash from http(s) URLs", () => {
    expect(sanitizeErrorUrl("https://app.example.test/session/123?auth_token=c2VjcmV0&tab=1#frag")).toBe(
      "https://app.example.test/session/123",
    )
    expect(sanitizeErrorUrl("http://127.0.0.1:4096/?auth_token=synthetic")).toBe("http://127.0.0.1:4096/")
  })

  test("strips userinfo credentials as well as query and hash", () => {
    expect(sanitizeErrorUrl("https://user:synthetic-pass@app.example.test:4096/ws?secret=1#hash")).toBe(
      "https://app.example.test:4096/ws",
    )
  })

  test("preserves file:// and custom app:// schemes without collapsing origin to null", () => {
    expect(sanitizeErrorUrl("file:///opt/app/index.html?token=synthetic#route")).toBe("file:///opt/app/index.html")
    expect(sanitizeErrorUrl("app://renderer/index.html?token=1#frag")).toBe("app://renderer/index.html")
  })

  test("strips query and hash from relative URLs", () => {
    expect(sanitizeErrorUrl("/relative/path?token=synthetic#frag")).toBe("/relative/path")
  })
})
