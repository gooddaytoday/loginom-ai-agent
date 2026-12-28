import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SessionID } from "@opencode/schema/session-id"
import { createLoginomHost } from "../src/host"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"

for (const failure of ["turns", "busy", "browse", "retire", "unsized", "none", "starting", "ready", "logout", "scan", "scan-logout"]) test(
  failure === "turns"
    ? "searches of two conversations and a folder of the picker wait for each other instead of ending one another"
    : failure === "busy"
    ? "a search whose turn does not come in time says so, and a person can still cancel it while it waits"
    : failure === "browse"
    ? "folders opened one after another share one sign-in, which gives way to other work"
    : failure === "retire"
    ? "a sign-in that has served folders for long enough is replaced between two of them"
    : failure === "unsized"
    ? "opens the stored package diagram and downloads the bytes from a stream without Size"
    : failure === "none"
    ? "package search, upload and schema share one worker slot, leaving the conversation running"
    : failure === "scan-logout"
      ? "unconfirmed logout after a cancelled scan blocks another login and fails Host shutdown"
      : failure === "scan"
      ? "a reference scan gives its turn to the picker and starts again after it"
      : `picker removes the profile after worker exit, preserving the ${failure} failure for that read`,
  async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "package-folder-"))
  const root = join(directory, "profile")
  const resources = join(directory, "resources")
  const state = join(root, "package-list")
  const trace = join(state, "reads")
  const diagnostics = Array.from({ length: 12 }, (_, index) => `login-failure-${index.toString(16)}.json`)
  const oldCloses = diagnostics.map((_, index) => `runtime-close-${index + 1}-ab.json`)
  try {
    await stageKnowledgeFixture(resources)
    await mkdir(state, { recursive: true })
    for (const [index, name] of diagnostics.entries()) {
      for (const file of [name, oldCloses[index]]) {
        await Bun.write(join(state, file), "{}\n")
        await utimes(join(state, file), index + 1, index + 1)
      }
    }
    await Bun.write(join(state, "startup-failures.jsonl"), diagnostics.join("\n") + "\n")
    await Bun.write(join(state, "startup-phases.jsonl"),
      diagnostics.map((_, index) => JSON.stringify({ phase: "old-phase", index })).join("\n") + "\n")
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
    await Bun.write(join(resources, "resource-manifest.json"), "{}")
    const savedFixture = join(import.meta.dir, "../../../evals/tasks/filter-active-rows/reference.lgp")
    await Bun.write(
      join(resources, "runtime/src/managed-entry.mjs"),
      `
      import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
      import { join } from "node:path";
      import { runInNewContext } from "node:vm";
      import { readStoredPackage } from ${JSON.stringify(new URL("../../loginom-runtime/src/package-folder.mjs", import.meta.url).href)};
      const failure = ${JSON.stringify(failure)};
      // Loginom answers a folder a moment later, so a second request arrives while the first is being read.
      const slow = failure === "turns" ? 150 : 0;
      let started, folder, label, startMessage;
      process.on("message", async message => {
        const reply = result => process.send({ id: message.id, result });
        if (message.operation === "start") {
          const { stateDir, generation, chat, connection, packageFolder, packageScan, packageUpload, packagePath, headless } = message.input;
          const profile = join(stateDir, "generations", String(generation), "chats", chat);
          mkdirSync(profile, { recursive: true });
          writeFileSync(join(profile, "browser-profile"), "fixture");
          started = { protocol: 1, generation };
          if ((packageFolder || packageScan) && headless !== true) throw Error("picker opened a browser window");
          if (!packageFolder && !packageScan) return reply({ ...started, ready: true, chat });
          folder = packageScan ? "scan" : packageFolder;
          label = packageUpload ? "upload " + packageUpload.name : (packagePath ?? folder);
          appendFileSync(join(stateDir, "reads"), "start " + label + "\\n");
          appendFileSync(join(stateDir, "startup-phases.jsonl"),
            JSON.stringify({ phase: "fixture.read", folder, chat }) + "\\n");
          if (packageScan) return reply({ ...started, packageScan: true });
          if (packageUpload) {
            const { name, content } = packageUpload;
            if (name === "Pending.lgp") { startMessage = message; return }
            if (name === "Uncertain.lgp")
              return process.send({ id: message.id, error: "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN" });
            return reply({ ...started, uploaded: {
              kind: "package", name, path: "/" + connection.username + "/" + name,
              sizeBytes: Buffer.from(content, "base64").length, modifiedAt: "2026-02-03T14:30:00.000Z"
            } });
          }
          if (packagePath === "/fixture/Unsized.lgp") {
            const bytes = readFileSync(${JSON.stringify(savedFixture)});
            const storage = {
              GetFileInfo: () => ({ Size: bytes.length }),
              OpenFile: () => ({ ReadBuffer: buffer => buffer.set(bytes) }),
            };
            const connection = { Connected: true, UserName: "fixture", Session: { get_FileStorage: () => storage } };
            const bg = { TBGFileOpenMode: { fomRead: 0 }, app: { Application: { FInstance: { FMainForm: {
              FMapTree: { FServerConnection: connection },
            } } } } };
            const page = { evaluate: (fn, input) => runInNewContext("(" + fn + ")(input)", {
              bg, btoa, input, location: { origin: "http://example.test" }, ReleaseObject: () => {},
            }) };
            const packageBytes = await readStoredPackage(page, {
              path: packagePath, origin: "http://example.test", username: "fixture",
              deadline: Date.now() + 5000, unsizedStream: message.input.packageDownload,
            });
            return reply({ ...started, packageBytes });
          }
          if (packagePath === "/fixture/Copy.lgp" || packagePath === "/common/Archive.lgp")
            return reply({ ...started, packageBytes: readFileSync(${JSON.stringify(savedFixture)}, "base64") });
          if (folder === "/user" && failure !== "ready") { startMessage = message; return }
          return setTimeout(reply, slow, { ...started, listings: [{ folder, entries: [], slow: false }], skippedFolders: [], truncated: false });
        }
        if (message.operation === "packageList") {
          appendFileSync(join(process.cwd(), "reads"), "list " + message.input + "\\n");
          if (message.input.endsWith("/denied"))
            return process.send({ id: message.id, error: "LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED" });
          return setTimeout(reply, slow, { folder: message.input, slow: false, entries: [
            { kind: "folder", name: "Archive", path: message.input + "/Archive" },
            { kind: "package", name: "Sales.lgp", path: message.input + "/Sales.lgp", sizeBytes: 4, modifiedAt: "2026-02-03T14:30:00.000Z" },
          ] });
        }
        if (message.operation === "packageRead") {
          appendFileSync(join(process.cwd(), "reads"), "read " + message.input + "\\n");
          return;
        }
        if (message.operation === "inspect") return reply(started);
        if (message.operation === "close") {
          if (!folder) return process.send({ id: message.id, result: { closed: true } }, () => process.disconnect());
          setTimeout(() => {
            appendFileSync(join(process.cwd(), "reads"), "close " + label + "\\n");
            const startError = failure === "logout" ? "LOGINOM_LOGOUT_UNCONFIRMED" : "LOGINOM_PACKAGE_FOLDER_CANCELLED";
            if (startMessage) process.send({ id: startMessage.id, error: startError });
            const response = (folder === "/user" && (failure === "starting" || failure === "ready")
              || folder === "scan" && failure === "scan-logout")
              ? { error: "LOGINOM_RUNTIME_CLEANUP_FAILED" } : { result: { closed: true } };
            process.send({ id: message.id, ...response }, () => process.disconnect());
          }, 120);
        }
      });
    `,
    )
    const codec = credentials("linux")
    const store = connectionStore(join(root, "connection"), codec)
    await store.stage({
      generation: 1,
      revision: 1,
      url: "http://example.test",
      username: "fixture",
      apiKey: "",
      password: "",
    })
    await store.activate(1)
    const host = await createLoginomHost({ root, resources, codec, environment: {}, preflightHeadless: false, folderReader: { rest: 400, life: failure === "retire" ? 700 : 5000 }, ...(failure === "busy" && { folderTurn: 300 }) })
    try {
      await waitForKnowledge(host)
      if (failure === "unsized") {
        const unsized = { path: "/fixture/Unsized.lgp", generation: 1 }
        expect(await host.storedPackageSchema(unsized)).toMatchObject({
          source: "saved",
          workflows: [{ nodes: expect.arrayContaining([expect.objectContaining({ label: "Filter" })]) }],
        })
        expect(await host.storedPackageVariables(unsized)).toBeNull()
        return
      }
      // Hunt v12 (27.12.2026): two conversations looked for their packages in the same second, one ended the other twice, and
      // its agent asked the person for the full path.
      if (failure === "turns") {
        const search = (folder: string, query: string) => host.readPackageFolders({ folder, generation: 1, query })
        const found = await Promise.all([
          search("/common/first", "отчёт"),
          search("/common/second", "продажи"),
          search("/common/second", "продажи"),
          host.readPackageFolders({ folder: "/common/picker", generation: 1 }),
          search("/common/last", "план"),
        ])
        expect(found.map(({ listings }) => listings.map(({ folder }) => folder))).toEqual(
          [["/common/first"], ["/common/second"], ["/common/second"], ["/common/picker"], ["/common/last"]])
        const events = (await readFile(trace, "utf8")).trimEnd().split("\n")
        expect(events).toEqual([
          "start /common/first", "close /common/first",
          "start /common/second", "close /common/second",
          "start /common/second", "close /common/second",
          "start scan", "list /common/picker", "close scan",
          "start /common/last", "close /common/last",
        ])
        return
      }
      if (failure === "busy") {
        const running = new AbortController()
        const first = host.readPackageFolders({ folder: "/user", generation: 1, query: "" }, running.signal).catch((error: unknown) => error)
        const person = new AbortController()
        const waiting = host.readPackageFolders({ folder: "/common", generation: 1, query: "" }, person.signal).catch((error: unknown) => error)
        person.abort(Error("stopped by the person"))
        expect(await waiting).toMatchObject({ message: "stopped by the person" })
        await expect(host.readPackageFolders({ folder: "/common", generation: 1, query: "" })).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_BUSY")
        await expect(host.readPackageFolders({ folder: "/common", generation: 1 })).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_BUSY")
        // Neither of them ended the reading that was running.
        expect(await readFile(trace, "utf8")).toBe("start /user\n")
        running.abort(Error("stopped by the person"))
        await first
        expect((await host.readPackageFolders({ folder: "/common", generation: 1, query: "" })).listings).toHaveLength(1)
        return
      }
      if (failure === "retire") {
        const until = Date.now() + 1800
        // Never idle, so only its age ends a sign-in. No read fails on the way.
        while (Date.now() < until) {
          expect((await host.readPackageFolders({ folder: "/user", generation: 1 })).listings).toHaveLength(1)
          await Bun.sleep(30)
        }
        const events = (await readFile(trace, "utf8")).trimEnd().split("\n")
        expect(events.filter((line) => line === "start scan").length).toBeGreaterThanOrEqual(2)
        // The next sign-in waits until the previous one has signed out.
        const sessions = events.filter((line) => !line.startsWith("list "))
        expect(sessions).toEqual(sessions.map((_, index) => index % 2 ? "close scan" : "start scan"))
        return
      }
      if (failure === "browse") {
        const events = async () => (await readFile(trace, "utf8")).trimEnd().split("\n")
        const open = (folder: string) => host.readPackageFolders({ folder, generation: 1 })
        // Both wait for the same sign-in.
        const [own, archive] = await Promise.all([open("/user"), open("/user/Archive")])
        expect(own).toEqual({ listings: [{ folder: "/user", slow: false, entries: [
          { kind: "folder", name: "Archive", path: "/user/Archive" },
          { kind: "package", name: "Sales.lgp", path: "/user/Sales.lgp", sizeBytes: 4, modifiedAt: "2026-02-03T14:30:00.000Z" },
        ] }], skippedFolders: [], truncated: false })
        expect(archive.listings[0]?.entries[1]?.path).toBe("/user/Archive/Sales.lgp")
        // A refused folder does not end the session.
        await expect(open("/common/denied")).rejects.toThrow("LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED")
        await open("/common")
        const session = ["start scan", "list /fixture", "list /fixture/Archive", "list /common/denied", "list /common"]
        expect(await events()).toEqual(session)

        await host.uploadPackage({ generation: 1, name: "Copy.lgp", content: "ZGVtbw==" })
        const uploaded = [...session, "close scan", "start upload Copy.lgp", "close upload Copy.lgp"]
        expect(await events()).toEqual(uploaded)

        // Quitting is not held back, and a conversation gets the Loginom seat.
        await open("/user")
        const closing = [...uploaded, "start scan", "list /fixture", "close scan"]
        expect(await host.preparePackageQuit("quit")).toBe(true)
        expect(await events()).toEqual(closing)
        expect(await host.releasePackageQuit("quit")).toBe(true)
        await open("/user")
        await host.runtime(1, "conversation")
        const conversation = [...closing, "start scan", "list /fixture", "close scan"]
        expect(await events()).toEqual(conversation)

        // Settings saved while a folder list is open do not wait for it to rest.
        await open("/user")
        const saving = Date.now()
        await host.api.save({ revision: 1, validationId: "missing" }).catch(() => undefined)
        const saved = [...conversation, "start scan", "list /fixture", "close scan"]
        for (let attempt = 0; attempt < 15 && (await events()).length < saved.length; attempt++) await Bun.sleep(20)
        expect(await events()).toEqual(saved)
        expect(Date.now() - saving).toBeLessThan(400)

        // Left alone, it signs out by itself.
        await open("/user")
        for (let attempt = 0; attempt < 100 && (await events()).at(-1) !== "close scan"; attempt++) await Bun.sleep(20)
        expect(await events()).toEqual([...saved, "start scan", "list /fixture", "close scan"])
        for (let attempt = 0; attempt < 100 && (await readdir(join(state, "generations", "1", "chats"))).length; attempt++) await Bun.sleep(20)
        expect(await readdir(join(state, "generations", "1", "chats"))).toEqual([])
        return
      }
      const conversation = await host.runtime(1, "conversation")
      const scan = failure === "scan" || failure === "scan-logout"
      const sessionID = SessionID.create()
      const chat = createHash("sha256").update(sessionID).digest("hex")
      if (scan) {
        const scope = createHash("sha256").update(JSON.stringify(["http://example.test", "/", "fixture"])).digest("hex")
        await Bun.write(join(root, "runtime", "package-copies", scope, chat, "package-copy.json"),
          JSON.stringify({ copy: { original: "/fixture/original.lgp", path: "/fixture/copy.lgp" } }))
      }
      const stop = new AbortController()
      const first = scan ? host.readPackageReferences({ sessionID, generation: 1, sourcePath: "/fixture/copy.lgp" }, stop.signal)
        : host.readPackageFolders({ folder: "/user", generation: 1, query: "" }, stop.signal)
      const cancelled = first.catch((error: unknown) => error)
      const admitted = scan ? "start scan\nread /fixture/original.lgp\n" : "start /user\n"
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await readFile(trace, "utf8").catch(() => "") === admitted) break
        await Bun.sleep(20)
      }
      expect(await readFile(trace, "utf8")).toBe(admitted)
      const chats = join(state, "generations", "1", "chats")
      if (failure === "scan-logout") {
        await expect(host.readPackageFolders({ folder: "/common", generation: 1, query: "" }))
          .rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
        expect(await cancelled).toMatchObject({ message: "LOGINOM_RUNTIME_CLEANUP_FAILED" })
        await expect(host.readPackageFolders({ folder: "/common/later", generation: 1, query: "" }))
          .rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
        expect(await readFile(trace, "utf8")).toBe(admitted + "close scan\n")
        expect(await readdir(chats)).toEqual([])
        return
      }
      if (failure === "ready") {
        expect(await cancelled).toMatchObject({ message: "LOGINOM_RUNTIME_CLEANUP_FAILED" })
        expect(await readdir(chats)).toEqual([])
      }
      const byPerson = Error("stopped by the person")
      const waiter = new AbortController()
      const skippedCancelled = host.readPackageFolders({ folder: "/common/intermediate", generation: 1, query: "" }, waiter.signal)
        .catch((error: unknown) => error)
      const next = host.readPackageFolders({ folder: "/common", generation: 1, query: "" })
      waiter.abort(byPerson)
      stop.abort(byPerson)
      expect(await next).toEqual({
        listings: [{ folder: "/common", entries: [], slow: false }],
        skippedFolders: [],
        truncated: false,
      })
      expect(await cancelled).toMatchObject({
        message: failure === "none" || scan ? byPerson.message
          : failure === "logout" ? "LOGINOM_LOGOUT_UNCONFIRMED" : "LOGINOM_RUNTIME_CLEANUP_FAILED",
      })
      expect(await skippedCancelled).toMatchObject({ message: byPerson.message })
      expect(await readFile(trace, "utf8")).toBe(admitted + `close ${scan ? "scan" : "/user"}\nstart /common\nclose /common\n`)
      expect((await readdir(state)).filter(name => name.startsWith("login-failure-")).sort()).toEqual(diagnostics.slice(2))
      const closes = (await readdir(state)).filter(name => name.startsWith("runtime-close-"))
      expect(closes).toHaveLength(10)
      expect(closes.filter(name => oldCloses.includes(name)).sort()).toEqual(oldCloses.slice(-8).sort())
      const receipts = await Promise.all(closes.filter(name => !oldCloses.includes(name)).map(async name =>
        JSON.parse(await readFile(join(state, name), "utf8"))))
      expect(receipts.filter(receipt => receipt.closed_ack === false)).toHaveLength(
        failure === "starting" || failure === "ready" ? 1 : 0,
      )
      expect(receipts.every(receipt => receipt.exit_code === 0)).toBe(true)
      const retained = (await readFile(join(state, "startup-failures.jsonl"), "utf8")).trimEnd().split("\n")
      expect(retained).toHaveLength(10)
      expect(retained).toContain(diagnostics[11])
      expect(retained).not.toContain(diagnostics[0])
      const phases = (await readFile(join(state, "startup-phases.jsonl"), "utf8")).trimEnd().split("\n").map(line => JSON.parse(line))
      expect(phases).toHaveLength(10)
      expect(phases.filter(row => row.phase === "old-phase").map(row => row.index)).toEqual([8, 9, 10, 11])
      expect(phases.at(-1)).toMatchObject({ phase: "fixture.read", folder: "/common" })
      const pickerChats = phases.filter(row => row.phase === "fixture.read").map(row => row.chat)
      const rootPhases = await readFile(join(root, "startup-phases.jsonl"), "utf8")
      for (const chat of pickerChats) expect(rootPhases).not.toContain(chat)
      expect(await readdir(chats)).toEqual([])
      expect(await readdir(join(root, "runtime", "generations", "1", "chats"))).toEqual(["conversation"])
      expect(await conversation.request("inspect")).toEqual({ protocol: 1, generation: 1 })
      if (scan) {
        const before = await readFile(trace, "utf8")
        const again = new AbortController()
        const scanning = host.readPackageReferences({ sessionID, generation: 1, sourcePath: "/fixture/copy.lgp" }, again.signal)
          .catch((error: unknown) => error)
        const events = async () => (await readFile(trace, "utf8")).slice(before.length)
        for (let attempt = 0; attempt < 100 && await events() !== admitted; attempt++) await Bun.sleep(20)
        const folders = await Promise.all(["/common/one", "/common/two"].map((folder) => host.readPackageFolders({ folder, generation: 1, query: "" })))
        expect(folders.flatMap(({ listings }) => listings.map(({ folder }) => folder))).toEqual(["/common/one", "/common/two"])
        const gaveWay = admitted + "close scan\nstart /common/one\nclose /common/one\nstart /common/two\nclose /common/two\n"
        for (let attempt = 0; attempt < 100 && await events() !== gaveWay + admitted; attempt++) await Bun.sleep(20)
        expect(await events()).toBe(gaveWay + admitted)
        again.abort(byPerson)
        expect(await scanning).toMatchObject({ message: byPerson.message })
      }
      if (failure === "none") {
        const input = { generation: 1, name: "Copy.lgp", content: "ZGVtbw==" }
        const read = host.readPackageFolders({ folder: "/common/before", generation: 1, query: "" })
        const saved = host.uploadPackage(input)
        const schema = host.storedPackageSchema({ path: "/fixture/Copy.lgp", generation: 1 })
        const variables = host.storedPackageVariables({ path: "/common/Archive.lgp", generation: 1 })
        expect(await read).toMatchObject({ listings: [{ folder: "/common/before" }] })
        expect(await saved).toEqual({
          kind: "package", name: "Copy.lgp", path: "/fixture/Copy.lgp", sizeBytes: 4, modifiedAt: "2026-02-03T14:30:00.000Z",
        })
        expect(await schema).toMatchObject({
          source: "saved",
          scope: "package",
          workflows: [{ nodes: expect.arrayContaining([expect.objectContaining({ label: "Filter" })]) }],
        })
        expect(await variables).toMatchObject({ source: "saved", truncated: false, usages: [] })
        await expect(host.storedPackageVariables({ path: "/common/Archive.lgp", generation: 2 }))
          .rejects.toThrow("LOGINOM_GENERATION_UNAVAILABLE")
        const stop = new AbortController()
        const copying = host.uploadPackage({ ...input, name: "Pending.lgp" }, stop.signal).catch((error: unknown) => error)
        const started = async () => (await readFile(trace, "utf8")).includes("start upload Pending.lgp\n")
        for (let attempt = 0; attempt < 100 && !(await started()); attempt++) await Bun.sleep(20)
        expect(await started()).toBe(true)
        stop.abort(Error("picker closed"))
        expect(await host.readPackageFolders({ folder: "/common/after", generation: 1, query: "" }))
          .toMatchObject({ listings: [{ folder: "/common/after" }] })
        expect(await copying).toMatchObject({ message: "picker closed" })
        expect((await readFile(trace, "utf8")).trimEnd().split("\n").slice(-12)).toEqual([
          "start /common/before", "close /common/before",
          "start upload Copy.lgp", "close upload Copy.lgp",
          "start /fixture/Copy.lgp", "close /fixture/Copy.lgp",
          "start /common/Archive.lgp", "close /common/Archive.lgp",
          "start upload Pending.lgp", "close upload Pending.lgp",
          "start /common/after", "close /common/after",
        ])
        await expect(host.uploadPackage({ ...input, name: "Uncertain.lgp" }))
          .rejects.toThrow("LOGINOM_PACKAGE_UPLOAD_UNCERTAIN")
        expect(await readdir(chats)).toEqual([])
        expect(await conversation.request("inspect")).toEqual({ protocol: 1, generation: 1 })
      }
    } finally {
      if (failure === "scan-logout") await expect(host.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
      else await host.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
