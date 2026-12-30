import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { networkShare, resolveExternalURL, resolveLocalFilePath } from "./external-url"

describe("external URLs", () => {
  test("opens only web and mail URLs externally", () => {
    expect(resolveExternalURL("https://example.com/a?b=c")).toBe("https://example.com/a?b=c")
    expect(resolveExternalURL("http://example.com")).toBe("http://example.com/")
    expect(resolveExternalURL("mailto:hello@opencode.ai")).toBe("mailto:hello@opencode.ai")

    for (const url of ["file:///tmp/index.html", "javascript:alert(1)", "data:text/html,hello", "not a url"])
      expect(resolveExternalURL(url)).toBeUndefined()
  })

  test.each([
    ["\\\\server\\share\\a.docx", true],
    ["//server/share/a.docx", true],
    ["\\\\?\\UNC\\server\\share", true],
    ["\\\\?\\C:\\work\\a.docx", false],
    ["C:\\work\\a.docx", false],
  ])("a Windows path %s is a network share: %p", (target, expected) => {
    expect(networkShare(target, "win32")).toBe(expected)
    expect(networkShare(target, "linux")).toBe(false)
  })

  test("resolves only local file URLs", () => {
    const path = resolve("example.html")
    expect(resolveLocalFilePath(pathToFileURL(path).href)).toBe(path)
    expect(resolveLocalFilePath("file://example.com/share/index.html")).toBeUndefined()
    expect(resolveLocalFilePath("https://example.com/index.html")).toBeUndefined()
  })
})
