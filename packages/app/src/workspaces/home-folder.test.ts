import { expect, test } from "bun:test"
import { headerCheckout, withoutHomeFolder } from "./home-folder"
import { isProjectDirectory } from "./paths"

const project = { worktree: "/work/sales", sandboxes: ["/root", "/work/sales-fix"], vcs: "git" as const }

test("a home folder that is a checkout of some project does not hand it every folder below", () => {
  const [sales] = withoutHomeFolder([project, { worktree: "/root", sandboxes: [] }], "/root")

  expect(isProjectDirectory(sales, "/root/Documents/conversation")).toBe(false)
  expect(isProjectDirectory(sales, "/work/sales-fix")).toBe(true)
  expect(withoutHomeFolder([project], "")).toEqual([project])
  expect(withoutHomeFolder([{ worktree: "/root", sandboxes: [] }], "/root")).toEqual([])
})

test("the product names no worktree and no git branch", () => {
  expect(headerCheckout(true, project, "/work/sales-fix")).toEqual({ worktree: undefined, git: false })
  expect(headerCheckout(false, project, "/work/sales-fix")).toEqual({ worktree: "sales-fix", git: true })
})
