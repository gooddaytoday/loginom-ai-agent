import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash, randomUUID } from "node:crypto"
import { access, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { EventEmitter, once } from "node:events"
import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"
import { createLoginomHost } from "../src/host"
import { CopyComparison } from "../src/package-copy"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import type { WindowList } from "../src/windows"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"
import { savedPackage } from "./fixture/text-import-package"
import { packageCopyJournal, replacementFingerprint } from "../../loginom-runtime/src/package-copy-source.mjs"

test("work state of an unconfigured chat is local and never creates a runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-work-local-"))
  const root = join(directory, "profile")
  const host = await createLoginomHost({
    root,
    resources: join(directory, "absent"),
    codec: credentials("linux"),
    environment: {},
  })
  try {
    await host.settled()
    expect(await host.workState(0, "chat")).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    expect(await host.updateWorkState()).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    expect(await readdir(root)).not.toContain("runtime")
    expect(await readdir(root)).not.toContain("inputs")
    expect(host.journal.pending()).toEqual([])
  } finally {
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
})

const storedReviewBytes = Buffer.from("saved review fixture")

async function fixture(desktopWindow = false, coldReviewDelay = 0, username = "user") {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-work-state-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const launches = join(directory, "launches.jsonl")
  const dirtyViewer = join(directory, "dirty-viewer")
  const viewerEvents = join(directory, "viewer-events")
  const packages = join(directory, "packages.json")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await stageKnowledgeFixture(resources)
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  // Control the external browser/bridge boundary, keeping real Host supervision and private IPC.
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
    let work = { activeWork: false, unsettledWork: false, dispatching: false };
    let chat;
    let emptyWindow = false;
    let viewing;
    let quit = { allowed: true, acknowledge: true, locked: false };
    // The files of the server by the path they are asked for; without the list every package has the same bytes.
    const stored = path => existsSync(${JSON.stringify(packages)})
      ? JSON.parse(readFileSync(${JSON.stringify(packages)}, 'utf8'))[path] ?? null
      : ${JSON.stringify(storedReviewBytes.toString("base64"))};
    process.on('disconnect', () => process.exit(0));
    process.on('message', message => {
      const send = result => process.send({ id: message.id, result });
      if (message.operation === 'start' && stored(message.input.packagePath) === 'broken')
        return process.send({ id: message.id, error: 'LOGINOM_RUNTIME_FAILED' });
      if (message.operation === 'readPackageViewReview') return send(stored(message.input));
      if (message.operation === 'start' && message.input.validation)
        return send({ protocol: 1, generation: message.input.generation, checked: true });
      if (message.operation === 'start' && message.input.packagePath)
        return setTimeout(() => send({ protocol: 1, generation: message.input.generation, chat: message.input.chat,
          packageBytes: stored(message.input.packagePath) }), ${coldReviewDelay});
      if (message.operation === 'start') {
        chat = message.input.chat;
        viewing = message.input.packageView;
        if (viewing === '/user/changing.lgp')
          return process.send({ id: message.id, error: 'LOGINOM_PACKAGE_VIEW_FILE_CHANGED' });
        if (viewing === '/user/missing.lgp')
          return process.send({ id: message.id, error: 'LOGINOM_PACKAGE_VIEW_FILE_NOT_FOUND' });
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ chat, bounds: message.input.windowBounds }) + '\\n');
        const windowOpenedAt = readFileSync(${JSON.stringify(launches)}, 'utf8').trim().split('\\n').length;
        const ready = () => send({ protocol: 1, generation: message.input.generation, chat: message.input.chat, ready: true, windowOpenedAt });
        if (message.input.windowBounds) setTimeout(ready, 600);
        else ready();
      }
      if (message.operation === 'showWindow') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ shown: chat }) + '\\n');
        send('focused');
      }
      if (message.operation === 'placeWindow') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ placed: chat, bounds: message.input }) + '\\n');
        send('placed');
      }
      if (work?.silent && ['work', 'interrupt', 'signOut', 'packageAction'].includes(message.operation)) return;
      if (message.operation === 'work') send(work);
      if (message.operation === 'interrupt') { work = work?.stopped ?? work; send(true); }
      if (message.operation === 'signOut') { appendFileSync(${JSON.stringify(viewerEvents)}, 'signed out\\n'); send(true); }
      // The review of a copy: only the runtime writes its record.
      if (message.operation === 'packageCopy') {
        if (work?.busyWindow) return process.send({ id: message.id, error: 'LOGINOM_CALL_BUSY' });
        writeFileSync(work.journal, JSON.stringify(work.reviewed));
        return send({ output: {} });
      }
      if (message.operation === 'packageState' && work?.window) return send(work.window);
      if (message.operation === 'packageState')
        send(quit.inventoryUnreadable ? null : { open: true, path: '/user/package.lgp', modified: true, modifiedDetectedAt: 101, lastSave: null });
      if (message.operation === 'preparePackageQuit') {
        quit.locked = true;
        send(quit.allowed);
      }
      if (message.operation === 'releasePackageQuit' && quit.acknowledge) {
        quit.locked = false;
        send(true);
      }
      if (message.operation === 'fixture.quit') {
        Object.assign(quit, message.input);
        send(quit.locked);
      }
      if (message.operation === 'packageAction')
        send({ status: message.input?.close && !work?.unsettledWork && !work?.dispatching && (
          message.input.decision === 'clean' && message.input.path === null && emptyWindow ||
          message.input.decision === 'discard' && message.input.path === '/user/package.lgp'
            && message.input.targetId === 'open-package'
        ) ? 'closed' : 'blocked' });
      if (message.operation === 'fixture.state') { work = message.input; send(true); }
      if (message.operation === 'fixture.exit') {
        process.send({ id: message.id, result: true }, () => process.disconnect());
      }
      if (message.operation === 'closePackageView') {
        if (!viewing || existsSync(${JSON.stringify(dirtyViewer)}))
          return process.send({ id: message.id, error: 'LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED' });
        appendFileSync(${JSON.stringify(viewerEvents)}, 'logout\\n');
        return send('closed');
      }
      if (message.operation === 'close') {
        if (viewing) appendFileSync(${JSON.stringify(viewerEvents)}, 'exit\\n');
        process.send({ id: message.id, result: { closed: true } }, () => process.disconnect());
      }
      if (message.operation === 'start' && message.input.observeWindow)
        process.send({ windowSnapshot: { openedAt: 123, state: 'open',
          package: { name: 'Sales', path: '/user/Sales.lgp' } } });
      if (message.operation === 'fixture.window') {
        emptyWindow = message.input?.package === null;
        process.send({ windowSnapshot: message.input });
        send(true);
      }
    });
  `,
  )
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username,
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {}, desktopWindow })
  await host.settled()
  await waitForKnowledge(host)
  return {
    host,
    root,
    launches,
    dirtyViewer,
    viewerEvents,
    packages,
    async close() {
      await host.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

test("review readback accepts a cold package reader that becomes ready after 31 seconds", async () => {
  const f = await fixture(false, 31_000)
  try {
    const connection = { url: "http://example.test", username: "user" }
    const sessionID = SessionID.make("ses_cold_review")
    const chat = createHash("sha256").update(sessionID).digest("hex")
    const file = packageCopyJournal(join(f.root, "runtime"), connection, chat)
    const copyPath = "/user/Copy.lgp"
    const originalPath = "/user/Original.lgp"
    const baseline = "a".repeat(64)
    const reviewID = "b".repeat(64)
    const copyHash = createHash("sha256").update(storedReviewBytes).digest("hex")
    const revision = replacementFingerprint({ originalPath, copyPath, originalHash: baseline, copyHash, reviewID })
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({
      versions: {}, backups: {}, copy: { path: copyPath, original: originalPath, baseline, reviewID, review: revision },
    }))

    expect(await f.host.packageCopyStatus({ sessionID, copyPath, revision, generation: 1 })).toEqual({ kind: "draft" })
  } finally {
    await f.close()
  }
}, 65_000)

describe("comparing a saved copy once more", () => {
  const connection = { url: "http://example.test", username: "analyst" }
  const sessionID = SessionID.make("ses_compare")
  const copyPath = "/analyst/Продажи — правка агента.lgp"
  const originalPath = "/analyst/Продажи.lgp"
  const reviewID = "b".repeat(64)
  const calculator = (formula: string) => savedPackage(`<WorkFlow><Nodes><Item Guid="total" DisplayName="Итог"><Component>
    <Engine xsi:type="TBGCalcData"><Expressions><Item Name="total" DisplayName="Итог" Expression="${formula}"/></Expressions></Engine>
  </Component></Item></Nodes></WorkFlow>`).then((bytes) => Buffer.from(bytes))
  const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex")
  const revision = (original: Uint8Array, copy: Uint8Array, id: string | undefined = reviewID) =>
    replacementFingerprint({ originalPath, copyPath, originalHash: digest(original), copyHash: digest(copy), reviewID: id })
  const configured = [{ kind: "node_configured", guid: "total", label: "Итог" }]
  const skipped = (reason: string) => ({ kind: "skipped", reason })
  const state: { f?: Awaited<ReturnType<typeof fixture>>; before?: Buffer; agent?: Buffer; person?: Buffer } = {}

  beforeAll(async () => {
    const [f, before, agent, person] = await Promise.all([
      fixture(false, 0, connection.username), calculator("a"), calculator("a * 2"), calculator("a * 3"),
    ])
    Object.assign(state, { f, before, agent, person })
  }, 30_000)
  afterAll(() => state.f?.close())

  function ready() {
    const { f, before, agent, person } = state
    if (!f || !before || !agent || !person) throw Error("The fixture did not start")
    return { f, before, agent, person, file: packageCopyJournal(join(f.root, "runtime"), connection, digest(sessionID)) }
  }

  // What the runtime keeps about the copy after its confirmed Save was compared with the original.
  const record = (copy: object = {}, rest: object = {}) => ({ versions: {}, backups: {}, copy: {
    path: copyPath, original: originalPath, baseline: digest(ready().before), reviewID,
    review: revision(ready().before, ready().agent), ...copy,
  }, ...rest })

  async function compare(files: Record<string, Uint8Array | string>, journal: object | null = record(), input = { sessionID, copyPath }): Promise<unknown> {
    const { f, file } = ready()
    await rm(file, { force: true })
    await mkdir(dirname(file), { recursive: true })
    if (journal) await writeFile(file, JSON.stringify(journal))
    // Without an open window the packages of the own folder are read by the name that every account has for it.
    await writeFile(f.packages, JSON.stringify(Object.fromEntries(Object.entries(files).map(([path, bytes]) =>
      [path.replace(/^\/analyst\//, "/user/"), typeof bytes === "string" ? bytes : Buffer.from(bytes).toString("base64")]))))
    const result = await f.host.packageCopyCompare(input)
    if (journal) expect(JSON.parse(await readFile(file, "utf8"))).toEqual(journal)
    return result
  }

  test("the same files give the comparison its recorded revision, so the card gets its actions back", async () => {
    const { f, before, agent } = ready()
    const files = { [originalPath]: before, [copyPath]: agent }
    const compared = { kind: "changed", value: expect.objectContaining({
      packageName: "Продажи.lgp", originalPath, copyPath, revision: record().copy.review, edits: configured,
    }) }
    expect(await compare(files)).toEqual({ ...compared, review: record().copy.review, unsaved: false })
    expect(await f.host.packageCopyStatus({ sessionID, copyPath, revision: record().copy.review })).toEqual({ kind: "draft" })
    // A step names the same package by the other name of the own folder.
    expect(await compare(files, record(), { sessionID, copyPath: copyPath.replace("/analyst/", "/user/") })).toMatchObject(compared)
  })

  test("two packages that Loginom saved with a node of another package are compared", async () => {
    const [original, copy] = await Promise.all(["Города — неделя", "Отчёт директору"].map((name) =>
      Bun.file(new URL(`../../../docs/testing/loginom-ai-agent/stage-d/fixtures/${name}.lgp`, import.meta.url)).bytes()))
    if (!original || !copy) throw Error("Missing saved packages")
    const result = await compare({ [originalPath]: original, [copyPath]: copy },
      record({ baseline: digest(original), review: revision(original, copy) }))
    expect(result).toMatchObject({ kind: "changed", value: { revision: revision(original, copy) } })
    expect(result).not.toHaveProperty("viewOnly")
  })

  test("other files than the compared ones are shown without actions, and the runtime refuses their revision", async () => {
    const { f, file, before, agent, person } = ready()
    const { createPackageCopy } = await import(new URL("../../loginom-runtime/client/lib/package-copy.mjs", import.meta.url).href)
    const cases: { files: Record<string, Buffer>; journal: object; extra: object }[] = [
      { files: { [originalPath]: person, [copyPath]: agent }, journal: record(), extra: { originalChanged: true } },
      // The Save was never compared.
      { files: { [originalPath]: before, [copyPath]: agent }, journal: record({ review: undefined }), extra: {} },
      { files: { [originalPath]: before, [copyPath]: agent }, journal: record({ review: undefined, reviewID: undefined }), extra: {} },
      // An old record without the snapshot of the original counts as changed, as in the runtime.
      { files: { [originalPath]: before, [copyPath]: agent }, journal: record({ baseline: undefined, review: undefined }), extra: { originalChanged: true } },
    ]
    for (const { files, journal, extra } of cases) {
      const result = Schema.decodeUnknownSync(CopyComparison)(await compare(files, JSON.parse(JSON.stringify(journal))))
      expect<unknown>(result).toEqual({ kind: "changed", viewOnly: true, unsaved: false, ...extra, value: expect.objectContaining({ edits: configured }) })
      if (result.kind !== "changed") throw Error("Missing comparison")

      const [original, copy] = [files[originalPath], files[copyPath]]
      if (!original || !copy) throw Error("Missing files")
      const runtime = createPackageCopy({
        file, root: "/analyst", record: async () => {}, checkpoint: async () => {},
        storage: {
          digest: async (path: string) => files[path] ? digest(files[path]) : null,
          workspace: async () => undefined,
          names: async () => { throw Error("the replacement was admitted") },
        },
      })
      const replace = (fingerprint: string) =>
        runtime.execute("replace-original", { confirmed: true, sourcePath: copyPath, fingerprint })
      const { reviewID: id } = JSON.parse(await readFile(file, "utf8")).copy
      // The status alone does not tell it: a record without a review ID calls any revision a draft.
      expect(await f.host.packageCopyStatus({ sessionID, copyPath, revision: result.value.revision })).toEqual({ kind: id ? "stale" : "draft" })
      // Control: the runtime judges by the files as they are now, so their plain revision would replace a changed original.
      await expect(replace(revision(original, copy, id ?? ""))).rejects.toThrow("the replacement was admitted")
      await expect(replace(result.value.revision)).rejects.toMatchObject({ code: "copy_changed" })
      for (const action of ["save-version", "discard"])
        await expect(runtime.execute(action, { revision: result.value.revision })).rejects.toMatchObject({ code: "copy_changed" })
    }
  })

  test("a copy without differences says so", async () => {
    const { before } = ready()
    // Nobody has the copy open, so nothing in it can wait for a Save.
    expect(await compare({ [originalPath]: before, [copyPath]: before })).toEqual({ kind: "unchanged", unsaved: false })
  })

  // Four of the cases start a cold package reader, a process for each file.
  test("a comparison that is not possible names its reason", async () => {
    const { f, before, agent } = ready()
    const files = { [originalPath]: before, [copyPath]: agent }
    // The conversation worked under another account: its record is whole, but lies in the scope of that account.
    const elsewhere = packageCopyJournal(join(f.root, "runtime"), { ...connection, username: "another" }, digest(sessionID))
    await mkdir(dirname(elsewhere), { recursive: true })
    await writeFile(elsewhere, JSON.stringify(record()))
    expect(await compare(files, null)).toEqual(skipped("other_connection"))
    expect(await compare(files, record(), { sessionID: SessionID.make("ses_foreign"), copyPath })).toEqual(skipped("other_connection"))
    expect(await compare(files, record(), { sessionID, copyPath: "/another/Продажи — правка агента.lgp" })).toEqual(skipped("other_connection"))
    // Under the same account the conversation has gone on to its next copy.
    expect(await compare(files, record({ path: "/analyst/Продажи — правка агента 2.lgp" }))).toEqual(skipped("closed"))
    expect(await compare(files, record({ discarded: true }))).toEqual(skipped("closed"))
    expect(await compare(files, record({ replacement: { path: originalPath } }))).toEqual(skipped("closed"))
    expect(await compare(files, record({}, { pending: { action: "save-version" } }))).toEqual(skipped("busy"))
    expect(await compare({ [originalPath]: before })).toEqual(skipped("unreadable"))
    expect(await compare({ ...files, [originalPath]: "broken" })).toEqual(skipped("unreadable"))
    expect(await compare({ ...files, [copyPath]: Buffer.from("not a package") })).toEqual(skipped("unreadable"))
    expect(await compare({ ...files, [copyPath]: new Uint8Array(2 * 1024 * 1024 + 1) })).toEqual(skipped("too_large"))
  }, 20_000)

  test("an open window of the copy reads both files", async () => {
    const { f, before, agent } = ready()
    expect(await f.host.openPackageView(1, copyPath)).toBe("opened")
    try {
      await compare({})
      await writeFile(f.packages, JSON.stringify({ [originalPath]: before.toString("base64"), [copyPath]: agent.toString("base64") }))
      const result = await f.host.packageCopyCompare({ sessionID, copyPath })
      expect(result).toMatchObject({ kind: "changed", value: { revision: record().copy.review, edits: configured } })
      // The person can have changed the copy in that window, and nobody asks it.
      expect(result).not.toHaveProperty("unsaved")
    } finally {
      await f.host.closeOwnedPackageView(1, copyPath)
    }
  })

  test("the living window of the conversation tells about unsaved changes and reviews a copy that has no review yet", async () => {
    const { f, file, before, agent, person } = ready()
    const files = { [originalPath]: before, [copyPath]: agent }
    const runtime = await f.host.runtime(1, digest(sessionID), sessionID)
    const window = (state: object, rest: object = {}) =>
      runtime.request("fixture.state", { activeWork: false, unsettledWork: false, dispatching: false, window: { open: true, path: copyPath, modified: false, ...state }, ...rest })
    const never = JSON.parse(JSON.stringify(record({ review: undefined })))
    try {
      await window({ modified: true })
      expect(await compare(files)).toMatchObject({ kind: "changed", review: record().copy.review, unsaved: true })
      expect(await compare({ ...files, [copyPath]: before })).toEqual(skipped("copy_unsaved"))
      // Another package is open there, with changes of its own.
      await window({ modified: true, path: "/analyst/Другой.lgp" })
      expect(await compare(files)).toMatchObject({ kind: "changed", unsaved: false })
      // An answer from memory while a step runs, and a step that nobody settled, do not tell what is in the window now.
      for (const unknown of [{ modified: null }, { open: null, path: null, modified: null }, { staleForSeconds: 2 }, { unfinished: true }]) {
        await window(unknown)
        expect(await compare(files)).not.toHaveProperty("unsaved")
      }

      // Busy with a step: the comparison is only for reading, and the record stays as it was.
      await window({}, { busyWindow: true })
      expect(await compare(files, never)).toMatchObject({ kind: "changed", viewOnly: true, unsaved: false })
      // The same while the Host itself has a call of the agent on its way there.
      await window({}, { journal: file, reviewed: record() })
      const release = f.host.reserveBrowserDispatch(digest(sessionID))
      expect(await compare(files, never)).toMatchObject({ kind: "changed", viewOnly: true })
      release?.()
      await writeFile(file, JSON.stringify(never))
      const result = await f.host.packageCopyCompare({ sessionID, copyPath })
      expect(result).toMatchObject({ kind: "changed", review: record().copy.review, value: { revision: record().copy.review }, unsaved: false })
      expect(result).not.toHaveProperty("viewOnly")
      // A record with a review is the card's own: another review would take the actions from that card.
      await window({}, { journal: file, reviewed: record({ review: "0".repeat(64) }) })
      expect(await compare({ ...files, [copyPath]: person })).toMatchObject({ kind: "changed", review: record().copy.review })
    } finally {
      await runtime.close()
    }
  })
})

test("reopening the same saved package focuses the existing viewer", async () => {
  const f = await fixture()
  try {
    expect(await f.host.openPackageView(1, "/user/package.lgp")).toBe("opened")
    const launch = JSON.parse((await readFile(f.launches, "utf8")).trim())

    expect(await f.host.openPackageView(1, "/user/package.lgp")).toBe("opened")
    expect((await readFile(f.launches, "utf8")).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      launch, { shown: launch.chat },
    ])
  } finally {
    await f.close()
  }
}, 20_000)

test.each([
  ["/user/changing.lgp", "file-changed"],
  ["/user/missing.lgp", "file-not-found"],
] as const)("the viewer reports why %s could not open and cleans up the refused start", async (path, status) => {
  const f = await fixture()
  try {
    expect(await f.host.openPackageView(1, path)).toBe(status)
    expect(await readFile(f.viewerEvents, "utf8")).toBe("exit\n")
    expect(await f.host.openPackageView(1, "/user/package.lgp")).toBe("opened")
  } finally {
    await f.close()
  }
}, 20_000)

test("a dirty viewer blocks app quit and connection retirement until its changes are saved", async () => {
  const f = await fixture()
  const path = "/user/package.lgp"
  const switchConnection = async () => {
    const { revision } = await f.host.api.status()
    const checked = await f.host.api.check({
      revision,
      url: "http://127.0.0.1:1/app/",
      username: "another-user",
      password: { operation: "empty" },
    })
    await f.host.api.save({ revision, validationId: checked.validationId })
    await f.host.settled()
  }
  try {
    await Bun.write(f.dirtyViewer, "unsaved")
    expect(await f.host.openPackageView(1, path)).toBe("opened")
    expect(await f.host.preparePackageQuit("dirty-preview")).toBe(false)
    await expect(f.host.close()).rejects.toThrow("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
    await switchConnection()
    expect(await f.host.api.status()).toMatchObject({ generation: 1, username: "user" })
    await expect(access(f.viewerEvents)).rejects.toMatchObject({ code: "ENOENT" })
    expect(await f.host.openPackageView(1, path)).toBe("opened")

    await rm(f.dirtyViewer)
    await switchConnection()
    const connection = await f.host.api.status()
    expect(connection.username).toBe("another-user")
    expect(connection.generation).toBeGreaterThan(1)
    expect(await readFile(f.viewerEvents, "utf8")).toBe("logout\nexit\n")

    expect(await f.host.openPackageView(connection.generation, path)).toBe("opened")
    expect(await f.host.preparePackageQuit("clean-preview")).toBe(true)
    expect(await readFile(f.viewerEvents, "utf8")).toBe("logout\nexit\nlogout\nexit\n")
  } finally {
    await rm(f.dirtyViewer, { force: true })
    await f.close()
  }
}, 20_000)

test("package inventory reads only existing conversation runtimes, and explicit close releases that owner", async () => {
  const f = await fixture()
  const sessionID = "ses_package"
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const path = "/user/package.lgp"
  try {
    expect(await f.host.packageInventory([sessionID])).toEqual([])
    await expect(access(f.launches)).rejects.toMatchObject({ code: "ENOENT" })
    await f.host.runtime(1, chat)
    expect(await f.host.packageInventory([sessionID, "ses_other"])).toEqual([
      { sessionID, state: { open: true, path, modified: true, modifiedDetectedAt: 101, lastSave: null } },
    ])
    expect(await f.host.packageAction({ sessionID, path, decision: "discard", close: true }))
      .toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ sessionID, path: "/user/other.lgp", decision: "discard", close: true, targetId: "open-package" }))
      .toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ sessionID, path, decision: "discard", close: true, targetId: "open-package" }))
      .toEqual({ status: "closed" })
    expect(await f.host.packageInventory([sessionID])).toEqual([])
    expect(await f.host.updateWorkState()).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    const reopened = await f.host.runtime(1, chat)
    expect((await f.host.packageInventory([sessionID]))[0]?.state).toMatchObject({ open: true, path })
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(2)
    await reopened.request("fixture.exit")
    await reopened.exited
    expect(await f.host.packageInventory([sessionID])).toEqual([{ sessionID, state: null }])
  } finally {
    await f.close()
  }
})

const idle = { activeWork: false, unsettledWork: false, dispatching: false }
test.each([
  ["a step that nobody can settle", { ...idle, unsettledWork: true }, true, "unresolved-step"],
  ["a call whose outcome is unknown", { ...idle, unsettledWork: true }, true, "uncertain"],
  ["a running call that leaves its step open", { ...idle, dispatching: true, stopped: { ...idle, unsettledWork: true } }, true, undefined],
  ["a running call that ends in good order", { ...idle, dispatching: true, stopped: idle }, false, undefined],
  ["a runtime that does not answer", { ...idle, silent: true }, true, undefined],
] as const)("closing without saving ends the window with %s, any other decision keeps it", async (_, work, abandoned, cause) => {
  const f = await fixture(true)
  const sessionID = SessionID.make("ses_unfinished")
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const input = { sessionID, path: "/user/package.lgp", close: true, targetId: "open-package" }
  try {
    const runtime = await f.host.runtime(1, chat, sessionID)
    await runtime.request("fixture.window", { openedAt: 1, state: "open", package: null })
    await runtime.request("fixture.state", work)
    if (work.unsettledWork) {
      f.host.markRuntimeStale(chat, cause)
      expect(await f.host.packageState(sessionID)).toMatchObject({ open: null, unfinished: true })
      expect(await f.host.packageInventory([sessionID])).toEqual([{ sessionID, state: null }])
      expect(await f.host.listWindows()).toHaveLength(1)
      expect(await f.host.showWindow(sessionID, { generation: 1, openedAt: 1 })).toBe("focused")
    }
    if (!("silent" in work)) expect(await f.host.packageAction({ ...input, decision: "clean" })).toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ ...input, decision: "discard" })).toEqual({ status: "closed" })
    await runtime.exited
    expect(f.host.hasRuntime(1, chat)).toBe(false)
    expect(await f.host.listWindows()).toEqual([])
    expect(await readFile(f.viewerEvents, "utf8").catch(() => "")).toBe(abandoned && !("silent" in work) ? "signed out\n" : "")
    // The next call opens a new window, and its first answer says what is gone.
    expect(await f.host.runtime(1, chat, sessionID)).not.toBe(runtime)
    expect(f.host.takeWindowRestart(chat)).toBe(abandoned)
    expect(await f.host.packageAction({ sessionID, path: input.path, close: true, decision: "discard" })).toEqual({ status: "blocked" })
  } finally {
    await f.close()
  }
}, 40_000)

test("closing an empty Loginom window preserves a replacement in the same conversation", async () => {
  const f = await fixture(true)
  const sessionID = SessionID.make("ses_empty_window")
  const chat = createHash("sha256").update(sessionID).digest("hex")
  const closeInput = { sessionID, path: null, decision: "clean" as const, close: true }
  const first = { generation: 1, openedAt: 1 }
  const replacement = { generation: 1, openedAt: 2 }
  const window = (openedAt: number) => ({ openedAt, state: "open" as const, package: null })
  try {
    const original = await f.host.runtime(1, chat, sessionID)
    await original.request("fixture.window", window(first.openedAt))
    expect(await f.host.listWindows()).toEqual([{ sessionID, ...first, ...window(first.openedAt) }])
    expect(await f.host.packageAction(closeInput)).toEqual({ status: "closed" })

    const current = await f.host.runtime(1, chat, sessionID)
    await current.request("fixture.window", window(replacement.openedAt))
    const request = { ...closeInput, identity: first }
    expect(await f.host.packageAction(request)).toEqual({ status: "blocked" })
    expect(await f.host.packageAction({ ...request, identity: { ...replacement, generation: 2 } }))
      .toEqual({ status: "blocked" })
    expect(await f.host.listWindows()).toEqual([{ sessionID, ...replacement, ...window(replacement.openedAt) }])
    expect(await f.host.packageAction({ ...request, identity: replacement })).toEqual({ status: "closed" })
    expect(await f.host.listWindows()).toEqual([])
  } finally {
    await f.close()
  }
})

test("quit admission prevents new runtime work until the attempt is released", async () => {
  const f = await fixture()
  try {
    await f.host.runtime(1, "existing")
    const lease = f.host.acquire("active")
    expect(lease).toBeDefined()
    expect(await f.host.preparePackageQuit("busy")).toBe(false)
    lease?.release()
    expect(await f.host.preparePackageQuit("quit")).toBe(true)
    expect(f.host.acquire("late")).toBeUndefined()
    await expect(f.host.runtime(1, "late")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    expect(await f.host.releasePackageQuit("other")).toBe(false)
    expect(await f.host.releasePackageQuit("quit")).toBe(true)
    await f.host.runtime(1, "late")
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(2)
  } finally {
    await f.close()
  }
})

test("a missed Runtime release acknowledgment leaves Host admission closed", async () => {
  const f = await fixture()
  try {
    const runtime = await f.host.runtime(1, "existing")
    await runtime.request("fixture.quit", { allowed: false, acknowledge: false })
    expect(await f.host.preparePackageQuit("dirty")).toBe(false)
    expect(await runtime.request("fixture.quit")).toBe(true)
    expect(f.host.acquire("late")).toBeUndefined()
    await expect(f.host.runtime(1, "late")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    await runtime.request("fixture.quit", { acknowledge: true })
    expect(await f.host.releasePackageQuit("dirty")).toBe(true)
    expect(await runtime.request("fixture.quit")).toBe(false)
    const lease = f.host.acquire("late")
    expect(lease).toBeDefined()
    lease?.release()
  } finally {
    await f.close()
  }
}, 10_000)

test("partial quit still locks and validates runtimes outside the approved unreadable session", async () => {
  const f = await fixture()
  const uncheckedSession = "ses_unreadable"
  const knownSession = "ses_known"
  try {
    const knownChat = createHash("sha256").update(knownSession).digest("hex")
    const uncheckedChat = createHash("sha256").update(uncheckedSession).digest("hex")
    const known = await f.host.runtime(1, knownChat)
    const unreadable = await f.host.runtime(1, uncheckedChat)
    await unreadable.request("fixture.quit", { allowed: false, inventoryUnreadable: true })
    expect(await f.host.packageInventory([uncheckedSession])).toEqual([{ sessionID: uncheckedSession, state: null }])

    const uncheckedTurn = f.host.acquire("unchecked-turn", uncheckedChat)
    const knownTurn = f.host.acquire("known-turn", knownChat)
    expect(uncheckedTurn).toBeDefined()
    expect(knownTurn).toBeDefined()
    expect(await f.host.preparePackageQuit("other-active", [uncheckedSession])).toBe(false)
    knownTurn?.release()

    await known.request("fixture.quit", { allowed: false })
    expect(await f.host.preparePackageQuit("dirty", [uncheckedSession])).toBe(false)
    expect(await known.request("fixture.quit")).toBe(false)

    await known.request("fixture.quit", { allowed: true })
    expect(await f.host.preparePackageQuit("clean", [uncheckedSession])).toBe(true)
    expect(await known.request("fixture.quit")).toBe(true)
    expect(await unreadable.request("fixture.quit")).toBe(false)
    expect(f.host.acquire("late")).toBeUndefined()
    expect(await f.host.releasePackageQuit("clean")).toBe(true)
    expect(await known.request("fixture.quit")).toBe(false)
    uncheckedTurn?.release()

    await unreadable.request("fixture.exit")
    await unreadable.exited
    expect(await f.host.preparePackageQuit("full")).toBe(false)
    expect(await f.host.preparePackageQuit("lost-excluded", [uncheckedSession])).toBe(true)
    expect(await f.host.releasePackageQuit("lost-excluded")).toBe(true)
  } finally {
    await f.close()
  }
})

test("headed conversation windows are listed and invalidated when the window closes or its generation retires", async () => {
  const f = await fixture()
  const changes = new EventEmitter()
  const unsubscribe = f.host.onWindowsChanged(() => changes.emit("changed"))
  const nextChange = () => once(changes, "changed", { signal: AbortSignal.timeout(5000) })
  const chat = (sessionID: string) => createHash("sha256").update(sessionID).digest("hex")
  const firstSession = SessionID.make("ses_one")
  const secondSession = SessionID.make("ses_two")
  try {
    expect(await f.host.listWindows()).toEqual([])
    const firstOpened = nextChange()
    const first = await f.host.runtime(1, chat(firstSession), firstSession)
    await firstOpened
    const firstRow = {
      sessionID: firstSession, generation: 1, openedAt: 123, state: "open",
      package: { name: "Sales", path: "/user/Sales.lgp" },
    } satisfies typeof WindowList.Type[number]
    expect(await f.host.listWindows()).toEqual([firstRow])

    const secondOpened = nextChange()
    await f.host.runtime(1, chat(secondSession), secondSession)
    await secondOpened
    const secondRow = { ...firstRow, sessionID: secondSession }
    expect(await f.host.listWindows()).toEqual([firstRow, secondRow])

    const closed = nextChange()
    await first.request("fixture.window", null)
    await closed
    expect(await f.host.listWindows()).toEqual([secondRow])

    const checked = await f.host.api.check({
      revision: 1,
      url: "http://127.0.0.1:1/app/",
      username: "user",
      password: { operation: "empty" },
    })
    const retired = nextChange()
    await f.host.api.save({ revision: 1, validationId: checked.validationId })
    await retired
    expect(await f.host.api.status()).toMatchObject({ generation: 2 })
    expect(await f.host.listWindows()).toEqual([])
    await f.host.settled()
  } finally {
    unsubscribe()
    await f.close()
  }
}, 15_000)

test("work state rereads the existing child after asynchronous changes and never creates another chat", async () => {
  const f = await fixture()
  try {
    expect(await f.host.workState(1, "chat")).toEqual({ activeWork: false, unsettledWork: false, dispatching: false })
    await expect(access(f.launches)).rejects.toMatchObject({ code: "ENOENT" })
    const runtime = await f.host.runtime(1, "chat")
    for (const work of [
      { activeWork: true, unsettledWork: true, dispatching: false },
      { activeWork: false, unsettledWork: true, dispatching: false },
      { activeWork: false, unsettledWork: false, dispatching: true },
      { activeWork: false, unsettledWork: false, dispatching: false },
    ]) {
      await runtime.request("fixture.state", work)
      expect(await f.host.workState(1, "chat")).toEqual(work)
      expect(await f.host.updateWorkState()).toEqual(work)
    }
    expect(await f.host.workState(1, "other-chat")).toEqual({
      activeWork: false,
      unsettledWork: false,
      dispatching: false,
    })
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(1)
    expect(f.host.journal.pending()).toEqual([])
    expect(await readdir(join(f.root, "recovery"))).toEqual([])
    expect(await readdir(f.root)).not.toContain("inputs")
  } finally {
    await f.close()
  }
})

test("malformed work status is rejected instead of authorizing an idle transition", async () => {
  const f = await fixture()
  try {
    const runtime = await f.host.runtime(1, "chat")
    for (const invalid of [
      null,
      {},
      { activeWork: false, unsettledWork: false },
      { activeWork: "false", unsettledWork: false, dispatching: false },
    ]) {
      await runtime.request("fixture.state", invalid)
      await expect(f.host.workState(1, "chat")).rejects.toThrow("LOGINOM_REPLY_INVALID")
      await expect(f.host.updateWorkState()).rejects.toThrow("LOGINOM_REPLY_INVALID")
    }
    expect(f.host.journal.pending()).toEqual([])
  } finally {
    await f.close()
  }
})

test("window placement and show reject a replaced window in the same generation", async () => {
  const f = await fixture(true)
  const sessionID = "ses_desktop"
  const desktop = createHash("sha256").update(sessionID).digest("hex")
  const cli = createHash("sha256").update("ses_cli").digest("hex")
  const bounds = { x: 1000, y: -100, width: 620, height: 880 }
  const token = randomUUID()
  const endpoint = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== `/${desktop}` || request.headers.get("authorization") !== `Bearer ${token}`)
        return new Response(null, { status: 404 })
      return Response.json(bounds)
    },
  })
  try {
    await Bun.write(join(f.root, "window-layout.json"), JSON.stringify({ port: endpoint.port, token }))
    expect(await f.host.placeWindow({ sessionID, bounds })).toBe("no-window")
    expect(await f.host.showWindow(sessionID)).toBe("no-window")
    await expect(access(f.launches)).rejects.toMatchObject({ code: "ENOENT" })
    await f.host.runtime(1, cli)
    const starting = f.host.runtime(1, desktop)
    expect(await f.host.showWindow(sessionID)).toBe("starting")
    const runtime = await starting
    const identity = { generation: 1, openedAt: 2 }
    expect(await f.host.placeWindow({ sessionID, bounds, identity: { ...identity, generation: 2 } })).toBe("no-window")
    expect(await f.host.showWindow(sessionID, { ...identity, generation: 2 })).toBe("no-window")
    expect(await f.host.placeWindow({ sessionID, bounds, identity })).toBe("placed")
    await runtime.request("fixture.exit")
    await runtime.exited
    expect(await f.host.showWindow(sessionID)).toBe("no-window")
    await f.host.runtime(1, desktop)
    expect(await f.host.placeWindow({ sessionID, bounds, identity })).toBe("no-window")
    expect(await f.host.showWindow(sessionID, identity)).toBe("no-window")
    const replacement = { generation: 1, openedAt: 4 }
    expect(await f.host.placeWindow({ sessionID, bounds, identity: replacement })).toBe("placed")
    expect(await f.host.showWindow(sessionID, replacement)).toBe("focused")
    const log = await readFile(f.launches, "utf8")
    expect(log.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { chat: cli }, { chat: desktop, bounds }, { placed: desktop, bounds },
      { chat: desktop, bounds }, { placed: desktop, bounds }, { shown: desktop },
    ])
  } finally {
    await endpoint.stop(true)
    await f.close()
  }
})

test.each(["lost", "stale"])("%s runtime cannot report idle or be restarted by a work query", async (kind) => {
  const f = await fixture()
  try {
    const runtime = await f.host.runtime(1, "chat")
    if (kind === "lost") {
      await runtime.request("fixture.exit")
      await runtime.exited
    }
    if (kind === "stale") f.host.markRuntimeStale("chat")
    await expect(f.host.workState(1, "chat")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    await expect(f.host.updateWorkState()).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
    expect((await readFile(f.launches, "utf8")).trim().split("\n")).toHaveLength(1)
  } finally {
    await f.close()
  }
})
