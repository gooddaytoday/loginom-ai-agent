import {posix} from 'node:path';
import {requireStorageDestination} from '../storage-policy.mjs';

const storageCopyTool = {
  name: 'dock_storage_copy',
  description: 'Copy one existing Loginom server file into its own folder, adding “ — копия” before its extension. Supply its exact absolute path in your assigned inputs directory. Requires a free copy name. Use the confirmed destination from the result. Inspect the original operation if its outcome is uncertain.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['operation_id', 'path'],
    properties: {
      operation_id: {type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$'},
      path: {type: 'string', minLength: 1, maxLength: 1024},
    },
  },
  annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
};

const storageCopyAction = {
  action_key: 'storage.copy', revision: '1', capability: 'storage.copy', timeout_ms: 60_000,
  output_schema: {
    type: 'object', additionalProperties: false, required: ['source', 'destination', 'bytes', 'bytes_verified'],
    properties: {source: {type: 'string'}, destination: {type: 'string'},
      bytes: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER}, bytes_verified: {const: true}},
  },
};

function storageCopyPaths(path, binding) {
  if (!binding) throw Error('Prepare Loginom before copying a server file');
  const source = requireStorageDestination(path, binding.directories, 'inputs');
  const extension = posix.extname(source);
  const destination = source.slice(0, source.length - extension.length) + ' — копия' + extension;
  return {source, destination: requireStorageDestination(destination, binding.directories, 'inputs')};
}

function storageCopyBrowserCode(task) {
  return `(${copyInBrowser.toString()})(page, ${JSON.stringify(task)})`;
}

async function copyInBrowser(page, task) {
  return page.evaluate(async ({binding, source, destination, operationId, deadline}) => {
    const app = globalThis.bg?.app;
    const main = app?.Application?.FInstance?.FMainForm;
    const connection = main?.FMapTree?.FServerConnection;
    const session = connection?.Session;
    const remote = connection?.FRemoteSession;
    const preparation = globalThis.__loginomDockPreparationV1;
    const readMode = globalThis.bg?.TBGFileOpenMode?.fomRead;
    const denyWrite = globalThis.bg?.TBGShareFileMode?.sfmShareDenyWrite;
    let effectPossible = false;
    let cleanupComplete = true;
    const streams = [];

    const refusal = (code, message) => ({status: effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED', error: {code, message}, output: {}});
    const conflict = () => refusal('STORAGE_COPY_DESTINATION_EXISTS', 'The copy name is already in use');
    const guard = () => {
      if (Date.now() >= deadline || location.origin !== binding.origin || app?.Version !== binding.loginom_build
        || globalThis.bg?.app !== app || app?.Application?.FInstance?.FMainForm !== main
        || globalThis.__loginomDockPreparationV1 !== preparation || preparation?.document !== document
        || preparation.id !== binding.document_id || main?.FMapTree?.FServerConnection !== connection
        || connection?.Connected !== true || connection.UserName !== binding.loginom_account || main.FReconnecting === true
        || !session || connection.Session !== session || !remote || connection.FRemoteSession !== remote) {
        throw Error('The prepared Loginom session changed or its copy deadline elapsed');
      }
    };
    const release = async object => {
      try { await globalThis.ReleaseObject(object, true); }
      catch { cleanupComplete = false; }
    };

    const perform = async () => {
      guard();
      const storage = await session.get_FileStorage();
      if (!Number.isInteger(readMode) || !Number.isInteger(denyWrite) || typeof globalThis.ReleaseObject !== 'function') {
        throw Error('Native FileStorage read mode unavailable');
      }
      const stat = async path => {
        guard();
        const info = await storage.GetFileInfo(path);
        if (!info) throw Error('FileStorage file observation unavailable');
        try {
          const bytes = await info.Size;
          const time = (await info.Time)?.getTime();
          if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isFinite(time)) throw Error('Invalid FileStorage metadata');
          return {bytes, time};
        } finally { await release(info); }
      };
      const openRead = async path => {
        guard();
        const stream = await storage.OpenFile(path, readMode, denyWrite);
        streams.push(stream);
        return stream;
      };

      guard();
      const sourceExists = await storage.FileExists(source);
      if (sourceExists === false) return refusal('STORAGE_COPY_SOURCE_MISSING', 'The source file was not found');
      const fileExists = await storage.FileExists(destination);
      const directoryExists = await storage.DirectoryExists(destination);
      if (fileExists === true || directoryExists === true) return conflict();
      if (sourceExists !== true || fileExists !== false || directoryExists !== false) throw Error('FileStorage existence checks unconfirmed');
      const original = await openRead(source);
      const before = await stat(source);
      guard();
      if (!cleanupComplete) throw Error('FileStorage observation cleanup unconfirmed');

      effectPossible = true;
      try {
        if (await storage.CopyFile(source, destination, false) !== true) throw Error('Native copy receipt unavailable');
      } catch (error) {
        if (!/^System error, \(OS Code 17\):\s*File exists$/.test(String(error?.message ?? error?._message ?? ''))) throw error;
        effectPossible = false;
        return conflict();
      }

      const copy = await openRead(destination);
      const expectedCopy = await stat(destination);
      if (expectedCopy.bytes !== before.bytes) throw Error('The copy size differs');
      for (let offset = 0; offset < before.bytes; offset += 16384) {
        guard();
        const originalBlock = new Uint8Array(Math.min(16384, before.bytes - offset));
        const copyBlock = new Uint8Array(originalBlock.length);
        await original.ReadBuffer(originalBlock);
        await copy.ReadBuffer(copyBlock);
        if (originalBlock.some((byte, index) => byte !== copyBlock[index])) throw Error('The copy bytes differ');
      }
      const kept = await stat(source);
      const made = await stat(destination);
      guard();
      if (kept.bytes !== before.bytes || kept.time !== before.time || made.bytes !== expectedCopy.bytes || made.time !== expectedCopy.time) {
        throw Error('The original or copy changed during verification');
      }
      return {status: 'SUCCEEDED', error: null, output: {source, destination, bytes: before.bytes, bytes_verified: true}};
    };

    let result;
    try { result = await perform(); }
    catch {
      result = effectPossible
        ? refusal('STORAGE_COPY_UNCONFIRMED', 'The copy or its readback could not be confirmed. Verify the files in Studio before any further copy.')
        : refusal('STORAGE_COPY_PREFLIGHT', 'The source and free copy name could not be verified in the prepared Loginom session');
    } finally {
      for (const stream of streams) await release(stream);
    }
    if (!cleanupComplete) result = refusal('STORAGE_COPY_CLEANUP_UNCONFIRMED', 'The FileStorage objects could not be confirmed closed');
    return {...result, action_key: 'storage.copy', action_revision: '1', operation_id: operationId,
      phase: result.status === 'SUCCEEDED' ? 'verified' : effectPossible ? 'unverified' : 'preconditions',
      effect_possible: effectPossible, cleanup_complete: cleanupComplete, trace: []};
  }, task);
}

export const storageCopyOp = {
  tool: storageCopyTool,
  action: storageCopyAction,
  enabled: ({userProfile, config}) => userProfile && Boolean(config.storageDirectories),
  // Uses withStorageIdentity so lost-reply inspection can restore the original
  // disconnected Loginom session (see storage-copy.test.mjs).
  connectionGuard: 'storage-identity',
  mutates_package: false,
  prepare(request, {getStorageBinding}) {
    const binding = getStorageBinding();
    const paths = storageCopyPaths(request.path, binding);
    return {parameters: {path: paths.source}, checkpoint: {destination: paths.destination}, browserTask: {binding, ...paths}};
  },
  browserCode: storageCopyBrowserCode,
  validateReceipt(operation, outcome) {
    if (outcome.status === 'SUCCEEDED' && (outcome.output.source !== operation.parameters.path
      || outcome.output.destination !== operation.checkpoint.destination || !outcome.effect_possible))
      throw Error('Copy receipt does not verify the admitted paths');
  },
  uncertainCode: 'STORAGE_COPY_UNCONFIRMED',
  inspectInstruction: 'Verify the original and the copy in Studio. Keep the original operation ID and never repeat an unconfirmed copy.',
};
