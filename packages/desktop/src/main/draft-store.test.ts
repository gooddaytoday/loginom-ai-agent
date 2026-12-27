import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync, StatementSync } from "node:sqlite"
import { test } from "node:test"
import { setTimeout } from "node:timers/promises"
import { createDesktopDraftStore } from "./draft-store.ts"

test("flushes the latest buffered draft and stores blobs", () => {
  const store = createDesktopDraftStore(":memory:")
  store.set("prompt", "first")
  store.set("prompt", "latest")
  assert.equal(store.get("prompt"), "latest")
  store.flush()
  assert.equal(store.get("prompt"), "latest")

  const bytes = new TextEncoder().encode("image")
  const id = store.putBlob(bytes)
  const stored = store.getBlob(id)
  assert.ok(stored)
  assert.deepEqual(new Uint8Array(stored), bytes)
  store.close()
})

test("closing on exit persists a draft still inside the write buffer", () => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-drafts-"))
  try {
    const filename = join(directory, "drafts.sqlite")
    const store = createDesktopDraftStore(filename)
    // Stored values are the renderer's serialized JSON documents.
    store.set("prompt", JSON.stringify({ text: "kept" }))
    store.set("removed", JSON.stringify({ text: "draft" }))
    store.flush()
    store.set("prompt", JSON.stringify({ text: "typed before exit" }))
    store.set("removed", null)
    store.close()

    const reopened = createDesktopDraftStore(filename)
    assert.equal(reopened.get("prompt"), JSON.stringify({ text: "typed before exit" }))
    assert.equal(reopened.get("removed"), null)
    reopened.close()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("retries a rolled-back draft update and deletion, preserving a referenced blob", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-drafts-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = join(directory, "drafts.sqlite")
  const store = createDesktopDraftStore(filename)
  const control = new DatabaseSync(filename)
  const oldDraft = JSON.stringify({ text: "previous draft" })
  const bytes = new Uint8Array([1, 2, 3])
  const id = store.putBlob(bytes)
  const latestDraft = JSON.stringify({ text: "latest draft", attachment: { blob: { id } } })
  store.set("prompt", oldDraft)
  store.set("removed", oldDraft)
  store.flush()

  try {
    control.exec(`CREATE TRIGGER fail_draft_write BEFORE INSERT ON document
      BEGIN SELECT RAISE(ABORT, 'draft write failed'); END;`)
    store.set("removed", null)
    store.set("prompt", latestDraft)

    assert.throws(() => store.flush())
    assert.equal(store.get("prompt"), latestDraft)
    assert.equal(store.get("removed"), null)

    control.exec("DROP TRIGGER fail_draft_write")
    store.flush()
    // A conflicting external write verifies the buffer no longer shadows SQLite.
    control.prepare("UPDATE document SET value = ? WHERE key = ?").run(oldDraft, "prompt")
    assert.equal(store.get("prompt"), oldDraft)
    control.prepare("UPDATE document SET value = ? WHERE key = ?").run(latestDraft, "prompt")
  } finally {
    control.exec("DROP TRIGGER IF EXISTS fail_draft_write")
    control.close()
    store.close()
  }

  const reopened = createDesktopDraftStore(filename)
  try {
    assert.equal(reopened.get("prompt"), latestDraft)
    assert.equal(reopened.get("removed"), null)
    const stored = reopened.getBlob(id)
    assert.ok(stored)
    assert.deepEqual(new Uint8Array(stored), bytes)
  } finally {
    reopened.close()
  }
})

test("reports a timed flush failure once and waits for a new write or explicit flush", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-drafts-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = join(directory, "drafts.sqlite")
  const errors: unknown[] = []
  let saves = 0
  const store = createDesktopDraftStore(filename, {
    onError: (error) => errors.push(error),
    onSaved: () => { saves++ },
  })
  const control = new DatabaseSync(filename)

  try {
    control.exec(`CREATE TRIGGER fail_draft_write BEFORE INSERT ON document
      BEGIN SELECT RAISE(ABORT, 'draft write failed'); END;`)
    const latestDraft = JSON.stringify({ text: "latest draft" })
    store.set("prompt", latestDraft)

    await setTimeout(1_100)
    assert.equal(errors.length, 1)
    assert.equal(saves, 0)
    assert.equal(store.get("prompt"), latestDraft)
    control.exec("DROP TRIGGER fail_draft_write")
    store.flush()
    store.flush()
    assert.equal(saves, 1)
    assert.equal(control.prepare("SELECT value FROM document WHERE key = 'prompt'").get()?.value, latestDraft)
  } finally {
    control.exec("DROP TRIGGER IF EXISTS fail_draft_write")
    control.close()
    store.close()
  }
})

test("keeps a newer edit of the same key during a failed flush and a successful retry", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-drafts-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = join(directory, "drafts.sqlite")
  const store = createDesktopDraftStore(filename)
  const control = new DatabaseSync(filename)
  const first = JSON.stringify({ text: "first" })
  const newer = JSON.stringify({ text: "newer" })
  const latest = JSON.stringify({ text: "latest" })
  const select = control.prepare("SELECT value FROM document WHERE key = 'prompt'")
  const run = StatementSync.prototype.run
  t.mock.method(StatementSync.prototype, "run", function (this: StatementSync, ...params: unknown[]) {
    // Queue another edit after flush has taken its snapshot, before SQLite executes the statement.
    if (params[0] === "prompt" && params[1] === first) store.set("prompt", newer)
    if (params[0] === "prompt" && params[1] === newer) store.set("prompt", latest)
    return Reflect.apply(run, this, params)
  })

  try {
    control.exec(`CREATE TRIGGER fail_draft_write BEFORE INSERT ON document
      BEGIN SELECT RAISE(ABORT, 'draft write failed'); END;`)
    store.set("prompt", first)

    assert.throws(() => store.flush(), /draft write failed/)
    assert.equal(store.get("prompt"), newer)
    assert.equal(select.get(), undefined)

    control.exec("DROP TRIGGER fail_draft_write")
    store.flush()
    assert.equal(select.get()?.value, newer)
    assert.equal(store.get("prompt"), latest)

    store.flush()
    assert.equal(select.get()?.value, latest)
  } finally {
    control.exec("DROP TRIGGER IF EXISTS fail_draft_write")
    control.close()
    store.close()
  }
})

test("closes the native connection even when the final flush throws", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "desktop-drafts-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = join(directory, "drafts.sqlite")
  const store = createDesktopDraftStore(filename)
  const control = new DatabaseSync(filename)
  try {
    control.exec(`CREATE TRIGGER fail_draft_write BEFORE INSERT ON document
      BEGIN SELECT RAISE(ABORT, 'draft write failed'); END;`)
    store.set("prompt", JSON.stringify({ text: "latest draft" }))
    assert.throws(() => store.close(), /draft write failed/)
    assert.throws(() => store.get("different-key"), /database is not open/i)
  } finally {
    control.close()
  }
})
