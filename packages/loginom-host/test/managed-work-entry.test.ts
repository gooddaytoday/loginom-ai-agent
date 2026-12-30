import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink } from "node:fs/promises"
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
import { DockReply } from "../src/loginom-result"
import { transport } from "../src/transport"
import { HostTaskScope } from "../src/task-scope"
import { SessionV1 } from "../src/session-v1"
import type { ManualEdits } from "../src/manual-edits"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { WindowSnapshot } from "../src/windows"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"
import { savedPackage, savedPackageWithNodes } from "./fixture/text-import-package"
import { dockToolResult, dockTools } from "../../loginom-agent/src/dock"
import { exportReceipts } from "../../loginom-agent/src/export-receipts"

const fixtureRuntimeSessionId = "a39cf872-504a-4b54-a13e-aa94f9362b80"

async function managedFixture() {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "managed-work-entry-"))
  const work = join(directory, "work.json")
  const observeHold = join(directory, "hold-observe")
  const observeRelease = join(directory, "release-observe")
  const finishSample = join(directory, "finish-sample")
  const cancelledSample = join(directory, "cancelled-sample")
  const lateSampleCleanup = join(directory, "late-sample-cleanup")
  const comparisonStarted = join(directory, "comparison-started")
  const comparisonRelease = join(directory, "comparison-release")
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
    "runtime/src/validation-phases.mjs": await readFile(
      new URL("../../loginom-runtime/src/validation-phases.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/call-timeout.mjs": await readFile(
      new URL("../../loginom-runtime/src/call-timeout.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/client/lib/artifact-delivery-timeout.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/artifact-delivery-timeout.mjs", import.meta.url),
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
    "runtime/client/lib/saved-package-reader.mjs": `export * from ${JSON.stringify(
      new URL("../../loginom-runtime/client/lib/saved-package-reader.mjs", import.meta.url).href,
    )};`,
    "runtime/src/protected-operation.mjs": await readFile(
      new URL("../../loginom-runtime/src/protected-operation.mjs", import.meta.url), "utf8",
    ),
    "runtime/src/window-guard.mjs": await readFile(
      new URL("../../loginom-runtime/src/window-guard.mjs", import.meta.url), "utf8",
    ),
    "runtime/src/window-panel.mjs": await readFile(
      new URL("../../loginom-runtime/src/window-panel.mjs", import.meta.url), "utf8",
    ),
    "runtime/src/browser-window.mjs": await readFile(
      new URL("../../loginom-runtime/src/browser-window.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/package-access.mjs": await readFile(
      new URL("../../loginom-runtime/src/package-access.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/saved-copy-readback.mjs": await readFile(
      new URL("../../loginom-runtime/src/saved-copy-readback.mjs", import.meta.url),
      "utf8",
    ),
    "runtime/src/package-folder-path.mjs": await readFile(
      new URL("../../loginom-runtime/src/package-folder-path.mjs", import.meta.url),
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
        const frame = { url: () => 'http://example.test/app/' };
        const page = Object.assign(new EventEmitter(), {
          isClosed: () => JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8')).closedWindow === true,
          context: () => context,
          evaluate: async (_fn, { mode, packagePath, path, panel }) => {
            if (panel) return page.emit('panel-click', 'chat'), page.emit('panel-click', 'unknown');
            if (mode === "exists") return path === "/user/Plan.lgp";
            if (path !== undefined) return null;
            return { packages: [{ path: packagePath, readOnly: true }] };
          },
          waitForFunction: async () => ({ async dispose() {} }),
          // A person's click in the panel reaches the runtime through this binding.
          exposeBinding: async (_name, callback) => {
            page.on('panel-click', (action) => callback({ frame: page.mainFrame() }, action));
          },
          addInitScript: async () => {},
          mainFrame: () => frame,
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
    "runtime/client/lib/audit-file-writer.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/audit-file-writer.mjs", import.meta.url),
      "utf8",
    ),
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
    "runtime/client/lib/loginom-feed-metadata.mjs": `
      import assert from 'node:assert/strict';
      import { withLoginomMetadata as apply } from './loginom-feed-metadata-real.mjs';
      export * from './loginom-feed-metadata-real.mjs';
      export function withLoginomMetadata(reply, update) {
        if (update.receipt) {
          assert.equal(Object.hasOwn(update, 'evidence'), false, 'evidence belongs in receipt');
          assert.equal(Object.hasOwn(update, 'receiptWindow'), false, 'receiptWindow belongs in receipt');
        }
        return apply(reply, update);
      }`,
    "runtime/client/lib/loginom-feed-metadata-real.mjs": await readFile(
      new URL("../../loginom-runtime/client/lib/loginom-feed-metadata.mjs", import.meta.url), "utf8",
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
        return { artifactStore: await createArtifactStore({directory:managed.directory+'/artifacts',
          sessionId:'export-session', storageDirectories:config.storageDirectories}),
          browserConfig: ${JSON.stringify(work)}, metadata: {
          clientRevision: 'fixture',
          sessionId: ${JSON.stringify(fixtureRuntimeSessionId)},
          get workspaceReady() {
            const state = JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8'));
            return state.prepared === true && (!state.requirePreparation || this.fixturePrepared === true);
          }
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
      import { existsSync, readFileSync, writeFileSync } from 'node:fs';
      import { setTimeout } from 'node:timers/promises';
      import { mkdir, readFile, writeFile } from 'node:fs/promises';
      import { dirname } from 'node:path';
      import { withLoginomMetadata } from './loginom-feed-metadata.mjs';
      import { loginomFeedMetadata, loginomSaveMetadata } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/user-results.mjs", import.meta.url).href)};
      import { createPackageStateReader } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/package-state.mjs", import.meta.url).href)};
      import { createStepRetry } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/step-retry.mjs", import.meta.url).href)};
      import { nodeResultReply } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/node-result-reply.mjs", import.meta.url).href)};
      const work = () => JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8'));
      export let protect;
      export let saveReply;
      export let nodeReply;
      export let markPrepared;
      export let editFilter;
      export async function createBridge(_config, session, {packageCopy, presentNodeReply, protectOperation, presentCopyReview}) {
        protect = protectOperation;
        let reviewingSave;
        let cleanupUnconfirmed = false;
        let filter = 'original';
        editFilter = () => { filter = 'draft-filter'; };
        markPrepared = () => { session.metadata.fixturePrepared = true; };
        const readPackage = createPackageStateReader(session.metadata, 'http://example.test');
        const node = {document_id:'document', workflow_id:'workflow', node_id:'node'};
        const scope = {document_id:node.document_id, workflow_ref:{workflow_id:node.workflow_id}};
        const retry = createStepRetry({
          workspace: () => scope, receipt: () => undefined, busy: () => false, unsettled: () => false,
          confirmedSave: () => null, label: () => 'Export',
          observe: async () => ({status:'READY', graph:{complete:true, interaction_ready:true, nodes:[]}, modified:true}),
        });
       saveReply = async ({operation_id, action_key, status, path, savedFile}, signal) => {
        const end = await protectOperation(operation_id);
        end();
        if (work().holdCopyReview && status === 'SUCCEEDED') {
          reviewingSave = {operation_id, status, output:{package_ref:{path}}};
          writeFileSync(${JSON.stringify(comparisonStarted)}, '');
          try {
            while (!existsSync(${JSON.stringify(comparisonRelease)})) await setTimeout(5, undefined, {signal});
          } finally {
            reviewingSave = undefined;
          }
        }
        const {copyReview, copySkipped} = work();
        if (copyReview) presentCopyReview(copyReview);
        return presentNodeReply({content:[{type:'text',text:status}],
          ...(copySkipped ? {_meta:{loginomCopyReviewSkipped:copySkipped}} : {}),
          ...(work().trackFilter ? {structuredContent:{filter}} : {})}, options => status === 'SUCCEEDED'
          ? loginomSaveMetadata({operation_id,action_key,status,output:{package_ref:{path,active_identity:path}}}, {...options,savedFile})
          : {operationId:operation_id,state:'settled',status});
       };
       nodeReply = async reply => {
          const end = await protectOperation(reply.structuredContent.operation_id);
          end();
          return presentNodeReply(
            withLoginomMetadata(reply, {operationId:reply.structuredContent.operation_id, state:'settled', verificationStale:true,
              step:{outcome:'completed', retryAvailable:false, persistence:'step_unsaved', save:null}}),
            options => {
              if (reply.structuredContent.projectionError) throw Error('Projection error with password: private-password');
              return loginomFeedMetadata(reply, {...options, tool:'dock_node_apply'});
            });
       };
       return {
        inspectReviewingSave: async operationId => reviewingSave && operationId === reviewingSave.operation_id
          ? {content:[{type:'text', text:JSON.stringify({operation_id:operationId,
              output:{state:'resolved', outcome:reviewingSave}})}]}
          : undefined,
        server: { connect: async () => {} }, close: async ({ inputLocked }) => ({
          browser_transport_closed: true, browser_process_terminated: true, clipboard_leases_retained: 0,
          ...(work().logoutAfterSave && {
            package_cleanup: { policy: 'last_confirmed_own_save', status: 'SUCCEEDED',
              package_closed: true, logged_out: inputLocked === true },
          }),
        }),
        hasActiveWork: () => work().activeWork, hasUnsettledWork: () => work().unsettledWork,
        verifiedSavedCopyDigest: () => undefined,
        async packageCopy(action, input, signal) {
          signal.throwIfAborted();
          if (action === 'save-version' && (typeof input.operationId === 'string' || typeof input.revision === 'string')) {
            return JSON.parse(await readFile(packageCopy.file, 'utf8'));
          }
          if (action === 'review') return { reviewed: input.path };
          if (action !== 'replace-original' || input.confirmed !== true || input.sourcePath !== '/user/Edit.lgp') throw Error('unexpected copy action');
          if (!await packageCopy.storage.exists('/user/Plan.lgp')) throw Error('wrong Loginom window');
          const replacement = { path:'/user/Plan.lgp', backupPath:'/user/Plan — до правки.lgp', recordID:'c'.repeat(64) };
          await mkdir(dirname(packageCopy.file), { recursive:true });
          await writeFile(packageCopy.file, JSON.stringify(replacement));
          return replacement;
        },
        hasReadCleanupPending: () => work().readCleanupPending === true,
        planReadExports: async (name, args, approved) => {
          if (args.source_operation_id) throw Error(args.source_operation_id);
          return [...work().chained ?? [], ...approved, {guid:'asked-by-' + name, label:'', type:'exports.native'}];
        },
        callWithApprovedExports: async (name, args, approved) => withLoginomMetadata(
          {content:[{type:'text',text:JSON.stringify({status:'SUCCEEDED',name,approved})}]},
          {operationId:args.operation_id, state:'settled', step:{outcome:'completed', retryAvailable:false, persistence:'step_unsaved', save:null}}),
        hasUnconfirmedNodeOutputCleanup: () => cleanupUnconfirmed,
        recheckNodeOutputCleanup: async () => {
          if (existsSync(${JSON.stringify(lateSampleCleanup)})) cleanupUnconfirmed = false;
          return !cleanupUnconfirmed;
        },
        readNodeOutput: async ({portGuid}, signal) => {
          if (portGuid === 'lost-reply') { cleanupUnconfirmed = true; return null; }
          const uncertain = portGuid === 'uncertain-port';
          if (uncertain || !existsSync(${JSON.stringify(finishSample)})) {
            if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
            if (uncertain) { cleanupUnconfirmed = true; return null; }
            writeFileSync(${JSON.stringify(cancelledSample)}, '');
            while (!existsSync(${JSON.stringify(finishSample)})) await setTimeout(5);
          }
          return { rows: [[{ value: 'sample' }]] };
        },
        graphSnapshot: async () => {
          const state = work();
          return state.graphUnavailable || (state.requirePreparation && !session.metadata.workspaceReady) ? null : state.graph ?? null;
        },
        packageAction: async () => ({ status:work().holdCopyReview ? 'closed' : 'saved' }),
        packageSchema: async (_context, target, signal) => {
          if (work().holdSchema) await new Promise((resolve, reject) =>
            signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }));
          if (target?.workflow_id === 'saved-workflow' && target.document_id === work().schema?.document)
            return work().savedSchema;
          return work().schema;
        },
        async packageState(page, busy, inventory) {
          if (page.isClosed()) return readPackage(page, null, busy, inventory);
          if (inventory) {
            const state = work();
            if (!page.context().inputLocked || state.unknownInventory) return null;
            if (state.emptyWindow) return { open: false, path: null, modified: null };
            return { open: true, path: state.pathlessDraft ? null : '/user/Sales.lgp',
              modified: state.dirty === true || filter === 'draft-filter' };
          }
          if (!existsSync(${JSON.stringify(snapshotHold)})) return { open: true, path: '/user/Sales.lgp' };
          while (!busy && !existsSync(${JSON.stringify(snapshotRelease)})) await setTimeout(5);
          return { staleForSeconds: busy ? 2 : null };
        },
        applyWithScanReceipt: nodeReply,
        trackedStep: async (name, args, dispatch, signal) => {
          if (name !== 'dock_node_apply' || args.operation_id !== 'export-operation') return dispatch();
          const admitted = retry.admit(name, args);
          const execution_id = 'export-execution';
          const destination = '/user/secret-password/secret-password.csv';
          const lease = await session.artifactStore.stageOutput({
            ...node, execution_id, destination, session_id:'export-session',
          });
          await writeFile(lease.path, 'data');
          const file = await lease.verify(lease.name, 4);
          await lease.retain();
          const reply = nodeResultReply({
            operation_id:args.operation_id, state:'settled', outcome:{
              status:'SUCCEEDED', action_key:'node.apply', cleanup_complete:true,
              output:{node, execution:{status:'completed', execution_id}, output:{status:'complete', file_artifacts:[{
                ...file, verification_id:'export-operation:export-download',
                freshness_basis:'native_absence_check_and_completed_execution',
              }]}},
            },
          }, {userProfile:true, tool:name});
          const delivered = await presentNodeReply(reply, options => loginomFeedMetadata(reply, {...options, tool:name}));
          return retry.finish(name, args, delivered, admitted.step, signal);
        },
        knowsWriteOperation: id => id === work().checkId,
        checkStepState: async (id, signal) => {
          if (id !== work().checkId) return { state: 'unavailable', retryAvailable: false };
          if (work().holdCheck) {
            const entered = ${JSON.stringify(work)} + '.' + id;
            writeFileSync(entered, '');
            // The parent rewrites work.json while the check is held.
            while (!existsSync(entered + '.release')) {
              signal.throwIfAborted();
              await setTimeout(20);
            }
          }
          const continuation = id === 'checking';
          return { state: 'observed', retryAvailable: !continuation, ...(continuation ? { resumeAvailable: true } : {}),
            window: { path: null, modified: true, nodeCount: 1, linkCount: 0 },
            lastConfirmedStep: null, graphSinceLastConfirmedStep: 'unknown',
            step: { outcome: continuation ? 'check_required' : 'not_applied', retryAvailable: !continuation,
              persistence: continuation ? 'unknown' : 'step_unsaved', save: null },
          };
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
      const { existsSync, readFileSync, writeFileSync } = require('node:fs');
      let nextObservation = 0;
      exports.Client = class {
        async connect() {} async close() {}
        async listTools() {
          const names = ['fixture', 'dock_action_run', 'dock_node_apply', 'dock_workspace_observe', 'dock_action_describe', 'dock_node_read'];
          if (JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8')).holdCopyReview) names.push('dock_operation_inspect');
          return { tools: names
            .map(name => ({ name, inputSchema: { type: 'object' } })) };
        }
        async callTool(input, _unused, { signal }) {
          if (input.name === 'dock_artifact_delivery_status') return input.arguments.reply;
          if (input.name === 'dock_prepare') {
            if (input.arguments.fixtureNotReady) return {
              content: [{type:'text',text:JSON.stringify({prepared:false, workspace:{status:'NOT_READY', reason:'WORKFLOW_LOST'}})}],
            };
            const { markPrepared } = await import('../../../../lib/bridge.mjs');
            markPrepared();
          }
          if (input.arguments.fixtureEditFilter) {
            const { editFilter } = await import('../../../../lib/bridge.mjs');
            editFilter();
          }
          if (input.name === 'dock_action_run') {
            const { saveReply } = await import('../../../../lib/bridge.mjs');
            return saveReply(input.arguments, signal);
          }
          if (input.name === 'dock_node_apply' && input.arguments.fixtureNodeReply) {
            const { nodeReply } = await import('../../../../lib/bridge.mjs');
            return nodeReply(input.arguments.fixtureNodeReply);
          }
          if (input.name === 'dock_node_apply' && input.arguments.fixtureRename) {
            const state = JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8'));
            state.graph.nodes[0].label = input.arguments.fixtureRename;
            state.graph.matchesSaved = false;
            writeFileSync(${JSON.stringify(work)}, JSON.stringify(state));
            return { content: [{ type: 'text', text: 'Agent renamed the node' }] };
          }
          const observe = input.name === 'dock_workspace_observe' && input.arguments.scope === 'graph';
          if (observe || input.name === 'dock_node_read' && input.arguments.kind === 'source') {
            const mode = JSON.parse(readFileSync(${JSON.stringify(work)}, 'utf8')).observation;
            if (mode === 'hold') {
              signal.throwIfAborted();
              await new Promise((_, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                writeFileSync(${JSON.stringify(join(directory, "observation-entered"))}, '');
              });
            }
            if (!observe) return { content: [] };
            if (existsSync(${JSON.stringify(observeHold)})) {
              const { setTimeout } = await import('node:timers/promises');
              const { stepPhase } = await import('../../../../lib/step-progress.mjs');
              const { protect } = await import('../../../../lib/bridge.mjs');
              const end = await protect('observe-operation');
              try {
                stepPhase('reading');
                while (!existsSync(${JSON.stringify(observeRelease)})) await setTimeout(10, undefined, { signal });
              } finally {
                end();
              }
            }
            const { actionReply } = await import(${JSON.stringify(new URL("../../loginom-runtime/client/lib/action-reply.mjs", import.meta.url).href)});
            const { boundedUserToolReply } = await import(${JSON.stringify(new URL("../../loginom-runtime/client/lib/user-response-budget.mjs", import.meta.url).href)});
            const reply = actionReply({
              status: mode === 'NOT_APPLIED' || mode === 'FAILED' ? mode : 'SUCCEEDED',
              action_key: 'workspace.observe', operation_id: 'runtime-observe-' + ++nextObservation,
              output: { observation_id: 'ui-observation-ref', ui: { elements: [] },
                ...(mode === 'USER_RESPONSE_BUDGET' ? { oversized: 'x'.repeat(60 * 1024) } : {}) },
            }, { observe: true, userProfile: true });
            return boundedUserToolReply(reply, { tool: input.name });
          }
          if (input.name === 'dock_action_describe') {
            return { content: [{ type: 'text', text: JSON.stringify({ actions: [], node_types: [] }) }] };
          }
          if (input.arguments.failAfterDispatch) throw Error('LOGINOM_FILE_CHANGED');
          if (input.name === 'dock_node_apply' && input.arguments.nodeFixture) {
            return { content: [{ type: 'text', text: 'original node result' }],
              _meta: { loginom: { v: 1, operationId: 'node-step', state: 'settled', status: 'SUCCEEDED',
                node: { guid: 'fca4ee21-7521-4b4b-b99f-000000000008', label: 'Фильтр по дате', type: 'transform.filter_rows' } } },
              structuredContent: {
              result_version: 'user-v1', state: 'settled', status: 'SUCCEEDED', operation_id: 'node-step',
              node: { document_id: 'fixture-doc', workflow_id: 'fixture-workflow',
                node_id: '{FCA4EE21-7521-4B4B-B99F-000000000008}' },
            } };
          }
          if (input.arguments.spoofCleanupRefusal) throw Error('LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED');
          if (input.arguments.afterSample) {
            if (!require('node:fs').existsSync(${JSON.stringify(finishSample)})) throw Error('sample still running');
            return { content: [{ type: 'text', text: 'new turn ran' }] };
          }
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
  return { node, directory, work, snapshot, snapshotHold, snapshotRelease, src, observeHold, observeRelease, finishSample, cancelledSample, lateSampleCleanup, comparisonStarted, comparisonRelease }
}

async function managedHost(directory: string, node: string, desktopWindow: boolean, desktopWriteOutcomes = false) {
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
  const host = await createLoginomHost({ root, resources: directory, codec, environment: {}, desktopWindow, desktopWriteOutcomes })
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
  async function close() {
    LoginomHost.disconnect()
    await port.close()
    await host.close()
    channel.port1.close()
    channel.port2.close()
    await rm(directory, { recursive: true, force: true })
  }
  return { host, sharedPort, close }
}

async function managedDock(
  directory: string,
  lease: Parameters<typeof dockTools>[0]["lease"],
  task: Parameters<typeof dockTools>[0]["task"],
) {
  type DockPlugin = Parameters<typeof dockTools>[0]["plugin"]
  const receipts = exportReceipts(join(directory, "export-journal"))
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
    files: {
      ask: async () => undefined,
      snapshot: async () => { throw Error("Unexpected file snapshot") },
      uploadConsented: async () => false,
    },
    profiles: directory,
    ready: () => true,
    lease,
    task,
    recordExport: receipts.record,
    refusal: () => undefined,
    savesFreely: async () => false,
    agentSaves: async () => new Map(),
    decisionsNote: async () => undefined,
    wrap: (tool) => tool,
  })
  function tools() {
    type Editor = Parameters<NonNullable<typeof captured.transform>>[0]
    const items = new Map<string, Parameters<Editor["add"]>[0]>()
    captured.transform?.({
      add: (tool) => items.set(tool.name, tool),
      list: () => [], get: () => undefined, namespace: () => undefined, update: () => undefined, remove: () => undefined,
    })
    return items
  }
  return { dock, tools, receipts }
}

test("Host IPC reads the confirmed Save while its copy comparison is held", async () => {
  const { node, directory, work, comparisonStarted, comparisonRelease } = await managedFixture()
  const { host, sharedPort, close } = await managedHost(directory, node, true)
  const session = Session.ID.make("ses_held_comparison")
  const task = SessionV1.MessageID.make("msg_held_comparison")
  const runID = Promise.withResolvers<string>()
  LoginomHost.connect({
    ...sharedPort,
    postMessage(data) {
      if (Schema.is(Schema.Struct({ method: Schema.Literal("acquire"), input: Schema.Struct({ run: Schema.String }) }))(data))
        runID.resolve(data.input.run)
      sharedPort.postMessage(data)
    },
  })
  const client = transport(sharedPort)
  const path = "/user/Sales.lgp"
  const operation_id = "held-save"
  const closeInput = { sessionID: session, path, decision: "clean", close: true } satisfies Parameters<typeof host.packageAction>[0]
  let save: Promise<unknown> | undefined
  try {
    await waitForKnowledge(host)
    const run = await LoginomHost.acquire(session)
    if (!run) throw Error("Adapter unavailable")
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true, holdCopyReview: true }))
    await run.scope("bind", { taskMessageID: task, profile: "loginom-automation" })
    await run.call("dock_prepare", { intent: "open_package", package_path: path }, task)
    await run.tools()
    save = run.call("dock_action_run", { action_key: "package.save_checkpoint", operation_id, status: "SUCCEEDED", path }, task)
    void save.catch(() => undefined)
    const deadline = performance.now() + 5_000
    while (!(await Bun.file(comparisonStarted).exists()) && performance.now() < deadline) await Bun.sleep(5)
    expect(await Bun.file(comparisonStarted).exists()).toBe(true)
    const call = (name: string, args: unknown) =>
      runID.promise.then(run => client.request("call", { run, name, args, userMessage: task }, 2_000))
    const receipt = { operation_id, output: { state: "resolved", outcome: {
      operation_id, status: "SUCCEEDED", output: { package_ref: { path } },
    } } }
    const expectReceipt = (value: unknown) => {
      const { content } = Schema.decodeUnknownSync(DockReply)(value)
      expect(content[0]).toEqual({ type: "text", text: JSON.stringify(receipt) })
    }
    expectReceipt(await call("dock_operation_inspect", { operation_id }))
    const inspected = await Promise.race([
      run.call("dock_operation_inspect", { operation_id }, task, undefined,
        [{ userMessage: task, files: [{ name: "input.csv", data: "YQ==" }] }]),
      Bun.sleep(2_000).then(() => { throw Error("Inspect did not return before comparison release") }),
    ])
    expectReceipt(inspected)
    expect(await call("dock_operation_inspect", { operation_id: "another-save" }).catch((error: unknown) => error))
      .toMatchObject({ message: "LOGINOM_CALL_BUSY" })
    expect(await call("dock_workspace_observe", {}).catch((error: unknown) => error))
      .toMatchObject({ message: "LOGINOM_CALL_BUSY" })
    expect(await host.packageAction(closeInput)).toEqual({ status: "blocked" })
    await Bun.write(comparisonRelease, "")
    expect(await save).toMatchObject({ _meta: { loginom: { operationId: operation_id, status: "SUCCEEDED" } } })
    expect(await host.packageAction(closeInput)).toEqual({ status: "closed" })
    await run.release()
  } finally {
    await Bun.write(comparisonRelease, "")
    await save?.catch(() => undefined)
    client.close()
    await close()
  }
}, 25_000)

test("a saved copy that was not compared names the reason on its step", async () => {
  const { node, directory, work } = await managedFixture()
  const { host, close } = await managedHost(directory, node, true)
  const task = SessionV1.MessageID.make("msg_unread_copy")
  const path = "/user/Sales.lgp"
  const window = { activeWork: false, unsettledWork: false, prepared: true }
  const pair = async (...workflows: string[]) => ({
    originalPath: "/user/Plan.lgp",
    copyPath: path,
    revision: "a".repeat(64),
    original: Buffer.from(await savedPackageWithNodes('<Item Guid="import" DisplayName="Импорт"/>')).toString("base64"),
    copy: Buffer.from(await savedPackage(...workflows)).toString("base64"),
  })
  const workflow = '<WorkFlow><Nodes><Item Guid="import" DisplayName="Продажи"/></Nodes></WorkFlow>'
  try {
    await waitForKnowledge(host)
    const run = await LoginomHost.acquire(Session.ID.make("ses_unread_copy"))
    if (!run) throw Error("Adapter unavailable")
    await Bun.write(work, JSON.stringify(window))
    await run.scope("bind", { taskMessageID: task, profile: "loginom-automation" })
    await run.call("dock_prepare", { intent: "open_package", package_path: path }, task)
    await run.tools()
    const save = async (operation_id: string, state: object) => {
      await Bun.write(work, JSON.stringify({ ...window, ...state }))
      const reply = await run.call(
        "dock_action_run",
        { action_key: "package.save_checkpoint", operation_id, status: "SUCCEEDED", path },
        task,
      )
      const { content, metadata } = await dockToolResult(Schema.decodeUnknownSync(DockReply)(reply), run.generation, {
        toolCallId: operation_id,
        packageReview: { sessionID: "ses_unread_copy", turnID: "msg_save" },
      })
      expect(content).toBe("SUCCEEDED")
      return Object.keys(metadata ?? {}).filter((key) => /Package|CopyReview/.test(key)).map((key) => [key, metadata?.[key]])
    }

    // More modules than a comparison reads: the runtime delivered the pair, and the Host cannot use it.
    expect(await save("unreadable", { copyReview: await pair(...Array<string>(51).fill(workflow)) }))
      .toEqual([["loginomCopyReviewSkipped", "unreadable"]])
    expect(await save("refused", { copyReview: { ...(await pair(workflow)), revision: "short" } }))
      .toEqual([["loginomCopyReviewSkipped", "unreadable"]])
    // What the runtime itself found on the way passes through the Host.
    expect(await save("changed-original", { copySkipped: "original_changed" }))
      .toEqual([["loginomCopyReviewSkipped", "original_changed"]])
    expect(await save("readable", { copyReview: await pair(workflow) }))
      .toEqual([["loginomPackageChanges", expect.objectContaining({ copyPath: path })]])
    expect(await save("ordinary", {})).toEqual([])
    await run.release()
  } finally {
    await close()
  }
}, 25_000)

test("a lost sample reply allows Save and the next step after replacing an empty window", async () => {
  const { node, directory, work } = await managedFixture()
  const { host, close } = await managedHost(directory, node, true)
  const session = Session.ID.make("ses_sample_cleanup")
  const task = SessionV1.MessageID.make("msg_sample_cleanup")
  const path = "/user/Sales.lgp"
  const prepare = { intent: "open_package", package_path: path }
  const receipt = { generation: 1, operationId: "sample", executionId: "execution", portGuid: "lost-reply" }
  const preparedWindow = { activeWork: false, unsettledWork: false, prepared: true, requirePreparation: true }
  try {
    await waitForKnowledge(host)
    await Bun.write(work, JSON.stringify(preparedWindow))
    const first = await LoginomHost.acquire(session)
    if (!first) throw Error("Adapter unavailable")
    await first.scope("bind", { taskMessageID: task, profile: "loginom-automation" })
    await first.call("dock_prepare", prepare, task)
    await first.release()

    expect(await LoginomHost.readNodeOutput(session, receipt)).toBeNull()
    expect(host.journal.pending()).toEqual([])

    await Bun.write(work, JSON.stringify({ ...preparedWindow, emptyWindow: true }))
    const next = await LoginomHost.acquire(session)
    if (!next) throw Error("Adapter unavailable")
    await Bun.write(work, JSON.stringify(preparedWindow))
    await next.scope("bind", { taskMessageID: task, profile: "loginom-automation" })
    const refused = await next.call("dock_prepare", { ...prepare, fixtureNotReady: true }, task)
    expect(await dockToolResult(Schema.decodeUnknownSync(DockReply)(refused), next.generation)).toMatchObject({
      content: '{"prepared":false,"workspace":{"status":"NOT_READY","reason":"WORKFLOW_LOST"}}',
      metadata: { generation: 1 },
    })
    expect(refused).not.toHaveProperty("_meta.loginomWindowRestarted")
    const reopened = await next.call("dock_prepare", prepare, task).catch((error: unknown) => error)
    expect(reopened).toEqual({ content: [], _meta: { loginomWindowRestarted: true } })
    await next.tools()
    expect(await next.call("dock_action_run", {
      action_key: "package.save_checkpoint", operation_id: "save-after-sample", status: "SUCCEEDED", path,
    }, task)).toMatchObject({
      _meta: { loginom: { operationId: "save-after-sample", evidence: [{ kind: "saved", path }] } },
    })
    expect(await next.call("dock_node_apply", { operation_id: "next-step" }, task)).toEqual({ content: [] })
    expect(await dockToolResult(Schema.decodeUnknownSync(DockReply)(reopened), next.generation)).toEqual({
      content: "Окно Loginom перезапущено",
      metadata: { generation: 1, loginomWindowRestarted: true },
    })
    expect(await next.call("dock_prepare", prepare, task)).not.toHaveProperty("_meta.loginomWindowRestarted")
    expect(host.journal.pending()).toEqual([])
    await next.release()
  } finally {
    await close()
  }
}, 30_000)

// Finding 108: the process of a window ran out of memory. The next one opened the saved file and said nothing.
test("a window whose process died is reported by the first prepare after it, once", async () => {
  const { node, directory, work } = await managedFixture()
  const { host, close } = await managedHost(directory, node, true)
  const task = SessionV1.MessageID.make("msg_died")
  const prepare = { intent: "open_package", package_path: "/user/Sales.lgp" }
  try {
    await waitForKnowledge(host)
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true, requirePreparation: true }))
    const session = Session.ID.make("ses_died")
    const bind = async () => {
      const adapter = await LoginomHost.acquire(session)
      if (!adapter) throw Error("Adapter unavailable")
      await adapter.scope("bind", { taskMessageID: task, profile: "loginom-automation" })
      return adapter
    }
    const first = await bind()
    expect(await first.call("dock_prepare", prepare, task)).not.toHaveProperty("_meta.loginomWindowRestarted")
    const runtime = await host.runtime(1, chatId(session))
    Bun.spawnSync(["pkill", "-KILL", "-f", join(directory, "runtime/src/managed-entry.mjs")])
    await runtime.exited
    await first.release()
    // Also when the person's next message starts a new turn.
    const next = await bind()
    expect(await next.call("dock_prepare", prepare, task)).toHaveProperty("_meta.loginomWindowRestarted", true)
    expect(await next.call("dock_prepare", prepare, task)).not.toHaveProperty("_meta.loginomWindowRestarted")
    await next.release()
  } finally {
    await close()
  }
}, 30_000)

test.each(["late cleanup before acquire", "clean open package", "dirty package", "unknown package state", "pathless draft"])(
  "sample cleanup protects the original window with %s",
  async (scenario) => {
    const { node, directory, work, lateSampleCleanup } = await managedFixture()
    const { host, close } = await managedHost(directory, node, true)
    const session = Session.ID.make("ses_sample_draft")
    const task = SessionV1.MessageID.make("msg_sample_draft")
    const path = "/user/Sales.lgp"
    const prepare = { intent: "open_package", package_path: path }
    const save = { action_key: "package.save_checkpoint", operation_id: "save-draft-filter", status: "SUCCEEDED", path }
    const scope = { taskMessageID: task, profile: "loginom-automation" } satisfies HostTaskScope.Info
    try {
      await waitForKnowledge(host)
      await Bun.write(work, JSON.stringify({
        activeWork: false, unsettledWork: false, prepared: true, requirePreparation: true, trackFilter: true,
        unknownInventory: scenario === "unknown package state", pathlessDraft: scenario === "pathless draft",
      }))
      const first = await LoginomHost.acquire(session)
      if (!first) throw Error("Adapter unavailable")
      await first.scope("bind", scope)
      await first.call("dock_prepare", prepare, task)
      await first.tools()
      if (scenario === "late cleanup before acquire" || scenario === "dirty package")
        await first.call("fixture", { fixtureEditFilter: true }, task)
      await first.release()

      expect(await LoginomHost.readNodeOutput(session, {
        generation: 1, operationId: "sample", executionId: "execution", portGuid: "lost-reply",
      })).toBeNull()
      if (scenario === "late cleanup before acquire") await Bun.write(lateSampleCleanup, "")

      const next = await LoginomHost.acquire(session)
      if (!next) throw Error("Adapter unavailable")
      await next.scope("bind", scope)
      const prepared = await next.call("dock_prepare", prepare, task).catch((error: unknown) => error)
      await next.tools()
      if (scenario !== "late cleanup before acquire") {
        expect(prepared).toMatchObject({ message: "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED" })
        expect(await next.call("dock_action_run", save, task).catch((error: unknown) => error))
          .toMatchObject({ message: "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED" })
        await Bun.write(lateSampleCleanup, "")
      }
      expect(await next.call("dock_action_run", save, task)).toMatchObject({
        structuredContent: { filter: scenario === "late cleanup before acquire" || scenario === "dirty package" ? "draft-filter" : "original" },
        _meta: { loginom: { evidence: [{ kind: "saved", path }] } },
      })
      expect(prepared).not.toHaveProperty("_meta.loginomWindowRestarted")
      expect(host.journal.pending()).toEqual([])
      await next.release()
    } finally {
      await close()
    }
  },
  30_000,
)

test("managed runtime session ID reaches its shutdown diagnostic", async () => {
  const { directory, node, src } = await managedFixture()
  const stateDir = join(directory, "state")
  const closeDiagnosticsDir = join(directory, "ack")
  await mkdir(closeDiagnosticsDir)
  try {
    const runtime = await supervise({
      node, entry: join(src, "managed-entry.mjs"), resources: directory, stateDir, generation: 1, chat: "chat",
      closeDiagnosticsDir,
      connection: { url: "http://example.test", username: "user", apiKey: "fixture", password: "" },
      headless: true, environment: {},
    })
    await runtime.close()
    const acks = (await readdir(closeDiagnosticsDir)).filter((name) => name.startsWith("runtime-close-"))
    expect(acks).toHaveLength(1)
    expect(await Bun.file(join(closeDiagnosticsDir, acks[0])).json()).toMatchObject({
      session_id: fixtureRuntimeSessionId, closed_ack: true, exit_code: 0,
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 10_000)

test("the window's panel is updated while a tool runs, and its click comes back without a request", async () => {
  const { node, directory, work, src } = await managedFixture()
  const clicked: unknown[] = []
  const panel = { state: "work", title: "Агент работает", done: [] }
  const start = (chat: string, window: { headless?: boolean; desktopWindow?: boolean }) => supervise({
    node, entry: join(src, "managed-entry.mjs"), resources: directory, stateDir: join(directory, "state"), generation: 1, chat,
    connection: { url: "http://example.test", username: "user", apiKey: "fixture", password: "private-password" },
    ...window, environment: {},
  }, undefined, undefined, (value) => clicked.push(value))
  await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false }))
  const absent = await start("headless", { headless: true, desktopWindow: true })
  try {
    expect(await absent.request("panel", panel)).toBe(false)
    expect(clicked).toEqual([])
  } finally {
    await absent.close()
  }
  const runtime = await start("chat", { desktopWindow: true })
  try {
    expect(await runtime.request("panel", panel)).toBe(false)
    expect(clicked).toEqual(["chat"])
    const call = runtime.request("call", { name: "fixture", arguments: { hold: true } }).catch((error: unknown) => error)
    expect(await runtime.request("panel", panel, 1_000)).toBe(true)
    // The panel owns nothing: the running call is still the one that works.
    expect(await runtime.request("work")).toMatchObject({ dispatching: true })
    await runtime.request("interrupt")
    await call
    expect(await runtime.request("panel", panel)).toBe(false)
  } finally {
    await runtime.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 20_000)

test("actual managed entry relays work, dispatch and Dock tool progress over private IPC", async () => {
  const {
    node, directory, work, snapshot, snapshotHold, snapshotRelease, src,
    observeHold, observeRelease, finishSample, cancelledSample, lateSampleCleanup,
  } = await managedFixture()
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
          { name: "dock_action_run", inputSchema: { type: "object" } },
          { name: "dock_node_apply", inputSchema: { type: "object" } },
          { name: "dock_workspace_observe", inputSchema: { type: "object" } },
          { name: "dock_action_describe", inputSchema: { type: "object" } },
          { name: "dock_node_read", inputSchema: { type: "object" } },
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
      name: "sales#2025.csv", destination: "/user/sales_2025.csv", sha256: createHash("sha256").update(csv).digest("hex"),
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
      prepared: true,
      recoveryPending: false,
      activeWork: false,
      writeVerdict: "applied",
    })
    await expect(runtime.request("packageCopy", { action: "replace-original", confirmed: true }))
      .rejects.toThrow("LOGINOM_REQUEST_INVALID")
    expect(await runtime.request("packageCopy", {
      action: "replace-original", confirmed: true, sourcePath: "/user/Edit.lgp", fingerprint: "a".repeat(64),
    })).toEqual({
      output: { path: "/user/Plan.lgp", backupPath: "/user/Plan — до правки.lgp", recordID: "c".repeat(64) },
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
      cleanup_complete: true,
      node: { node_id: "node-guid", label: "test node", type: "transform.filter_data" },
      execution: { status: "completed", execution_id: "execution" },
      configuration: { status: "applied", readback: { kind: "row_filter", conditions: [] } },
      output: {
        ports: [
          {
            port: 0,
            port_guid: "port-guid",
            fresh: true,
            freshness_basis: "completed_execution_port_source",
            execution_id: "execution",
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
          loginomFields: {
            busy,
            outputConfiguration: { kind: "confirmed", readback: { kind: "row_filter", conditions: [] } },
          },
          loginom: {
            operationId: "test-operation",
            node: { label: "test node" },
            evidence: [{ kind: "tableRead", port: 0, portGuid: "port-guid", rowsRead: 3, rowCount: 3 }],
            verificationStale: true,
            step: { outcome: "completed" },
            ports: [
              {
                preview: {
                  schema: [{ name: "test_name" }],
                  sample: [[{ value: "contest result" }], [{ value: "[redacted]" }], [{ value: "[redacted]" }]],
                },
                details: { delivered: { kind: "unavailable", reason: "rows_redacted" } },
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
    const nodeOutputRequest = {
      generation: 1,
      operationId: "test-operation",
      executionId: "execution",
      portGuid: "port-guid",
    }
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, schema: snapshot }))
    await Bun.write(snapshotHold, "")
    const savePackage = { decision: "save", path: "/user/Sales.lgp", close: false }
    const sample = runtime.request("nodeOutput", nodeOutputRequest)
    let packageWhileSampling: Promise<unknown>
    let nextCall: Promise<unknown>
    try {
      expect(await runtime.request("preparePackageQuit", "sampling")).toBe(false)
      expect(await runtime.request("packageAction", savePackage)).toEqual({ status: "not_attempted" })
      expect(await runtime.request("packageSchema")).toBeNull()
      packageWhileSampling = runtime.request("packageState", undefined, 1000)
        .catch(async (error: unknown) => {
          await Bun.write(snapshotRelease, "")
          return error
        })
      nextCall = runtime.request("call", { name: "fixture", arguments: { afterSample: true } })
        .catch((error: unknown) => error)
      const deadline = performance.now() + 2000
      while (!(await Bun.file(cancelledSample).exists()) && performance.now() < deadline) await Bun.sleep(5)
      expect(await Bun.file(cancelledSample).exists()).toBe(true)
      expect(await runtime.request("work")).toMatchObject({ dispatching: true })
      expect(await runtime.request("nodeOutput", nodeOutputRequest)).toEqual({ sample: null })
    } finally {
      await Bun.write(finishSample, "")
    }
    expect(await nextCall).toMatchObject({ result: { content: [{ type: "text", text: "new turn ran" }] } })
    // The next call may have started by the time the state is read, and the reply then says so with `unfinished`.
    expect(await packageWhileSampling).toMatchObject({ staleForSeconds: 2 })
    expect(await sample).toEqual({ sample: null })
    expect(await runtime.request("packageSchema")).toEqual(snapshot)
    expect(await runtime.request("nodeOutput", nodeOutputRequest)).toEqual({ sample: { rows: [[{ value: "sample" }]] } })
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
    const pendingSnapshot = runtime.request("packageState")
    const call = runtime
      .request("call", { name: "fixture", arguments: { hold: true } })
      .catch((error: unknown) => error)
    expect(await runtime.request("packageSchema")).toBeNull()
    const platform = process.platform === "win32" ? "manual" : "focused"
    try {
      expect(await runtime.request("packageSchema")).toBeNull()
      expect(await runtime.request("work")).toEqual({ activeWork: false, unsettledWork: false, dispatching: true, busy: lastBusy })
      expect(await runtime.request("packageState", undefined, 1000)).toEqual({ staleForSeconds: 2, unfinished: true })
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
    expect(await runtime.request("nodeOutput", nodeOutputRequest)).toEqual({ sample: null })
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
    expect(await runtime.request("call", { name: "fixture", arguments: { spoofCleanupRefusal: true } })
      .catch((error: unknown) => error)).toMatchObject({ message: "LOGINOM_RUNTIME_FAILED" })
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, schema: snapshot }))
    const uncertainSample = runtime.request("nodeOutput", { ...nodeOutputRequest, portGuid: "uncertain-port" })
    for (let attempt = 0; attempt < 2; attempt++) {
      const blocked = await runtime.request("call", { name: "fixture", arguments: { afterSample: true } })
        .catch((error: unknown) => error)
      expect(blocked).toMatchObject({ message: "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED" })
    }
    expect(await uncertainSample).toEqual({ sample: null, readCleanupPending: true })
    expect(await runtime.request("write-outcome.prepare", { name: "fixture", arguments: {} })
      .catch((error: unknown) => error)).toMatchObject({ message: "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED" })
    expect(await runtime.request("work")).toMatchObject({ readCleanupPending: true, unsettledWork: false, dispatching: false })
    expect(await runtime.request("nodeOutput", nodeOutputRequest)).toEqual({ sample: null })
    expect(await runtime.request("packageSchema")).toBeNull()
    expect(await runtime.request("packageAction", savePackage)).toEqual({ status: "not_attempted" })
    expect(await runtime.request("dashboardPublish", {}).catch((error: unknown) => error))
      .toMatchObject({ message: "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED" })
    expect(await runtime.request("checkStepState", { operationId: "sample-gate" }))
      .toEqual({ state: "busy", retryAvailable: false })
    expect(await runtime.request("preparePackageQuit", "cleanup-unconfirmed")).toBe(false)
    expect(await runtime.request("releasePackageQuit", "cleanup-unconfirmed")).toBe(true)
    await Bun.write(lateSampleCleanup, "")
    // A late release unblocks dashboard writes without a Dock call.
    expect(await runtime.request("dashboardPublish", {}).catch((error: unknown) => error))
      .toMatchObject({ message: "DASHBOARD_INPUT_INVALID" })
    expect(await runtime.request("write-outcome.prepare", { name: "dock_node_wait", arguments: {} }))
      .toEqual({ effect: "read" })
    expect(await runtime.request("call", { name: "fixture", arguments: { afterSample: true } }))
      .toMatchObject({ result: { content: [{ type: "text", text: "new turn ran" }] }, recoveryPending: false })
    expect(await runtime.request("work")).toMatchObject({ unsettledWork: false, dispatching: false })
    await rm(lateSampleCleanup)
    const secondSample = runtime.request("nodeOutput", { ...nodeOutputRequest, portGuid: "uncertain-port" })
    expect(await runtime.request("call", { name: "fixture", arguments: { afterSample: true } })
      .catch((error: unknown) => error)).toMatchObject({ message: "LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED" })
    expect(await secondSample).toEqual({ sample: null, readCleanupPending: true })
    expect(await runtime.request("checkStepState", { operationId: "sample-gate" }))
      .toEqual({ state: "busy", retryAvailable: false })
    await Bun.write(lateSampleCleanup, "")
    // The write-outcome check rechecks the release instead of a stale flag.
    expect(await runtime.request("checkStepState", { operationId: "sample-gate" }))
      .toEqual({ state: "unavailable", retryAvailable: false })
    expect(await runtime.request("packageAction", savePackage)).toEqual({ status: "saved" })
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
      for (const selection of [{ revision: "a".repeat(64) }, { operationId: crypto.randomUUID() }]) {
        expect(await updated.request("packageCopy", { action: "save-version", ...selection })).toEqual({
          output: { path: "/user/Plan.lgp", backupPath: "/user/Plan — до правки.lgp", recordID: "c".repeat(64) },
        })
      }
      expect(await updated.request("packageCopy", { action: "review", path: "/user/Edit.lgp" })).toEqual({ output: { reviewed: "/user/Edit.lgp" } })
      for (const invalid of [{ action: "review" }, { action: "begin" }])
        await expect(updated.request("packageCopy", invalid)).rejects.toThrow("LOGINOM_REQUEST_INVALID")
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
  // Only a runtime started for a desktop window controls it (#1566).
  const { host, sharedPort, close } = await managedHost(directory, node, true)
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
    const archive = await readFile(join(import.meta.dir, "fixtures/package-docs/deep.lgp"))
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true,
      schema: { ...snapshot, name: "Fixture", navigation_path: [] },
      savedSchema: { source: "saved", name: "deep.lgp", base64: archive.toString("base64") } }))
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
    const target = { document_id: snapshot.document, workflow_id: "saved-workflow" }
    expect(await host.packageSchema("other-conversation", target)).toBeNull()
    expect(await host.packageSchema(sessionID, target)).toMatchObject({
      source: "saved", target, workflows: [{ submodels: [{ submodels: [expect.anything()] }] }],
    })
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true,
      schema: { ...snapshot, name: "Fixture", navigation_path: [] }, savedSchema: { source: "save_required" } }))
    expect(await host.packageSchema(sessionID, target)).toEqual({ source: "save_required" })
    await run.tools()
    const manualSessionID = Session.ID.make("ses_manual_edits")
    const messageID = SessionMessage.ID.make("msg_original")
    let manualRun: Awaited<ReturnType<typeof LoginomHost.acquire>>
    const fixture = await managedDock(
      directory,
      async (id) => (id === manualSessionID ? manualRun : run),
      async () => messageID,
    )
    const { dock, receipts } = fixture
    await dock.refresh(sessionID, "loginom-automation", undefined)
    const tools = fixture.tools()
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
    const { invocation, ...busy } = active
    expect(invocation).toEqual({ turn: messageID, call: "fixture" })
    expect(busy).toMatchObject({ version: 1, windowId: expect.any(String), operationId: "progress-operation", active: true })
    const result = await running
    const settled = { ...active, active: false }
    const runningMetadata = { v: 1, operationId: busy.operationId, state: "running", busy }
    const settledMetadata = { v: 1, operationId: busy.operationId, state: "settled", busy: { ...busy, active: false } }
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
    const exported = await apply.execute({ operation_id: "export-operation" }, {
      sessionID, messageID, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("export"),
      signal: new AbortController().signal, progress: async () => undefined,
    })
    expect(exported.metadata?.loginom).toMatchObject({
      operationId: "export-operation",
      step: { outcome: "completed", retryAvailable: false, persistence: "unknown" },
      files: [{ name: "[redacted].csv", bytes: 4 }],
      export: { name: "[redacted].csv", destination: "/user/[redacted]/[redacted].csv", bytes: 4 },
    })
    expect(receipts.turn({ sessionID, messageID })).toMatchObject({
      files: [{ name: "[redacted].csv", destination: "/user/[redacted]/[redacted].csv", bytes: 4 }],
    })
    const journalBytes = await readFile(join(directory, "export-journal", "exports.sqlite"))
    expect(journalBytes.includes("secret-password")).toBe(false)
    await Bun.sleep(1_600)
    expect(updates).toHaveLength(4)
    const nodeID = "fca4ee21-7521-4b4b-b99f-000000000008"
    const nodeTool = tools.get("loginom_dock_node_apply")
    if (!nodeTool) throw Error("Node tool not registered")
    await Bun.write(
      work,
      JSON.stringify({
        activeWork: false,
        unsettledWork: false,
        prepared: true,
        graph: {
          ...snapshot,
          name: "Продажи.lgp",
          navigation_path: ["Подготовка"],
          nodes: [{ guid: nodeID, label: "Фильтр по дате", type: "transform.filter_rows", position: { x: 70, y: 70 } }],
        },
      }),
    )
    const nodeResult = await nodeTool.execute(
      { nodeFixture: true },
      {
        sessionID,
        messageID,
        agent: Agent.ID.make("fixture"),
        id: Tool.CallID.make("node-fixture"),
        signal: new AbortController().signal,
        progress: async () => undefined,
      },
    )
    expect(nodeResult).toEqual({
      content: "original node result",
      metadata: {
        generation: 1,
        loginom: {
          v: 1,
          operationId: "node-step",
          state: "settled",
          node: { guid: nodeID, label: "Фильтр по дате", type: "transform.filter_rows" },
          status: "SUCCEEDED",
          stepNode: {
            document_id: "fixture-doc",
            workflow_id: "fixture-workflow",
            node_id: nodeID,
            label: "Продажи.lgp › Подготовка › Фильтр по дате",
          },
        },
      },
    })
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
    // A code thrown inside the runtime keeps its own words up to the model. One missing from `errors.ts` would arrive as
    // LOGINOM_HOST_REQUEST_FAILED, so a new code belongs in this list too.
    const readTool = tools.get("loginom_dock_node_read")
    if (!readTool) throw Error("Read tool not registered")
    for (const [code, words] of [
      ["LOGINOM_EXPORT_PLAN_UNAVAILABLE", "Схема не показывает"],
      ["LOGINOM_EXPORT_PLAN_BUSY", "Дождитесь её через loginom_dock_node_wait"],
      ["LOGINOM_EXPORT_PLAN_UNREAD", "Loginom ещё перерисовывает схему"],
      ["LOGINOM_CALL_BUSY", "Дождитесь его окончания"],
      ["LOGINOM_RUNTIME_TIMEOUT", "Чтение повторите один раз"],
    ]) {
      const refused = await readTool.execute({ execution: "execute", operation_id: "read", source_operation_id: code }, {
        sessionID, messageID, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("plan-" + code),
        signal: new AbortController().signal, progress: async () => undefined,
      }).then(() => undefined, (error: unknown) => error)
      expect(refused).toMatchObject({ metadata: { loginomHostError: code } })
      expect(refused instanceof Error && refused.message).toStartWith(code + ": ")
      expect(refused instanceof Error && refused.message).toContain(words)
    }
    // The list of a run, a node that could not be looked into included, reaches the runtime again as the person's consent.
    const inside = { guid: "sub", label: "Расчёт", type: "exports.hidden" }
    await Bun.write(work, JSON.stringify({ activeWork: false, unsettledWork: false, prepared: true, chained: [inside] }))
    for (const [name, input] of [["dock_node_read", { execution: "execute" }], ["dock_node_apply", { finish: "execute" }]] as const) {
      const tool = tools.get("loginom_" + name)
      if (!tool) throw Error(name + " not registered")
      const reply = await tool.execute({ ...input, operation_id: "chain-" + name }, {
        sessionID, messageID, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("chain-" + name),
        signal: new AbortController().signal, progress: async () => undefined,
      })
      expect(JSON.parse(typeof reply.content === "string" ? reply.content : "null")).toMatchObject({ status: "SUCCEEDED", name })
      expect(reply.content).toContain(JSON.stringify(inside))
      expect(reply.content).toContain("asked-by-" + name)
    }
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
    const state = { activeWork: false, unsettledWork: false, prepared: true, checkId: "checking" }
    const chat = chatId(sessionID)
    const runtime = await host.runtime(1, chat)
    const request = runtime.request
    const begin = host.journal.begin
    let journalAdmissions = 0
    host.journal.begin = (...args) => {
      journalAdmissions++
      return begin(...args)
    }
    for (const expired of [false, true]) {
      const checkId = expired ? "expired-check" : state.checkId
      const entered = work + "." + checkId
      const expiry = Promise.withResolvers<never>()
      let childCheck: Promise<unknown> | undefined
      if (expired) {
        runtime.request = (operation, value, timeout, progress) => {
          const result = request(operation, value, timeout, progress)
          if (operation !== "checkStepState") return result
          childCheck = result
          return Promise.race([result, expiry.promise])
        }
      }
      await Bun.write(work, JSON.stringify({ ...state, checkId, holdCheck: true }))
      const checking = privateHost.request("checkStepState", { sessionID, operationId: checkId })
      try {
        const deadline = Date.now() + 3_000
        while (Date.now() < deadline && !(await stat(entered).catch(() => false))) await Bun.sleep(20)
        expect(await stat(entered)).toBeDefined()
        if (expired) {
          // Deliver the parent's timeout only after the actual child owns the browser dispatch.
          expiry.reject(new Error("LOGINOM_RUNTIME_TIMEOUT"))
          await expect(checking).resolves.toEqual({ state: "unavailable", retryAvailable: false })
        }
        await expect(run.call("dock_node_apply", { operation_id: "parallel-apply" }, "msg_original")).rejects.toThrow(
          "LOGINOM_CALL_BUSY",
        )
        // The runtime itself may still work on a call whose time ran out: the next one is told to wait, not to be corrected.
        await expect(request("call", { name: "fixture", arguments: {} }, 3_000)).rejects.toThrow("LOGINOM_CALL_BUSY")
        expect(journalAdmissions).toBe(0)
        expect(host.journal.pending()).toEqual([])
      } finally {
        runtime.request = request
        await Bun.write(entered + ".release", "")
        await expect(childCheck ?? checking).resolves.toMatchObject(expired
          ? { state: "observed", retryAvailable: true }
          : { state: "observed", resumeAvailable: true, retryAvailable: false })
        await Bun.write(work, JSON.stringify(state))
      }
    }
    await expect(run.call("dock_node_apply", { operation_id: "parallel-apply" }, "msg_original")).resolves.toEqual({
      content: [],
    })
    expect(journalAdmissions).toBe(1)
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
    const next = await LoginomHost.acquire(sessionID)
    if (!next) throw Error("Adapter did not retire the stale runtime")
    expect(host.hasRuntime(1, chatId(sessionID))).toBe(false)
    await next.release()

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
      const abort = new AbortController()
      const progress: unknown[] = []
      const reading = Promise.withResolvers<void>()
      const call = (id: string) => observe.execute({ scope: "graph" }, {
        sessionID: manualSessionID, messageID: task, agent: Agent.ID.make("fixture"), id: Tool.CallID.make(id),
        signal: abort.signal,
        progress: async (update) => {
          progress.push(update)
          if (update.loginomStep?.phase === "reading") reading.resolve()
        },
      })
      if (index === 0) expect((await call("first-tool")).metadata).toEqual({ generation: 1 })
      else {
        const fields = {
          manualEdits: {
            edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }],
            omitted: 0,
          },
          verificationStale: true,
        }
        await Bun.write(observeHold, "")
        const running = call("first-tool")
        try {
          await Promise.race([
            reading.promise,
            running.then(() => { throw Error("The observation ended before publishing progress") }),
            Bun.sleep(6_000).then(() => { throw Error("The observation did not publish reading progress") }),
          ])
          const loginom = { v: 1, operationId: "first-tool", state: "running", ...fields }
          expect(progress[0]).toEqual({ loginom })
          expect(progress).toContainEqual({
            loginom: {
              ...loginom,
              operationId: "observe-operation",
              busy: { version: 1, windowId: expect.any(String), operationId: "observe-operation", active: true },
            },
            loginomStep: expect.objectContaining({ phase: "reading" }),
          })
          await Bun.write(observeRelease, "")
          const observed = await running
          expect(observed.content).toContain("Учёл ваши правки в Loginom: переименовали «Импорт» → «Продажи».")
          expect(observed.metadata).toEqual({
            generation: 1,
            loginom: { v: 1, operationId: "runtime-observe-2", state: "settled", ...fields },
          })
          expect((await call("second-tool")).metadata).toEqual({ generation: 1 })
        } finally {
          abort.abort()
          await running.catch(() => undefined)
        }
      }
      await manualRun.release()
    }
  } finally {
    await close()
  }
}, 30_000)

test("a structured node failure keeps the manual edits published before execution", async () => {
  const { node, directory, work } = await managedFixture()
  const { host, close } = await managedHost(directory, node, false)
  try {
    await waitForKnowledge(host)
    const sessionID = Session.ID.make("ses_failed_with_manual_edits")
    const baseline = SessionMessage.ID.make("msg_baseline")
    const task = SessionMessage.ID.make("msg_execute")
    const run = await LoginomHost.acquire(sessionID)
    if (!run) throw Error("Adapter unavailable")
    const fixture = await managedDock(directory, async () => run, async () => task)
    const guid = "fc94c88b-6b37-451b-9d57-a9378122d8a3"
    const graph = (label: string) => Bun.write(work, JSON.stringify({
      activeWork: false, unsettledWork: false, prepared: true,
      graph: {
        document: "doc", workflow: "wf", links: [],
        nodes: [{ guid, label, type: "imports.text", position: { x: 0, y: 0 } }],
      },
    }))
    await graph("Импорт")
    await fixture.dock.refresh(sessionID, "loginom-automation", undefined, baseline)
    await run.call("dock_prepare", {}, baseline)
    await fixture.dock.refresh(sessionID, "loginom-automation", undefined, task)
    await graph("Продажи")

    const apply = fixture.tools().get("loginom_dock_node_apply")
    if (!apply) throw Error("Apply tool not registered")
    const operationId = "native-failure"
    const message = "Loginom не ответил"
    const receipt = {
      result_version: "user-v1", operation_id: operationId, state: "settled", status: "FAILED",
      attempt: 1, execution: { execution_id: "execute-import", status: "failed" },
      node: { node_id: guid, label: "Продажи", type: "imports.text" },
      error: {
        code: "NODE_EXECUTION_FAILED", message,
        native: { source: "native_group_error_details", message },
      },
    }
    const progress: unknown[] = []
    const raw = JSON.stringify(receipt)
    const error = await apply.execute({
      operation_id: operationId,
      fixtureNodeReply: { content: [{ type: "text", text: raw }], structuredContent: receipt },
    }, {
      sessionID, messageID: task, agent: Agent.ID.make("fixture"), id: Tool.CallID.make("failed-tool"),
      signal: new AbortController().signal, progress: async (update) => { progress.push(update) },
    }).catch((cause: unknown) => cause)

    const manualEdits = { edits: [{ kind: "node_renamed", guid, from: "Импорт", to: "Продажи" }], omitted: 0 }
    expect(progress[0]).toMatchObject({ loginom: { operationId, state: "running", manualEdits, verificationStale: true } })
    if (!(error instanceof Tool.Error)) throw error
    expect(error.message).toBe(raw)
    expect(error.metadata).toMatchObject({
      generation: 1, isError: true,
      loginom: {
        v: 1, operationId, state: "settled", status: "FAILED", attempt: 1, executionId: "execute-import",
        error: { code: "NODE_EXECUTION_FAILED", message, source: "loginom", attribution: "after_launch" },
        manualEdits, verificationStale: true,
      },
    })
  } finally {
    await close()
  }
}, 30_000)

test.each([
  { first: "NOT_APPLIED", turn: "same message", snapshot: "available" },
  { first: "FAILED", turn: "same message", snapshot: "available" },
  { first: "USER_RESPONSE_BUDGET", turn: "same message", snapshot: "available" },
  { first: "dock_action_describe", turn: "same message", snapshot: "available" },
  { first: "USER_RESPONSE_BUDGET", turn: "next message", snapshot: "available" },
  { first: "dock_action_describe", turn: "next message", snapshot: "available" },
  { first: "FAILED", turn: "same message", snapshot: "unavailable (LAB-2689)" },
  { first: "dock_action_describe", turn: "same message", snapshot: "unavailable (LAB-2689)" },
])(
  "manual edits reach the first successful receipt after $first ($turn, snapshot $snapshot)",
  async ({ first, turn, snapshot }) => {
    const { node, directory, work } = await managedFixture()
    const { host, close } = await managedHost(directory, node, false)
    try {
      await waitForKnowledge(host)
      const sessionID = Session.ID.make("ses_manual_edits")
      const baseline = SessionMessage.ID.make("msg_baseline")
      let task = SessionMessage.ID.make("msg_manual_edits")
      let run = await LoginomHost.acquire(sessionID)
      if (!run) throw Error("Adapter unavailable")
      const fixture = await managedDock(directory, async () => run, async () => task)
      const graph = (label: string, observation?: string, graphUnavailable = false) =>
        Bun.write(work, JSON.stringify({
          activeWork: false,
          unsettledWork: false,
          prepared: true,
          graph: {
            document: "doc",
            workflow: "wf",
            nodes: [{ guid: "import", label, type: "import", position: { x: 0, y: 0 } }],
            links: [],
          },
          observation,
          graphUnavailable,
        }))
      await graph("Импорт")
      await fixture.dock.refresh(sessionID, "loginom-automation", undefined, baseline)
      await run.call("dock_prepare", {}, baseline)
      await run.release()
      run = await LoginomHost.acquire(sessionID)
      if (!run) throw Error("Adapter unavailable")
      await fixture.dock.refresh(sessionID, "loginom-automation", undefined, task)
      const tools = fixture.tools()
      const observe = tools.get("loginom_dock_workspace_observe")
      const describe = tools.get("loginom_dock_action_describe")
      if (!observe || !describe) throw Error("Dock tools not registered")
      const call = (id: string) => ({
        sessionID, messageID: task, agent: Agent.ID.make("fixture"), id: Tool.CallID.make(id),
        signal: new AbortController().signal, progress: async () => undefined,
      })
      await graph("Продажи", first, snapshot !== "available")
      if (first === "dock_action_describe") {
        const description = await describe.execute({}, call("describe"))
        expect(description.metadata).toEqual({ generation: 1 })
        expect(description.content).not.toContain("Учёл ваши правки в Loginom")
      } else {
        const error = await observe.execute({ scope: "graph" }, call("failed")).catch((error: unknown) => error)
        expect(error).toBeInstanceOf(Tool.Error)
        expect(error).toMatchObject({ message: expect.stringContaining(first), metadata: { generation: 1, isError: true } })
        expect(error).not.toHaveProperty("metadata.loginom")
        expect(error).not.toMatchObject({ message: expect.stringContaining("Учёл ваши правки в Loginom") })
      }
      await graph("Продажи")
      if (turn === "next message") {
        await run.release()
        run = await LoginomHost.acquire(sessionID)
        if (!run) throw Error("Adapter unavailable")
        task = SessionMessage.ID.make("msg_next")
        await fixture.dock.refresh(sessionID, "loginom-automation", undefined, task)
      }
      const delivered = await observe.execute({ scope: "graph" }, call("first-receipt"))
      expect(delivered.metadata).toEqual({
        generation: 1,
        loginom: {
          v: 1, operationId: first === "dock_action_describe" ? "runtime-observe-1" : "runtime-observe-2", state: "settled",
          manualEdits: { edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }], omitted: 0 },
          verificationStale: true,
        },
      })
      expect(delivered.content).toContain("Учёл ваши правки в Loginom")
      const next = await observe.execute({ scope: "graph" }, call("second-receipt"))
      expect(next.metadata).toEqual({ generation: 1 })
      expect(next.content).not.toContain("Учёл ваши правки в Loginom")
      await run.release()
    } finally {
      await close()
    }
  },
  30_000,
)

test.each([
  { checkpoint: "CLI with the same document IDs", queued: false, desktop: false, reopen: "same IDs" },
  { checkpoint: "CLI with the same document IDs and a queued edit", queued: true, desktop: false, reopen: "same IDs" },
  { checkpoint: "CLI with new document IDs", queued: false, desktop: false, reopen: "new IDs" },
  { checkpoint: "CLI with new document IDs and a queued edit", queued: true, desktop: false, reopen: "new IDs" },
  { checkpoint: "Desktop with a stopped source read", queued: false, desktop: true, reopen: "same IDs" },
  { checkpoint: "Desktop with a stopped source read and a queued edit", queued: true, desktop: true, reopen: "same IDs" },
  { checkpoint: "CLI with another saved package", queued: true, desktop: false, reopen: "another package" },
  { checkpoint: "LAB-2667 CLI with an unsaved agent rename", queued: false, desktop: false, reopen: "agent rollback" },
  { checkpoint: "LAB-2667 CLI with an agent rollback and a saved user move", queued: false, desktop: false, reopen: "mixed rollback" },
])("manual edits after Stop and retry on $checkpoint", async ({ queued, desktop, reopen }) => {
  const { node, directory, work } = await managedFixture()
  const { host, close } = await managedHost(directory, node, desktop, desktop)
  const stop = new AbortController()
  try {
    await waitForKnowledge(host)
    const sessionID = Session.ID.make("ses_manual_stop")
    let task = SessionMessage.ID.make("msg_baseline")
    let run = await LoginomHost.acquire(sessionID)
    if (!run) throw Error("Adapter unavailable")
    const fixture = await managedDock(directory, async () => run, async () => task)
    const refresh = () => fixture.dock.refresh(sessionID, "loginom-automation", undefined, task)
    const nextTask = async (id: string) => {
      await run?.release()
      run = await LoginomHost.acquire(sessionID)
      if (!run) throw Error("Adapter unavailable")
      task = SessionMessage.ID.make(id)
      await refresh()
      return run
    }
    const graph = (label: string, { observation = "", replacement = false, matchesSaved = false, x = 0 } = {}) =>
      Bun.write(work, JSON.stringify({
        activeWork: false, unsettledWork: false, prepared: true, requirePreparation: true, observation,
        graph: {
          document: replacement && reopen !== "same IDs" ? "doc-new" : "doc",
          workflow: replacement && reopen !== "same IDs" ? "wf-new" : "wf",
          savedWorkflow: replacement && reopen === "another package" ? "b".repeat(64) : "a".repeat(64),
          matchesSaved,
          links: [],
          nodes: [{ guid: "import", label, type: "import", position: { x, y: 0 } }],
        },
      }))
    const prepare = { intent: "open_package", package_path: "/user/Sales.lgp" }
    await graph("Импорт", { matchesSaved: true })
    await refresh()
    await run.call("dock_prepare", prepare, task)
    await nextTask("msg_first_edit")
    const tools = fixture.tools()
    const observe = tools.get("loginom_dock_workspace_observe")
    const describe = tools.get("loginom_dock_action_describe")
    const read = tools.get("loginom_dock_node_read")
    const apply = tools.get("loginom_dock_node_apply")
    if (!observe || !describe || !read || !apply) throw Error("Dock tools not registered")
    const call = (id: string, signal = new AbortController().signal) => ({
      sessionID, messageID: task, agent: Agent.ID.make("fixture"), id: Tool.CallID.make(id),
      signal, progress: async () => undefined,
    })
    const rename = { kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" } satisfies
      (typeof ManualEdits.Type)["edits"][number]
    const edits: (typeof ManualEdits.Type)["edits"][number][] = []
    const rollsBackAgent = reopen === "agent rollback" || reopen === "mixed rollback"
    if (rollsBackAgent) {
      expect((await apply.execute({ fixtureRename: "Правка агента" }, call("rename"))).content).toBe("Agent renamed the node")
      await nextTask("msg_stop")
      if (reopen === "mixed rollback")
        edits.push({ kind: "node_moved", guid: "import", label: "Импорт", from: { x: 0, y: 0 }, to: { x: 20, y: 0 } })
    } else if (reopen !== "another package") {
      edits.push(rename)
    }
    if (queued) {
      await graph("Продажи")
      expect((await describe.execute({}, call("describe"))).metadata).toEqual({ generation: 1 })
      await nextTask("msg_second_edit")
      edits.push({ ...rename, from: "Продажи", to: "Продажи за год" })
    }
    const label = queued ? "Продажи за год" : rollsBackAgent ? "Импорт" : "Продажи"
    await graph(rollsBackAgent ? "Правка агента" : label, { observation: "hold" })
    const stopped = (desktop
      ? read.execute({ kind: "source", operation_id: "read-source" }, call("stop", stop.signal))
      : observe.execute({ scope: "graph" }, call("stop", stop.signal))
    ).catch((error: unknown) => error)
    const entered = Bun.file(join(directory, "observation-entered"))
    const deadline = AbortSignal.timeout(8_000)
    while (!(await entered.exists())) {
      deadline.throwIfAborted()
      await Bun.sleep(10)
    }
    stop.abort()
    expect(await stopped).toBeInstanceOf(Error)

    const retry = await nextTask("msg_retry")
    expect(host.hasRuntime(1, chatId(sessionID))).toBe(desktop)
    await graph(label, { replacement: !desktop, matchesSaved: !desktop, x: reopen === "mixed rollback" ? 20 : 0 })
    if (!desktop) {
      await retry.call("dock_prepare", reopen === "another package" ? { ...prepare, package_path: "/user/Other.lgp" } : prepare, task)
      await refresh()
    }
    const result = await observe.execute({ scope: "graph" }, call("retry"))
    expect(result.metadata).toEqual(reopen === "another package" || edits.length === 0 ? { generation: 1 } : {
      generation: 1,
      loginom: {
        v: 1, operationId: "runtime-observe-1", state: "settled",
        manualEdits: { edits, omitted: 0 },
        verificationStale: true,
      },
    })
    if (reopen === "agent rollback") expect(result.content).not.toContain("Учёл ваши правки в Loginom")
    expect((await observe.execute({ scope: "graph" }, call("after-retry"))).metadata).toEqual({ generation: 1 })
    await retry.release()
  } finally {
    stop.abort()
    await close()
  }
}, 30_000)
