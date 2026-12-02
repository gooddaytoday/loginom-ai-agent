import { expect, test } from "bun:test"
import { conversationScope, packageLocation, permissionDescription } from "./permission-model"

const request = (action: string, ...resources: string[]) => ({ action, resources })

test("offers the scope of the approved product action", () => {
  expect(conversationScope(request("read", "a.md"))).toBe("scopeRead")
  expect(conversationScope(request("glob", "*.md"))).toBe("scopeRead")
  expect(conversationScope(request("grep", "*.md"))).toBe("scopeRead")
  expect(conversationScope(request("edit", "a.md"))).toBe("scopeWrite")
  expect(conversationScope(request("loginom_dock_action_run", "*"))).toBe("scopeSave")
  expect(conversationScope(request("dashboard_publish", "*"))).toBe("scopeSave")
  const metadata = { approvalScope: "conversation" }
  expect(conversationScope({ ...request("loginom_dock_prepare", "local_package"), metadata })).toBe("scopePackageUpload")
  expect(conversationScope({ ...request("loginom_dock_prepare:copy", "*"), metadata })).toBe("scopePackageCopy")
  expect(conversationScope(request("loginom_dock_node_apply", "exports.csv", "exports.text"))).toBe("scopeExport")
  expect(conversationScope(request("webfetch", "https://example.test"))).toBe("scopeWeb")
  expect(conversationScope(request("websearch", "words"))).toBe("scopeWeb")
})

test("describes data and package uploads with a one-time decision", () => {
  for (const upload of [
    request("loginom_dock_artifact_deliver", "/user/sales.csv"),
    request("loginom_dock_artifact_deliver", "/user/sales.tsv"),
    request("loginom_dock_prepare", "local_package"),
  ]) {
    expect(conversationScope(upload)).toBeUndefined()
    expect(permissionDescription(upload)).toBe("permissionUploadData")
  }
})

test("keeps one-time answers in the product dock and leaves unrelated actions to the native dock", () => {
  for (const action of [
    request("shell", "git status"),
    request("dashboard_delete", "*"),
    request("external_directory", "/elsewhere/*"),
  ]) {
    expect(conversationScope(action)).toBeUndefined()
    expect(permissionDescription(action)).toBeDefined()
  }

  for (const action of [
    request("loginom_dock_prepare", "*"),
    request("loginom_dock_node_apply", "exports.text", "transform.sort"),
    request("linear_save_comment", "*"),
  ]) {
    expect(conversationScope(action)).toBeUndefined()
    expect(permissionDescription(action)).toBeUndefined()
  }
})

test("shows the original package folder for Windows and POSIX paths", () => {
  expect(packageLocation("C:\\Projects\\test.lgp")).toEqual({ name: "test.lgp", folder: "C:\\Projects" })
  expect(packageLocation("C:\\test.lgp")).toEqual({ name: "test.lgp", folder: "C:\\" })
  expect(packageLocation("/test.lgp")).toEqual({ name: "test.lgp", folder: "/" })
  expect(packageLocation("test.lgp")).toEqual({ name: "test.lgp", folder: undefined })
})
