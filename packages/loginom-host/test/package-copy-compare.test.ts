import { afterEach, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { CopyComparison } from "../src/package-copy"
import { comparePackageCopy, refreshPackageReview } from "../src/package-review-project"
import { savedPackage } from "./fixture/text-import-package"

// The runtime's own copy actions and their record, with its storage over files in memory.
const { fixture, original } = await import(
  new URL("../../loginom-runtime/test/support/package-copy-fixture.mjs", import.meta.url).href)

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

const calculator = (formula: string) => savedPackage(`<WorkFlow><Nodes><Item Guid="total" DisplayName="Итог"><Component>
  <Engine xsi:type="TBGCalcData"><Expressions><Item Name="total" DisplayName="Итог" Expression="${formula}"/></Expressions></Engine>
</Component></Item></Nodes></WorkFlow>`).then((bytes) => Buffer.from(bytes))
const [before, first, second] = await Promise.all(["a", "a * 2", "a * 3"].map(calculator))

/** The agent's copy after its first Save: compared with the original or not. `window`: whether the conversation still has it open. */
async function saved({ compared, window = false }: { compared: boolean; window?: boolean }) {
  const f = await fixture({ after: (step: () => unknown) => cleanup.push(step) }, { originalBytes: before, copyBytes: first })
  f.storage.checkReplacementIdentity = async () => {}
  const revision: string | undefined = compared ? (await f.review()).revision : undefined
  const journal = async () => JSON.parse(await readFile(f.journal, "utf8"))
  const read = async (path: string): Promise<Buffer | null> => f.files.raw(path) ?? null
  const compare = async (unsaved?: boolean): Promise<typeof CopyComparison.Type> => comparePackageCopy(f.copy, await journal(), {
    home: "/user/", canonical: (path) => path, read,
    async review() {
      if (window) await f.review(unsaved).catch(() => undefined)
      return journal()
    },
    unsaved: async () => unsaved,
  })
  return { f, revision, journal, read, compare }
}

const actions = {
  "save-version": { path: "/user/Продажи — v2.lgp" },
  "replace-original": { path: original, backupPath: "/user/Продажи — до правки.lgp" },
  discard: {},
}
const selection = (action: string, copy: string, revision: string, fingerprint: string) => action === "replace-original"
  ? { confirmed: true, sourcePath: copy, fingerprint } : { revision, fingerprint }

test.each(Object.entries(actions))("a copy saved again after its last review keeps its action %s", async (action, output) => {
  const { f, revision, journal, read, compare } = await saved({ compared: true })
  if (!revision) throw Error("The first Save was not compared")
  // The second Save got no comparison in time: the record still holds the first one.
  f.files.set(f.copy, second)
  const result = await compare()
  expect(result).toEqual({ kind: "changed", review: revision, value: expect.objectContaining({
    copyPath: f.copy, originalPath: original, edits: [{ kind: "node_configured", guid: "total", label: "Итог" }],
  }) })
  if (result.kind !== "changed" || !result.review) throw Error("Missing comparison")

  // The card refreshes itself to the same pair of numbers: the recorded one names it, the new one binds the files.
  const refreshed = await refreshPackageReview(f.copy, result.review, await journal(), read)
  expect(refreshed).toMatchObject({ kind: "changed", value: { revision: result.value.revision } })
  expect(result.value.revision).not.toBe(result.review)
  expect(await f.status(result.review)).toEqual({ kind: "draft" })
  expect(await f.status(result.value.revision)).toEqual({ kind: "stale" })

  // The number of the files alone does not name the card.
  if (action === "discard")
    await expect(f.server.execute(action, { revision: result.value.revision })).rejects.toMatchObject({ code: "copy_changed" })
  expect(await f.server.execute(action, selection(action, f.copy, result.review, result.value.revision))).toMatchObject(output)
  if (action === "replace-original") expect(f.files.raw(original)).toEqual(second)
  if (action === "save-version")
    expect(await f.server.execute("check-save", { copyPath: f.copy, revision: result.review, fingerprint: result.value.revision }))
      .toMatchObject({ kind: "saved", ...output })
  expect((await f.status(result.review)).kind).toBe({ "save-version": "saved", "replace-original": "replaced", discard: "discarded" }[action])
})

test("a changed original allows nothing, whether the record has a review or not", async () => {
  for (const compared of [true, false]) {
    const { f, revision, compare } = await saved({ compared, window: true })
    f.files.set(original, second)
    const result = await compare()
    expect(result).toEqual({ kind: "changed", viewOnly: true, originalChanged: true, value: expect.anything() })
    if (result.kind !== "changed") throw Error("Missing comparison")
    for (const action of Object.keys(actions))
      for (const card of [result.value.revision, revision ?? result.value.revision])
        await expect(f.server.execute(action, selection(action, f.copy, card, result.value.revision)))
          .rejects.toMatchObject({ code: "copy_changed" })
    expect(f.files.raw(original)).toEqual(second)
  }
})

test("a copy that was never reviewed gets its actions from the open window of the conversation, and only from it", async () => {
  const closed = await saved({ compared: false })
  const shown = await closed.compare()
  expect(shown).toEqual({ kind: "changed", viewOnly: true, value: expect.anything() })
  if (shown.kind !== "changed") throw Error("Missing comparison")
  for (const action of Object.keys(actions))
    await expect(closed.f.server.execute(action, selection(action, closed.f.copy, shown.value.revision, shown.value.revision)))
      .rejects.toMatchObject({ code: "copy_changed" })

  for (const [action, output] of Object.entries(actions)) {
    const { f, compare } = await saved({ compared: false, window: true })
    const result = await compare()
    if (result.kind !== "changed" || !result.review) throw Error("Missing review")
    expect(result).toEqual({ kind: "changed", review: result.value.revision, value: expect.anything() })
    expect(await f.status(result.review)).toEqual({ kind: "draft" })
    expect(await f.server.execute(action, selection(action, f.copy, result.review, result.value.revision))).toMatchObject(output)
  }
})

test("unsaved changes in the window are named beside the comparison, and equal files are not called equal", async () => {
  const { f, revision, compare } = await saved({ compared: true })
  expect(await compare(true)).toMatchObject({ kind: "changed", review: revision, unsaved: true })
  expect(await compare(false)).toMatchObject({ kind: "changed", review: revision, unsaved: false })
  expect(await compare()).not.toHaveProperty("unsaved")
  // The runtime does not review a copy with unsaved changes.
  expect(await (await saved({ compared: false, window: true })).compare(true)).toMatchObject({ viewOnly: true, unsaved: true })

  f.files.set(f.copy, before)
  expect(await compare(true)).toEqual({ kind: "skipped", reason: "copy_unsaved" })
  expect(await compare(false)).toEqual({ kind: "unchanged", unsaved: false })
  expect(await compare()).toEqual({ kind: "unchanged" })
})
