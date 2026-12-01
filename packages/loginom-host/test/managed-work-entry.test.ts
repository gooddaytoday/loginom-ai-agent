import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink } from "node:fs/promises"
import { MessageChannel } from "node:worker_threads"
import { Schema } from "effect"
import { Agent } from "@opencode/schema/agent"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { dirname, join, sep } from "node:path"
import { tmpdir } from "node:os"
import { supervise } from "../src/supervisor"
import { createLoginomHost } from "../src/host"
import { chatId, loginomHostPort } from "../src/host-port"
import { LoginomHost } from "../src/adapter"
import { transport } from "../src/transport"
import { HostTaskScope } from "../src/task-scope"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { WindowSnapshot } from "../src/windows"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"
import { dockTools } from "../../loginom-agent/src/dock"

test("actual managed entry relays work, dispatch and Dock tool progress over private IPC", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "managed-work-entry-"))
  const work = join(directory, "work.json")
  const snapshot = { document: "fixture-doc", workflow: "fixture-workflow", nodes: [], links: [] }
  const snapshotHold = join(directory, "hold-snapshot")
  const snapshotRelease = join(directory, "release-snapshot")
  const src = join(directory, "runtime/src")
  const files = {
    "runtime/src/managed-entry.mjs": await readFile(
      new URL("../../loginom-runtime/src/managed-entry.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/window-observer.mjs": await readFile(
      new URL("../../loginom-runtime/src/window-observer.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/start-input.mjs": await readFile(
      new URL("../../loginom-runtime/src/start-input.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/managed-resources-close.mjs": await readFile(
      new URL("../../loginom-runtime/src/managed-resources-close.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/short-login-timeouts.mjs": await readFile(
      new URL("../../loginom-runtime/src/short-login-timeouts.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/call-timeout.mjs": await readFile(
      new URL("../../loginom-runtime/src/call-timeout.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/dashboard-storage.mjs": await readFile(
      new URL("../../loginom-runtime/src/dashboard-storage.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/package-copy-source.mjs": await readFile(
      new URL("../../loginom-runtime/src/package-copy-source.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/package-copy-storage.mjs": await readFile(
      new URL("../../loginom-runtime/src/package-copy-storage.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/package-copy.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/package-copy.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/protected-operation.mjs": await readFile(
      new URL("../../loginom-runtime/src/protected-operation.mjs", import.meta.url), "utf8",
    ),
    "runtime/src/browser-window.mjs": await readFile(
      new URL("../../loginom-runtime/src/browser-window.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/package-access.mjs": await readFile(
      new URL("../../loginom-runtime/src/package-access.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/resources.mjs": `export async function verifyResources() {
      return { manifestHash: 'fixture', manifest: { actionManifestSha256: 'fixture' } };
    }`,
    "runtime/src/connection-check.mjs": `
      import { EventEmitter } from 'node:events';
      import { readFileSync } from 'node:fs';
      export const loginomAddress = value => value;
      export const loginBrowser = async ({ onContextCreated, onWindowPage }) => {
        const context = Object.assign(new EventEmitter(), { pages: () => [], close: async () => {} });
        const pages = [];
        onContextCreated?.(context);
        let bounds = { left: 0, top: 0, width: 1600, height: 900, windowState: 'maximized' };
        let startupRead = true;
        let stall = true;
        let refusal = true;
        let loseReply = true;
        let holdQuitRelease = true;
        const cdp = {
          async send(method, input) {
            if (method === 'Input.setIgnoreInputEvents') {
              const { newPageOnQuit, failQuitRelease, holdFirstQuitRelease } = JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8'));
              if (!input.ignore && failQuitRelease) throw Error('Input release not acknowledged');
              if (!input.ignore && holdFirstQuitRelease && holdQuitRelease) {
                holdQuitRelease = false;
                await new Promise(() => {});
              }
              context.inputLocked = input.ignore;
              if (input.ignore && newPageOnQuit) {
                const popup = Object.assign(new EventEmitter(), {
                  close: async () => { pages.splice(pages.indexOf(popup), 1); },
                });
                pages.push(popup);
                context.emit('page', popup);
              }
              return;
            }
            if (method === 'Browser.getWindowForTarget') {
              if (startupRead) {
                startupRead = false;
                throw Error('startup bounds not ready');
              }
              const { browserLeft } = JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8'));
              return { windowId: 8, bounds: browserLeft === undefined ? bounds : { ...bounds, left: browserLeft } };
            }
            if (method === 'Browser.getWindowBounds') return { bounds };
            if (method === 'Browser.setWindowBounds') {
              if (input.bounds.windowState === 'normal') {
                bounds = { left: 680, top: 45, width: 860, height: 800, windowState: 'normal' };
                return;
              }
              if (stall) {
                stall = false;
                await new Promise(() => {});
              }
              if (refusal) {
                refusal = false;
                return;
              }
              bounds = { ...bounds, ...input.bounds };
              if (loseReply) {
                loseReply = false;
                await new Promise(() => {});
              }
            }
          },
          async detach() {},
        };
        context.newCDPSession = async () => cdp;
        const page = Object.assign(new EventEmitter(), {
          isClosed: () => JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8')).closedWindow === true,
          context: () => context,
          evaluate: async (_fn, { mode, packagePath }) =>
            mode === "exists" ? true : ({ packages: [{ path: packagePath, readOnly: true }] }),
          waitForFunction: async () => ({ async dispose() {} }),
        });
        pages.push(page);
        context.pages = () => {
          if (!page.isClosed()) return [...pages];
          return JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8')).otherWindow ? [{}] : [];
        };
        await onWindowPage?.(page);
        context.emit('response', { url: () => 'http://example.test/app/', fromServiceWorker: () => false });
        return { context, page };
      };
      export const reauthenticateReloadedPage = async () => { throw Error('work state fixture does not log in again'); };`,
    "runtime/client/package.json": JSON.stringify({ type: "module" }),
    "runtime/client/lib/execution-journal.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/execution-journal.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/redact.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/redact.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/browser-downloads.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/browser-downloads.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/step-progress.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/step-progress.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/loginom-feed-metadata.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/loginom-feed-metadata.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/write-outcome.mjs": `export * from ${JSON.stringify(
      new URL("../../loginom-runtime/client/lib/write-outcome.mjs", import.meta.url).href,
    )}`,
    "runtime/client/lib/catalog.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/catalog.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/session.mjs": `
      import { readFileSync } from 'node:fs';
      import { createArtifactStore } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/artifacts.mjs", import.meta.url).href)};
      export async function createSession(config, {managed}) {
        return { artifactStore: await createArtifactStore({directory:managed.directory+'/artifacts'}),
          browserConfig: ${JSON.stringify(work)}, metadata: {
          clientRevision: 'fixture',
          get workspaceReady() { return JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8')).prepared === true; }
        } };
      }`,
    "runtime/client/lib/artifacts.mjs": `
      import { lstatSync, promises } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      // Root can open mode-000 files. Inject the OS error only for those files in this fixture.
      if (process.geteuid?.() === 0) {
        const open = promises.open;
        promises.open = async (path, ...args) => {
          if (typeof path === 'string' && path.startsWith(${JSON.stringify(directory + sep)})) {
            const info = lstatSync(path, { throwIfNoEntry: false });
            if (info?.isFile() && (info.mode & 0o777) === 0)
              throw Object.assign(new Error('fixture open denied'), { code: 'EACCES' });
          }
          return open(path, ...args);
        };
        syncBuiltinESMExports();
      }
      const artifacts = await import(${JSON.stringify(new URL("../../loginom-runtime/client/lib/artifacts.mjs", import.meta.url).href)});
      export const admitStartupArtifacts = artifacts.admitStartupArtifacts;
      export const artifactFailure = artifacts.artifactFailure ?? (() => null);`,
    "runtime/client/lib/bridge.mjs": `
      import { existsSync, readFileSync } from 'node:fs';
      import { mkdir, readFile, writeFile } from 'node:fs/promises';
      import { dirname } from 'node:path';
      import { withLoginomMetadata } from './loginom-feed-metadata.mjs';
      import { loginomFeedMetadata, loginomSaveMetadata } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/user-results.mjs", import.meta.url).href)};
      import { createPackageStateReader } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/package-state.mjs", import.meta.url).href)};
      const work = () => JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8'));
      export let protect;
      export let saveReply;
      export async function createBridge(_config, session, {packageCopy, presentNodeReply, protectOperation}) {
       protect = protectOperation;
       const readPackage = createPackageStateReader(session.metadata, 'http://example.test');
       saveReply = async ({operation_id, action_key, status, path, savedFile}) => {
        const end = await protectOperation(operation_id);
        end();
        return presentNodeReply({content:[{type:'text',text:status}]}, options => status === 'SUCCEEDED'
          ? loginomSaveMetadata({operation_id,action_key,status,output:{package_ref:{path,active_identity:path}}}, {...options,savedFile})
          : {operationId:operation_id,state:'settled',status});
       };
       return {
        server: { connect: async () => {} }, close: async ({ inputLocked }) => ({
          browser_transport_closed: true, browser_process_terminated: true, clipboard_leases_retained: 0,
          ...(work().logoutAfterSave && {
            package_cleanup: { policy: 'last_confirmed_own_save', status: 'SUCCEEDED',
              package_closed: true, logged_out: inputLocked === true },
          }),
        }),
        hasActiveWork: () => work().activeWork, hasUnsettledWork: () => work().unsettledWork,
        async packageCopy(action, input, signal) {
          signal.throwIfAborted();
          if (action === 'save-version' && typeof input.operationId === 'string') {
            return JSON.parse(await readFile(packageCopy.file, 'utf8'));
          }
          if (action !== 'replace-original' || input.confirmed !== true || input.sourcePath !== '/user/Edit.lgp') throw Error('unexpected copy action');
          if (!await packageCopy.storage.exists('/user/Plan.lgp')) throw Error('wrong Loginom window');
          const replacement = { path:'/user/Plan.lgp', backupPath:'/user/Plan — до правки.lgp' };
          await mkdir(dirname(packageCopy.file), { recursive:true });
          await writeFile(packageCopy.file, JSON.stringify(replacement));
          return replacement;
        },
        hasReadCleanupPending: () => work().readCleanupPending === true,
        graphSnapshot: async () => work().graph ?? null,
        schemaSnapshot: async signal => {
          if (work().holdSchema) await new Promise((resolve, reject) =>
            signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }));
          return work().schema;
        },
        async packageState(page, busy, inventory) {
          if (page.isClosed()) return readPackage(page, null, busy, inventory);
          if (inventory) return page.context().inputLocked ? { open: true, modified: work().dirty === true } : null;
          if (!existsSync(${JSON.stringify(snapshotHold)})) return { open: true, path: '/user/Sales.lgp' };
          while (!busy && !existsSync(${JSON.stringify(snapshotRelease)})) await new Promise(resolve => setTimeout(resolve, 5));
          return { staleForSeconds: busy ? 2 : null };
        },
        applyWithScanReceipt: async reply => {
          const end = await protectOperation(reply.structuredContent.operation_id);
          end();
          return presentNodeReply(
            withLoginomMetadata(reply, {operationId:reply.structuredContent.operation_id, state:'settled', verificationStale:true}),
            options => {
              if (reply.structuredContent.projectionError) throw Error('Projection error with password: private-password');
              return loginomFeedMetadata(reply, {...options, tool:'dock_node_apply'});
            });
        },
        trackedStep: (_name, _args, dispatch) => dispatch(),
        knowsWriteOperation: id => id === work().checkId,
        checkStepState: async id => id!==work().checkId ? { state: 'unavailable', retryAvailable: false } : {
          state: 'observed', retryAvailable: true, window: { path: null, modified: true, nodeCount: 1, linkCount: 0 },
          lastConfirmedStep: null, graphSinceLastConfirmedStep: 'unknown',
          step: { outcome: 'not_applied', retryAvailable: true, persistence: 'step_unsaved', save: null },
        },
        prepareLocalPackage: async (args, pair, { signal, onUploadVerified }) => {
          signal.throwIfAborted();
          const proof = { status: 'SUCCEEDED', upload_operation_id: 'package:upload',
            destination: '/user/demo.lgp', upload_completion_verified: true, cleanup_complete: true };
          onUploadVerified?.(proof);
          session.metadata.workspacePreparation = { state: {
            status: 'READY', document_id: 'new-document', workflow_ref: { workflow_id: 'new-workflow' }
          } };
          return { content: [{ type: 'text', text: JSON.stringify({ args, pair, private: true }) }],
            structuredContent: { local_package_upload: proof } };
        },
      } }`,
    "runtime/client/node_modules/@modelcontextprotocol/sdk/package.json": JSON.stringify({ type: "commonjs" }),
    "runtime/client/node_modules/@modelcontextprotocol/sdk/client/index.js": `
      let nextObservation = 0;
      exports.Client = class {
        async connect() {} async close() {}
        async listTools() {
          return { tools: ['fixture', 'dock_node_apply', 'dock_workspace_observe']
            .map(name => ({ name, inputSchema: { type: 'object' } })) };
        }
        async callTool(input, _unused, { signal }) {
          if (input.name === 'dock_artifact_delivery_status') return input.arguments.reply;
          if (input.name === 'dock_action_run') {
            const { saveReply } = await import('../../../../lib/bridge.mjs');
            return saveReply(input.arguments);
          }
          if (input.name === 'dock_workspace_observe' && input.arguments.scope === 'graph') {
            const { actionReply } = await import(${JSON.stringify(new URL("../../loginom-runtime/client/lib/bridge.mjs", import.meta.url).href)});
            return actionReply({
              status: 'SUCCEEDED', action_key: 'workspace.observe', operation_id: 'runtime-observe-' + ++nextObservation,
              output: { observation_id: 'ui-observation-ref', ui: { elements: [] } },
            }, { observe: true, userProfile: true });
          }
          if (input.arguments.failAfterDispatch) throw Error('LOGINOM_FILE_CHANGED');
          if (input.arguments.pendingFixture) {
            const { protect } = await import('../../../../lib/bridge.mjs');
            this.endPending = await protect('pending-operation');
            return { content: [], structuredContent: { state: 'pending' } };
          }
          if (input.arguments.settleFixture) this.endPending();
          if (input.arguments.packageFacts) return {
            content: [{ type: 'text', text: 'package prepared' }],
            _meta: {
              loginom: { v: 1, operationId: 'prepare-operation', state: 'settled', verificationStale: true },
              loginomFields: {
                agentCopy: { originalPath: '/original.lgp', path: '/copy.lgp' },
                packageAccess: { packagePath: '/copy.lgp', kind: 'writable' },
              },
            },
          };
          if (input.arguments.progressFixture) {
            const { stepPhase } = await import('../../../../lib/step-progress.mjs');
            const { protect } = await import('../../../../lib/bridge.mjs');
            const end = await protect('progress-operation');
            try {
              stepPhase('configuring', 'transform.group_data', { kind: 'fields', index: 2, total: 3 });
              await new Promise(resolve => setTimeout(resolve, 1700));
              stepPhase('reading', 'transform.group_data');
            await new Promise(resolve => setTimeout(resolve, 1550));
            setTimeout(() => stepPhase('executing'), 50);
            return { content: [{ type: 'text', text: 'original model result' }] };
            } finally { await end(); }
          }
          if (!input.arguments.hold) return { content: [] };
          await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }));
        }
      }`,
    "runtime/client/node_modules/@modelcontextprotocol/sdk/inMemory.js":
      "exports.InMemoryTransport = { createLinkedPair: () => [{}, {}] }",
    "runtime/client/node_modules/@playwright/mcp/package.json": JSON.stringify({ type: "commonjs", main: "index.js" }),
    "runtime/client/node_modules/@playwright/mcp/index.js":
      "exports.createConnection = async () => ({ connect: async () => {}, close: async () => {} })",
  }
  // Entry, validator, timeout, journal/redactor and resource cleanup are byte-identical copies.
  // Only external browser/MCP/bridge boundaries are controlled.
  for (const [name, contents] of Object.entries(files)) {
    const target = join(directory, name)
    await mkdir(dirname(target), { recursive: true })
    await Bun.write(target, contents)
  }
  await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false }))
  const packageObserved = Promise.withResolvers<WindowSnapshot>()
  const startRuntime = (
    chat: string,
    window: { headless?: boolean; desktopWindow?: boolean },
    generation = 1,
    url = "http://example.test",
    onWindow?: (value: unknown) => void,
  ) => supervise({
    node,
    entry: join(src, "managed-entry.mjs"),
    resources: directory,
    stateDir: join(directory, "state"),
    generation,
    chat,
    connection: { url, username: "user", apiKey: "fixture", password: "private-password" },
    ...window,
    environment: {},
  }, undefined, onWindow)
  const windowBounds = { x: 1200, y: 0, width: 800, height: 900 }
  for (const window of [{ desktopWindow: true, headless: true }, { headless: false }]) {
    const runtime = await startRuntime("no-window", window)
    try {
      const show = await runtime.request("showWindow")
      const place = await runtime.request("placeWindow", windowBounds)
      expect({ show, place }).toEqual({ show: "no-window", place: "no-window" })
      expect(await runtime.request("packageAccess", { packagePath: "/user/window.lgp" })).toEqual({
        packages: [{ path: "/user/window.lgp", readOnly: true }],
      })
    } finally {
      await runtime.close()
    }
  }
  // Only the main runtime observes its window: the no-window runtimes above must not answer for it.
  const runtime = await startRuntime("chat", { desktopWindow: true }, 1, "http://example.test", (value) => {
    if (Schema.is(WindowSnapshot)(value) && value.package) packageObserved.resolve(value)
  })
  try {
    expect(runtime.ready).toMatchObject({ windowOpenedAt: expect.any(Number) })
    expect(await readFile(join(src, "managed-entry.mjs"), "utf8")).toBe(
      await readFile(new URL("../../loginom-runtime/src/managed-entry.mjs", import.meta.url), "utf8"),
    )
    expect(await packageObserved.promise).toEqual({
      openedAt: expect.any(Number), state: "open", package: { name: "Sales.lgp", path: "/user/Sales.lgp" },
    })
    const packagePath = "/user/window.lgp"
    expect(await runtime.request("packageAccess", { packagePath })).toEqual({
      packages: [{ path: packagePath, readOnly: true }],
    })
    for (const prepared of [false, true, false]) {
      await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared }))
      expect(await runtime.request("list")).toEqual({
        prepared,
        tools: [
          { name: "fixture", inputSchema: { type: "object" } },
          { name: "dock_node_apply", inputSchema: { type: "object" } },
          { name: "dock_workspace_observe", inputSchema: { type: "object" } },
        ],
      })
    }
    for (const state of [
      { activeWork: true, unsettledWork: true },
      { activeWork: false, unsettledWork: true },
      { activeWork: false, unsettledWork: false, readCleanupPending: true },
      { activeWork: false, unsettledWork: false },
    ]) {
      await Bun.write(work, JSON.stringify(state))
      expect(await runtime.request("work")).toEqual({ ...state, dispatching: false, busy: null })
    }
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, schema: snapshot }))
    expect(await runtime.request("packageSchema")).toEqual(snapshot)
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true }))
    const sourcePath = join(directory, "sales_2025.csv")
    const csv = "amount\n42\n"
    await Bun.write(sourcePath, csv)
    const admitted = await runtime.request("admit", {
      userMessage: "msg_upload",
      files: [{
        sourcePath, name: "sales_2025.csv", originalName: "sales#2025.csv", bytes: Buffer.byteLength(csv),
        sha256: createHash("sha256").update(csv).digest("hex"),
        upload: { directory: "/user", overwrite: "reject" },
      }],
    }) as { artifact_id: string; upload: { grant_id: string } }[]
    const [{ artifact_id: artifactId, upload: { grant_id: grantId } }] = admitted
    await expect(runtime.request("artifactUploadTarget", { artifactId, grantId })).resolves.toEqual({
      name: "sales#2025.csv", destination: "/user/sales_2025.csv",
    })
    await expect(runtime.request("artifactUploadTarget", { artifactId, grantId: `typo-${grantId}` })).rejects.toMatchObject({
      message: "LOGINOM_UPLOAD_GRANT_NOT_FOUND",
      details: { reason: expect.stringContaining("dock_action_describe") },
    })
    const args = { intent: "open_package", operation_id: "local-package" }
    const packageArtifact = { artifactID: "artifact", uploadGrantID: "grant" }
    const uploadProgress: unknown[] = []
    const packageResult = await runtime.request("call", {
      name: "dock_prepare", arguments: args, packageArtifact, stepProgress: true,
      writeReceipt: { owner: "owner", operationID: args.operation_id, fresh: true },
    }, undefined, (progress) => uploadProgress.push(progress))
    const [verified] = uploadProgress.flatMap((progress) =>
      progress && typeof progress === "object" && "upload" in progress ? [progress.upload] : [],
    )
    expect(verified).toMatchObject({
      operationId: "package:upload", name: "demo.lgp", folder: "/user", destination: "/user/demo.lgp",
      runtimeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
    expect(packageResult).toEqual({
      result: {
        content: [{ type: "text", text: JSON.stringify({ args, pair: packageArtifact, private: true }) }],
        structuredContent: { local_package_upload: {
          status: "SUCCEEDED", upload_operation_id: "package:upload", destination: "/user/demo.lgp",
          upload_completion_verified: true, cleanup_complete: true,
        } },
        _meta: { loginomFields: { upload: verified, package_schema: {
          source: "window", generation: 1, document_id: "new-document", workflow_id: "new-workflow",
        } } },
      },
      recoveryPending: false,
      activeWork: false,
      writeVerdict: "applied",
    })
    expect(await runtime.request("packageCopy", { action: "replace-original", confirmed: true, sourcePath: "/user/Edit.lgp" })).toEqual({
      output: { path: "/user/Plan.lgp", backupPath: "/user/Plan — до правки.lgp" },
    })
    const transfer = {
      operation_id: "delivery",
      status: "SUCCEEDED",
      output: {
        status: "SUCCEEDED",
        upload_operation_id: "delivery:upload",
        destination: "/user/sales.tsv",
        upload_completion_verified: true,
        cleanup_complete: true,
      },
    }
    const statusArgs = (state: string) => ({
      name: "dock_artifact_delivery_status",
      arguments: { reply: { content: [], structuredContent: { ...transfer, state } } },
    })
    expect(await runtime.request("call", statusArgs("running"))).toEqual({
      result: statusArgs("running").arguments.reply,
      recoveryPending: false,
      activeWork: false,
    })
    expect(await runtime.request("call", statusArgs("settled"))).toEqual({
      result: {
        ...statusArgs("settled").arguments.reply,
        _meta: { loginomFields: { upload: {
          operationId: "delivery:upload", name: "sales.tsv", folder: "/user", destination: "/user/sales.tsv",
          runtimeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        } } },
      },
      recoveryPending: false,
      activeWork: false,
    })
    const savedPath = "/account/saved.lgp"
    const savedFileRead = {
      kind: "savedFileRead", scope: "package", nodeCount: 2, workflowGuidMatch: true,
      file: { mtime: "2026-11-27T15:00:00.000Z", size: 1024, hash: "b".repeat(64) },
    }
    for (const status of ["NOT_APPLIED", "FAILED", "SUCCEEDED"]) {
      const operationId = "save-" + status.toLowerCase()
      const result = await runtime.request("call", {
        name: "dock_action_run",
        arguments: { operation_id: operationId, action_key: "package.save_checkpoint", status, path: savedPath,
          savedFile: { fileExists: true, evidence: savedFileRead } },
      })
      expect(result).toMatchObject({
        result: {
          content: [{ type: "text", text: status }],
          _meta: {
            loginomFields: { busy: { version: 1, windowId: expect.any(String), operationId, active: false } },
            loginom: {
              v: 1, operationId, status, state: "settled",
              ...(status === "SUCCEEDED" && {
                evidence: [{ kind: "saved", path: savedPath }, { kind: "savedFilePresence", fileExists: true }, savedFileRead],
              }),
            },
          },
        },
      })
      if (status !== "SUCCEEDED") expect(result).not.toHaveProperty("result._meta.loginom.evidence")
    }
    const receipt = {
      result_version: "user-v1",
      operation_id: "test-operation",
      state: "settled",
      status: "SUCCEEDED",
      node: { node_id: "node-guid", label: "test node", type: "transform.filter_data" },
      output: {
        ports: [
          {
            port: 0,
            port_guid: "port-guid",
            fresh: true,
            row_count: 3,
            sample_complete: true,
            schema: [{ index: 0, name: "test_name", type: "string" }],
            sample: ["contest result", "fixture", "private-password"].map((value) => [{ type: "string", value }]),
          },
        ],
      },
    }
    const content = [{ type: "text", text: JSON.stringify(receipt) }]
    const updates: unknown[] = []
    const busy = { version: 1, windowId: expect.any(String), operationId: "test-operation", active: false }
    expect(
      await runtime.request("call", {
        name: "dock_node_apply",
        arguments: { content, structuredContent: receipt },
        scanReceipt: {},
        stepProgress: true,
      }, undefined, update => updates.push(update)),
    ).toMatchObject({
      result: {
        content,
        _meta: {
          loginomFields: { busy },
          loginom: {
            operationId: "test-operation",
            node: { label: "test node" },
            evidence: [{ kind: "tableRead", port: 0, portGuid: "port-guid", rowsRead: 3, rowCount: 3 }],
            verificationStale: true,
            ports: [
              {
                preview: {
                  schema: [{ name: "test_name" }],
                  sample: [[{ value: "contest result" }], [{ value: "[redacted]" }], [{ value: "[redacted]" }]],
                },
              },
            ],
          },
        },
      },
    })
    expect(updates).toEqual([{ busy: { ...busy, active: true } }, { busy }])
    const nativeMessage = "ODBC: PWD=sample phrase with spaces;UID=reader"
    const failure = {
      ...receipt,
      operation_id: "native-failure",
      status: "FAILED",
      error: {
        code: "NODE_EXECUTION_FAILED",
        message: nativeMessage,
        native: { source: "native_group_error_details", message: nativeMessage },
      },
    }
    const terminal = await runtime.request("call", {
      name: "dock_node_apply",
      arguments: { content, structuredContent: failure },
      scanReceipt: {},
    })
    expect(terminal).toMatchObject({
      result: {
        _meta: {
          loginom: { operationId: "native-failure", status: "FAILED" },
          loginomFields: {
            busy: { ...busy, operationId: "native-failure" },
            error: {
              code: "NODE_EXECUTION_FAILED",
              source: "loginom",
              attribution: "after_launch",
              message: "ODBC: [redacted];UID=reader",
            },
          },
        },
      },
    })
    expect(terminal).not.toMatchObject({ result: { _meta: { loginom: { error: expect.any(Object) } } } })
    const projectionFailure = await runtime.request("call", {
      name: "dock_node_apply",
      arguments: { content, structuredContent: { ...receipt, operation_id: "projection-error", projectionError: true } },
      scanReceipt: {},
    })
    expect(projectionFailure).toMatchObject({ result: { content } })
    const attempts = join(directory, "state/generations/1/chats/chat/attempts")
    const [attempt] = await readdir(attempts)
    const journal = await readFile(join(attempts, attempt, "execution-events.jsonl"), "utf8")
    expect(journal).not.toContain("private-password")
    expect(JSON.parse(journal.trim())).toMatchObject({
      phase: "feed_projection_failed",
      error: { message: "Projection error with password: [redacted]" },
    })
    const lastBusy = { ...busy, operationId: "projection-error" }
    await Bun.write(
      work,
      JSON.stringify({
        activeWork: false,
        unsettledWork: true,
        graph: { document: "doc", workflow: "wf", nodes: [], links: [] },
      }),
    )
    expect(await runtime.request("call", { name: "fixture", arguments: {} })).toEqual({
      result: { content: [] },
      recoveryPending: true,
      activeWork: false,
    })
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, readCleanupPending: true }))
    expect(await runtime.request("call", { name: "fixture", arguments: {} })).toEqual({
      result: { content: [] },
      recoveryPending: false,
      activeWork: false,
      readCleanupPending: true,
    })
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false }))
    await Bun.write(snapshotHold, "")
    const pendingSnapshot = runtime.request("packageState")
    const call = runtime
      .request("call", { name: "fixture", arguments: { hold: true } })
      .catch((error: unknown) => error)
    const platform = process.platform === "win32" ? "manual" : "focused"
    try {
      expect(await runtime.request("packageSchema")).toBeNull()
      expect(await runtime.request("work")).toEqual({ activeWork: false, unsettledWork: false, dispatching: true, busy: lastBusy })
      expect(await runtime.request("packageState", undefined, 1000)).toEqual({ staleForSeconds: 2 })
      expect(await runtime.request("placeWindow", windowBounds)).toBe("unchanged")
      expect(await runtime.request("showWindow")).toBe(platform)
      expect(await runtime.request("checkStepState", { operationId: "pending" })).toEqual({
        state: "busy", retryAvailable: false,
      })
    } finally {
      await Bun.write(snapshotRelease, "")
      expect(await runtime.request("interrupt")).toEqual({ interrupted: true })
    }
    expect(await pendingSnapshot).toEqual({ staleForSeconds: null })
    expect(await call).toMatchObject({ message: "LOGINOM_RUNTIME_FAILED" })
    expect(await runtime.request("work")).toEqual({ activeWork: false, unsettledWork: false, dispatching: false, busy: lastBusy })
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, holdSchema: true }))
    const reading = runtime.request("packageSchema")
    expect(await runtime.request("work")).toMatchObject({ dispatching: true })
    expect(await runtime.request("call", { name: "fixture", arguments: {} })).toMatchObject({ result: { content: [] } })
    expect(await reading).toBeNull()
    const readingBeforePrepare = runtime.request("packageSchema")
    expect(await runtime.request("work")).toMatchObject({ dispatching: true })
    const stepArgs = { operation_id: "schema-preemption" }
    const write = await runtime.request("write-outcome.prepare", { name: "dock_node_apply", arguments: stepArgs })
    expect(write).toMatchObject({
      effect: "node", operation: "dock_node_apply",
      receipt: { operationID: stepArgs.operation_id, fresh: true },
    })
    expect(await readingBeforePrepare).toBeNull()
    expect(await runtime.request("call", { name: "dock_node_apply", arguments: stepArgs })).toMatchObject({
      result: { content: [] },
    })
    const stalled = runtime.request("placeWindow", windowBounds, 2500)
    const tool = runtime.request("call", { name: "fixture", arguments: {} }, 2500)
    expect(await Promise.all([stalled, tool])).toEqual([
      "layout-unavailable",
      { result: { content: [] }, recoveryPending: false, activeWork: false },
    ])
    expect(await runtime.request("placeWindow", windowBounds)).toBe("layout-unavailable")
    expect(await runtime.request("placeWindow", windowBounds, 2500)).toBe("layout-unavailable")
    expect(await runtime.request("placeWindow", { ...windowBounds, x: 800 })).toBe("unchanged")
    expect(await runtime.request("placeWindow", windowBounds)).toBe("placed")
    expect(await runtime.request("placeWindow", windowBounds)).toBe("placed")
    expect(await runtime.request("placeWindow", { ...windowBounds, x: 800 })).toBe("unchanged")
    await Bun.write(work, JSON.stringify({ activeWork: true, unsettledWork: true, browserLeft: 1050 }))
    expect(await runtime.request("placeWindow", windowBounds)).toBe("moved")
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false }))
    expect(await runtime.request("placeWindow", windowBounds)).toBe("moved")
    expect(await runtime.request("showWindow")).toBe(platform)
    await Bun.write(work, JSON.stringify({ dirty: true }))
    expect(await runtime.request("preparePackageQuit", "dirty")).toBe(false)
    expect(await runtime.request("releasePackageQuit", "dirty")).toBe(true)
    await Bun.write(work, JSON.stringify({ dirty: false, newPageOnQuit: true }))
    expect(await runtime.request("preparePackageQuit", "clean")).toBe(true)
    await expect(runtime.request("call", { name: "fixture", arguments: {} })).rejects.toThrow()
    await Bun.write(work, JSON.stringify({ failQuitRelease: true }))
    expect(await runtime.request("releasePackageQuit", "clean")).toBe(false)
    await expect(runtime.request("call", { name: "fixture", arguments: {} })).rejects.toThrow()
    await Bun.write(work, JSON.stringify({ holdFirstQuitRelease: true }))
    expect(await runtime.request("releasePackageQuit", "clean", 4000)).toBe(false)
    await expect(runtime.request("call", { name: "fixture", arguments: {} })).rejects.toThrow()
    expect(await runtime.request("releasePackageQuit", "clean", 4000)).toBe(true)
    expect(await runtime.request("call", { name: "fixture", arguments: {} })).toMatchObject({ result: { content: [] } })
  } finally {
    await runtime.close()
    expect(await runtime.exited).toEqual({ code: 0, signal: null })
    const updated = await startRuntime("chat", { desktopWindow: true }, 2, "http://example.test/?testable=true")
    try {
      expect(await updated.request("packageCopy", { action: "save-version", operationId: crypto.randomUUID() })).toEqual({
        output: { path: "/user/Plan.lgp", backupPath: "/user/Plan — до правки.lgp" },
      })
    } finally {
      await updated.close()
    }
  }
  await Bun.write(work, JSON.stringify({ logoutAfterSave: true }))
  const saved = await startRuntime("saved-package", { desktopWindow: true })
  try {
    expect(await saved.request("preparePackageQuit", "saved-package")).toBe(true)
  } finally {
    await saved.close()
    expect(await saved.exited).toEqual({ code: 0, signal: null })
  }
  await Bun.write(work, JSON.stringify({}))
  const closed = await startRuntime("closed-window", { desktopWindow: true })
  try {
    await Bun.write(work, JSON.stringify({ closedWindow: true, otherWindow: true }))
    expect(await closed.request("packageState", { inventory: true })).toBeNull()
    expect(await closed.request("preparePackageQuit", "other-window")).toBe(false)
    await Bun.write(work, JSON.stringify({ closedWindow: true }))
    expect(await closed.request("packageState", { inventory: true })).toEqual({
      open: false, path: null, modified: null, targetId: null,
    })
    expect(await closed.request("preparePackageQuit", "empty-window")).toBe(true)
    await expect(closed.request("call", { name: "fixture", arguments: {} })).rejects.toThrow()
    expect(await closed.request("releasePackageQuit", "empty-window")).toBe(true)
  } finally {
    await closed.close()
  }
  // All error-producing admission, managed entry, supervision, HostPort,
  // transport and adapter code is production code. Only browser/Help are fixtures.
  await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true }))
  await rm(snapshotHold, { force: true })
  await stageKnowledgeFixture(directory)
  await mkdir(join(directory, "bin"))
  await symlink(node, join(directory, "bin/node"))
  await Bun.write(join(directory, "resource-manifest.json"), JSON.stringify({}))
  const root = join(directory, "host")
  const codec = credentials("linux")
  const store = connectionStore(join(root, "connection"), codec)
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "secret-key",
    password: "secret-password",
  })
  await store.activate(1)
  // The window IPC below is Desktop's: only a runtime started for a desktop window controls it (#1566).
  const host = await createLoginomHost({ root, resources: directory, codec, environment: {}, desktopWindow: true })
  const channel = new MessageChannel()
  const port = loginomHostPort(
    {
      postMessage: (data) => channel.port1.postMessage(data),
      on: (event, listener) => channel.port1.on(event, event === "message" ? (data) => listener({ data }) : listener),
      start: () => channel.port1.start(),
    },
    host,
  )
  const sharedPort = {
    postMessage: (data: unknown) => channel.port2.postMessage(data),
    on: (_event: "message", listener: (event: { data: unknown }) => void) =>
      channel.port2.on("message", (data) => listener({ data })),
    start: () => channel.port2.start(),
  }
  LoginomHost.connect(sharedPort)
  const privateHost = transport(sharedPort)
  const original = host.inputs
  const fault = { name: "" }
  // Deterministically reproduce a source disappearing/changing after the Host
  // snapshot and before runtime readVerified. Never replace its error logic.
  host.inputs = async (...args) => {
    const files = await original(...args)
    const path = files[0].sourcePath
    if (fault.name === "missing") await unlink(path)
    if (fault.name === "directory") {
      await unlink(path)
      await mkdir(path)
    }
    if (fault.name === "denied") await chmod(path, 0)
    if (fault.name === "changed") await Bun.write(path, "changed")
    if (fault.name === "unknown") throw Error("unexpected secret-password /private/path")
    return files
  }
  try {
    await waitForKnowledge(host)
    const sessionID = Session.ID.make("ses_file_errors")
    expect(await host.packageSchema(sessionID)).toBeNull()
    const run = await LoginomHost.acquire(sessionID)
    if (!run) throw Error("Adapter unavailable")
    await run.scope(
      "bind",
      Schema.decodeUnknownSync(HostTaskScope.Info)({ taskMessageID: "msg_original", profile: "loginom-automation" }),
    )
    await host.runtime(1, chatId(sessionID))
    await run.tools()
    expect(await host.packageAccess({ sessionID, packagePath: "/user/reattached.lgp" })).toEqual({
      packagePath: "/user/reattached.lgp",
      kind: "read_only",
      lockMarker: "unknown",
    })
    await run.call("dock_prepare", {}, "msg_original")
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true,
      schema: { ...snapshot, name: "Fixture", navigation_path: [] } }))
    expect(await host.packageSchema("other-conversation")).toBeNull()
    expect(await host.packageSchema(sessionID)).toMatchObject({
      source: "window", generation: 1, workflow: { document_id: snapshot.document, workflow_id: snapshot.workflow },
    })
    expect(await host.showWindow(sessionID)).toBe(process.platform === "win32" ? "manual" : "focused")
    expect(await host.listWindows()).toEqual([
      {
        sessionID, generation: 1, openedAt: expect.any(Number), state: "open",
        package: { name: "Sales.lgp", path: "/user/Sales.lgp" },
      },
    ])
    await run.tools()
    const manualSessionID = Session.ID.make("ses_manual_edits")
    const messageID = SessionMessage.ID.make("msg_original")
    let manualRun: Awaited<ReturnType<typeof LoginomHost.acquire>>
    type DockPlugin = Parameters<typeof dockTools>[0]["plugin"]
    const captured: { transform?: Parameters<DockPlugin["tool"]["transform"]>[0] } = {}
    const dock = await dockTools({
      plugin: {
        location: { directory: AbsolutePath.make(directory) },
        tool: {
          transform: async (transform) => {
            captured.transform = transform
            return { dispose: async () => undefined }
          },
          reload: async () => undefined,
        },
        model: { list: async () => { throw Error("No model access in fixture") } },
        session: { context: async () => [], get: async () => { throw Error("Unexpected session lookup") } },
        storage: { set: async () => undefined },
      },
      files: { ask: async () => undefined, snapshot: async () => { throw Error("Unexpected file snapshot") } },
      profiles: directory,
      ready: () => true,
      lease: async (id) => (id === manualSessionID ? manualRun : run),
      task: async () => messageID,
      failure: () => undefined,
      wrap: (tool) => tool,
    })
    await dock.refresh(sessionID, "loginom-automation", undefined)
    type Editor = Parameters<NonNullable<typeof captured.transform>>[0]
    const tools = new Map<string, Parameters<Editor["add"]>[0]>()
    captured.transform?.({
      add: (tool) => tools.set(tool.name, tool),
      list: () => [], get: () => undefined, namespace: () => undefined, update: () => undefined, remove: () => undefined,
    })
    const tool = tools.get("loginom_fixture")
    if (!tool) throw Error("Fixture tool not registered")
    const apply = tools.get("loginom_dock_node_apply")
    if (!apply) throw Error("Apply tool not registered")
    const updates: unknown[] = []
    const entered = Promise.withResolvers<void>()
    const running = tool.execute({ progressFixture: true }, {
      sessionID, messageID, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("fixture"),
      signal: new AbortController().signal,
      progress: async (update) => { updates.push(update); entered.resolve() },
    })
    await Promise.race([entered.promise, running])
    const active = await LoginomHost.busy(sessionID)
    if (!active) throw Error("Protected operation did not publish a live snapshot")
    expect(active).toMatchObject({ version: 1, windowId: expect.any(String), operationId: "progress-operation", active: true })
    const result = await running
    const settled = { ...active, active: false }
    const runningMetadata = { v: 1, operationId: active.operationId, state: "running", busy: active }
    const settledMetadata = { v: 1, operationId: active.operationId, state: "settled", busy: settled }
    expect(await LoginomHost.busy(sessionID)).toEqual(settled)
    expect(result).toEqual({ content: "original model result", metadata: { generation: 1 } })
    expect(updates).toEqual([
      { loginom: runningMetadata },
      { loginom: runningMetadata, loginomStep: { version: 1, phase: "configuring", nodeType: "transform.group_data", substep: { kind: "fields", index: 2, total: 3 }, startedAt: expect.any(Number), lastReplyAt: expect.any(Number), stalledSince: null } },
      { loginom: runningMetadata, loginomStep: { version: 1, phase: "reading", nodeType: "transform.group_data", substep: null, startedAt: expect.any(Number), lastReplyAt: expect.any(Number), stalledSince: null } },
      { loginom: settledMetadata, loginomStep: { version: 1, phase: "reading", nodeType: "transform.group_data", substep: null, startedAt: expect.any(Number), lastReplyAt: expect.any(Number), stalledSince: null } },
    ])
    expect(await tool.execute({ packageFacts: true }, {
      sessionID, messageID, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("package-facts"),
      signal: new AbortController().signal,
      progress: async () => undefined,
    })).toEqual({
      content: "package prepared",
      metadata: { generation: 1, loginom: {
        v: 1, operationId: "prepare-operation", state: "settled", verificationStale: true,
        agentCopy: { originalPath: "/original.lgp", path: "/copy.lgp" },
        packageAccess: { packagePath: "/copy.lgp", kind: "writable" },
      } },
    })
    await Bun.sleep(1_600)
    expect(updates).toHaveLength(4)
    for (const [name, code] of [
      ["missing", "LOGINOM_FILE_NOT_FOUND"],
      ["directory", "LOGINOM_FILE_NOT_REGULAR"],
      ["denied", "LOGINOM_FILE_ACCESS_DENIED"],
      ["changed", "LOGINOM_FILE_CHANGED"],
      ["oversize", "LOGINOM_FILE_TOO_LARGE"],
      ["unknown", "LOGINOM_HOST_REQUEST_FAILED"],
    ]) {
      fault.name = name
      const files = [
        { name: "data.csv", data: Buffer.alloc(name === "oversize" ? 16 * 1024 * 1024 + 1 : 3, 65).toString("base64") },
      ]
      const error = await run.admit("msg_" + name, files).then(
        () => {
          throw Error("Expected refusal")
        },
        (error: unknown) => error,
      )
      expect(error).toMatchObject({ message: code })
      if (name === "oversize")
        expect(error).toMatchObject({ details: { actual: 16 * 1024 * 1024 + 1, limit: 16 * 1024 * 1024 } })
      const text =
        error instanceof Error
          ? error.message + JSON.stringify("details" in error ? error.details : undefined)
          : String(error)
      expect(text).toContain(code)
      expect(text).not.toMatch(/secret|sourcePath|\/private|stack|AAAA/)
      expect(host.journal.pending()).toEqual([])
      // The same known admission error in a scenario call also precedes
      // journal admission and must retain its cause, never CALL_UNCERTAIN.
      const callError = await run
        .call("fixture", {}, "msg_original", undefined, [{ userMessage: "msg_call_" + name, files }])
        .catch((error: unknown) => error)
      expect(callError).toMatchObject({ message: code })
    }
    fault.name = ""
    await Bun.write(work, JSON.stringify({ activeWork: true, unsettledWork: true, prepared: true }))
    expect(await run.call("fixture", { pendingFixture: true }, "msg_original")).toMatchObject({
      structuredContent: { state: "pending" },
    })
    const background = await LoginomHost.busy(sessionID)
    if (!background) throw Error("Protected operation did not retain its snapshot")
    expect(background).toMatchObject({ operationId: "pending-operation", active: true })
    expect(await LoginomHost.busy("different-chat")).toBeNull()
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true }))
    await run.call("fixture", { settleFixture: true }, "msg_original")
    expect(await LoginomHost.busy(sessionID)).toEqual({ ...background, active: false })
    const lostArgs = { operation_id: "lost-write", failAfterDispatch: true }
    const blocked = { message: "LOGINOM_CALL_UNCERTAIN", details: { operationId: "lost-write" } }
    expect(await run.call("dock_node_apply", lostArgs, "msg_original").catch((error: unknown) => error)).toMatchObject(blocked)
    expect(await run.call("dock_node_apply", { operation_id: "premature" }, "msg_original").catch((error: unknown) => error)).toMatchObject(blocked)
    const modelError = await apply.execute({ operation_id: "premature" }, {
      sessionID, messageID, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("blocked-write"),
      signal: new AbortController().signal, progress: async () => {},
    }).catch((error: unknown) => error)
    expect(modelError).toBeInstanceOf(Tool.Error)
    expect(modelError).toMatchObject({ message: expect.stringContaining("LOGINOM_CALL_UNCERTAIN"), metadata: {
      loginom: { operationId: "lost-write", step: { outcome: "check_required", retryAvailable: false } },
    } })
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true, checkId: "lost-write" }))
    expect(await privateHost.request("checkStepState", { sessionID: "foreign-chat", operationId: "lost-write" }))
      .toEqual({ state: "unavailable", retryAvailable: false })
    expect(await privateHost.request("checkStepState", { sessionID, operationId: "lost-write" }))
      .toMatchObject({ state: "observed", retryAvailable: true })
    expect(await run.call("dock_node_apply", { operation_id: "next" }, "msg_original")).toMatchObject({ content: [] })

    // Once dispatch has started, a thrown file-shaped error cannot certify
    // no effect and must still become CALL_UNCERTAIN.
    fault.name = ""
    const uncertain = await run
      .call("fixture", { failAfterDispatch: true }, "msg_original")
      .catch((error: unknown) => error)
    expect(uncertain).toMatchObject({ message: "LOGINOM_CALL_UNCERTAIN" })
    await run.release()
    expect(await LoginomHost.busy(sessionID)).toEqual({ ...background, active: false })

    const observe = tools.get("loginom_dock_workspace_observe")
    if (!observe) throw Error("Workspace observation tool not registered")
    for (const [index, label] of ["Импорт", "Продажи"].entries()) {
      const task = SessionMessage.ID.make("msg_step_" + index)
      await Bun.write(work, JSON.stringify({
        activeWork: false,
        unsettledWork: false,
        prepared: true,
        graph: {
          document: "doc",
          workflow: "wf",
          nodes: [{ guid: "import", label, type: "import", position: { x: 0, y: 0 } }],
          links: [],
        },
      }))
      manualRun = await LoginomHost.acquire("manual-edits")
      if (!manualRun) throw Error("Adapter unavailable")
      await dock.refresh(manualSessionID, "loginom-automation", undefined, task)
      if (index === 0) {
        await manualRun.call("dock_prepare", {}, task)
        await dock.refresh(manualSessionID, "loginom-automation", undefined, task)
      }
      const call = (id: string) => observe.execute({ scope: "graph" }, {
        sessionID: manualSessionID, messageID: task, agent: Agent.ID.make("fixture"), id: Tool.CallID.make(id),
        signal: new AbortController().signal, progress: async () => undefined,
      })
      const observed = await call("first-tool")
      if (index === 0) expect(observed.metadata).toEqual({ generation: 1 })
      else {
        expect(observed.content).toContain("Учёл ваши правки в Loginom: переименовали «Импорт» → «Продажи».")
        expect(observed.metadata).toEqual({
          generation: 1,
          loginom: {
            v: 1, operationId: "runtime-observe-2", state: "settled",
            manualEdits: {
              edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }],
              omitted: 0,
            },
            verificationStale: true,
          },
        })
        expect((await call("second-tool")).metadata).toEqual({ generation: 1 })
      }
      await manualRun.release()
    }
  } finally {
    LoginomHost.disconnect()
    await port.close()
    await host.close()
    channel.port1.close()
    channel.port2.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
