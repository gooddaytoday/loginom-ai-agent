import { createHash } from 'node:crypto';
import { PackageCopyError, packageCopyPath } from '../client/lib/package-copy.mjs';
import { normalizePackageGuid, withSavedPackage } from '../client/lib/saved-package-reader.mjs';
import { packagePublication } from './package-copy-source.mjs';

const uncertain = () => new PackageCopyError('state_check_required');
export const maxCopyPackageBytes = 32 * 1024 * 1024;
const PUBLICATION_CHUNK = 512 * 1024;
// PackageInfo binary stream header through the Guid field type (16 bytes follow).
const packageInfoGuidHeader = Buffer.from('424742c301000000010b5061636b616765496e666f000504477569640b', 'hex');

function binaryPackageGuid(bytes) {
  if (!bytes || bytes.length < packageInfoGuidHeader.length + 16) return;
  const data = Buffer.from(bytes);
  if (!data.subarray(0, packageInfoGuidHeader.length).equals(packageInfoGuidHeader)) return;
  const guid = data.subarray(packageInfoGuidHeader.length, packageInfoGuidHeader.length + 16);
  return [[0, 4], [4, 6], [6, 8], [8, 10], [10, 16]].map(([start, end], index) => {
    const field = guid.subarray(start, end);
    return (index < 3 ? field.reverse() : field).toString('hex');
  }).join('-');
}

// This private driver uses the managed browser that already owns the Loginom session.
export function packageCopyStorage(page, {url, account}) {
  const address = new URL(url);
  const input = {origin:address.origin, pathname:address.pathname, account};
  async function evaluate(mode, path, extra) {
    const result = await page.evaluate(native, {...input, mode, path, ...extra});
    if (result?.error) {
      const data = result.error === 'package_busy' ? {packagePath:extra?.guardTarget ? extra.target : path, kind:'other_loginom_session'}
        : result.error === 'path_exists' ? {path:extra?.target ?? path}
        : result.error === 'access_denied' && mode === 'move' && packageCopyPath(extra?.target) ? {path:extra.target}
        : {};
      const error = new PackageCopyError(result.error, data);
      error.noEffect = result.noEffect === true;
      throw error;
    }
    return result;
  }
  async function read(path, captureLimit = 0, {
    allowEmpty = false, verifyVersion = false, oversizedMetadata = false, withVersion,
  } = {}) {
    if (!await evaluate('exists', path)) return null;
    const maxSize = oversizedMetadata ? Number.MAX_SAFE_INTEGER : maxCopyPackageBytes;
    const handle = await page.evaluateHandle(native, {...input, mode:'stream', path, maxSize, verifyVersion});
    try {
      const size = await handle.evaluate(value => value?.size);
      if (!Number.isSafeInteger(size) || size < 0 || (size === 0 && !allowEmpty)) throw uncertain();
      if (size > (captureLimit || maxCopyPackageBytes)) {
        if (!oversizedMetadata) throw new PackageCopyError('package_too_large');
        // Stage D cannot publish a file of this size. Keep the share for an ordinary open.
        const mtime = await handle.evaluate(value => value.verify());
        const version = {size, mtime};
        return withVersion ? await withVersion(version) : version;
      }
      const hash = createHash('sha256');
      const chunks = captureLimit ? [] : null;
      for (let remaining = size; remaining > 0;) {
        const count = Math.min(1024 * 1024, remaining);
        const bytes = await handle.evaluate(async (value, length) => {
          if (!value.bound()) throw Error('Loginom file reader changed');
          const buffer = new Uint8Array(length);
          await value.stream.ReadBuffer(buffer);
          if (!value.bound()) throw Error('Loginom file reader changed');
          let binary = '';
          for (let offset = 0; offset < length; offset += 16 * 1024)
            binary += String.fromCharCode(...buffer.subarray(offset, offset + 16 * 1024));
          return btoa(binary);
        }, count);
        const chunk = Buffer.from(bytes, 'base64');
        hash.update(chunk);
        chunks?.push(chunk);
        remaining -= count;
      }
      const mtime = verifyVersion ? await handle.evaluate(value => value.verify()) : undefined;
      const version = {size, hash:hash.digest('hex'), ...(mtime && {mtime}), ...(chunks && {data:Buffer.concat(chunks).toString('base64')})};
      return withVersion ? await withVersion(version) : version;
    } finally {
      try { await handle.evaluate(value => value?.stream && ReleaseObject(value.stream, true)); }
      finally { await handle.dispose(); }
    }
  }
  async function restoreStagedCopy(part, tombstone) {
    try {
      await evaluate('move', tombstone, {target:part});
    } catch (error) {
      if (error instanceof PackageCopyError && (error.code === 'path_exists' ||
          error.code === 'state_check_required' && await evaluate('exists', part) && await evaluate('exists', tombstone)))
        throw new PackageCopyError('rollback_path_occupied', {path:part});
      throw error;
    }
  }
  async function reconcileCapturedStage(part, expected, tombstone) {
    const captured = await digest(tombstone).catch(error => {
      // Publication cannot produce a stage larger than the package limit.
      if (error instanceof PackageCopyError && error.code === 'package_too_large') return false;
      throw error;
    });
    if (captured === null || captured === expected) return captured;
    await restoreStagedCopy(part, tombstone);
    throw uncertain();
  }
  async function removeStagedCopy(part, expected, tombstone) {
    if (!await evaluate('exists', tombstone)) {
      if (await digest(part) !== expected) throw uncertain();
      await evaluate('move', part, {target:tombstone});
    } else if (await evaluate('exists', part)) throw uncertain();
    // Verify what MoveFile captured. All later deletes address the private name.
    if (await reconcileCapturedStage(part, expected, tombstone) === null) throw uncertain();
    await evaluate('delete', tombstone);
    if (await evaluate('exists', tombstone) || await evaluate('exists', part)) throw uncertain();
  }
  async function publicationBytes(source, expected, recordID) {
    const current = await read(source, maxCopyPackageBytes);
    if (current?.hash !== expected) throw new PackageCopyError('copy_changed');
    const publication = packagePublication(Buffer.from(current.data, 'base64'), recordID);
    if (!publication) throw new PackageCopyError('not_applied');
    if (publication.bytes.length > maxCopyPackageBytes) throw new PackageCopyError('package_too_large');
    return publication;
  }
  async function publishStaged(target, expected, part, tombstone, signal, stage, verify) {
    try {
      await stage();
    } catch (error) {
      if (error instanceof PackageCopyError && error.code === 'access_denied' && !await evaluate('exists', part)) {
        error.noEffect = true;
        throw error;
      }
      throw uncertain();
    }
    try {
      if (await digest(part) !== expected || !await verify()) throw uncertain();
      if (signal?.aborted) throw Object.assign(new PackageCopyError('not_applied'), {noEffect:true});
      await evaluate('move', part, {target});
    } catch (error) {
      // Only a proved collision or ACL refusal with a removed staging file
      // can release this admission for another try.
      if (!(error instanceof PackageCopyError && error.noEffect === true)) throw uncertain();
      try {
        await removeStagedCopy(part, expected, tombstone);
      } catch { throw uncertain(); }
      throw error;
    }
    if (await digest(target) !== expected || await evaluate('exists', part)) throw uncertain();
  }
  return {
    read,
    digest,
    verifiedVersion: path => read(path, 0, {verifyVersion:true}),
    names: path => evaluate('names', path),
    exists: path => evaluate('exists', path),
    busy: path => evaluate('busy', path),
    ensureDirectory: path => evaluate('directory', path),
    workspace: path => evaluate('workspace', path),
    copy(source, target, expected, part, tombstone, signal) {
      return publishStaged(target, expected, part, tombstone, signal, () => evaluate('copy', source, {target:part}),
        async () => await digest(source) === expected);
    },
    async checkReplacementIdentity(source, hash, path, previous) {
      const guid = async (file, expected) => {
        const current = await read(file, maxCopyPackageBytes, {verifyVersion:true});
        if (current?.hash !== expected) throw new PackageCopyError('copy_changed');
        return withSavedPackage(Buffer.from(current.data, 'base64'), 1024 * 1024, async ({xml, member}) => {
          const value = (await xml('PackageInfo.xml'))?.getAttribute('Guid');
          const id = value && normalizePackageGuid(value);
          return id && id === binaryPackageGuid(await member('PackageInfo.bin')) ? id : undefined;
        }).catch(() => undefined);
      };
      const from = await guid(source, hash);
      if (!from || from !== await guid(path, previous)) throw new PackageCopyError('package_identity_mismatch');
    },
    async replaceFile({source, path, staged, displaced, tombstone}, hash, previous, signal) {
      const current = await digest(path);
      const old = await digest(displaced);
      const prepared = await digest(staged);
      if (current === previous && old === null && await digest(tombstone) === null) {
        if (current === hash && prepared === null) return;
        if (await digest(source) !== hash) throw new PackageCopyError('copy_changed');
        if (prepared === null) await evaluate('copy', source, {target:staged});
        if (await digest(staged) !== hash || await digest(source) !== hash) throw uncertain();
        try {
          await evaluate('capture-ready', path, {target:displaced, guard:true});
          const version = await read(path, 0, {verifyVersion:true});
          if (version?.hash !== previous) throw Object.assign(new PackageCopyError('copy_changed'), {noEffect:true});
          if (signal?.aborted) throw Object.assign(new PackageCopyError('not_applied'), {noEffect:true});
          await evaluate('move', path, {target:displaced, guard:true, expectedVersion:{size:version.size,mtime:version.mtime}});
        } catch (error) {
          if (error?.noEffect === true) await removeStagedCopy(staged, hash, tombstone);
          throw error;
        }
        // The digest check before MoveFile cannot rule out a competing save in between.
        if (await digest(displaced) !== previous) {
          await evaluate('move', displaced, {target:path, guardTarget:true});
          await removeStagedCopy(staged, hash, tombstone);
          throw new PackageCopyError('copy_changed');
        }
      } else if (current === hash && prepared === null) {
        if (old !== null || await digest(tombstone) !== null) await removeStagedCopy(displaced, previous, tombstone);
        return;
      } else if (current !== null || old !== previous || prepared !== hash) throw uncertain();

      // Once the old file has been captured, settle this admitted write or leave it recoverable.
      try { await evaluate('move', staged, {target:path, guardTarget:true}); }
      catch (error) {
        if (error.noEffect === true && !await evaluate('exists', path) && await digest(displaced) === previous) {
          await evaluate('move', displaced, {target:path, guardTarget:true});
          await removeStagedCopy(staged, hash, tombstone);
        }
        throw error;
      }
      if (await digest(path) !== hash || await evaluate('exists', staged)) throw uncertain();
      await removeStagedCopy(displaced, previous, tombstone);
    },
    async recoverReplacement({path, staged, displaced, tombstone}, {from, hash}, wanted) {
      const current = await digest(path);
      if (current === null) {
        const capture = from === tombstone ? tombstone : displaced;
        if (from !== capture && await digest(capture) === null) {
          if (await digest(from) !== hash) throw uncertain();
          await evaluate('copy', from, {target:capture});
        }
        if (await digest(capture) !== hash) throw uncertain();
        await evaluate('move', capture, {target:path, guardTarget:true});
      }
      if (await digest(path) !== hash) throw uncertain();
      // Only remove the staged version whose exact bytes were admitted.
      const prepared = await digest(staged);
      const cleanup = await digest(tombstone);
      if (prepared === wanted && cleanup === null || prepared === null && cleanup === wanted)
        await removeStagedCopy(staged, wanted, tombstone);
      if (await digest(path) !== hash) throw uncertain();
    },
    async preparePublication(source, expected, recordID) {
      const publication = await publicationBytes(source, expected, recordID);
      // Journal the prefix at each WriteBuffer boundary before opening the stream.
      const prefix = createHash('sha256');
      const prefixHashes = [prefix.copy().digest('hex')];
      for (let offset = PUBLICATION_CHUNK; offset < publication.bytes.length; offset += PUBLICATION_CHUNK) {
        prefix.update(publication.bytes.subarray(offset - PUBLICATION_CHUNK, offset));
        prefixHashes.push(prefix.copy().digest('hex'));
      }
      return {hash:publication.hash, prefixHashes, publish(target, part, tombstone, signal) {
        return publishStaged(target, publication.hash, part, tombstone, signal, async () => {
          const handle = await page.evaluateHandle(native, {...input, mode:'create', path:part});
          try {
            const opened = await handle.evaluate(value => value?.error ?? !!value?.stream);
            if (opened === 'access_denied') throw new PackageCopyError(opened, {path:target});
            if (opened !== true) throw uncertain();
            for (let offset = 0; offset < publication.bytes.length; offset += PUBLICATION_CHUNK) {
              const encoded = publication.bytes.subarray(offset, offset + PUBLICATION_CHUNK).toString('base64');
              await handle.evaluate(async (value, chunk) => {
                if (!value.bound()) throw Error('Loginom file writer changed');
                await value.stream.WriteBuffer(Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
                if (!value.bound()) throw Error('Loginom file writer changed');
              }, encoded);
            }
          } finally {
            try { await handle.evaluate(value => value?.stream && ReleaseObject(value.stream, true)); }
            finally { await handle.dispose(); }
          }
        }, async () => await digest(source) === expected);
      }};
    },
    async matchesPublicationPrefix({part, partHash, source, sourceHash, recordID, hash}) {
      const staged = await read(part, 0, {allowEmpty:true});
      if (staged?.hash !== partHash) return false;
      const publication = await publicationBytes(source, sourceHash, recordID);
      return publication.hash === hash && staged.size < publication.bytes.length &&
        createHash('sha256').update(publication.bytes.subarray(0, staged.size)).digest('hex') === partHash;
    },
    reconcileCapturedStage,
    removeStagedCopy,
    async remove(path, expected, part, {resume = false} = {}) {
      const publicHash = await digest(path);
      if (publicHash === expected) {
        await evaluate('move', path, {target:part, guard:true});
      } else if (!resume || publicHash !== null || await digest(part) !== expected) {
        throw Object.assign(new PackageCopyError('not_applied'), {noEffect:true});
      }
      try {
        // Verify the file we actually moved before deleting anything. A
        // competing save can change the public path after the first read.
        if (await digest(part) !== expected || await evaluate('busy', path) || await evaluate('exists', path)) {
          if (!await evaluate('exists', path)) await evaluate('move', part, {target:path});
          throw uncertain();
        }
        await evaluate('delete', part);
        if (await evaluate('exists', part) || await evaluate('exists', path)) throw uncertain();
      } catch { throw uncertain(); }
    },
    async openVerifiedView(path, deadline, isPublished) {
      let pending;
      const verified = {verifyVersion:true, oversizedMetadata:true};
      const missing = () => Error('LOGINOM_PACKAGE_VIEW_FILE_NOT_FOUND');
      try {
        const opened = await read(path, maxCopyPackageBytes, {...verified, async withVersion(before) {
          const readOnly = await isPublished(before);
          const settleUntil = Math.min(deadline, Date.now() + 5_000);
          pending = await page.evaluateHandle(native, {...input, mode:'open-view', path, readOnly, settleUntil});
          if (!await pending.evaluate(value => !!value?.show)) {
            if (!await evaluate('exists', path)) throw missing();
            throw uncertain();
          }
          // Keep the first read share through OpenPackage and confirm the same
          // bytes and publication mode before exposing the new package.
          const after = await read(path, 0, verified).catch(() => null);
          if (!after || after.hash !== before.hash || after.size !== before.size || after.mtime !== before.mtime ||
              await isPublished(before) !== readOnly)
            throw Error('LOGINOM_PACKAGE_VIEW_FILE_CHANGED');
          return {readOnly};
        }});
        if (!opened) throw missing();
        if (!await pending.evaluate(value => value.show())) throw uncertain();
        return opened;
      } finally {
        if (pending) {
          try { await pending.evaluate(value => value?.release?.()); }
          finally { await pending.dispose(); }
        }
      }
    },
    async close(path, discard, { promptUntil, onPrompt } = {}) {
      const prompt = promptUntil !== undefined;
      const state = await evaluate('workspace', path);
      if (!state) return;
      if (state.running || state.modified && !discard && !prompt)
        throw new PackageCopyError('package_busy', {packagePath:path, kind:'read_only', lockMarker:'unknown'});
      const handle = await page.evaluateHandle(native, {...input, mode:'close', path, discard, promptUntil});
      try {
        const closing = await handle.evaluate(value => value?.closed ? {modified:value.modified} : null);
        if (!closing)
          throw Object.assign(new PackageCopyError('not_applied'), {noEffect:true});
        const reply = handle.evaluate(async value => await value.closed === true && value.bound()).catch(() => false);
        if (closing.modified && prompt && !discard) await onPrompt?.();
        // An authorized discard may answer only the prompt for the owned draft.
        if (state.modified && discard) {
          const no = page.locator('[data-tid^="msgbox"][data-tid$="tlb;no"]:visible');
          const message = page.locator('[data-tid^="msgbox"][data-tid$="cnt;cnt;cmp"]:visible');
          const text = await message.innerText({timeout:5_000});
          if (!/сохранить изменения в пакете/i.test(text) || !text.includes(state.name)
            || /заблокирован|отменить активные процессы/i.test(text)
            || !await evaluate('workspace', path).then(value => value?.name === state.name && value.running === false))
            throw uncertain();
          await no.click({timeout:5_000});
        }
        const closed = await reply;
        if (!closed) {
          if (prompt && await evaluate('workspace', path)) return false;
          throw uncertain();
        }
        if (await evaluate('workspace', path)) throw uncertain();
      } finally { await handle.dispose(); }
    },
  };
  async function digest(path) { return (await read(path, 0, {allowEmpty:path.endsWith('.part')}))?.hash ?? null; }
}

async function native({origin, pathname, account, mode, path, target, discard, promptUntil, guard, guardTarget, maxSize, verifyVersion, readOnly, settleUntil, expectedVersion}) {
  const app = globalThis.bg?.app;
  const form = app?.Application?.FInstance?.FMainForm;
  const map = form?.FMapTree;
  const connection = map?.FServerConnection;
  const session = connection?.Session;
  const bound = () => location.origin === origin && location.pathname === pathname
    && app?.Version === '7.4.2' && globalThis.bg?.app === app && app.Application.FInstance.FMainForm === form
    && form.FReconnecting === false && form.FMapTree === map && map.FServerConnection === connection
    && connection.Connected === true && connection.UserName === account && connection.Session === session && !!session;
  if (!bound()) return {error:'state_check_required'};
  const packageNode = (file = path) => {
    const nodes = map.PackageNodes;
    if (!Number.isSafeInteger(nodes?.Count) || nodes.Count < 0 || nodes.Count > 256) throw Error('Package inventory unavailable');
    const matches = [];
    for (let i = 0; i < nodes.Count; i++) {
      const node = nodes.Items(i);
      if (typeof node?.PackageFileName === 'string'
        && '/' + node.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') === file) matches.push(node);
    }
    if (matches.length > 1) throw Error('Package identity ambiguous');
    return matches[0];
  };
  const visible = element => !!element.getBoundingClientRect().width && getComputedStyle(element).visibility !== 'hidden';
  const dialogSelector = '[role="dialog"],.x-message-box';
  const visibleBlockers = () => [...document.querySelectorAll(`${dialogSelector},.bg-mask-message,.x-mask-msg`)].filter(visible);
  const dialogOpen = () => visibleBlockers().length > 0;
  const watchClosePrompt = (node, pkg) => {
    let cancelSent = false;
    let cancelling = false;
    const ownedDialog = () => {
      if (!bound() || map.PackageNodes.Count !== 1 || packageNode() !== node || node.Package !== pkg) return;
      const messages = [...document.querySelectorAll('[data-tid^="msgbox"][data-tid$="cnt;cnt;cmp"]')].filter(visible);
      if (messages.length !== 1) return;
      const [message] = messages;
      const name = message.textContent?.trim().match(/^Сохранить изменения в пакете ["«](.+)["»]\?$/i)?.[1];
      if (!name || name !== node.DisplayName && name !== node.PackageName) return;
      return message.closest(dialogSelector);
    };
    const cancel = dialog => {
      if (cancelSent || !dialog) return;
      const buttons = [...dialog.querySelectorAll('[data-tid^="msgbox"][data-tid$="tlb;cancel"]')].filter(visible);
      const [button] = buttons;
      if (buttons.length !== 1 || !(button instanceof HTMLElement) ||
          button.closest('[disabled],[aria-disabled="true"],.x-item-disabled,.x-btn-disabled')) return;
      cancelSent = true;
      cancelling = true;
      try { button.click(); } finally { cancelling = false; }
    };
    // Keep ownership through a late dialog mount, including when Chromium delayed the timer.
    const observer = new MutationObserver(() => cancel(ownedDialog()));
    const timer = setTimeout(() => {
      observer.observe(document.body, {
        subtree:true, childList:true, characterData:true, attributes:true,
        attributeFilter:['class', 'style', 'hidden', 'disabled', 'aria-disabled'],
      });
      cancel(ownedDialog());
    }, Math.max(0, promptUntil - Date.now()));
    const guardChoice = event => {
      if (cancelling || Date.now() < promptUntil) return;
      const dialog = ownedDialog();
      if (!dialog || !event.type.startsWith('key') && !(event.target instanceof Node && dialog.contains(event.target))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel(dialog);
    };
    const events = ['click', 'mousedown', 'mouseup', 'keydown', 'keyup'];
    for (const type of events) addEventListener(type, guardChoice, true);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      for (const type of events) removeEventListener(type, guardChoice, true);
    };
  };
  let writing = false;
  try {
    if (mode === 'open-view') {
      const empty = () => bound() && map.PackageNodes?.Count === 0;
      const homeMask = element => element.matches('.bg-mask-message[data-tid="MF;TF"]:not([role="dialog"],.x-message-box)');
      let blockers = visibleBlockers();
      // The authenticated home tab can still be loading when the file is ready.
      while (empty() && blockers.length && blockers.every(homeMask) && Date.now() < settleUntil) {
        await new Promise(resolve => setTimeout(resolve, 50));
        blockers = visibleBlockers();
      }
      if (!empty() || blockers.length) throw Error('Package view workspace unavailable');
      const menu = form.GetMainMenuForm();
      if (Date.now() >= settleUntil) throw Error('Package view deadline expired');
      const pkg = await session.OpenPackage(path, readOnly, !readOnly);
      if (!pkg) throw Error('Package view open failed');
      let attached = false;
      return {
        async show() {
          if (!empty() || dialogOpen()) throw Error('Package view owner changed');
          await bg.ProxyObjectsHelper.GetObjectId(pkg);
          if (!empty() || dialogOpen()) throw Error('Package view workspace changed');
          const item = await menu.AddPackage(pkg);
          const node = packageNode();
          if (!bound() || map.PackageNodes.Count !== 1 || !item || node?.Package !== pkg || readOnly && node.ReadOnly !== true)
            throw Error('Package view was not attached');
          attached = true;
          await menu.ShowPackage(item);
          return bound() && packageNode() === node;
        },
        async release() {
          // A fresh, unattached package was never available for user edits.
          if (!attached && empty()) await session.ClosePackage(new Ref(pkg));
        },
      };
    }
    if (mode === 'workspace' || mode === 'close') {
      const node = packageNode();
      if (!node) return null;
      const {Package:pkg} = node;
      const modified = await session.IsPackageModified(pkg);
      const running = node.HasRunningNodes();
      if (!bound() || packageNode() !== node || node.Package !== pkg || typeof modified !== 'boolean'
          || typeof running !== 'boolean' || typeof node.ReadOnly !== 'boolean') throw Error('Package identity changed');
      if (mode === 'workspace') return {modified, running, name:node.DisplayName, readOnly:node.ReadOnly};
      const prompt = promptUntil !== undefined;
      if (running || modified && !discard && !prompt || prompt && Date.now() >= promptUntil || dialogOpen())
        return {error:'not_applied', noEffect:true};
      const stopWatching = prompt ? watchClosePrompt(node, pkg) : undefined;
      const close = async () => {
        try { return await map.ClosePackage(node, false, true); }
        catch { return false; }
        finally { stopWatching?.(); }
      };
      return {bound, modified, closed:close()};
    }
    const storage = await session.get_FileStorage();
    const call = async (method, ...args) => {
      if (!bound()) throw Error('Loginom session changed');
      const result = await storage[method](...args);
      if (!bound()) throw Error('Loginom session changed');
      return result;
    };
    const bool = async (method, ...args) => {
      const result = await call(method, ...args);
      if (typeof result !== 'boolean') throw Error('Unknown file state');
      return result;
    };
    const busy = async (file = path) => {
      const slash = file.lastIndexOf('/');
      return !!packageNode(file) || await bool('FileExists', file.slice(0,slash+1) + '.' + file.slice(slash+1) + '.lck')
        || await bool('FileExists', file + '.lck');
    };
    if (mode === 'exists') return bool('FileExists', path);
    if (mode === 'busy') return busy();
    if (mode === 'names') {
      if (!await bool('DirectoryExists', path)) return [];
      const list = await storage.FileInfoList;
      const items = await list.GetFileInfoItemsEx(path.endsWith('/') ? path : path + '/', ['*.lgp'], bg.TBGFileInfoAttributes.fiaNormalFilesOnly);
      try {
        const names = [];
        (await bg.selectAllAsync(items, item => [item.FileName]))(rows => bg.forEach(rows, row => names.push(row.FileName)));
        if (!bound() || names.some(name => typeof name !== 'string')) throw Error('File listing unavailable');
        return names;
      } finally { await ReleaseObject(items, true); }
    }
    if (mode === 'stream') {
      const snapshot = async () => {
        const info = await call('GetFileInfo', path);
        if (!info) throw Error('File info unavailable');
        try {
          const size = await info.Size;
          if (!verifyVersion) return {size};
          const attributes = await info.Attributes, time = await info.Time;
          const {fiaReadOnly, fiaHidden} = bg.TBGFileInfoAttributes ?? {};
          if (!Number.isInteger(fiaReadOnly) || !Number.isInteger(fiaHidden)
              || !Number.isInteger(attributes) || (attributes & ~(fiaReadOnly | fiaHidden)) !== 0
              || !(time instanceof Date)) throw Error('File version unavailable');
          return {size, mtime:time.toISOString(), attributes};
        } finally { await ReleaseObject(info, true); }
      };
      const before = await snapshot();
      const {size} = before;
      if (!Number.isSafeInteger(size) || size <= 0 || size > maxSize) return {size};
      if (!verifyVersion) return {size, stream:await call('OpenFile', path, bg.TBGFileOpenMode.fomRead), bound};
      const share = bg.TBGShareFileMode?.sfmShareDenyWrite;
      if (!Number.isInteger(share)) throw Error('File share mode unavailable');
      const stream = await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead, share);
      const verify = async () => {
        const after = await snapshot();
        if (!bound() || before.size !== after.size || before.mtime !== after.mtime || before.attributes !== after.attributes)
          throw Error('File version changed while reading');
        return after.mtime;
      };
      try {
        await verify();
        return {size, stream, bound, verify};
      } catch (error) {
        await ReleaseObject(stream, true);
        throw error;
      }
    }
    if (mode === 'create') {
      if (await bool('FileExists', path)) throw Error('Publication staging path occupied');
      writing = true;
      return {stream:await call('CreateFile', path), bound};
    }
    if (mode === 'directory') {
      if (await bool('DirectoryExists', path)) return true;
      writing = true;
      if (await bool('CreateDirectory', path) || await bool('DirectoryExists', path)) return true;
    }
    if (mode === 'copy') {
      writing = true;
      if (await bool('CopyFile', path, target, false, false)) return true;
    }
    if (mode === 'move' || mode === 'capture-ready') {
      if (guard && await busy() || guardTarget && await busy(target)) return {error:'package_busy', noEffect:true};
      if (await bool('FileExists', target)) return {error:'path_exists', noEffect:true};
      if (mode === 'capture-ready') return true;
      if (expectedVersion) {
        const info = await call('GetFileInfo', path);
        try {
          if (!info || await info.Size !== expectedVersion.size || (await info.Time)?.toISOString() !== expectedVersion.mtime)
            return {error:'copy_changed', noEffect:true};
        } finally { if (info) await ReleaseObject(info, true); }
      }
      writing = true;
      if (await bool('MoveFile', path, target, false)) return true;
    }
    if (mode === 'delete') {
      writing = true;
      if (await bool('DeleteFile', path)) return true;
    }
    return {error:'state_check_required'};
  } catch (error) {
    const message = String(error?.message ?? error?._message ?? '');
    if (mode === 'move' && /^System error, \(OS Code 17\):\s*File exists$/.test(message))
      return {error:'path_exists', noEffect:true};
    if (typeof bg.EPrivilege === 'function' && error instanceof bg.EPrivilege
      || /^System error, \(OS Code (?:13|30)\):/.test(message)
      || message.endsWith(' в директории только для чтения') || message.includes('Permission denied'))
      return {error:'access_denied', noEffect:!writing || mode === 'move' || mode === 'delete' || mode === 'directory'};
    return {error:'state_check_required'};
  }
}
