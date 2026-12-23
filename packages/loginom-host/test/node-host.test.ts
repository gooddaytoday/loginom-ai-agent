import { afterAll, beforeAll, expect, test } from "bun:test"
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"
import { buildKeychain } from "../script/build-keychain"
import { launchNodeHost, NodeHostStartupError } from "../src/node-client"
import { Schema } from "effect"
import { WriteAcceptances, WriteOutcomeResult } from "../src/step-state"
import { verifyInstallationResources } from "../src/host"
import { LoginomHost } from "../src/adapter"
import { connectionStore } from "../src/connection/connection-store"
import { cliCredentials } from "../src/connection/cli-credentials"
import { stageHeldKnowledge, stageKnowledgeFixture } from "./fixtures/knowledge"
import { secretTool } from "./fixtures/secret-tool"
import { constants } from "node:fs"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { packageCopyJournal } from "../../loginom-runtime/src/package-copy-source.mjs"

const fixture = { directory: "", entry: "", node: process.env.LOGINOM_AI_AGENT_TEST_NODE ?? "" }
beforeAll(async () => {
  if (!fixture.node) throw new Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  fixture.directory = await mkdtemp(join(tmpdir(), "loginom-node-host-"))
  // Match connection-validation: isolate Bun's build cache from this test runner.
  const builder = Bun.spawn(
    [process.execPath, join(import.meta.dir, "../script/build-node-host.ts"), fixture.directory],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [code, output, errors] = await Promise.all([
    builder.exited,
    new Response(builder.stdout).text(),
    new Response(builder.stderr).text(),
  ])
  expect({ code, output, errors }).toEqual({ code: 0, output: "", errors: "" })
  fixture.entry = join(fixture.directory, "node-host.mjs")
})
afterAll(async () => {
  if (fixture.directory) await rm(fixture.directory, { recursive: true, force: true })
})

test.skipIf(process.platform !== "linux")("Desktop refuses to save after a silent lock and restores on connection.read", async () => {
  const directory = await mkdtemp(join(fixture.directory, "desktop-locked-"))
  const root = join(directory, "profile")
  const resources = join(directory, "resources")
  const tool = await secretTool(directory)
  const locked = join(tool.vault, "quiet-lock")
  const environment = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
  const codec = cliCredentials("linux", { root, resources, desktop: true })
  const profile = connectionStore(join(root, "connection"), codec)
  const record = {
    generation: 1, revision: 1, url: "https://loginom.example/app/", username: "analyst",
    password: "synthetic-password", apiKey: "",
  }
  try {
    Object.assign(process.env, tool.environment)
    await mkdir(join(resources, "bin"), { recursive: true })
    await symlink(fixture.node, join(resources, "bin", "node"))
    await stageKnowledgeFixture(resources)
    await profile.stage(record)
    await profile.activate(record.generation)
    const active = join(root, "connection", "connection.json")
    const before = await readFile(active, "utf8")
    await writeFile(locked, "")
    const ready = Promise.withResolvers<void>()
    const host = await launchNodeHost({
      node: fixture.node, entry: fixture.entry, root, resources, headless: true,
      environment: { ...process.env, LOGINOM_AI_AGENT_SERVICE_IDENTITY: "desktop" },
      onConnectionApplication: (outcome) => { if (outcome === "ready") ready.resolve() },
    })
    try {
      const status = { state: "recoverable-error", failure: "LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE" }
      await expect(host.request("connection.read", {})).resolves.toMatchObject(status)
      await expect(host.request("connection.settings.save", { revision: 0, validationId: "unused" }))
        .rejects.toThrow("LOGINOM_CREDENTIAL_PROTECTION_UNAVAILABLE")
      expect(await readFile(active, "utf8")).toBe(before)
      await rm(locked)
      expect(await host.request("connection.status", {})).toMatchObject(status)
      await expect(host.request("connection.read", {})).resolves.toMatchObject({
        generation: 1, url: record.url, username: record.username, hasPassword: true,
      })
      await ready.promise
      await expect(host.request("connection.ready", {})).resolves.toMatchObject({ state: "ready", generation: 1 })
      expect(await readFile(active, "utf8")).toBe(before)
    } finally {
      await host.close()
    }
  } finally {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]
      if (value !== undefined) process.env[key] = value
    }
  }
})

test("Host rejects new requests while preparing package-window shutdown", async () => {
  const directory = await mkdtemp(join(fixture.directory, "close-admission-"))
  const root = join(directory, "profile")
  const resources = join(directory, "resources")
  const requested = join(directory, "close-requested")
  const response = join(directory, "close-response")
  const forceClose = join(directory, "force-close")
  const exited = join(directory, "viewer-exited")
  const binary = process.platform === "win32" ? "bin/node.exe" : "bin/node"
  await mkdir(join(resources, "bin"), { recursive: true })
  await copyFile(fixture.node, join(resources, binary), constants.COPYFILE_FICLONE)
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  await stageKnowledgeFixture(resources)
  await writeFile(join(resources, "resource-manifest.json"), JSON.stringify({}))
  await writeFile(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
    process.on('message', message => {
      const send = result => process.send({ id: message.id, result });
      if (message.operation === 'start')
        return send({ protocol: 1, generation: message.input.generation, chat: message.input.chat, ready: true });
      if (message.operation === 'closePackageView') {
        if (existsSync(${JSON.stringify(forceClose)})) return send('closed');
        writeFileSync(${JSON.stringify(requested)}, '');
        const timer = setInterval(() => {
          if (!existsSync(${JSON.stringify(response)})) return;
          clearInterval(timer);
          const result = readFileSync(${JSON.stringify(response)}, 'utf8');
          unlinkSync(${JSON.stringify(response)});
          unlinkSync(${JSON.stringify(requested)});
          send(result);
        }, 5);
      }
      if (message.operation === 'close') {
        writeFileSync(${JSON.stringify(exited)}, '');
        process.send({ id: message.id, result: { closed: true } }, () => process.disconnect());
      }
    });
    `,
  )
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "", password: "" })
  await store.activate(1)

  const host = await launchNodeHost({ node: fixture.node, entry: fixture.entry, root, resources, headless: false })
  try {
    await expect(host.request("window.openPackage", { generation: 1, path: "/user/package.lgp" })).resolves.toBe("opened")

    for (const outcome of ["unavailable", "closed"] as const) {
      const close = host.close()
      const settled = Promise.allSettled([close])
      try {
        const deadline = AbortSignal.timeout(5_000)
        while (!(await Bun.file(requested).exists())) {
          deadline.throwIfAborted()
          await Bun.sleep(5)
        }
        await expect(host.request("connection.status", {}, 1_000)).rejects.toThrow("LOGINOM_HOST_CLOSED")
      } finally {
        await writeFile(response, outcome)
        await settled
      }
      if (outcome === "unavailable") {
        await expect(close).rejects.toThrow("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
        await expect(host.request("connection.status", {})).resolves.toMatchObject({ generation: 1 })
      } else {
        await close
        expect(await Bun.file(exited).exists()).toBe(true)
        expect(await host.exited).toEqual({ code: 0, signal: null })
      }
    }
  } finally {
    await writeFile(forceClose, "")
    await host.close()
  }
}, 20_000)

test("Host shutdown without package windows cancels Dashboard Runtime startup before fork", async () => {
  const directory = await mkdtemp(join(fixture.directory, "close-before-fork-"))
  const root = join(directory, "profile")
  const resources = join(directory, "resources")
  const origin = "http://example.test"
  const runtime = join(root, "runtime")
  const runtimeEntry = join(resources, "runtime/src/managed-entry.mjs")
  const startupHeld = join(directory, "startup-held")
  const forked = join(directory, "runtime-forked")
  const entry = join(directory, "hold-runtime-startup.mjs")
  const binary = process.platform === "win32" ? "bin/node.exe" : "bin/node"
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await copyFile(fixture.node, join(resources, binary), constants.COPYFILE_FICLONE)
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  await writeFile(join(resources, "resource-manifest.json"), "{}")
  await writeFile(runtimeEntry, `
    process.on('message', ({ id, operation }) => {
      if (operation === 'close') process.send({ id, result: { closed: true } }, () => process.disconnect());
    });
  `)
  await writeFile(entry, `
    import fs from 'node:fs/promises';
    import { writeFileSync } from 'node:fs';
    import children from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';

    // Both shutdown and startup resume from the same IPC message.
    const closing = Promise.withResolvers();
    process.prependListener('message', ({ method }) => {
      if (method === 'close') closing.resolve();
    });
    const mkdir = fs.mkdir;
    fs.mkdir = async (path, ...args) => {
      const result = await mkdir(path, ...args);
      if (path === ${JSON.stringify(runtime)}) {
        writeFileSync(${JSON.stringify(startupHeld)}, '');
        await closing.promise;
      }
      return result;
    };
    const fork = children.fork;
    children.fork = (path, ...args) => {
      if (path === ${JSON.stringify(runtimeEntry)}) writeFileSync(${JSON.stringify(forked)}, '');
      return fork(path, ...args);
    };
    syncBuiltinESMExports();
    await import(${JSON.stringify(pathToFileURL(fixture.entry).href)});
  `)
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  await store.stage({ generation: 1, revision: 1, url: origin, username: "user", apiKey: "", password: "" })
  await store.activate(1)

  const host = await launchNodeHost({ node: fixture.node, entry, root, resources, headless: true })
  try {
    await host.request("connection.ready", {})
    const pending = host.request("dashboard.read", {
      origin,
      generation: 1,
      binding: {
        packagePath: "/user/example.lgp",
        workflowGuid: "11111111-1111-4111-8111-111111111111",
        nodeGuid: "22222222-2222-4222-8222-222222222222",
      },
    }).catch((error: unknown) => error)
    const deadline = AbortSignal.timeout(5_000)
    while (!(await Bun.file(startupHeld).exists())) {
      deadline.throwIfAborted()
      await Bun.sleep(5)
    }

    await host.close()
    expect(await Bun.file(forked).exists()).toBe(false)
    expect(await pending).toMatchObject({ message: "DASHBOARD_CANCELLED" })
    expect(await host.exited).toEqual({ code: 0, signal: null })
  } finally {
    await host.close()
  }
}, 15_000)

test("Desktop keeps write evidence through lost replies, pending Save readback, runtime replacement and restart", async () => {
  const releaseProbe = process.env.LOGINOM_DOCK_TEST_RELEASE_OUTPUT
  const chromiumRelease = releaseProbe ? await readFile(releaseProbe, "utf8") : "null"
  const directory = await mkdtemp(join(fixture.directory, "desktop-writes-"))
  const root = join(directory, "profile")
  const resources = join(directory, "resources")
  const effects = join(directory, "effects.jsonl")
  const copyEffects = join(directory, "copy-effects.txt")
  const rollbackReady = join(directory, "rollback-ready")
  const reconnect = join(directory, "reconnected")
  const droppedReply = join(directory, "dropped-reply")
  const entry = join(directory, "drop-reply.mjs")
  const target = "/fixture/packages/original.lgp"
  const rollbackPart = "/fixture/packages/.agent-copy-a8fc69de-390b-4d18-8026-2a2432906c84.part"
  const alternatePath = "/fixture/packages/alternate.lgp"
  const alternateFile = join(directory, "alternate.lgp")
  const restartPath = "/fixture/packages/restart.lgp"
  const replacedPath = "/fixture/packages/replaced.lgp"
  const foreignPath = "/fixture/packages/foreign.lgp"
  const editedPath = "/fixture/packages/edited.lgp"
  const extraModulePath = "/fixture/packages/extra-module.lgp"
  const changedModulePath = "/fixture/packages/changed-module.lgp"
  const missingModulePath = "/fixture/packages/missing-module.lgp"
  const acceptanceCases = ["replaced-sized", "replaced-unsized", "restart-sized", "restart-unsized", "restart-peer", "recovery-pending"]
    .map((id) => ({ id, path: "/fixture/packages/" + id + ".lgp", file: join(directory, id + ".lgp") }))
  const connection = { url: "http://127.0.0.1:1/app/", username: "fixture", apiKey: "fixture", password: "" }
  const finalizingCopies = [
    { operation: "pending-finalized-other-sha", baseline: "f".repeat(64), status: "unknown" },
    { operation: "pending-finalized-copy", status: "applied" },
  ].map((scenario) => ({
    ...scenario,
    journal: packageCopyJournal(join(root, "runtime"), connection, createHash("sha256").update(scenario.operation).digest("hex")),
  }))
  const copyPreparations = ["published-copy", "changed-copy", "unbound-copy",
    "pending-copy", "pending-changed-copy", "pending-unbound-copy", "pending-stage-copy", "unsized-copy", "alias-copy",
    ...finalizingCopies.map(({ operation }) => operation)].map((operation) => ({
    operation,
    original: `/fixture/${operation}.lgp`,
    // The package picker addresses the account folder as /user; the Runtime copies under /<account>.
    requested: operation === "alias-copy" ? `/user/${operation}.lgp` : `/fixture/${operation}.lgp`,
    copy: `/fixture/${operation} — правка агента.lgp`,
    sourceFile: join(directory, `${operation}-original.lgp`),
    copyFile: join(directory, `${operation}-draft.lgp`),
    finalize: finalizingCopies.find((scenario) => scenario.operation === operation),
  }))
  const publications = join(directory, "publications.txt")
  const remainingStage = join(directory, "remaining-stage")
  const savedCopies: Record<string, string> = {
    ...Object.fromEntries(acceptanceCases.map(({ path, file }) => [path, file])),
    [alternatePath]: alternateFile,
    [restartPath]: join(directory, "restart.lgp"),
    [replacedPath]: join(directory, "replaced.lgp"),
    [foreignPath]: join(directory, "foreign.lgp"),
    [editedPath]: join(directory, "edited.lgp"),
    [extraModulePath]: join(directory, "extra-module.lgp"),
    [changedModulePath]: join(directory, "changed-module.lgp"),
    [missingModulePath]: join(directory, "missing-module.lgp"),
  }
  for (const { file } of acceptanceCases) await writeFile(file, "previous saved copy")
  const nodeId = "4527f5b0-c77f-4fcc-91be-fccae0406581"
  const moduleId = "a2530f22-0895-4207-a641-785244840db9"
  const otherModuleId = "648350e0-c455-4453-a033-b7c1d1029bf1"
  const otherNodeId = "e8b8da89-fef0-442f-a5e4-7a8a0896b4d7"
  async function packageBytes(id: string, label: string, otherLabel?: string) {
    const archive = new ZipWriter(new Uint8ArrayWriter())
    const add = (path: string, xml: string) => archive.add(path, new TextReader(xml), { useWebWorkers: false })
    const modules = [{ id: moduleId, node: id, label }]
    if (otherLabel) modules.push({ id: otherModuleId, node: otherNodeId, label: otherLabel })
    const indexed = []
    for (const [index, unit] of modules.entries()) {
      const path = `Unit_${index}`
      await add(`${path}/Info.xml`, `<Info Guid="${unit.id}" Name="Unit${index + 1}"/>`)
      await add(`${path}/Unit.xml`, `<Unit><WorkFlow><Nodes><Item Guid="${unit.node}" DisplayName="${unit.label}"/></Nodes></WorkFlow></Unit>`)
      indexed.push(`<Item BasePath="${path}"><Info XMLFile="${path}/Info.xml"/><Unit XMLFile="${path}/Unit.xml"/></Item>`)
    }
    await add("PackageIndex.xml", `<PackageIndex><Units>${indexed.join("")}</Units></PackageIndex>`)
    return Buffer.from(await archive.close())
  }
  const expectedCopy = await packageBytes(nodeId, "Source")
  const expectedMultiCopy = await packageBytes(nodeId, "Source", "Other")
  const foreignCopy = await packageBytes("39cf4420-a2c9-4455-8868-ea2605be1ae7", "Source")
  const editedCopy = await packageBytes(nodeId, "Renamed")
  const extraModuleCopy = await packageBytes(nodeId, "Source", "Extra")
  const changedModuleCopy = await packageBytes(nodeId, "Source", "Renamed in inactive module")
  const holdReadback = join(directory, "hold-readback")
  const readbackStarted = join(directory, "readback-started")
  const readbackClosed = join(directory, "readback-closed")
  const unsizedReadback = join(directory, "unsized-readback")
  const replaceDuringReadback = join(directory, "replace-during-readback")
  const readbackClosing = join(directory, "readback-closing")
  const finishReadbackClose = join(directory, "finish-readback-close")
  const holdClose = join(directory, "hold-readback-close")
  await Promise.all(Object.values(savedCopies).map(file => writeFile(file, "previous saved copy")))
  await Promise.all(copyPreparations.map(({ sourceFile }) => writeFile(sourceFile, expectedCopy)))
  await writeFile(entry, `
    import {writeFileSync} from 'node:fs';
    const send = process.send.bind(process);
    process.send = (message, ...args) => {
      if (message.result?._meta?.loginomFields?.operationId !== 'undelivered') return send(message, ...args);
      writeFileSync(${JSON.stringify(droppedReply)}, 'reply dropped after dispatch');
      return true;
    };
    await import(${JSON.stringify(pathToFileURL(fixture.entry).href)});
  `)
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await mkdir(join(resources, "bin"))
  await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
  await stageKnowledgeFixture(resources)
  await writeFile(join(resources, "resource-manifest.json"), JSON.stringify({}))
  await writeFile(join(resources, "runtime/src/managed-entry.mjs"), `
    import { createHash, randomUUID } from 'node:crypto';
    import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { runInNewContext } from 'node:vm';
    import { writeIntent } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "../../loginom-runtime/client/lib/write-outcome.mjs")).href)};
    import { recordSavedWriteProof, savedCopyDigest, savedCopySnapshot } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "../../loginom-runtime/src/saved-copy-readback.mjs")).href)};
    import { compareSavedPackageGraph, readSavedPackageFacts } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "../../loginom-runtime/client/lib/saved-package-graph.mjs")).href)};
    import { loginomSaveMetadata, withSavedPackageGraph } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "../../loginom-runtime/client/lib/user-results.mjs")).href)};
    import { createPackageCopy } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "../../loginom-runtime/client/lib/package-copy.mjs")).href)};
    import { packageCopyJournal } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "../../loginom-runtime/src/package-copy-source.mjs")).href)};
    const copyPreparations = ${JSON.stringify(copyPreparations)};
    const copyFiles = Object.fromEntries(copyPreparations.flatMap(scenario => [[scenario.original, scenario.sourceFile], [scenario.copy, scenario.copyFile]]));
    const owner = randomUUID(), receipts = new Map();
    const chromiumRelease = JSON.parse(${JSON.stringify(chromiumRelease)});
    const savedCopies = ${JSON.stringify(savedCopies)};
    const expectedCopy = Buffer.from(${JSON.stringify(expectedCopy.toString("base64"))}, 'base64');
    const firstReadReplacements = new Map(${JSON.stringify([
      [foreignPath, foreignCopy.toString("base64")],
      [editedPath, editedCopy.toString("base64")],
      [extraModulePath, extraModuleCopy.toString("base64")],
      [changedModulePath, changedModuleCopy.toString("base64")],
      [missingModulePath, expectedCopy.toString("base64")],
    ])});
    const expectedMultiCopy = Buffer.from(${JSON.stringify(expectedMultiCopy.toString("base64"))}, 'base64');
    const multiPackagePaths = new Set(${JSON.stringify([restartPath, changedModulePath, missingModulePath])});
    const snapshot = (id, index, node, label) => ({id, name:'Unit'+index, label:'Unit'+index,
      workflow:{nodes:[{id:node,label}],serviceNodes:[],links:[],serviceLinks:[]}});
    const first = snapshot(${JSON.stringify(moduleId)}, 1, ${JSON.stringify(nodeId)}, 'Source');
    const second = snapshot(${JSON.stringify(otherModuleId)}, 2, ${JSON.stringify(otherNodeId)}, 'Other');
    const digest = packagePath => savedCopies[packagePath]
      ? createHash('sha256').update(readFileSync(savedCopies[packagePath])).digest('hex') : undefined;
    let path, directory, copyJournal, validation, blockedReadback, interruptedSave = false, interruptedBegin = false, discardRequested = false, readCleanupPending = false;
    let closingReadback = false;
    const step = (operationId, outcome, reason) => ({outcome, ...(reason ? {reason} : {}),
      retryAvailable:outcome === 'not_applied', persistence:outcome === 'completed' ? 'saved_through' : 'unknown',
      save:outcome === 'completed' ? {operationId,path,throughStep:{operationId,label:'Test save'}} : null});
    const copyExists = path => Boolean(copyFiles[path] && existsSync(copyFiles[path])) ||
      (existsSync(${JSON.stringify(remainingStage)}) && path === readFileSync(${JSON.stringify(remainingStage)}, 'utf8'));
    const copiesFor = operationID => createPackageCopy({file:copyJournal, root:'/fixture', record:async () => {}, storage:{
          names:async () => [], ensureDirectory:async () => {}, exists:async path => copyExists(path),
          digest:async path => copyFiles[path] && existsSync(copyFiles[path])
            ? createHash('sha256').update(readFileSync(copyFiles[path])).digest('hex') : null,
          copy:async (source, target, _digest, stage) => {
            writeFileSync(copyFiles[target], readFileSync(copyFiles[source]), {flag:'wx'});
            appendFileSync(${JSON.stringify(publications)}, operationID + '\\n');
            if (operationID === 'pending-stage-copy') writeFileSync(${JSON.stringify(remainingStage)}, stage);
            if (operationID.startsWith('pending-')) process.exit(1);
          },
        }});
    process.on('message', message => {
      const {operation,input,id} = message;
      const reply = result => process.send({id,result});
      if (operation === 'start') {
        validation=input.validation;
        copyJournal=packageCopyJournal(input.stateDir,input.connection,input.chat);
        directory=join(input.stateDir,'generations',String(input.generation),'chats',input.chat,'attempts',owner);
        reply({protocol:1, generation:input.generation, chat:input.chat, ready:true, checked:validation === true});
      }
      if (operation === 'close') {
        const acknowledge = () => process.send({id,result:{closed:true}},()=>process.disconnect());
        if (!blockedReadback) return acknowledge();
        if (!existsSync(${JSON.stringify(holdClose)})) {
          writeFileSync(${JSON.stringify(readbackClosed)}, '');
          return acknowledge();
        }
        closingReadback = true;
        writeFileSync(${JSON.stringify(readbackClosing)}, '');
        const wait = setInterval(() => {
          if (!existsSync(${JSON.stringify(finishReadbackClose)})) return;
          clearInterval(wait);
          acknowledge();
        }, 10);
        return;
      }
      if (operation === 'work') return reply({activeWork:false,unsettledWork:false,dispatching:false});
      if (operation === 'interrupt' && closingReadback) return process.send({id,error:'LOGINOM_RUNTIME_CLOSING'});
      if (operation === 'interrupt') reply({interrupted:true});
      if (operation === 'list') reply({prepared:true,tools:['dock_action_run','dock_workspace_observe','dock_node_apply','dock_node_wait','dock_node_stop','dock_node_cancel','dock_operation_recover','dock_operation_inspect'].map(name=>({name,inputSchema:{type:'object'}}))});
      if (operation === 'write-outcome.prepare') {
        const intent = writeIntent(input, {document_id:'doc',workflow_ref:{workflow_id:'workflow'},package_ref:{path}},
          {owner,knownOperation:operationId=>receipts.has(operationId)});
        if (intent.effect === 'save' && intent.baseline.packagePath !== ${JSON.stringify(restartPath)})
          intent.baseline.savedDigest = digest(intent.baseline.packagePath) ?? 'a'.repeat(64);
        reply(intent);
      }
      if (operation === 'checkStepState') {
        if (input.owner !== undefined && input.owner !== owner) return reply('owner_lost');
        const observed = input.operationId === 'partial' && !existsSync(${JSON.stringify(reconnect)}) && receipts.has(input.operationId)
          ? step(input.operationId,'released','partial_effect') : receipts.get(input.operationId);
        if (!observed) return reply({state:'unavailable',retryAvailable:false});
        return reply({state:'observed',retryAvailable:observed.retryAvailable,step:observed,
          window:{path,modified:false,nodeCount:0,linkCount:0},lastConfirmedStep:null,graphSinceLastConfirmedStep:'unknown'});
      }
      if (operation === 'packageCopy') {
        if (input.action === 'restore-previous') {
          let changedPath;
          void copiesFor().execute(input.action, input, undefined, undefined, path => { changedPath = path; })
            .then(output => reply({output, changedPath}), error => reply({failure:{code:error.code,data:error.data}}));
          return;
        }
        const first = !existsSync(${JSON.stringify(copyEffects)});
        appendFileSync(${JSON.stringify(copyEffects)}, input.action + '\\n');
        if (input.action === 'save-version' && input.revision.startsWith('c')) interruptedSave = true;
        if (input.action === 'save-version') return reply({failure:{code:'state_check_required',data:{}}});
        if (input.action === 'check-save') return reply({output:input.revision.startsWith('a')
          ? {kind:'saved',path:'/fixture/packages/version.lgp',name:'version.lgp',recordID:'c'.repeat(64)} : {kind:'draft'}});
        if (input.action === 'open') return reply({output:{path:input.path}});
        if (input.action === 'discard') {
          if (discardRequested) return reply({output:{}});
          discardRequested = true;
          return reply({failure:{code:'state_check_required',data:{}}});
        }
        return reply(first ? {failure:{code:'state_check_required',data:{}}}
          : {output:{path:input.sourcePath,backupPath:'/fixture/packages/backup.lgp',recordID:'d'.repeat(64)}});
      }
      if (operation === 'packageCopy.acceptPublication') {
        void copiesFor().acceptPublication(input).then(reply, () => reply(false));
        return;
      }
      if (operation === 'packageCopy.rollback') {
        if (input.action === 'save-version' && interruptedSave) {
          if (!existsSync(${JSON.stringify(rollbackReady)})) return reply('unconfirmed');
          if (readFileSync(${JSON.stringify(rollbackReady)}, 'utf8') === 'occupied')
            return reply({failure:{code:'rollback_path_occupied',data:{path:${JSON.stringify(rollbackPart)}}}});
          return reply('rolled_back');
        }
        if (input.action === 'begin' && interruptedBegin && input.operationId === 'interrupted-copy-prepare')
          return reply('rolled_back');
        return reply('not_applicable');
      }
      if (operation === 'write-outcome.readback') {
        if (input.packagePath === ${JSON.stringify(replacedPath)} && existsSync(${JSON.stringify(holdReadback)})) {
          blockedReadback = true;
          writeFileSync(${JSON.stringify(readbackStarted)}, '');
          return;
        }
        const finalize = input.copy?.missingPaths.length &&
          copyPreparations.find(item => item.copy === input.packagePath)?.finalize;
        if (finalize) {
          // The Host has read the pending snapshot and is waiting for the saved bytes.
          const {pending} = JSON.parse(readFileSync(finalize.journal, 'utf8'));
          const finalized = pending.next;
          if (finalize.baseline) finalized.copy.baseline = finalize.baseline;
          const temporary = finalize.journal + '.next';
          writeFileSync(temporary, JSON.stringify(finalized));
          renameSync(temporary, finalize.journal);
        }
        const fileAt = path => savedCopies[path] ?? copyFiles[path];
        const exists = path => !!fileAt(path) && existsSync(fileAt(path));
        const unsizedCopyPath = copyPreparations.find(item => item.operation === 'unsized-copy').copy;
        const unsized = input.packagePath === unsizedCopyPath || (existsSync(${JSON.stringify(unsizedReadback)}) &&
          input.packagePath === readFileSync(${JSON.stringify(unsizedReadback)}, 'utf8'));
        const replacementPath = existsSync(${JSON.stringify(replaceDuringReadback)}) ? readFileSync(${JSON.stringify(replaceDuringReadback)}, 'utf8') : '';
        const replace = input.packagePath === (replacementPath === 'replace' ? ${JSON.stringify(restartPath)} : replacementPath);
        let opened = 0;
        const storage = {
          FileExists: path => exists(path) || (existsSync(${JSON.stringify(remainingStage)}) &&
            path === readFileSync(${JSON.stringify(remainingStage)}, 'utf8')),
          GetFileInfo: async path => exists(path) ? {Size:readFileSync(fileAt(path)).length,
            ...(path !== unsizedCopyPath && {Time:new Date('2026-12-02T00:00:00.000Z')})} : null,
          OpenFile: async path => {
            if (!exists(path)) return null;
            const file = fileAt(path);
            const bytes = readFileSync(file);
            const replaceAfterOpen = ++opened === 2 && replace;
            return {...(!unsized && {Size:bytes.length}), ReadBuffer: async target => {
              if (replaceAfterOpen) {
                const replacement = Buffer.from(bytes);
                replacement[0] ^= 0xff;
                const temporary = file + '.replacement';
                writeFileSync(temporary, replacement);
                renameSync(temporary, file);
              }
              target.set(bytes);
            }};
          },
        };
        const connection = {Connected:true, UserName:'fixture', Session:{get_FileStorage:async () => storage}};
        const evaluate = (read, input) => runInNewContext('(' + read + ')(input)', {
          input, btoa, ReleaseObject:async () => {}, bg:{
            TBGFileOpenMode:{fomRead:'read'}, TBGShareFileMode:{sfmShareDenyWrite:2},
            app:{Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection}}}}},
          },
        });
        const browser = {pages: () => [{
          evaluate,
          evaluateHandle: async (read, input) => {
            const resource = await evaluate(read, input);
            return {evaluate: (fn, input) => fn(resource, input), dispose: async () => {}};
          },
        }]};
        const read = input.snapshot ? savedCopySnapshot : savedCopyDigest;
        void read(browser, input.packagePath, {copy:input.copy}).then(value =>
          reply(value ?? (input.packagePath === ${JSON.stringify(target)} ? 'b'.repeat(64) : null)));
        return;
      }
      if (operation !== 'call') return;
      if (input.name === 'dock_prepare') path=input.arguments.package_path;
      const answer = (result, recoveryPending = false) => reply({result,recoveryPending,
        activeWork:recoveryPending,readCleanupPending,writeVerdict:'applied',...(input.observeOnly ? {writeOwner:owner} : {})});
      const operationID=input.arguments.operation_id;
      const copyScenario = input.name === 'dock_prepare' && input.arguments.copy_for_edit === true
        && (copyPreparations.find(item => item.operation === operationID)
          ?? (operationID === 'second-copy' || operationID?.startsWith('q3-') ? copyPreparations[0] : undefined)
          ?? (operationID === 'reuse-accepted-publication' ? copyPreparations.find(item => item.original === path) : undefined));
      if (copyScenario) {
        const copies = copiesFor(operationID);
        const beginWriteID = operationID.endsWith('unbound-copy') ? randomUUID() : input.writeReceipt?.copyWriteID;
        void copies.execute('begin', {originalPath:path.startsWith('/user/') ? '/fixture' + path.slice('/user'.length) : path,
          operationId:operationID}, undefined, beginWriteID)
          .then(result => ['q3-next', 'reuse-accepted-publication'].includes(operationID) ? answer(result) : process.send({id,error:'LOGINOM_RUNTIME_FAILED'}))
          .catch(() => process.send({id,error:'LOGINOM_RUNTIME_FAILED'}));
        return;
      }
      if (operationID === 'interrupted-copy-prepare') {
        interruptedBegin = true;
        return reply({result:{status:'AMBIGUOUS'},recoveryPending:false});
      }
      if (input.name === 'dock_action_run' && operationID === 'recovery-pending') {
        writeFileSync(savedCopies[path], expectedCopy);
        return reply({result:{saved:true,_meta:{loginomFields:{operationId:operationID,state:'settled',step:step(operationID,'completed')}}},
          recoveryPending:true,activeWork:false});
      }
      if (input.name === 'dock_node_apply' && operationID === 'edit-accepted-copy') {
        return answer({state:'settled',_meta:{loginomFields:{operationId:operationID,state:'settled',
          step:{outcome:'completed',retryAvailable:false,persistence:'step_unsaved',save:null}}}});
      }
      if (input.name === 'dock_action_run' && operationID === 'uncertain-after-accept') {
        receipts.set(operationID, step(operationID, 'not_applied'));
        return process.send({id,error:'LOGINOM_RUNTIME_FAILED'});
      }
      if (input.name === 'dock_action_run' && operationID?.startsWith('accepted-next-')) {
        path = input.arguments.parameters?.path ?? path;
        appendFileSync(${JSON.stringify(effects)}, JSON.stringify({path,operationID})+'\\n');
        writeFileSync(savedCopies[path] ?? copyFiles[path], 'new saved contents');
        return answer({saved:true,_meta:{loginomFields:{operationId:operationID,state:'settled',step:step(operationID,'completed')}}});
      }
      if (input.name === 'dock_action_run' && savedCopies[path]) {
        appendFileSync(${JSON.stringify(effects)}, JSON.stringify({path,operationID})+'\\n');
        const multiPackage = multiPackagePaths.has(path);
        const before = {...first.workflow, modules:multiPackage ? [first, second] : [first]};
        writeFileSync(savedCopies[path], multiPackage ? expectedMultiCopy : expectedCopy);
        const replacement = firstReadReplacements.get(path);
        if (replacement) writeFileSync(savedCopies[path], Buffer.from(replacement, 'base64'));
        mkdirSync(directory,{recursive:true,mode:0o700});
        const bytes = readFileSync(savedCopies[path]);
        const save = { action_key:'package.save_checkpoint', operation_id:operationID, status:'SUCCEEDED',
          output:{package_ref:{path,active_identity:path}} };
        void readSavedPackageFacts({file:{fileExists:true,mtime:'2026-12-02T00:00:00.000Z',bytes},before})
          .then(async ({graphs,evidence,fileExists,packageGraphMatch}) => {
            const comparison = await compareSavedPackageGraph({bytes,graphs,before})
              .then(graph => ({status:'compared',...graph})).catch(() => ({status:'unavailable'}));
            const graph = {save_operation_id:operationID,package_path:path,...comparison};
            const result = withSavedPackageGraph({_meta:{
              loginomFields:{operationId:operationID,state:'settled',step:step(operationID,'completed')},
              loginom:loginomSaveMetadata(save,{savedFile:{fileExists,evidence}}),
            }},save,graph,value => value);
            await recordSavedWriteProof(directory, input.writeReceipt, result, packageGraphMatch ? evidence?.file.hash : undefined);
          }).then(() => process.send({id,error:'LOGINOM_RUNTIME_FAILED'}));
        return;
      }
      const [scenario, phase]=operationID?.split(':')??[];
      if (['sync','wait','control','save-as'].includes(scenario)) {
        if(input.name!=='dock_node_wait')
          appendFileSync(${JSON.stringify(effects)}, JSON.stringify({path,operationID})+'\\n');
        if(input.name==='dock_action_run'){
          path=input.arguments.parameters?.path??path;
          if(phase==='s2')readCleanupPending=scenario!=='control';
          return answer({saved:true,runtimeOwner:owner,_meta:{loginomFields:{operationId:operationID,state:'settled',step:step(operationID,'completed')}}});
        }
        if(input.name==='dock_node_apply'&&scenario==='wait')return answer({state:'running'},true);
        return answer({state:'settled',_meta:{loginomFields:{operationId:operationID,state:'settled',
          step:{outcome:'completed',retryAvailable:false,persistence:'step_unsaved',save:null}}}});
      }
      if (input.name === 'dock_node_apply') {
        if(['removed-node','removed-node-by-continue'].includes(operationID))
          receipts.set(operationID,step(operationID,'released','node_removed'));
        return reply({result:{state:'running'},recoveryPending:true,activeWork:true});
      }
      if (input.name === 'dock_operation_inspect' && ['removed-node-by-inspect', 'different-inspect'].includes(operationID)) {
        const original='removed-node-by-inspect';
        return answer({
          structuredContent:{operation_id:original,action_key:'operation.inspect',status:'SUCCEEDED',
            output:{state:'resolved',cleanup_confirmed:true}},
          _meta:{loginomFields:{operationId:original,state:'settled',step:step(original,'released','node_removed')}},
        });
      }
      if (input.name === 'dock_operation_recover' && path === ${JSON.stringify(target)}
          && ['apply','cancelled-wizard-direct'].includes(operationID)) {
        const probe = operationID === 'apply' ? chromiumRelease : null;
        const confirmed = step(operationID,'released','partial_effect');
        receipts.set(operationID,probe?.checked.step??confirmed);
        const result = probe?.result??{
          structuredContent:{operation_id:operationID,action_key:'operation.recover',status:'SUCCEEDED',
            output:{resolution:'released_after_proof'}},
          _meta:{loginomFields:{operationId:operationID,state:'settled',step:confirmed}},
        };
        // Without reply provenance, Continue must check the original runtime before settling.
        return operationID === 'apply' ? reply({result,recoveryPending:false}) : answer(result);
      }
      if (input.name === 'dock_operation_recover') return answer({control:input.name,id:operationID},true);
      if (['dock_node_stop','dock_node_cancel'].includes(input.name)) return answer({control:input.name,id:input.arguments.operation_id});
      if (input.name !== 'dock_action_run') return answer({path,reconnected:existsSync(${JSON.stringify(reconnect)})});
      if (!['rejected', 'refused-pending-read'].includes(operationID))
        appendFileSync(${JSON.stringify(effects)}, JSON.stringify({path,operationID})+'\\n');
      if (operationID === 'dead') return process.exit(0);
      if (['partial', 'committed', 'rejected'].includes(operationID)) {
        receipts.set(operationID, operationID === 'committed' ? step(operationID,'completed')
          : operationID === 'rejected' ? step(operationID,'not_applied') : step(operationID,'check_required','partial_effect'));
        return process.send({id,error:'LOGINOM_RUNTIME_FAILED'});
      }
      const refused=operationID==='refused-pending-read';
      const verdict=step(operationID,refused?'not_applied':'completed');
      if (refused) verdict.persistence='step_unsaved';
      const result={saved:!refused,_meta:{loginomFields:{operationId:operationID,state:'settled',step:verdict}}};
      if (['saved-pending-read', 'saved-next-run', 'refused-pending-read'].includes(operationID)){
        readCleanupPending=true;
        return answer({...result,runtimeOwner:owner});
      }
      answer(result);
    });
  `)
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  async function activate(generation: number, identity = connection) {
    await store.stage({ ...identity, generation, revision: generation })
    await store.activate(generation)
  }
  await activate(1)
  const launch = () => launchNodeHost({ node: fixture.node, entry, root, resources, headless: true, desktopWriteOutcomes: true })
  let host = await launch()
  const check = (sessionID = "chat", operationId?: string) => host.request("loginom.write-outcome.check", { sessionID, operationId })
  const accept = (sessionID: string, writeID: string) => host.request("loginom.write-outcome.accept", { sessionID, writeID })
  const acceptedCallsFor = (sessionID: string) => [{ sessionID, messageID: "msg_current", callID: "tool-call" }]
  const checkBeforeContinue = (sessionID = "chat") => host.request("loginom.write-outcome.checkBeforeContinue", { sessionID })
  const fileBlocksContinue = { ready: false, blockingFile: { messageID: "msg_current", callID: "tool-call" } }
  const call = (run: string, name: string, args: object = {}, timeout?: number) => host.request("call", { run, name, args,
    userMessage: "msg_original", invocation: { turn: "msg_current", call: "tool-call" } }, timeout)
  const write = (operationID: string, run = "one", timeout?: number) => call(run, "dock_action_run", { action_key: "package.save_checkpoint", operation_id: operationID }, timeout)
  function runtimeOwner(reply: unknown) {
    if (reply && typeof reply === "object" && "runtimeOwner" in reply && typeof reply.runtimeOwner === "string")
      return reply.runtimeOwner
    throw new Error("Missing runtime owner for the Save")
  }
  async function prepare(run: string, session: string, path = target) {
    await host.request("acquire", { run, session })
    await host.request("scope", { run, mode: "bind", scope: { taskMessageID: "msg_original", profile: "loginom-automation" } })
    await call(run, "dock_prepare", { intent: "open_package", package_path: path })
    await host.request("tools", { run })
  }
  try {
    await host.request("connection.ready", {})
    await prepare("read-first", "save-readback")
    const savedWithPendingRead = await write("saved-pending-read", "read-first")
    expect(savedWithPendingRead).toMatchObject({
      saved: true, _meta: { loginomFields: { step: { outcome: "completed" } } },
    })
    await host.request("release", { run: "read-first" })
    await prepare("read-second", "save-readback")
    const savedNextRun = await write("saved-next-run", "read-second")
    expect(savedNextRun).toMatchObject({ saved: true })
    expect(runtimeOwner(savedNextRun)).not.toBe(runtimeOwner(savedWithPendingRead))
    const refused = await write("refused-pending-read", "read-second")
    expect(refused).toMatchObject({ saved: false, _meta: { loginomFields: { step: { outcome: "not_applied" } } } })
    await host.request("release", { run: "read-second" })
    await prepare("read-third", "save-readback")
    expect(await write("saved-after-refusal", "read-third")).toMatchObject({ saved: true })
    expect(await check("save-readback", "saved-pending-read")).toMatchObject({ status: "applied" })
    expect(await check("save-readback", "refused-pending-read")).toMatchObject({ status: "not_applied" })
    await host.request("release", { run: "read-third" })
    const readbackEffects: string[] = []
    for (const scenario of ["sync", "wait", "control", "save-as"]) {
      const path = `/fixture/packages/${scenario}.lgp`
      const firstRun = `${scenario}-first`
      const nextRun = `${scenario}-next`
      const nodeID = `${scenario}:n1`
      const saveAs = (run: string, operation_id: string, destination: string) => call(run, "dock_action_run", {
        action_key: "package.save_as", operation_id, parameters: { path: destination },
      })
      await prepare(firstRun, scenario, path)
      expect(await write(`${scenario}:s1`, firstRun)).toMatchObject({ saved: true })
      const saved = scenario === "save-as"
        ? await saveAs(firstRun, `${scenario}:s2`, path)
        : await write(`${scenario}:s2`, firstRun)
      expect(saved).toMatchObject({ saved: true })
      const node = await call(firstRun, "dock_node_apply", { operation_id: nodeID })
      if (scenario === "wait") {
        expect(node).toEqual({ state: "running" })
        expect(await call(firstRun, "dock_node_wait", { operation_id: nodeID })).toMatchObject({ state: "settled" })
      } else {
        expect(node).toMatchObject({ state: "settled" })
      }
      await host.request("release", { run: firstRun })
      await prepare(nextRun, scenario, path)
      const copyPath = "/fixture/packages/save-as-copy.lgp"
      const next = scenario === "save-as"
        ? await saveAs(nextRun, `${scenario}:s5`, copyPath)
        : await write(`${scenario}:s5`, nextRun)
      expect(next).toMatchObject({ saved: true })
      if (scenario === "save-as") expect(next).toHaveProperty("_meta.loginomFields.step.save.path", copyPath)
      expect(runtimeOwner(next) === runtimeOwner(saved)).toBe(scenario === "control")
      expect(await check(scenario, nodeID)).toMatchObject({ status: "applied", operationId: nodeID })
      await host.request("release", { run: nextRun })
      readbackEffects.push(`${scenario}:s1`, `${scenario}:s2`, nodeID, `${scenario}:s5`)
    }
    await prepare("one", "chat")
    const sourcePath = "/fixture/packages/version.lgp"
    const fingerprint = "e".repeat(64)
    const hash = "f".repeat(64)
    const recordID = createHash("sha256").update(JSON.stringify([sourcePath, hash, fingerprint])).digest("hex")
    const replacement = { action: "replace-original", confirmed: true, sourcePath, fingerprint, recordID }
    const anotherVersion = "/fixture/packages/another-version.lgp"
    async function seedCards(identity: typeof connection) {
      const chat = createHash("sha256").update("chat").digest("hex")
      const file = packageCopyJournal(join(root, "runtime"), identity, chat)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify({
        versions: { [sourcePath]: { original: target, hash, review: fingerprint }, [anotherVersion]: { original: target } },
      }))
    }
    await seedCards(connection)
    const copy = (request: object = replacement) => host.request("packageCopy", { run: "one", ...request })
    const uncertainCopy = { failure: { code: "state_check_required", data: {} } }
    expect(await copy()).toEqual(uncertainCopy)
    const copyOutcome = await check()
    if (!copyOutcome || typeof copyOutcome !== "object" || !("writeID" in copyOutcome) || typeof copyOutcome.writeID !== "string")
      throw Error("Missing package copy write ID")
    const writeID = copyOutcome.writeID
    expect(copyOutcome).toMatchObject({ status: "unknown" })
    expect(await copy({ ...replacement, sourcePath: anotherVersion })).toEqual(uncertainCopy)
    expect(await copy({ ...replacement, recordID: "0".repeat(64) })).toEqual(uncertainCopy)
    await expect(write("blocked-by-copy")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    await prepare("copy-peer", "copy-peer-chat", "/fixture/packages/unrelated-to-copy.lgp")
    expect(await write("unrelated-to-copy", "copy-peer")).toMatchObject({ saved: true })
    await host.request("release", { run: "copy-peer" })
    await host.close()
    const otherAccount = { ...connection, username: "other-user" }
    await seedCards(otherAccount)
    await activate(2, otherAccount)
    host = await launch()
    await host.request("connection.ready", {})
    await prepare("one", "chat")
    expect(await copy()).toEqual(uncertainCopy)
    expect((await readFile(copyEffects, "utf8")).trim()).toBe("replace-original")
    expect(await check()).toMatchObject({ status: "unknown", writeID })
    await host.close()
    // Older Host receipts used the generation and omitted the record ID from the retry key.
    const writeFilePath = join(root, "write-outcomes", writeID + ".json")
    const legacy = JSON.parse(await readFile(writeFilePath, "utf8"))
    delete legacy.copyScope
    legacy.copyRetryKey = createHash("sha256").update(JSON.stringify([
      "packageCopy", { action: "replace-original", confirmed: true, sourcePath, fingerprint },
    ])).digest("hex")
    await writeFile(writeFilePath, JSON.stringify(legacy))
    await activate(3, { ...connection, url: connection.url + "?testable=true" })
    host = await launch()
    await host.request("connection.ready", {})
    await prepare("one", "chat")
    expect(await check()).toMatchObject({ status: "unknown", writeID })
    expect(await copy()).toEqual({
      output: { path: replacement.sourcePath, backupPath: "/fixture/packages/backup.lgp", recordID: "d".repeat(64) },
    })
    expect(await check()).toMatchObject({ writeID, status: "applied", step: { outcome: "completed" } })
    const savedReview = "a".repeat(64)
    const unappliedReview = "b".repeat(64)
    const copyPath = "/fixture/packages/copy.lgp"
    expect(await copy({ action: "save-version", revision: savedReview })).toEqual(uncertainCopy)
    expect(await copy({ action: "check-save", revision: unappliedReview, copyPath })).toEqual(uncertainCopy)
    expect(await copy({ action: "check-save", revision: savedReview, copyPath }))
      .toEqual({ output: { kind: "saved", path: replacement.sourcePath, name: "version.lgp", recordID: "c".repeat(64) } })
    expect(await check()).toMatchObject({ status: "applied" })
    expect(await copy({ action: "save-version", revision: unappliedReview })).toEqual(uncertainCopy)
    expect(await copy({ action: "check-save", revision: unappliedReview, copyPath })).toEqual({ output: { kind: "draft" } })
    expect(await check()).toMatchObject({ status: "not_applied" })
    const manualReview = "ab".repeat(32)
    const manualFingerprint = "ef".repeat(32)
    const manualSave = { revision: manualReview, fingerprint: manualFingerprint }
    const manualSession = "ses_manual_copy"
    const manualCopy = (request: object) => host.request("packageCopy", { run: "manual", ...request })
    await prepare("manual", manualSession)
    expect(await manualCopy({ action: "save-version", ...manualSave })).toEqual(uncertainCopy)
    const manualWrite = await check(manualSession)
    expect(manualWrite).toMatchObject({ status: "unknown" })
    const postSaveJournal = packageCopyJournal(join(root, "runtime"), connection, createHash("sha256").update(manualSession).digest("hex"))
    await mkdir(dirname(postSaveJournal), { recursive: true })
    await writeFile(postSaveJournal, JSON.stringify({
      copy: { path: copyPath, original: target, review: manualReview, version: sourcePath },
      backups: {}, versions: { [sourcePath]: { original: target, hash, sourceHash: hash, review: manualReview, fingerprint } },
    }))
    await host.close()
    host = await launch()
    await host.request("connection.ready", {})
    await host.request("acquire", { run: "manual", session: manualSession })
    expect(await host.request("package-copy.status", { sessionID: manualSession, copyPath, revision: manualReview }))
      .toEqual({ kind: "pending", action: "save-version", fingerprint: manualFingerprint })
    expect(await manualCopy({ action: "check-save", revision: manualReview, copyPath })).toEqual(uncertainCopy)
    expect(await manualCopy({ action: "check-save", ...manualSave, fingerprint: hash, copyPath })).toEqual(uncertainCopy)
    expect(await manualCopy({ action: "check-save", ...manualSave, copyPath }))
      .toEqual({ output: { kind: "saved", path: sourcePath, name: "version.lgp", recordID: "c".repeat(64) } })
    expect(await check(manualSession)).toMatchObject({ ...Schema.decodeUnknownSync(Schema.Struct({ writeID: Schema.String }))(manualWrite), status: "applied" })
    await host.request("release", { run: "manual" })
    await prepare("one", "chat")
    await seedCards(connection)
    const discard = { action: "discard", revision: unappliedReview }
    expect(await copy(discard)).toEqual(uncertainCopy)
    expect(await copy(discard)).toEqual({ output: {} })
    expect(await copy({ action: "save-version", revision: "c".repeat(64) })).toEqual(uncertainCopy)
    const interruptedSave = await check()
    if (!interruptedSave || typeof interruptedSave !== "object" || !("writeID" in interruptedSave) ||
        typeof interruptedSave.writeID !== "string") throw Error("Missing interrupted save write ID")
    expect(interruptedSave).toMatchObject({ status: "unknown" })
    await expect(write("blocked-by-deletion")).rejects.toMatchObject({ message: "LOGINOM_COPY_ROLLBACK_UNCONFIRMED" })
    expect(await check()).toEqual(interruptedSave)
    for (const name of ["dock_workspace_observe", "dock_node_wait", "dock_workspace_observe"])
      expect(await call("one", name)).toMatchObject({ path: target })
    expect(await check()).toEqual(interruptedSave)
    await writeFile(rollbackReady, "occupied")
    await expect(write("blocked-by-occupied-path")).rejects.toMatchObject({
      message: "LOGINOM_COPY_ROLLBACK_PATH_OCCUPIED", details: { path: rollbackPart },
    })
    expect(await copy(discard)).toEqual({ failure: { code: "rollback_path_occupied", data: { path: rollbackPart } } })
    expect(await check()).toEqual(interruptedSave)
    await writeFile(rollbackReady, "available")
    expect(await call("one", "dock_workspace_observe")).toMatchObject({ path: target })
    expect(await check()).toEqual(interruptedSave)
    expect(await copy({ action: "open", path: copyPath })).toEqual({ output: { path: copyPath } })
    expect(await host.request("loginom.write-outcome.check", { sessionID: "chat", writeID: interruptedSave.writeID }))
      .toMatchObject({ status: "not_applied" })
    expect(await write("different-write-after-rollback")).toMatchObject({ saved: true })
    expect(await check("chat", "different-write-after-rollback")).toMatchObject({ status: "applied" })
    expect(await host.request("loginom.write-outcome.check", { sessionID: "chat", writeID: interruptedSave.writeID }))
      .toMatchObject({ status: "not_applied" })

    const begin = { intent: "open_package", package_path: target, copy_for_edit: true }
    expect(await call("one", "dock_prepare", { ...begin, operation_id: "interrupted-copy-prepare" }))
      .toEqual({ status: "AMBIGUOUS" })
    expect(await check("chat", "interrupted-copy-prepare")).toMatchObject({ status: "unknown" })
    expect(await call("one", "dock_prepare", { ...begin, operation_id: "different-copy-prepare" })).toMatchObject({ path: target })
    expect(await check("chat", "interrupted-copy-prepare")).toMatchObject({ status: "not_applied" })
    const lostWrite = await write("committed").catch((error: unknown) => error)
    await expect(write("blocked-first")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await checkBeforeContinue()).toEqual({ ready: true })
    const committed = Schema.decodeUnknownSync(WriteOutcomeResult)(await check("chat", "committed"))
    expect(committed).toMatchObject({ status: "applied", operationId: "committed",
      step: { outcome: "completed", retryAvailable: false, persistence: "saved_through", save: { path: target } } })
    if (!committed.writeID) throw Error("Missing committed write ID")
    expect(lostWrite).toMatchObject({ message: "LOGINOM_CALL_UNCERTAIN", details: {
      operationId: "committed", operationRef: createHash("sha256").update(committed.writeID).digest("hex"),
    } })
    await expect(write("rejected")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await host.request("checkStepState", { sessionID: "chat", operationId: "rejected" })).toMatchObject({
      state: "observed", retryAvailable: true, step: { outcome: "not_applied" },
    })
    expect(await check("chat", "rejected")).toMatchObject({ status: "not_applied", step: { retryAvailable: true } })
    expect(await call("one", "dock_node_apply", { operation_id: "removed-node-by-continue" })).toEqual({ state: "running" })
    expect(await checkBeforeContinue()).toEqual({ ready: true })
    expect(await check("chat", "removed-node-by-continue")).toMatchObject({ status: "released",
      step: { outcome: "released", reason: "node_removed", retryAvailable: false } })
    expect(await call("one", "dock_node_apply", { operation_id: "removed-node" })).toEqual({ state: "running" })
    await expect(write("blocked-before-removal-check")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    const release = await host.request("checkStepState", { sessionID: "chat", operationId: "removed-node" })
    expect(release).toMatchObject({ state: "observed", retryAvailable: false,
      step: { outcome: "released", reason: "node_removed", retryAvailable: false } })
    expect(await check("chat", "removed-node")).toMatchObject({ status: "released",
      step: { outcome: "released", reason: "node_removed", retryAvailable: false } })
    expect(await write("save-after-node-removal")).toMatchObject({ saved: true })
    expect(await call("one", "dock_node_apply", { operation_id: "removed-node-by-inspect" })).toEqual({ state: "running" })
    await call("one", "dock_operation_inspect", { operation_id: "different-inspect" })
    await expect(write("blocked-after-different-inspect")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await call("one", "dock_operation_inspect", { operation_id: "removed-node-by-inspect" }))
      .toMatchObject({
        structuredContent: { output: { state: "resolved", cleanup_confirmed: true } },
        _meta: { loginomFields: { step: { outcome: "released", reason: "node_removed" } } },
      })
    expect(await write("save-after-removal-inspect")).toMatchObject({ saved: true })
    const cancelWizard = (operation_id: string) => call("one", "dock_operation_recover", {
      operation_id, strategy: "abandon_operation", recovery_operation_id: "recover",
    })
    expect(await call("one", "dock_node_apply", { operation_id: "apply" })).toEqual({ state: "running" })
    expect(await cancelWizard("apply")).toMatchObject({ structuredContent: { output: { resolution: "released_after_proof" } } })
    const continued = await checkBeforeContinue()
    const savedAfterCancel = await write("save-after-cancel-check").catch((error: unknown) => error)
    expect({ continued, savedAfterCancel }).toMatchObject({ continued: { ready: true }, savedAfterCancel: { saved: true } })
    expect(await call("one", "dock_node_apply", { operation_id: "cancelled-wizard-direct" })).toEqual({ state: "running" })
    await cancelWizard("cancelled-wizard-direct")
    expect(await write("save-after-cancel-direct")).toMatchObject({ saved: true })
    await expect(write("partial")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await checkBeforeContinue()).toEqual(fileBlocksContinue)
    const pendingSave = await check()
    if (!pendingSave || typeof pendingSave !== "object" || !("writeID" in pendingSave) ||
        typeof pendingSave.writeID !== "string") throw Error("Missing pending Save write ID")
    expect(pendingSave).toMatchObject({ status: "unknown",
      step: { outcome: "check_required", reason: "unknown_write", retryAvailable: false } })
    expect(await copy()).toEqual(uncertainCopy)
    await prepare("relative", "other-chat", "/fixture/packages/other.lgp")
    const invalid = await call("relative", "dock_prepare", {
      intent: "open_package", copy_for_edit: true, package_path: "relative.lgp",
    })
    const refusal = Schema.decodeUnknownSync(Schema.Struct({
      isError: Schema.Literal(true), content: Schema.Array(Schema.Struct({ text: Schema.String })),
    }))(invalid)
    expect(JSON.parse(refusal.content[0].text)).toMatchObject({
      status: "NOT_APPLIED", effect_possible: false, cleanup_complete: true, prepared: false,
      error: { code: "REQUEST_REJECTED", message: expect.stringContaining("absolute") },
    })
    expect(await checkBeforeContinue("other-chat")).toEqual({ ready: true })
    await host.request("release", { run: "relative" })
    expect(await check()).toEqual(pendingSave)
    await expect(call("one", "dock_prepare", { intent: "open_package", package_path: target,
      copy_for_edit: true, operation_id: "blocked-copy-prepare" })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect((await readFile(copyEffects, "utf8")).trim().split("\n")).toEqual([
      "replace-original", "replace-original",
      "save-version", "check-save", "save-version", "check-save", "save-version", "check-save",
      "discard", "discard", "save-version", "open",
    ])
    await writeFile(reconnect, "online")
    await host.request("connection.ready", {})
    expect(await call("one", "dock_workspace_observe")).toEqual({ path: target, reconnected: true })
    expect(await check()).toMatchObject({ status: "unknown", writeID: pendingSave.writeID,
      step: { outcome: "check_required", reason: "partial_effect", retryAvailable: false } })
    expect(await host.request("checkStepState", { sessionID: "chat", operationId: "partial" })).toMatchObject({
      state: "observed", retryAvailable: false, step: { outcome: "check_required", reason: "partial_effect" },
    })
    await expect(write("partial")).rejects.toMatchObject({ message: "LOGINOM_CALL_UNCERTAIN", details: { reason: expect.stringContaining("Прочитайте") } })
    await prepare("peer", "another-chat")
    const foreign = await write("blocked-other-chat", "peer").catch((error: unknown) => error)
    // D41 (function 7): the blocked call names its own operation (never the other conversation's write), so its card
    // asks by call and offers to clear the blocking write.
    expect(foreign).toMatchObject({ message: "LOGINOM_CALL_UNCERTAIN", details: { operationId: "blocked-other-chat", blocked: true } })
    expect(foreign).not.toHaveProperty("details.operationRef")
    expect(await check("another-chat")).toEqual({ status: "unknown" })
    expect(await checkBeforeContinue("another-chat")).toEqual({ ready: true })
    await prepare("other", "third-chat", "/fixture/packages/different.lgp")
    expect(await write("unrelated", "other")).toMatchObject({ saved: true })
    await expect(write("undelivered", "other", 2_000)).rejects.toThrow("LOGINOM_HOST_TIMEOUT")
    expect(await readFile(droppedReply, "utf8")).toBe("reply dropped after dispatch")

    const controlPath = "/fixture/packages/control.lgp"
    await prepare("control", "control-chat", controlPath)
    expect(await call("control", "dock_node_apply", { operation_id: "apply" })).toMatchObject({ state: "running" })
    for (const name of ["dock_node_stop", "dock_node_cancel"]) {
      await expect(call("control", name, { operation_id: "unrelated" })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      expect(await call("control", name, { operation_id: "apply" })).toMatchObject({ control: name, id: "apply" })
    }
    const abandon = { strategy: "abandon_operation", recovery_operation_id: "recover" }
    await expect(call("control", "dock_operation_recover", { ...abandon, operation_id: "unrelated" }))
      .rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await call("control", "dock_operation_recover", { ...abandon, operation_id: "apply" }))
      .toMatchObject({ control: "dock_operation_recover", id: "apply" })
    await expect(write("blocked-after-control", "control")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")

    await expect(write("dead", "other")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await check("third-chat", "dead")).toMatchObject({ status: "unknown", readback: "unavailable" })
    await host.request("release", { run: "other" })
    await prepare("replacement", "third-chat", "/fixture/packages/different.lgp")
    await expect(call("replacement", "dock_node_cancel", { operation_id: "dead" })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    await expect(write("blocked-replacement", "replacement")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    const sessionID = "ses_restart_save"
    await prepare("restart-save", sessionID, restartPath)
    const lostSave = await write("restart-save", "restart-save").catch((error: unknown) => error)
    expect(lostSave).toMatchObject({ message: "LOGINOM_CALL_UNCERTAIN" })
    if (!(lostSave instanceof Error)) throw new Error("Expected the Save to lose its reply")
    expect(await check(sessionID)).toMatchObject({ status: "unknown" })
    expect(await checkBeforeContinue(sessionID)).toEqual(fileBlocksContinue)
    const work = await host.request("work.recovery", { sessionID })
    const cli = Bun.spawn([process.execPath, "--eval", `
      import { RunProduct } from "./src/run/product"
      const [sessionID, directory, work, error] = process.argv.slice(1)
      const outcome = RunProduct.outcome()
      outcome.observe({
        id: "tool-call", sessionID, tool: "loginom_dock_action_run",
        state: { status: "error", input: { action_key: "package.save_checkpoint", operation_id: "restart-save" }, error },
      })
      const verdict = await RunProduct.finish({
        client: { rpc: { call: async () => ({ output: JSON.parse(work) }) } },
        sessionID, location: { directory }, signal: new AbortController().signal,
      }, outcome, undefined)
      console.log(JSON.stringify(verdict.errors.map(({ type }) => type)))
      process.exitCode = verdict.exit
    `, sessionID, directory, JSON.stringify(work), lostSave.message], {
      cwd: join(import.meta.dir, "../../cli"),
      stdout: "pipe",
      stderr: "pipe",
    })
    const [exit, output, errors] = await Promise.all([
      cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text(),
    ])
    expect({ work, exit, output: output.trim(), errors }).toEqual({
      work: { unsettledWork: true },
      exit: 4,
      output: '["LOGINOM_RECOVERY_REQUIRED"]',
      errors: "",
    })
    expect(await host.request("work.recovery", { sessionID: "ses_unrelated" })).toEqual({ unsettledWork: false })
    await prepare("restart-replaced", "restart-replaced-chat", replacedPath)
    await expect(write("restart-replaced", "restart-replaced")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    await prepare("restart-foreign", "restart-foreign-chat", foreignPath)
    await expect(write("restart-foreign", "restart-foreign")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    await prepare("restart-edited", "restart-edited-chat", editedPath)
    await expect(write("restart-edited", "restart-edited")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    for (const [operation, path, replacement] of [
      ["restart-extra-module", extraModulePath, extraModuleCopy],
      ["restart-changed-module", changedModulePath, changedModuleCopy],
      ["restart-missing-module", missingModulePath, expectedCopy],
    ] as const) {
      await prepare(operation, `${operation}-chat`, path)
      await expect(write(operation, operation)).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      expect(await readFile(savedCopies[path])).toEqual(replacement)
    }
    expect(await readFile(savedCopies[restartPath])).toEqual(expectedMultiCopy)
    expect(await readFile(savedCopies[foreignPath])).toEqual(foreignCopy)
    expect(await readFile(savedCopies[editedPath])).toEqual(editedCopy)
    for (const { operation, requested, copyFile } of copyPreparations) {
      await prepare(operation, operation, requested)
      await expect(call(operation, "dock_prepare", {
        intent: "open_package", package_path: requested, copy_for_edit: true, operation_id: operation,
      })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      expect(await readFile(copyFile)).toEqual(expectedCopy)
    }
    await host.close()
    expect(await host.exited).toEqual({ code: 0, signal: null })
    await writeFile(copyPreparations[1].copyFile, "changed after publishing")
    await writeFile(copyPreparations[4].copyFile, "changed before journal commit")
    await writeFile(savedCopies[replacedPath], "replacement from another session")
    host = await launch()
    await host.request("connection.ready", {})
    expect(await checkBeforeContinue("published-copy")).toEqual({ ready: true })
    expect(await check("published-copy", "published-copy")).toMatchObject({ status: "applied" })
    expect(await checkBeforeContinue("alias-copy")).toEqual({ ready: true })
    expect(await check("alias-copy", "alias-copy")).toMatchObject({ status: "applied" })
    const q3 = copyPreparations[0]
    const q3Session = q3.operation
    const copyCall = (operation_id: string) => call("q3", "dock_prepare", {
      intent: "open_package", package_path: q3.original, copy_for_edit: true, operation_id,
    })
    await prepare("q3", q3Session, q3.original)
    await expect(copyCall("second-copy")).rejects.toMatchObject({
      message: "LOGINOM_CALL_UNCERTAIN", details: { operationId: "second-copy" },
    })
    const q3Outcome = Schema.decodeUnknownSync(WriteOutcomeResult)(await check(q3Session, "second-copy"))
    expect(q3Outcome).toMatchObject({ status: "unknown", acceptAvailable: true, step: { retryAvailable: false } })
    if (!q3Outcome.writeID) throw Error("Missing second copy write reference")
    expect(await host.request("loginom.write-outcome.check", { sessionID: q3Session, callID: "tool-call" }))
      .toMatchObject({ status: "unknown", writeID: q3Outcome.writeID, acceptAvailable: true })
    const first = await check(q3Session, q3.operation)
    expect(first).toMatchObject({ status: "applied" })
    expect(first).not.toMatchObject({ writeID: q3Outcome.writeID })
    expect(await checkBeforeContinue(q3Session)).toEqual(fileBlocksContinue)
    await expect(copyCall("q3-blocked")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect(await accept(q3Session, q3Outcome.writeID)).toMatchObject({
      status: "resolved_by_user", step: { outcome: "check_required", persistence: "unknown" },
    })
    const q3Record = JSON.parse(await readFile(join(root, "write-outcomes", q3Outcome.writeID + ".json"), "utf8"))
    expect(q3Record.acceptedTargets).toEqual([q3.copy, q3.original].map((path) => ({
      path, file: { sha256: createHash("sha256").update(expectedCopy).digest("hex"),
        size: expectedCopy.length, time: Date.parse("2026-12-02T00:00:00.000Z") },
    })))
    expect(await checkBeforeContinue(q3Session)).toEqual({ ready: true, resolvedCopyByUser: true, acceptedCalls: acceptedCallsFor(q3Session) })
    const q3Journal = packageCopyJournal(join(root, "runtime"), connection, createHash("sha256").update(q3Session).digest("hex"))
    const oldBackup = "/fixture/old-rollback-backup.lgp"
    const backupID = "7".repeat(64)
    const journal = JSON.parse(await readFile(q3Journal, "utf8"))
    await writeFile(q3Journal, JSON.stringify({
      ...journal,
      backups: { [oldBackup]: { original: q3.copy, recordID: backupID, restored: true } },
    }))
    const beforeReplay = await readFile(q3.copyFile)
    expect(await host.request("packageCopy", {
      run: "q3", action: "restore-previous", backupPath: oldBackup, recordID: backupID,
    })).toEqual({ output: { path: q3.copy } })
    expect(await readFile(q3.copyFile)).toEqual(beforeReplay)
    await host.request("release", { run: "q3" })
    await host.close()
    host = await launch()
    await host.request("connection.ready", {})
    expect(await check(q3Session, "second-copy")).toMatchObject({ status: "resolved_by_user" })
    await prepare("q3", q3Session, q3.copy)
    await writeFile(q3.copyFile, "external edit after replay and restart")
    const afterReplay = await write("accepted-next-copy-after-replayed-restore", "q3").catch((error: unknown) => error)
    expect({ afterReplay, contents: await readFile(q3.copyFile, "utf8") }).toMatchObject({
      afterReplay: {
        message: "LOGINOM_ACCEPTED_FILE_CHANGED",
        details: { fileConflict: { writeID: q3Outcome.writeID, contents: "copy" } },
      },
      contents: "external edit after replay and restart",
    })
    await writeFile(q3.copyFile, beforeReplay)
    expect(await call("q3", "dock_node_apply", { operation_id: "edit-accepted-copy" })).toMatchObject({
      state: "settled", _meta: { loginomFields: { step: { persistence: "step_unsaved" } } },
    })
    expect(await check(q3Session, "edit-accepted-copy")).toMatchObject({ status: "applied" })
    await writeFile(q3.copyFile, "external edit after node change")
    await expect(write("accepted-next-copy-after-edit", "q3")).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
    expect(await readFile(q3.copyFile, "utf8")).toBe("external edit after node change")
    await call("q3", "dock_prepare", { intent: "open_package", package_path: q3.original })
    await writeFile(q3.copyFile, "manually changed copy")
    await expect(copyCall("q3-copy-changed")).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
    await writeFile(q3.copyFile, expectedCopy)
    await rm(q3.sourceFile)
    await expect(copyCall("q3-original-removed")).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
    expect(await accept(q3Session, q3Outcome.writeID)).toMatchObject({ status: "resolved_by_user" })
    await writeFile(q3.sourceFile, expectedCopy)
    await expect(copyCall("q3-original-returned")).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
    await rm(q3.sourceFile)
    expect(await copyCall("q3-next")).toMatchObject({ path: q3.copy })
    expect(await checkBeforeContinue(q3Session)).toEqual({ ready: true, acceptedCalls: acceptedCallsFor(q3Session) })
    expect(await check(q3Session, "second-copy")).toMatchObject({ status: "resolved_by_user", acceptAvailable: true })
    await writeFile(q3.sourceFile, expectedCopy)
    await host.request("release", { run: "q3" })
    expect(await checkBeforeContinue("unsized-copy")).toEqual({ ready: true })
    expect(await check("unsized-copy", "unsized-copy")).toMatchObject({ status: "applied" })
    expect(await checkBeforeContinue("pending-copy")).toEqual({ ready: true })
    expect(await check("pending-copy", "pending-copy")).toMatchObject({ status: "applied" })
    for (const { operation, journal, baseline, status } of finalizingCopies) {
      const { pending } = JSON.parse(await readFile(journal, "utf8"))
      expect(pending).toMatchObject({ action: "begin", input: { operationId: operation } })
      const before = pending.next.copy
      const continued = await checkBeforeContinue(operation)
      const finalized = JSON.parse(await readFile(journal, "utf8"))
      expect(finalized).not.toHaveProperty("pending")
      expect(finalized.copy).toEqual({ ...before, baseline: baseline ?? before.baseline })
      const outcome = JSON.parse(await readFile(join(root, "write-outcomes", before.beginWriteID + ".json"), "utf8"))
      expect(outcome).toMatchObject({ status })
      expect(continued).toEqual(status === "applied" ? { ready: true } : fileBlocksContinue)
    }
    for (const operation of ["changed-copy", "unbound-copy", "pending-changed-copy", "pending-unbound-copy", "pending-stage-copy"]) {
      expect(await checkBeforeContinue(operation)).toEqual(fileBlocksContinue)
      expect(await check(operation, operation)).toMatchObject({ status: "unknown" })
    }
    for (const item of copyPreparations.filter(({operation}) => operation === "changed-copy" || operation === "pending-changed-copy")) {
      const session = item.operation
      const checked = Schema.decodeUnknownSync(WriteOutcomeResult)(await check(session, session))
      expect(checked).toMatchObject({ status: "unknown", acceptAvailable: true })
      if (!checked.writeID) throw Error("Missing changed publication reference")
      const pending = session === "pending-changed-copy"
      const run = "other-" + session
      await prepare(run, run, item.original)
      await expect(write("blocked-publication", run)).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      const before = await readFile(item.copyFile)
      if (pending) {
        await rm(item.sourceFile)
        await writeFile(unsizedReadback, item.copy)
      } else {
        await writeFile(replaceDuringReadback, item.copy)
      }

      expect(await accept(session, checked.writeID)).toMatchObject({
        status: "resolved_by_user", step: { outcome: "check_required", persistence: "unknown" },
      })
      const record = JSON.parse(await readFile(join(root, "write-outcomes", checked.writeID + ".json"), "utf8"))
      expect(record.acceptedTargets).toEqual([
        { path: item.copy, file: { sha256: createHash("sha256").update(before).digest("hex"),
          size: before.length, time: Date.parse("2026-12-02T00:00:00.000Z") } },
        { path: item.original, file: pending ? { missing: true } : {
          sha256: createHash("sha256").update(expectedCopy).digest("hex"),
          size: expectedCopy.length, time: Date.parse("2026-12-02T00:00:00.000Z") } },
      ])
      expect(await checkBeforeContinue(session)).toEqual({ ready: true, resolvedCopyByUser: true, acceptedCalls: acceptedCallsFor(session) })

      if (pending) {
        await writeFile(item.sourceFile, expectedCopy)
      } else {
        await writeFile(replaceDuringReadback, "")
        expect(await readFile(item.copyFile)).not.toEqual(before)
      }
      const effectsBefore = await readFile(effects)
      const foreignConflict = await write("accepted-next-publication-changed", run).catch((error: unknown) => error)
      expect(foreignConflict).toMatchObject({ message: "LOGINOM_ACCEPTED_FILE_CHANGED" })
      expect(foreignConflict).not.toHaveProperty("details.fileConflict")
      expect(await readFile(effects)).toEqual(effectsBefore)
      if (pending) {
        await rm(item.sourceFile)
        await prepare("reuse", session, item.original)
        expect(await call("reuse", "dock_prepare", {
          intent: "open_package", package_path: item.original, copy_for_edit: true, operation_id: "reuse-accepted-publication",
        })).toMatchObject({ path: item.copy })
        await host.request("release", { run: "reuse" })
        await writeFile(item.sourceFile, expectedCopy)
        await writeFile(unsizedReadback, "")
      } else {
        await writeFile(item.copyFile, before)
        expect(await write("accepted-next-publication", run)).toMatchObject({ saved: true })
        await call(run, "dock_prepare", { intent: "open_package", package_path: item.copy })
        await writeFile(item.copyFile, "external copy change after saving original")
        await expect(write("accepted-next-publication-external", run)).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
        expect(await readFile(item.copyFile, "utf8")).toBe("external copy change after saving original")
        await writeFile(item.copyFile, before)
        expect(await write("accepted-next-publication-copy", run)).toMatchObject({ saved: true })
        await writeFile(item.copyFile, before)
        await writeFile(item.sourceFile, expectedCopy)
      }
      expect(await check(session, session)).toMatchObject({ status: "resolved_by_user", acceptAvailable: pending })
      await host.request("release", { run })
    }
    expect(await readFile(copyPreparations[0].copyFile)).toEqual(expectedCopy)
    expect(await readFile(copyPreparations[1].copyFile, "utf8")).toBe("changed after publishing")
    for (const { sourceFile } of copyPreparations) expect(await readFile(sourceFile)).toEqual(expectedCopy)
    expect((await readFile(publications, "utf8")).trim().split("\n")).toEqual(copyPreparations.map(item => item.operation))
    const concurrentCopy = Buffer.from(expectedMultiCopy)
    concurrentCopy.writeUInt8(concurrentCopy.readUInt8(0) ^ 0xff, 0)
    for (const unsized of [true, false]) {
      await writeFile(unsizedReadback, unsized ? restartPath : "")
      await writeFile(replaceDuringReadback, "replace")
      const raced = await check(sessionID, "restart-save")
      expect(await readFile(savedCopies[restartPath])).toEqual(concurrentCopy)
      expect(raced).toMatchObject({ status: "unknown", readback: "observed", step: { retryAvailable: false } })
      expect(await checkBeforeContinue(sessionID)).toEqual(fileBlocksContinue)
      await writeFile(replaceDuringReadback, "")
      await writeFile(savedCopies[restartPath], expectedMultiCopy)
      expect(await check(sessionID, "restart-save")).toMatchObject({ status: "unknown", readback: "observed" })
    }
    expect(await checkBeforeContinue("restart-replaced-chat")).toEqual(fileBlocksContinue)
    expect(await check("restart-replaced-chat", "restart-replaced")).toMatchObject({
      status: "unknown", readback: "changed",
    })
    for (const operation of [
      "restart-foreign", "restart-edited", "restart-extra-module", "restart-changed-module", "restart-missing-module",
    ]) {
      expect(await checkBeforeContinue(`${operation}-chat`)).toEqual(fileBlocksContinue)
      expect(await check(`${operation}-chat`, operation)).toMatchObject({ status: "unknown", readback: "changed" })
    }
    expect(await checkBeforeContinue()).toEqual(fileBlocksContinue)
    expect(await check()).toMatchObject({ status: "unknown", writeID: expect.any(String), readback: "changed" })
    expect(await check("chat", "committed")).toMatchObject({ status: "applied", step: { outcome: "completed", save: { path: target } } })
    expect(await check("chat", "removed-node")).toMatchObject({ status: "released", step: { reason: "node_removed" } })
    expect(await check("chat", "removed-node-by-inspect")).toMatchObject({ status: "released", step: { reason: "node_removed" } })
    expect(await check("chat", "apply")).toMatchObject({ status: "released",
      step: { reason: "partial_effect", retryAvailable: false, persistence: "unknown", save: null } })
    expect(await check("third-chat", "undelivered")).toMatchObject({ status: "applied", step: { outcome: "completed", persistence: "saved_through" } })
    await prepare("one", "chat")
    expect(await call("one", "dock_workspace_observe")).toEqual({ path: target, reconnected: true })
    await expect(write("blocked-restart")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    expect((await readFile(effects, "utf8")).trim().split("\n").map((line) => JSON.parse(line).operationID))
      .toEqual(["saved-pending-read", "saved-next-run", "saved-after-refusal", ...readbackEffects,
        "unrelated-to-copy", "different-write-after-rollback", "committed", "save-after-node-removal", "save-after-removal-inspect",
        "save-after-cancel-check", "save-after-cancel-direct",
        "partial", "unrelated", "undelivered", "dead", "restart-save", "restart-replaced",
        "restart-foreign", "restart-edited", "restart-extra-module", "restart-changed-module", "restart-missing-module", "accepted-next-publication", "accepted-next-publication-copy"])
    await writeFile(holdReadback, "")
    async function waitForReadbackMarker(file: string) {
      const deadline = AbortSignal.timeout(5_000)
      while (!(await Bun.file(file).exists())) {
        deadline.throwIfAborted()
        await Bun.sleep(20)
      }
    }
    const controller = new AbortController()
    const pending = host.request("loginom.write-outcome.checkBeforeContinue", { sessionID: "restart-replaced-chat" }, 10_000, controller.signal)
      .catch((error: unknown) => error)
    await waitForReadbackMarker(readbackStarted)
    controller.abort(Error("Check cancelled"))
    expect(await pending).toMatchObject({ message: "Check cancelled" })
    await waitForReadbackMarker(readbackClosed)
    await rm(holdReadback)
    await writeFile(savedCopies[replacedPath], "previous saved copy")
    expect(await check("restart-replaced-chat", "restart-replaced"))
      .toMatchObject({ status: "unknown", readback: "unchanged", step: { retryAvailable: false } })
    expect(await checkBeforeContinue("restart-replaced-chat")).toEqual(fileBlocksContinue)
    await writeFile(unsizedReadback, missingModulePath)
    await writeFile(savedCopies[missingModulePath], "previous saved copy")
    expect(await check("restart-missing-module-chat", "restart-missing-module"))
      .toMatchObject({ status: "unknown", readback: "unchanged", step: { retryAvailable: false } })
    const accepts = new Map<string, string>()
    const decodeCheck = Schema.decodeUnknownSync(WriteOutcomeResult)
    for (const { id, path, file } of acceptanceCases) {
      await writeFile(unsizedReadback, id.endsWith("-unsized") ? path : "")
      await prepare(id, id, path)
      await expect(write(id, id)).rejects.toMatchObject({ message: "LOGINOM_CALL_UNCERTAIN", details: { operationId: id } })
      expect(await readFile(file)).toEqual(expectedCopy)
      await host.request("release", { run: id })
      if (id.startsWith("restart-")) {
        await host.close()
        host = await launch()
        await host.request("connection.ready", {})
      } else if (id.startsWith("replaced-")) {
        await prepare("replacement-" + id, id, path)
        await host.request("release", { run: "replacement-" + id })
      }

      const result = decodeCheck(await check(id, id))
      expect(result).toMatchObject({ status: "unknown", acceptAvailable: true, step: { retryAvailable: false } })
      if (!result.writeID) throw Error("Missing journal reference")
      expect(await host.request("loginom.write-outcome.check", { sessionID: id, callID: "tool-call" }))
        .toMatchObject({ status: "unknown", writeID: result.writeID, operationId: id, acceptAvailable: true })
      accepts.set(id, result.writeID)
      expect(await checkBeforeContinue(id)).toEqual(fileBlocksContinue)
      expect(await accept("other-chat", result.writeID)).toEqual({ status: "unknown" })
      await prepare("peer-" + id, "peer-" + id, path)
      await expect(write("blocked-before-accept-" + id, "peer-" + id)).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      await host.request("release", { run: "peer-" + id })
      expect(await accept(id, result.writeID)).toMatchObject({
        status: "resolved_by_user", step: { outcome: "check_required", persistence: "unknown", retryAvailable: false },
      })
      expect(await checkBeforeContinue(id)).toEqual({ ready: true, resolvedByUser: true, acceptedCalls: acceptedCallsFor(id) })
      const record = JSON.parse(await readFile(join(root, "write-outcomes", result.writeID + ".json"), "utf8"))
      expect(record.acceptedTargets).toEqual([{ path, file: {
        sha256: createHash("sha256").update(expectedCopy).digest("hex"),
        size: expectedCopy.length,
        time: Date.parse("2026-12-02T00:00:00.000Z"),
      } }])
      expect(await readFile(file)).toEqual(expectedCopy)
    }

    await host.close()
    host = await launch()
    await host.request("connection.ready", {})
    for (const { id, path, file } of acceptanceCases) {
      await writeFile(unsizedReadback, id.endsWith("-unsized") ? path : "")
      expect(await check(id, id)).toMatchObject({ status: "resolved_by_user", acceptAvailable: true })
      expect(await checkBeforeContinue(id)).toEqual({ ready: true, resolvedByUser: true, acceptedCalls: acceptedCallsFor(id) })
      const run = "after-" + id
      await prepare(run, id.startsWith("replaced-") ? id : run, path)
      if (id === "replaced-sized") {
        await writeFile(file, "external changes after acceptance")
        const destinationBefore = await readFile(alternateFile)
        await expect(call(run, "dock_action_run", {
          action_key: "package.save_as", operation_id: "accepted-next-save-as", parameters: { path: alternatePath },
        })).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
        expect(await readFile(file, "utf8")).toBe("external changes after acceptance")
        expect(await readFile(alternateFile)).toEqual(destinationBefore)
        await writeFile(file, expectedCopy)
        expect(await call(run, "dock_action_run", {
          action_key: "package.save_as", operation_id: "accepted-next-save-as", parameters: { path: alternatePath },
        })).toMatchObject({ saved: true })
        expect(await readFile(alternateFile, "utf8")).toBe("new saved contents")
        await host.request("release", { run })
        await host.close()
        host = await launch()
        await host.request("connection.ready", {})
        expect(await checkBeforeContinue(id)).toEqual({ ready: true, acceptedCalls: acceptedCallsFor(id) })
        expect(await host.request("loginom.write-outcome.acceptedCalls", { sessionID: id }))
          .toEqual({ acceptedCalls: acceptedCallsFor(id) })
        await prepare(run, id, path)
        await writeFile(file, "external changes after saving to the alternate path")
        await expect(write("accepted-next-reject-source", run)).rejects.toThrow("LOGINOM_ACCEPTED_FILE_CHANGED")
        expect(await readFile(file, "utf8")).toBe("external changes after saving to the alternate path")
        await writeFile(file, expectedCopy)
      }
      if (id === "replaced-unsized") {
        await expect(call(run, "dock_action_run", {
          action_key: "package.save_as", operation_id: "uncertain-after-accept", parameters: { path: alternatePath },
        })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
        expect(await checkBeforeContinue(id)).toEqual({ ready: true, acceptedCalls: acceptedCallsFor(id) })
        expect(await check(id, "uncertain-after-accept")).toMatchObject({ status: "not_applied" })
      }
      const fromPeer = id === "restart-peer"
      const legacy = id === "restart-unsized" || fromPeer
      const peer = "peer-saves-after-legacy-acceptance"
      const beforeConflict = Date.now()
      if (id.startsWith("restart-")) {
        const modified = Buffer.from(expectedCopy)
        modified[0] ^= 0xff
        await writeFile(file, modified)
        await expect(write("accepted-next-rejected-" + id, run)).rejects.toMatchObject({
          message: "LOGINOM_ACCEPTED_FILE_CHANGED",
          details: { reason: expect.stringContaining("Файл изменился после принятия") },
        })
        expect(await readFile(file)).toEqual(modified)
        const writeID = accepts.get(id)
        if (!writeID) throw Error("Missing acceptance reference")
        const conflict = { messageID: "msg_file_conflict", callID: "tool-call" }
        expect(await host.request("loginom.write-outcome.accept", { sessionID: id, writeID, ...(!legacy && { conflict }) }))
          .toMatchObject({ status: "resolved_by_user", acceptAvailable: true })

        await host.request("release", { run })
        await host.close()
        host = await launch()
        await host.request("connection.ready", {})
        expect(await host.request("loginom.write-outcome.acceptedCalls", { sessionID: id })).toEqual({
          acceptedCalls: [
            { sessionID: id, messageID: "msg_current", callID: "tool-call" },
            ...(!legacy ? [{ sessionID: id, ...conflict }] : []),
          ],
        })
        expect(await host.request("loginom.write-outcome.acceptedCalls", { sessionID: "different-chat" }))
          .toEqual({ acceptedCalls: [] })
        await prepare(run, fromPeer ? peer : id, path)
      }
      const beforeSave = Date.now()
      const saved = fromPeer
        ? await host.request("call", {
            run, name: "dock_action_run", userMessage: "msg_peer_request",
            args: { action_key: "package.save_checkpoint", operation_id: "accepted-next-peer-save" },
            invocation: { turn: "msg_peer_save", call: "tool-call-peer" },
          })
        : await write("accepted-next-" + id, run)
      expect(saved).toMatchObject({ saved: true })
      expect(await readFile(file, "utf8")).toBe("new saved contents")
      expect(await checkBeforeContinue(id)).toEqual({
        ready: true,
        acceptedCalls: id === "restart-sized"
          ? [...acceptedCallsFor(id), { sessionID: id, messageID: "msg_file_conflict", callID: "tool-call" }]
          : acceptedCallsFor(id),
      })
      expect(await check(id, id)).toMatchObject({ status: "resolved_by_user", acceptAvailable: false })
      if (legacy) {
        const writeID = accepts.get(id)
        if (!writeID) throw Error("Missing acceptance reference")
        await expect(accept(id, writeID)).rejects.toThrow("LOGINOM_CALL_BUSY")
        const snapshot = await host.request("loginom.write-outcome.acceptedCalls", { sessionID: id })
        expect(snapshot).toEqual({
          acceptedCalls: acceptedCallsFor(id),
          confirmedAcceptances: [{
            writeID,
            acceptedAt: expect.any(Number),
            ...(fromPeer ? { otherSession: true } : { messageID: "msg_current", callID: "tool-call" }),
          }],
        })
        if (fromPeer) expect(await host.request("loginom.write-outcome.acceptedCalls", { sessionID: peer }))
          .toEqual({ acceptedCalls: [] })
        const evidence = Schema.decodeUnknownSync(WriteAcceptances)(snapshot)
        const confirmed = evidence.confirmedAcceptances?.[0]
        if (!confirmed) throw Error("Expected the Save to confirm the legacy acceptance")
        expect(confirmed.acceptedAt).toBeGreaterThanOrEqual(beforeConflict)
        expect(confirmed.acceptedAt).toBeLessThan(beforeSave)
      }
      expect(await write("accepted-next-again-" + id, run)).toMatchObject({ saved: true })
      await host.request("release", { run })
    }
    await rm(readbackStarted)
    await rm(readbackClosed)
    await writeFile(holdClose, "")
    await writeFile(holdReadback, "")
    const shutdownController = new AbortController()
    const shutdownReadback = host.request("loginom.write-outcome.checkBeforeContinue", { sessionID: "restart-replaced-chat" }, 10_000, shutdownController.signal)
      .catch((error: unknown) => error)
    await waitForReadbackMarker(readbackStarted)
    shutdownController.abort(Error("Check cancelled"))
    expect(await shutdownReadback).toMatchObject({ message: "Check cancelled" })
    await waitForReadbackMarker(readbackClosing)
    // Keep the Runtime's Close in flight until the Host has begun its own shutdown.
    void host.close()
    await expect(host.request("connection.status", {})).rejects.toThrow("LOGINOM_HOST_CLOSED")
  } finally {
    await writeFile(finishReadbackClose, "")
    await host.close()
  }
  expect(await host.exited).toEqual({ code: 0, signal: null })
}, 55_000)

test.each(["rejected", "invalid"])(
  "failed host startup confirms cleanup and exit before rejecting: %s",
  async (mode) => {
    const marker = join(fixture.directory, "startup-" + mode)
    const entry = marker + ".mjs"
    await writeFile(
      entry,
      `import {writeFileSync} from 'node:fs';
      process.on('SIGTERM', () => {});
      process.on('message', m => {
        if (m.method === 'start') {
          writeFileSync(${JSON.stringify(marker)}, String(process.pid));
          process.send({id:m.id,${mode === "rejected" ? "error:'LOGINOM_HANDSHAKE_INVALID'" : "result:{protocol:1,ready:false,pid:process.pid}"}});
        }
        if (m.method === 'close') process.send({id:m.id,result:{closed:true}},()=>process.exit(0));
      });`,
    )
    try {
      const error = await launchNodeHost({
        node: fixture.node,
        entry,
        root: fixture.directory,
        resources: fixture.directory,
        headless: true,
      }).catch((error: unknown) => error)
      expect(error).toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: true })
      const pid = Number(await readFile(marker, "utf8"))
      expect(() => process.kill(pid, 0)).toThrow()
    } finally {
      const pid = Number(await readFile(marker, "utf8"))
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
    }
  },
  15_000,
)

test("a failed host constructor is closed without masking its startup error", async () => {
  const root = join(fixture.directory, "not-a-directory")
  await writeFile(root, "blocked")
  await expect(
    launchNodeHost({ node: fixture.node, entry: fixture.entry, root, resources: fixture.directory, headless: true }),
  ).rejects.toMatchObject({
    message: "LOGINOM_HOST_REQUEST_FAILED",
    cleanupConfirmed: true,
  })
})

test("an executable that could not spawn needs no cleanup acknowledgement", async () => {
  await expect(
    launchNodeHost({
      node: join(fixture.directory, "missing-node"),
      entry: fixture.entry,
      root: fixture.directory,
      resources: fixture.directory,
      headless: true,
    }),
  ).rejects.toMatchObject({ cleanupConfirmed: true })
})

test("bundled Node host handshakes without Electron, manages its profile and closes completely", async () => {
  const host = await launchNodeHost({
    node: fixture.node,
    entry: fixture.entry,
    root: join(fixture.directory, "profile"),
    resources: join(fixture.directory, "absent-runtime"),
    headless: true,
    environment: { ...process.env, OPENAI_API_KEY: "must-not-be-forwarded" },
  })
  try {
    expect(host.alive).toBe(true)
    expect(await host.request("connection.status", {})).toMatchObject({ state: "unconfigured", generation: 0 })
    expect(await host.request("work.recovery", { sessionID: "ses_missing" })).toEqual({ unsettledWork: false })
    expect(await host.request("connection.probe", {})).toEqual({ reachable: false })
    expect(await host.request("window.show", { sessionID: "ses_missing" })).toBe("no-window")
    expect(await host.request("window.panel", { sessionID: "ses_missing", panel: { state: "work", title: "Working", done: [] } })).toBe(false)
    expect(await host.request("window.place", { sessionID: "ses_missing", bounds: { x: 10, y: -20, width: 800, height: 600 } })).toBe("no-window")
    // Await IPC directly: the Bun rejection matcher can stall the Windows message loop.
    const dashboardError = await host
      .request("dashboard.read", {
        origin: "http://example.test",
        generation: 1,
        binding: {
          packagePath: "/user/example.lgp",
          workflowGuid: "11111111-1111-4111-8111-111111111111",
          nodeGuid: "22222222-2222-4222-8222-222222222222",
        },
      })
      .catch((error: Error) => error.message)
    expect(dashboardError).toBe("LOGINOM_GENERATION_UNAVAILABLE")
    const error = await host
      .request("connection.check", { apiKey: "private-sentinel" })
      .catch((error: Error) => error.message)
    expect(error).not.toContain("private-sentinel")
    expect(error).toBe("LOGINOM_CANDIDATE_INVALID")
    expect(await host.request("acquire", { run: "test", session: "chat" })).toEqual({ generation: 0 })
    expect(await host.request("release", { run: "test" })).toBe(true)
    expect(await host.request("windows.list", {})).toEqual([])
  } finally {
    await host.close()
  }
  expect(host.alive).toBe(false)
  expect(await host.exited).toEqual({ code: 0, signal: null })
  await expect(host.request("connection.status", {})).rejects.toThrow("LOGINOM_HOST_CLOSED")
}, 15_000)

test("the Node Host checks live Loginom directly with an environment proxy", async () => {
  const directory = await mkdtemp(join(fixture.directory, "connection-probe-"))
  const root = join(directory, "profile")
  const resources = join(directory, "resources")
  let status = 200
  const requests: { method: string; path: string; authorization: string | null; cookie: string | null }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        cookie: request.headers.get("cookie"),
      })
      if (new URL(request.url).pathname === "/app") return new Response(null, { status: 302, headers: { location: "/app/" } })
      return new Response(null, { status })
    },
  })
  let proxiedRequests = 0
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      proxiedRequests++
      return new Response(null, { status: 503 })
    },
  })
  try {
    await mkdir(join(resources, "bin"), { recursive: true })
    await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
    await stageKnowledgeFixture(resources)
    if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
    const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
    await store.stage({ generation: 1, revision: 1, url: new URL("app", server.url).href, username: "fixture", apiKey: "fixture", password: "" })
    await store.activate(1)
    const host = await launchNodeHost({
      node: fixture.node, entry: fixture.entry, root, resources, headless: true,
      environment: {
        ...process.env,
        NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: proxy.url.href,
        http_proxy: proxy.url.href,
        NO_PROXY: "",
        no_proxy: "",
      },
    })
    try {
      expect(await host.request("connection.ready", {})).toMatchObject({ state: "ready" })
      expect(requests).toEqual([])
      expect(await host.request("connection.probe", {})).toEqual({ reachable: true })
      status = 503
      expect(await host.request("connection.status", {})).toMatchObject({ state: "ready" })
      expect(requests).toHaveLength(2)
      expect(await host.request("connection.probe", {})).toEqual({ reachable: false })
      status = 200
      expect(await host.request("connection.probe", {})).toEqual({ reachable: true })
      expect(requests).toEqual(
        ["/app", "/app/", "/app", "/app/", "/app", "/app/"].map((path) =>
          ({ method: "GET", path, authorization: null, cookie: null })),
      )
      expect(proxiedRequests).toBe(0)
    } finally {
      await host.close()
    }
  } finally {
    proxy.stop(true)
    server.stop(true)
  }
}, 15_000)

test("package recheck finds another conversation and reports incomplete observations", async () => {
  const directory = await mkdtemp(join(fixture.directory, "package-recheck-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const stateFile = join(directory, "packages.json")
  const startupGate = join(directory, "startup-release")
  const copyStarted = join(directory, "copy-started")
  const packagePath = "/user/shared/plan.lgp"
  const writer = "ses_writer"
  const reader = "ses_reader"
  const writerChat = createHash("sha256").update(writer).digest("hex")
  const starting = "ses_starting"
  const startingChat = createHash("sha256").update(starting).digest("hex")
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
  await writeFile(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await writeFile(join(resources, "runtime/src/managed-entry.mjs"), `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    let writer = false;
    let admitted = false;
    let finishCopy;
    const packagePath = ${JSON.stringify(packagePath)};
    process.on('message', m => {
      const send = result => process.send({id:m.id,result});
      switch (m.operation) {
        case 'start': {
          writer = m.input.chat === ${JSON.stringify(writerChat)};
          const ready = () => send({protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true});
          if (m.input.chat !== ${JSON.stringify(startingChat)}) return ready();
          const gate = ${JSON.stringify(startupGate)};
          writeFileSync(gate + '.entered', '');
          const timer = setInterval(() => {
            if (!existsSync(gate)) return;
            clearInterval(timer);
            ready();
          }, 5);
          return;
        }
        case 'call':
          if (writer && !admitted) return process.send({id:m.id,error:'LOGINOM_INPUT_INVALID'});
          return send({result:{content:[],_meta:{existing:true,loginomFields:{verificationStale:true,agentCopy:{originalPath:'/original.lgp',path:packagePath}}}}, recoveryPending:false,
            ...(!writer && {packagePath})});
        case 'admit': admitted = true; return send([]);
        case 'packageCopy': {
          if (m.input.action === 'discard') return send({ failure: { code:'not_applied', data:{} } });
          if (m.input.action === 'save-version') return send({ failure: { code:'state_check_required', data:{} } });
          if (m.input.action === 'restore-previous') {
            finishCopy = send;
            writeFileSync(${JSON.stringify(copyStarted)}, '');
            return;
          }
          if (m.input.action !== 'replace-original' || m.input.confirmed !== true)
            return send({ failure: { code:'copy_missing', data:{} } });
          return send({ failure: { code:'package_busy', data:{packagePath,kind:'other_loginom_session'} } });
        }
        case 'packageAccess': {
          const state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
          if (writer && state.silent) return;
          return send(writer
            ? {packages:state.writer ? [{path:state.writer,readOnly:false}] : []}
            : {packages:[{path:packagePath,readOnly:!state.writable}],lockMarker:state.marker});
        }
        case 'interrupt':
          finishCopy?.({failure:{code:'state_check_required',data:{}}});
          finishCopy = undefined;
          return send({interrupted:true});
        case 'close': return process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      }
    });
  `)
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  await store.stage({
    generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "", password: "",
  })
  await store.activate(1)
  const host = await launchNodeHost({ node: fixture.node, entry: fixture.entry, root, resources, headless: true })
  LoginomHost.connect(host.port)
  const recheck = (path = packagePath) => host.request("package.recheck", { sessionID: reader, packagePath: path })
  const setPackages = (writer: string | null, marker: string, writable = false, silent = false) =>
    writeFile(stateFile, JSON.stringify({ writer, marker, writable, silent }))
  const prepare = async (session: string) => {
    await host.request("acquire", { run: session, session })
    await host.request("scope", {
      run: session, mode: "bind", scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
    })
    try {
      return await host.request("call", {
        run: session,
        name: "dock_prepare",
        args: {},
        userMessage: "msg_original",
        ...(session === writer && {
          admissions: [{ userMessage: "msg_early", files: [{ name: "data.csv", data: "YQ==" }] }],
        }),
      })
    } finally {
      await host.request("release", { run: session })
    }
  }
  try {
    await host.request("connection.ready", {})
    expect(await recheck()).toEqual({ packagePath, kind: "unavailable" })
    await setPackages(packagePath, "present")
    await prepare(writer)
    const owned = { packagePath, kind: "other_conversation", sessionId: writer }
    const revision = "a".repeat(64)
    await host.request("acquire", { run: reader, session: reader })
    try {
      expect(await host.request("packageCopy", { run: reader, action: "discard", revision }))
        .toEqual({ failure: { code: "not_applied", data: {} } })
      for (const selection of [{ revision }, { operationId: crypto.randomUUID() }]) {
        expect(await host.request("packageCopy", { run: reader, action: "save-version", ...selection }))
          .toEqual({ failure: { code: "state_check_required", data: {} } })
      }
      expect(await host.request("packageCopy", {
        run: reader, action: "replace-original", confirmed: true, sourcePath: "/user/shared/edit.lgp", fingerprint: revision,
      }))
        .toEqual({failure:{code:"package_busy", data:{packagePath, kind:"other_conversation", sessionID:writer}}})
    } finally {
      await host.request("release", { run: reader })
    }
    const lease = await LoginomHost.acquire(reader)
    if (!lease) throw Error("Adapter unavailable")
    try {
      const copy = { action: "restore-previous", backupPath: "/user/shared/backup.lgp", recordID: revision } as const
      const signal = new AbortController()
      const waiting = lease.packageCopy(copy, signal.signal)
      const timeout = AbortSignal.timeout(2_000)
      while (!(await Bun.file(copyStarted).exists())) {
        timeout.throwIfAborted()
        await Bun.sleep(5)
      }
      signal.abort()
      const result = await Promise.race([waiting, Bun.sleep(2_000).then(() => "missing interrupt")])
      expect(result).toEqual({ failure: { code: "state_check_required", data: {} } })
      expect(await lease.packageCopy({ action: "discard", revision }, signal.signal))
        .toEqual({ failure: { code: "not_applied", data: {} } })
    } finally {
      await lease.release()
    }
    expect(await prepare(reader)).toEqual({
      content: [],
      _meta: { existing: true, loginomFields: {
        verificationStale: true,
        agentCopy: { originalPath: "/original.lgp", path: packagePath },
        packageAccess: owned,
      } },
    })
    const pending = prepare(starting)
    try {
      const signal = AbortSignal.timeout(2_000)
      while (!(await Bun.file(startupGate + ".entered").exists())) {
        signal.throwIfAborted()
        await Bun.sleep(5)
      }
      const timeout = Promise.withResolvers<undefined>()
      const timer = setTimeout(() => timeout.resolve(undefined), 2_000)
      try {
        expect(await Promise.race([recheck(), timeout.promise])).toEqual(owned)
      } finally {
        clearTimeout(timer)
      }
    } finally {
      await writeFile(startupGate, "")
      await pending
    }

    await setPackages(packagePath, "present", false, true)
    expect(await recheck()).toEqual({ packagePath, kind: "read_only", lockMarker: "present", ownWindowsChecked: false })
    await setPackages("/another-folder/plan.lgp", "present")
    expect(await recheck()).toEqual({ packagePath, kind: "other_loginom_session" })
    await setPackages(null, "not_observed")
    expect(await recheck()).toEqual({ packagePath, kind: "read_only", lockMarker: "not_observed" })
    await setPackages(null, "unknown", true)
    expect(await recheck()).toEqual({ packagePath, kind: "writable" })
    const otherPath = "/user/other.lgp"
    const unrelated = await recheck(otherPath)
    expect(unrelated).toEqual({ packagePath: otherPath, kind: "unavailable" })
  } finally {
    LoginomHost.disconnect()
    await host.close()
  }
}, 15_000)

test.each(["before-fork", "acknowledged", "rejected", "exit-without-ack", "ack-without-exit"])("Host shutdown before Runtime ready: %s", async (mode) => {
  const directory = await mkdtemp(join(fixture.directory, "runtime-starting-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const runtime = join(root, "runtime")
  const runtimeEntry = join(resources, "runtime/src/managed-entry.mjs")
  const started = join(directory, "runtime-pid")
  const beforeFork = mode === "before-fork"
  const acknowledged = mode === "acknowledged"
  const staysAlive = mode === "ack-without-exit"
  const clean = beforeFork || acknowledged
  const ackDir = join(directory, "ack")
  const attemptRegistered = join(directory, "attempt-registered")
  const forked = join(directory, "runtime-forked")
  const entry = beforeFork ? join(directory, "hold-runtime-registration.mjs") : fixture.entry
  if (beforeFork) await writeFile(entry, `
    import fs from 'node:fs/promises';
    import { writeFileSync } from 'node:fs';
    import children from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename, dirname } from 'node:path';

    const closing = Promise.withResolvers();
    process.prependListener('message', message => {
      if (message.method === 'close') closing.resolve();
    });
    const writeFile = fs.writeFile;
    fs.writeFile = async (path, ...args) => {
      const result = await writeFile(path, ...args);
      if (typeof path === 'string' && dirname(path) === ${JSON.stringify(ackDir)} && path.endsWith('.expected')) {
        writeFileSync(${JSON.stringify(attemptRegistered)}, basename(path));
        await closing.promise;
      }
      return result;
    };
    const fork = children.fork;
    children.fork = (path, ...args) => {
      if (path === ${JSON.stringify(runtimeEntry)}) writeFileSync(${JSON.stringify(forked)}, '');
      return fork(path, ...args);
    };
    syncBuiltinESMExports();
    await import(${JSON.stringify(pathToFileURL(fixture.entry).href)});
  `)
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
  await writeFile(join(resources, "resource-manifest.json"), "{}")
  await writeFile(runtimeEntry, `
    import { writeFileSync } from 'node:fs';
    const mode = ${JSON.stringify(mode)};
    let start;
    process.on('message', ({ id, operation, input }) => {
      if (operation === 'start') {
        start = { id, result: { protocol: 1, generation: input.generation, chat: input.chat, ready: true } };
        writeFileSync(${JSON.stringify(started)}, String(process.pid));
      }
      if (operation !== 'close') return;
      if (mode === 'exit-without-ack') return process.disconnect();
      if (mode === 'ack-without-exit') return process.send({ id, result: { closed: true } });
      if (mode === 'acknowledged') process.send(start);
      const reply = mode === 'rejected' ? { error: 'LOGINOM_RUNTIME_CLEANUP_FAILED' } : { result: { closed: true } };
      process.send({ id, ...reply }, () => process.disconnect());
    });
  `)
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "", password: "" })
  await store.activate(1)
  if (beforeFork) await mkdir(ackDir)
  const host = await launchNodeHost({
    node: fixture.node, entry, root, resources, headless: true,
    environment: { ...process.env, LOGINOM_AI_AGENT_RUN_CHECK_ACK_DIR: beforeFork ? ackDir : undefined },
  })
  try {
    const session = "ses_starting"
    await host.request("connection.ready", {})
    await host.request("acquire", { run: session, session })
    await host.request("scope", {
      run: session, mode: "bind", scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
    })
    const pending = host.request("call", {
      run: session, name: "dock_prepare", args: {}, userMessage: "msg_original",
    }).catch((error: unknown) => error)
    const timeout = AbortSignal.timeout(5_000)
    while (!(await Bun.file(beforeFork ? attemptRegistered : started).exists())) {
      timeout.throwIfAborted()
      await Bun.sleep(5)
    }

    const result = await host.close().catch((error: unknown) => error)
    await expect(pending).resolves.toMatchObject({ message: "LOGINOM_HOST_CLOSED" })
    if (beforeFork) {
      expect(await Bun.file(forked).exists()).toBe(false)
      const expected = await readFile(attemptRegistered, "utf8")
      expect(await readdir(ackDir)).toEqual([expected.replace(/\.expected$/, ".cancelled-before-spawn")])
    } else {
      const pid = Number(await readFile(started, "utf8"))
      expect(() => process.kill(pid, 0)).toThrow()
      const receipt = (await readdir(runtime)).find((name) => name.startsWith(`runtime-close-${pid}-`))
      if (!receipt) throw Error("Missing Runtime close receipt")
      expect(JSON.parse(await readFile(join(runtime, receipt), "utf8"))).toMatchObject({
        pid,
        closed_ack: acknowledged || staysAlive,
        exit_code: staysAlive ? null : 0,
        exit_signal: staysAlive ? "SIGKILL" : null,
        request_error: mode === "rejected" ? "LOGINOM_RUNTIME_CLEANUP_FAILED"
          : mode === "exit-without-ack" ? "LOGINOM_RUNTIME_DISCONNECTED" : null,
      })
    }
    expect({ result, exit: await host.exited }).toEqual({
      result: clean ? undefined : new Error("LOGINOM_HOST_CLEANUP_FAILED"),
      exit: { code: clean ? 0 : 1, signal: null },
    })
  } finally {
    await host.close().catch(() => undefined)
  }
}, 15_000)

test("host startup permits readiness after 30 seconds and still closes completely", async () => {
  const entry = join(fixture.directory, "slow-start.mjs")
  await writeFile(
    entry,
    `
    process.on('message', message => {
      if (message.method === 'start') setTimeout(() => process.send({
        id: message.id, result: { protocol: 1, ready: true, pid: process.pid }
      }), 31_000);
      if (message.method === 'close') process.send({
        id: message.id, result: { closed: true }
      }, () => process.disconnect());
    });
  `,
  )
  const host = await launchNodeHost({
    node: fixture.node,
    entry,
    root: fixture.directory,
    resources: fixture.directory,
    headless: true,
  })
  try {
    expect(host.alive).toBe(true)
  } finally {
    await host.close()
  }
  expect(await host.exited).toEqual({ code: 0, signal: null })
}, 40_000)

test("CLI setup writes the Host cache before saving; check and the next process use metadata", async () => {
  const resources = join(fixture.directory, "setup-resources")
  const root = join(fixture.directory, "setup-profile")
  const binary = process.platform === "win32" ? "bin/node.exe" : "bin/node"
  await mkdir(join(resources, "bin"), { recursive: true })
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await copyFile(fixture.node, join(resources, binary), constants.COPYFILE_FICLONE)
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  await writeFile(join(resources, "browser"), "controlled browser payload")
  await writeFile(
    join(resources, "runtime/src/knowledge-entry.mjs"),
    `process.on('message', m => {
    if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,started:true}});
    if (m.operation === 'list') process.send({id:m.id,result:{tools:[]}});
    if (m.operation === 'interrupt') process.send({id:m.id,result:{interrupted:true}});
    if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
  });`,
  )
  await writeFile(
    join(resources, "runtime/src/managed-entry.mjs"),
    `process.on('message', m => {
    if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,checked:true}});
    if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
  });`,
  )
  await writeFile(
    join(resources, "resource-manifest.json"),
    JSON.stringify({
      protocol: 1,
      nodeVersion: "24.19.0",
      node: binary,
      browser: "browser",
      files: await Promise.all(
        [binary, "browser"].map(async (path) => ({
          path,
          sha256: createHash("sha256")
            .update(await readFile(join(resources, path)))
            .digest("hex"),
        })),
      ),
    }),
  )
  const input = { node: fixture.node, entry: fixture.entry, root, resources, headless: true }
  const candidate = {
    revision: 0,
    url: "https://app.loginom.ai/app/",
    username: "fixture",
    password: { operation: "empty" },
  }
  const host = await launchNodeHost(input)
  try {
    const cachePath = join(root, "resource-verification.json")
    await rm(cachePath, { force: true })
    await host.request("connection.verify-resources", {})
    const checked = (await host.request("connection.check", candidate)) as { validationId: string }
    const beforeSave = await readFile(join(root, "startup-phases.jsonl"), "utf8")
    expect(await host.request("connection.save", { revision: 0, validationId: checked.validationId })).toMatchObject({
      generation: 1,
    })
    expect(JSON.parse(await readFile(cachePath, "utf8"))).toMatchObject({ protocol: 1, version: "" })
    const installationEvents = (text: string) =>
      text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((event) => event.scope === "installation")
    expect(installationEvents(await readFile(join(root, "startup-phases.jsonl"), "utf8"))).toEqual(
      installationEvents(beforeSave),
    )
    // A damaged resource must refuse setup even if browser validation succeeded.
    const current = (await host.request("connection.status", {})) as { revision: number }
    await writeFile(join(resources, "browser"), "tampered browser payload")
    await expect(host.request("connection.verify-resources", {})).rejects.toThrow("LOGINOM_RUNTIME_START_FAILED")
    await expect(
      host.request("connection.save", { revision: current.revision, validationId: "unverified" }),
    ).rejects.toThrow("LOGINOM_RUNTIME_START_FAILED")
    await writeFile(join(resources, "browser"), "controlled browser payload")
    await host.request("connection.verify-resources", {})
    const retry = (await host.request("connection.check", { ...candidate, revision: current.revision })) as {
      validationId: string
    }
    await host.request("connection.save", { revision: current.revision, validationId: retry.validationId })
  } catch (error) {
    await host.close().catch(() => undefined)
    throw error
  }
  await host.close()
  const restored = await launchNodeHost(input)
  try {
    await restored.request("connection.check", {
      ...candidate,
      revision: ((await restored.request("connection.status", {})) as { revision: number }).revision,
    })
    const events = (await readFile(join(root, "startup-phases.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.phase === "resources.verify" && event.status === "ready")
    expect(events.at(-1)).toMatchObject({ mode: "metadata", hashedFiles: 0, cachedFiles: 2 })
  } finally {
    await restored.close()
  }
}, 30_000)

// Desktop's service forwards the application version (B4.9): the Host reuses a cache the installer wrote for that version
// in the same root, and hashes again without it.
test.each([
  { forwarded: "2.3.0-desktop", verification: { mode: "metadata", hashedFiles: 0, cachedFiles: 2 } },
  { forwarded: undefined, verification: { mode: "full", hashedFiles: 2, cachedFiles: 0 } },
])(
  "the Host keys its resource cache with the handshake version $forwarded",
  async (input) => {
    const resources = join(fixture.directory, `version-resources-${input.forwarded ?? "none"}`)
    const root = join(fixture.directory, `version-profile-${input.forwarded ?? "none"}`)
    const binary = process.platform === "win32" ? "bin/node.exe" : "bin/node"
    await mkdir(join(resources, "bin"), { recursive: true })
    await copyFile(fixture.node, join(resources, binary), constants.COPYFILE_FICLONE)
    if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
    await writeFile(join(resources, "browser"), "controlled browser payload")
    await writeFile(
      join(resources, "resource-manifest.json"),
      JSON.stringify({
        protocol: 1,
        nodeVersion: "24.19.0",
        node: binary,
        browser: "browser",
        files: await Promise.all(
          [binary, "browser"].map(async (path) => ({
            path,
            sha256: createHash("sha256")
              .update(await readFile(join(resources, path)))
              .digest("hex"),
          })),
        ),
      }),
    )
    await verifyInstallationResources({ root, resources, resourceVersion: "2.3.0-desktop" })

    const host = await launchNodeHost({
      node: fixture.node,
      entry: fixture.entry,
      root,
      resources,
      headless: true,
      resourceVersion: input.forwarded,
    })
    try {
      // Setup's check drains the startup verification first; closing would cancel it.
      await host.request("connection.verify-resources", {})
    } finally {
      await host.close()
    }

    const startup = (await readFile(join(root, "startup-phases.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.phase === "resources.verify" && event.status === "ready" && event.scope === undefined)
    expect(startup).toEqual([expect.objectContaining(input.verification)])
  },
  30_000,
)

test("a non-string resource version is rejected before the host starts", async () => {
  await expect(
    launchNodeHost({
      node: fixture.node,
      entry: fixture.entry,
      root: join(fixture.directory, "bad-version"),
      resources: join(fixture.directory, "absent-runtime"),
      headless: true,
      resourceVersion: 2 as unknown as string,
    }),
  ).rejects.toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: true })
}, 15_000)

test("a non-boolean recovery mode is rejected before the host starts", async () => {
  const failure = await launchNodeHost({
    node: fixture.node,
    entry: fixture.entry,
    root: join(fixture.directory, "bad-recovery"),
    resources: join(fixture.directory, "absent-runtime"),
    headless: true,
    strictRecovery: "yes" as unknown as boolean,
  }).catch((error: unknown) => error)
  expect(failure).toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: true })
  expect(failure).toHaveProperty("cause", expect.objectContaining({ message: "LOGINOM_HANDSHAKE_INVALID" }))
}, 15_000)

test.each(["ready", "close"])(
  "private Help preflight waits for the catalog or cancels on shutdown: %s",
  async (mode) => {
    const resources = join(fixture.directory, "knowledge-resources-" + mode)
    const root = join(fixture.directory, "knowledge-profile-" + mode)
    const marker = join(root, "forbidden-browser")
    await mkdir(join(resources, "bin"), { recursive: true })
    await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
    const catalog = await stageHeldKnowledge(
      join(resources, "runtime/src/knowledge-entry.mjs"),
      join(fixture.directory, "knowledge-gate-" + mode),
    )
    await writeFile(
      join(resources, "runtime/src/managed-entry.mjs"),
      `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'started'); throw Error('Browser forbidden');`,
    )
    await writeFile(join(resources, "resource-manifest.json"), JSON.stringify({}))
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
    const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
    await store.stage({
      generation: 1,
      revision: 1,
      apiKey: "UNIT-NONSECRET",
      password: "PRIVATE-NONSECRET",
      username: "user",
      url: "http://127.0.0.1:1/app/?custom=preserve",
    })
    await store.activate(1)
    const host = await launchNodeHost({
      node: fixture.node,
      entry: fixture.entry,
      root,
      resources,
      headless: true,
      environment: {},
    })
    try {
      expect(await host.request("connection.status", {})).toMatchObject({
        state: "starting",
        generation: 1,
        url: "http://127.0.0.1:1/app/?custom=preserve",
      })
      await catalog.entered()
      const settled = { value: false }
      const readiness = host.request("connection.ready", {}).finally(() => {
        settled.value = true
      })
      void readiness.catch(() => {})
      await host.request("connection.status", {})
      expect(settled.value).toBe(false)
      if (mode === "ready") {
        await catalog.release()
        expect(await readiness).toMatchObject({ state: "ready", generation: 1 })
      } else {
        await host.close()
        await expect(readiness).rejects.toThrow("LOGINOM_HOST_CLOSED")
        expect(await host.exited).toEqual({ code: 0, signal: null })
      }
      await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" })
    } finally {
      await catalog.release()
      await host.close().catch(() => {})
      if (process.platform === "darwin") {
        const child = Bun.spawn(
          [
            "/usr/bin/security",
            "delete-generic-password",
            "-s",
            "com.loginom.aiagent.cli.profile-key.v1",
            "-a",
            createHash("sha256")
              .update(await realpath(root))
              .digest("hex"),
          ],
          { stdout: "ignore", stderr: "ignore" },
        )
        expect([0, 44]).toContain(await child.exited)
      }
    }
  },
  45_000,
)

test("private host handshake retains its upper budget beyond the former 30s deadline", async () => {
  const entry = join(fixture.directory, "slow-readiness.mjs")
  await writeFile(
    entry,
    `
    process.on('message', m => {
      if (m.method === 'start') setTimeout(() => process.send({id:m.id,result:{protocol:1,ready:true,pid:process.pid}}), 31_000);
      if (m.method === 'close') process.send({id:m.id,result:{closed:true}}, () => process.exit(0));
    });
  `,
  )
  const host = await launchNodeHost({
    node: fixture.node,
    entry,
    root: fixture.directory,
    resources: fixture.directory,
    headless: true,
  })
  await host.close()
  expect(await host.exited).toEqual({ code: 0, signal: null })
}, 40_000)

test.skipIf(process.platform === "win32")(
  "failed startup waits for a delayed SIGTERM exit without confirming cleanup",
  async () => {
    const entry = join(fixture.directory, "term-start.mjs")
    const marker = join(fixture.directory, "term-exited")
    await writeFile(
      entry,
      `
    import { writeFileSync } from 'node:fs';
    process.on('message', message => {
      if (message.method === 'start') process.send({id:message.id,error:'LOGINOM_HANDSHAKE_INVALID'});
    });
    process.on('SIGTERM', () => setTimeout(() => {
      writeFileSync(${JSON.stringify(marker)}, 'exited');
      process.exit(0);
    }, 150));
  `,
    )
    const started = Date.now()
    const failure = await launchNodeHost(
      {
        node: fixture.node,
        entry,
        root: fixture.directory,
        resources: fixture.directory,
        headless: true,
      },
      { start: 1000, close: 100, terminate: 500, teardown: 1500 },
    ).catch((error: unknown) => error)
    expect(failure).toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: false })
    expect(await Bun.file(marker).text()).toBe("exited")
    expect(Date.now() - started).toBeLessThan(1500)
  },
  10_000,
)

test("a failed host spawn confirms no child needs cleanup", async () => {
  const failure = await launchNodeHost(
    {
      node: join(fixture.directory, "missing-node"),
      entry: fixture.entry,
      root: fixture.directory,
      resources: fixture.directory,
      headless: true,
    },
    { close: 100, terminate: 100, teardown: 1000 },
  ).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(NodeHostStartupError)
  expect(failure).toMatchObject({ message: "LOGINOM_HOST_CLOSED", cleanupConfirmed: true })
  expect(failure).toHaveProperty("cause", expect.objectContaining({ message: "LOGINOM_HOST_CLOSED" }))
})

test.skipIf(process.platform === "win32")(
  "IPC loss during startup still waits for the actual host exit",
  async () => {
    const entry = join(fixture.directory, "disconnect-start.mjs")
    const marker = join(fixture.directory, "disconnect-exited")
    const pid = join(fixture.directory, "disconnect-pid")
    await writeFile(
      entry,
      `
    import { writeFileSync } from 'node:fs';
    setInterval(() => {}, 1000);
    process.on('message', message => {
      if (message.method !== 'start') return;
      writeFileSync(${JSON.stringify(pid)}, String(process.pid));
      process.disconnect();
    });
    process.on('SIGTERM', () => setTimeout(() => {
      writeFileSync(${JSON.stringify(marker)}, 'exited');
      process.exit(0);
    }, 150));
  `,
    )
    const failure = await launchNodeHost(
      {
        node: fixture.node,
        entry,
        root: fixture.directory,
        resources: fixture.directory,
        headless: true,
      },
      { start: 1000, close: 100, terminate: 500, teardown: 1500 },
    ).catch((error: unknown) => error)
    expect(failure).toMatchObject({ message: "LOGINOM_HOST_CLOSED", cleanupConfirmed: false })
    expect(await Bun.file(marker).text()).toBe("exited")
    const child = Number(await Bun.file(pid).text())
    expect(() => process.kill(child, 0)).toThrow()
  },
  10_000,
)

test("an invalid handshake uses acknowledged cleanup before rejecting startup", async () => {
  const entry = join(fixture.directory, "invalid-handshake.mjs")
  await writeFile(
    entry,
    `
    process.on('message', message => {
      if (message.method === 'start') process.send({id:message.id,result:{protocol:0,ready:true,pid:process.pid}});
      if (message.method === 'close') process.send({id:message.id,result:{closed:true}}, () => process.disconnect());
    });
  `,
  )
  const failure = await launchNodeHost({
    node: fixture.node,
    entry,
    root: fixture.directory,
    resources: fixture.directory,
    headless: true,
  }).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(NodeHostStartupError)
  expect(failure).toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: true })
})

test("a non-boolean saved-package cleanup policy is rejected before the host starts", async () => {
  await expect(
    launchNodeHost({
      node: fixture.node,
      entry: fixture.entry,
      root: join(fixture.directory, "bad-cleanup"),
      resources: join(fixture.directory, "absent-runtime"),
      headless: false,
      closeSavedPackageOnShutdown: "true" as unknown as boolean,
    }),
  ).rejects.toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: true })
}, 15_000)

test("a non-boolean browser recovery capability is rejected before the host starts", async () => {
  await expect(
    launchNodeHost({
      node: fixture.node,
      entry: fixture.entry,
      root: join(fixture.directory, "bad-recovery"),
      resources: join(fixture.directory, "absent-runtime"),
      headless: false,
      browserRecovery: "true" as unknown as boolean,
    }),
  ).rejects.toMatchObject({ message: "LOGINOM_HANDSHAKE_INVALID", cleanupConfirmed: true })
}, 15_000)

test.each(["ack-without-exit", "disconnect-without-exit", "bad-ack", "missing-ack", "exit-without-ack", "bad-exit"])(
  "host shutdown is bounded and never accepts incomplete cleanup: %s",
  async (mode) => {
    const entry = join(fixture.directory, mode + ".mjs")
    await writeFile(
      entry,
      `
      setInterval(() => {}, 1000);
      process.on('message', m => {
        if (m.method === 'start') process.send({id:m.id,result:{protocol:1,ready:true,pid:process.pid}});
        if (m.method !== 'close') return;
        if (${JSON.stringify(mode)} === 'disconnect-without-exit') { process.disconnect(); return; }
        if (${JSON.stringify(mode)} === 'exit-without-ack') { process.exit(0); return; }
        if (${JSON.stringify(mode)} === 'missing-ack') return;
        process.send({id:m.id,result:{closed:${mode !== "bad-ack"}}}, () => {
          if (${JSON.stringify(mode)} === 'bad-exit') process.exit(7);
        });
      });
    `,
    )
    const host = await launchNodeHost(
      {
        node: fixture.node,
        entry,
        root: fixture.directory,
        resources: fixture.directory,
        headless: true,
      },
      { close: 100, terminate: 100, teardown: 1500 },
    )
    const closing = host.close()
    expect(host.close()).toBe(closing)
    await expect(closing).rejects.toThrow("LOGINOM_HOST_CLEANUP_FAILED")
    await expect(host.close()).rejects.toThrow("LOGINOM_HOST_CLEANUP_FAILED")
    expect(host.alive).toBe(false)
    const outcome = await host.exited
    if (mode === "exit-without-ack") expect(outcome).toEqual({ code: 0, signal: null })
    if (mode === "bad-exit") expect(outcome).toEqual({ code: 7, signal: null })
    if (mode !== "exit-without-ack" && mode !== "bad-exit")
      expect(outcome.code !== 0 || outcome.signal !== null).toBe(true)
    await expect(host.request("connection.status", {})).rejects.toThrow("LOGINOM_HOST_CLOSED")
  },
  10000,
)

test.skipIf(process.platform === "win32")(
  "saved-package Host teardown retains actual-exit margin after its full graceful window",
  async () => {
    const entry = join(fixture.directory, "saved-package-teardown.mjs")
    const marker = join(fixture.directory, "saved-package-term-exited")
    const pid = join(fixture.directory, "saved-package-teardown-pid")
    await writeFile(
      entry,
      `
      import { writeFileSync } from 'node:fs';
      setInterval(() => {}, 1000);
      process.on('message', m => {
        if (m.method === 'start') {
          writeFileSync(${JSON.stringify(pid)}, String(process.pid));
          process.send({id:m.id,result:{protocol:1,ready:true,pid:process.pid}});
        }
        // An acknowledgement alone cannot certify cleanup while the child stays alive.
        if (m.method === 'close') process.send({id:m.id,result:{closed:true}});
      });
      process.on('SIGTERM', () => setTimeout(() => {
        writeFileSync(${JSON.stringify(marker)}, 'exited');
        process.exit(0);
      }, 150));
    `,
    )
    const host = await launchNodeHost({
      node: fixture.node,
      entry,
      root: fixture.directory,
      resources: fixture.directory,
      headless: true,
      closeSavedPackageOnShutdown: true,
    })
    try {
      const started = Date.now()
      const closing = host.close()
      expect(host.close()).toBe(closing)
      await expect(closing).rejects.toThrow("LOGINOM_HOST_CLEANUP_FAILED")
      // The policy must reserve time after its 60s graceful window for TERM
      // and observation. A 60s total deadline would kill before this marker.
      expect(await Bun.file(marker).text()).toBe("exited")
      expect(await host.exited).toEqual({ code: 0, signal: null })
      expect(Date.now() - started).toBeGreaterThanOrEqual(60_000)
      expect(Date.now() - started).toBeLessThan(75_000)
      expect(host.alive).toBe(false)
      await expect(host.close()).rejects.toThrow("LOGINOM_HOST_CLEANUP_FAILED")
      const child = Number(await Bun.file(pid).text())
      expect(() => process.kill(child, 0)).toThrow()
    } finally {
      try {
        process.kill(Number(await Bun.file(pid).text()), "SIGKILL")
      } catch {}
    }
  },
  75_000,
)

// Owner decision 7: a write whose outcome no check can settle is cleared by the user who checked the package by hand.
test("the user clears an unknown write by hand from its conversation or from a conversation it blocks", async () => {
  const directory = await mkdtemp(join(fixture.directory, "manual-clear-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  const digest = (value: string) => createHash("sha256").update(value).digest("hex")
  const unknownStep = {
    outcome: "check_required", reason: "unknown_write", retryAvailable: false, persistence: "unknown", save: null,
  } as const
  const record = (fields: object) => ({
    id: crypto.randomUUID(), turn: "msg_lost", generation: 1, status: "unknown", step: unknownStep,
    createdAt: 1_765_600_000_000, dispatchedAt: 1_765_600_000_001, ...fields,
  })
  // A Save under an earlier connection: its file cannot be read now, so neither a check nor an accept settles it.
  const save = record({
    chat: digest("ses_saver"), call: "call-save", server: digest("http://old.example"),
    effect: "save", operation: "package.save_checkpoint", paths: ["/user/report_demo.lgp"],
    receipt: { owner: crypto.randomUUID(), operationID: "lost-save", fresh: true },
    baseline: { document: null, workflow: null, packagePath: "/user/report_demo.lgp", savedDigest: null, draft: false },
  })
  // A lost Package Copy on the current server: a copy in any other conversation conflicts with it.
  const copy = record({
    chat: digest("ses_copier"), call: "call-copy", server: digest("http://example.test"),
    effect: "package", operation: "dock_prepare", paths: [], copyRetryKey: digest("retry"), copyScope: digest("scope"),
    receipt: { owner: crypto.randomUUID(), operationID: "lost-copy", fresh: true },
    baseline: { document: null, workflow: null, packagePath: "/user/P2a.lgp", savedDigest: null, draft: false },
  })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
  await writeFile(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await mkdir(join(root, "write-outcomes"), { recursive: true, mode: 0o700 })
  for (const entry of [save, copy])
    await writeFile(join(root, "write-outcomes", `${entry.id}.json`), JSON.stringify(entry), { mode: 0o600 })
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "", password: "" })
  await store.activate(1)
  const host = await launchNodeHost({
    node: fixture.node, entry: fixture.entry, root, resources, headless: true, desktopWriteOutcomes: true,
  })
  const result = Schema.decodeUnknownSync(WriteOutcomeResult)
  const check = async (input: object) => result(await host.request("loginom.write-outcome.check", input, 20_000))
  const clear = async (sessionID: string, writeID: string) =>
    result(await host.request("loginom.write-outcome.clear", { sessionID, writeID }, 10_000))
  const evidence = (id: string) => readFile(join(root, "write-outcomes", `${id}.json`), "utf8")
  try {
    await host.request("connection.ready", {})
    expect(await check({ sessionID: "ses_saver", writeID: save.id })).toMatchObject({
      status: "unknown", writeID: save.id, packages: ["/user/report_demo.lgp"], startedAt: save.createdAt,
    })
    await expect(host.request("loginom.write-outcome.accept", { sessionID: "ses_saver", writeID: save.id }))
      .rejects.toThrow("LOGINOM_ACCEPTED_FILE_UNAVAILABLE")
    // The Save does not block the current server, so another conversation neither sees it nor clears it.
    expect(await check({ sessionID: "ses_other", writeID: save.id })).not.toHaveProperty("writeID")
    expect(await clear("ses_other", save.id)).toEqual({ status: "unknown" })
    const cleared = await clear("ses_saver", save.id)
    expect(cleared).toMatchObject({
      status: "resolved_by_user", clearedByUser: true, writeID: save.id, operationId: "lost-save", step: unknownStep,
    })
    expect(cleared).not.toHaveProperty("acceptAvailable")
    const journal = await evidence(save.id)
    expect(JSON.parse(journal)).toMatchObject({
      status: "resolved_by_user", clearedByUser: true, acceptedTargets: [], settledAt: expect.any(Number),
    })
    expect(await clear("ses_saver", save.id)).toMatchObject({ status: "resolved_by_user", clearedByUser: true })
    expect(await evidence(save.id)).toBe(journal)
    expect(await check({ sessionID: "ses_saver", writeID: save.id })).toMatchObject({
      status: "resolved_by_user", clearedByUser: true, acceptAvailable: false,
    })

    // The blocked copy call left no record; its check names the write of another conversation that blocks it.
    const blocked = { sessionID: "ses_blocked", callID: "call-blocked" }
    const blocker = { writeID: copy.id, packages: ["/user/P2a.lgp"], startedAt: copy.createdAt }
    expect(await check(blocked)).toEqual({ status: "unknown", blockedBy: [blocker] })
    // The other conversation's operation ID stays private.
    expect(await clear("ses_blocked", copy.id)).toEqual({
      status: "resolved_by_user", clearedByUser: true, step: unknownStep, ...blocker,
    })
    expect(await check(blocked)).toEqual({ status: "unknown" })
    expect(await check({ sessionID: "ses_copier", writeID: copy.id })).toMatchObject({
      status: "resolved_by_user", clearedByUser: true, operationId: "lost-copy",
    })
    expect(JSON.parse(await evidence(copy.id))).toMatchObject({ status: "resolved_by_user", clearedByUser: true })
  } finally {
    await host.close()
  }
}, 60_000)
