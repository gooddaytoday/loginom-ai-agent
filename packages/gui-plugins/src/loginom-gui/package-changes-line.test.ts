import { expect, test } from "bun:test"
import type { PackageReview } from "@loginom-ai-agent/loginom-host/package-review"
import { canCompare, copyLine } from "./package-changes-line"

const value: typeof PackageReview.Type = {
  packageName: "Продажи.lgp", copyPath: "/analyst/Продажи — правка агента.lgp", originalPath: "/analyst/Продажи.lgp",
  revision: "ab".repeat(32), edits: [],
}

const compared = (found: Extract<Parameters<typeof copyLine>[1], { kind: "compared" }>["found"]) => ({ kind: "compared", found, seen: "msg_9" }) as const

test("a reason speaks for itself, and says so of a card that is earlier than the copy", () => {
  expect(copyLine(undefined)).toEqual([])
  expect(copyLine("unreadable")).toEqual(["unreadable"])
  expect(copyLine("unreadable", undefined, "earlier")).toEqual(["unreadable", "earlierBelow"])
  expect(copyLine("unreadable", undefined, "unavailable")).toEqual(["unreadable"])
  expect(copyLine("original_changed", undefined, "earlier")).toEqual(["notCompared", "earlierBelow"])
  expect(copyLine("original_changed", undefined, "unavailable")).toEqual(["notCompared", "earlierBelow"])
})

test("a card that compared the files itself leaves nothing to say but the unsaved changes", () => {
  expect(copyLine("deferred", undefined, "changed")).toEqual([])
  expect(copyLine("copy_unsaved", undefined, "changed")).toEqual(["unsavedLeft"])
  expect(copyLine("original_changed", undefined, "changed")).toEqual([])
  expect(copyLine("deferred", undefined, "same")).toEqual([])
  expect(copyLine("copy_unsaved", undefined, "same")).toEqual(["unsavedLeft"])
  // The copy is the same, and the original that it was compared with is not.
  expect(copyLine("original_changed", undefined, "same")).toEqual(["notCompared", "earlierBelow"])
  expect(copyLine("original_missing", undefined, "same")).toEqual(["notCompared", "earlierBelow"])
  expect(copyLine("original_missing")).toEqual(["original_missing"])
})

test("a comparison asked for again has the last word, except on what is not in the files", () => {
  expect(copyLine("deferred", { kind: "comparing" }, "earlier")).toEqual(["comparing"])
  expect(copyLine("deferred", { kind: "failed" }, "earlier")).toEqual(["unanswered", "earlierBelow"])
  expect(copyLine("deferred", compared({ kind: "changed", value }))).toEqual([])
  expect(copyLine("deferred", compared({ kind: "changed", value, viewOnly: true }))).toEqual(["viewOnly"])
  expect(copyLine("deferred", compared({ kind: "changed", value, viewOnly: true, originalChanged: true }))).toEqual(["originalEdits"])
  expect(copyLine("deferred", compared({ kind: "skipped", reason: "busy" }), "earlier")).toEqual(["busy", "earlierBelow"])
  expect(copyLine("copy_unsaved", compared({ kind: "changed", value }))).toEqual(["unsavedLeft"])
  expect(copyLine("copy_unsaved", compared({ kind: "unchanged" }))).toEqual(["unchanged", "unsavedLeft"])
  // The service has looked into the window.
  expect(copyLine("copy_unsaved", compared({ kind: "changed", value, unsaved: false }))).toEqual([])
  expect(copyLine("copy_unsaved", compared({ kind: "unchanged", unsaved: false }))).toEqual(["unchanged"])
  expect(copyLine("deferred", compared({ kind: "changed", value, unsaved: true }))).toEqual(["unsaved"])
  expect(copyLine("deferred", compared({ kind: "changed", value, viewOnly: true, unsaved: true }))).toEqual(["unsaved"])
  expect(copyLine("deferred", compared({ kind: "changed", value, viewOnly: true, originalChanged: true, unsaved: true }))).toEqual(["originalEdits", "unsavedLeft"])
})

test("another comparison is offered where it can tell more", () => {
  expect((["unreadable", "unrecorded", "original_changed"] as const).map((reason) => canCompare(copyLine(reason)))).toEqual([true, true, true])
  expect((["too_large", "closed", "unchanged"] as const).map((reason) => canCompare(copyLine(reason)))).toEqual([false, false, false])
  expect(canCompare(copyLine("deferred", compared({ kind: "changed", value, viewOnly: true })))).toBe(true)
  expect(canCompare(copyLine("deferred", compared({ kind: "changed", value, viewOnly: true, originalChanged: true })))).toBe(false)
  expect(canCompare([])).toBe(false)
})
