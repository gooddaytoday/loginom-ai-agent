import {createHash} from 'node:crypto';
import {child, items, readSavedNode, readSavedWorkflow, withSavedPackage} from './saved-package-reader.mjs';

const maxBytes = 2 * 1024 * 1024;
const guid = value => {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) throw Error('Missing package GUID');
  return value.toLowerCase();
};

export async function readSaveGraph(budgetMs) {
  const bg = globalThis.bg, app = bg?.app;
  const form = app?.Application?.FInstance?.FMainForm, workspace = form?.Items?.Workspace;
  const card = workspace?.getActiveTab(), controller = card?.Controller?.FController;
  const active = card?.Controller?.Node?.data?.node, diagram = controller?.FDiagram, workflow = controller?.FWorkFlow;
  const nodes = diagram?.FNodes?.FCollection, links = diagram?.FLinks?.FCollection;
  if (!Array.isArray(nodes) || nodes.length > 200 || !Array.isArray(links) || links.length > 500)
    throw Error('Bounded pre-save diagram unavailable');
  if (nodes.some(node => node.FLabel?.parent !== node || typeof node.FLabel.FRawValue !== 'string'))
    throw Error('Pre-save node labels are not bound to their GUIDs');
  const owned = new Set(nodes);
  const graph = {
    nodes: nodes.map(node => ({id: node.FGuid, label: node.FLabel.FRawValue,
      sorting: node.FIconCls === 'bg-vendor-icon-sorting',
      ...(node.FCell?.geometry && {x: node.FCell.geometry.x, y: node.FCell.geometry.y})})),
    links: links.filter(link => owned.has(link.FSourcePort?.parent) && owned.has(link.FTargetPort?.parent))
      .map(link => [link.FSourcePort.parent.FGuid, link.FSourcePort.FGuid, link.FTargetPort.parent.FGuid, link.FTargetPort.FGuid]),
  };
  const deadline = Date.now() + budgetMs;
  const sameGraph = () => workspace?.getActiveTab() === card && card.Controller?.Node?.data?.node === active
    && card.Controller?.FController === controller && controller.FDiagram === diagram && controller.FWorkFlow === workflow
    && diagram.FNodes.FCollection === nodes && diagram.FLinks.FCollection === links;
  const live = () => sameGraph() && Date.now() < deadline;
  const bounded = async read => {
    let timer;
    try {
      const expired = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); });
      return await Promise.race([read(), expired]);
    } finally { clearTimeout(timer); }
  };
  const connection = form?.FMapTree?.FServerConnection, session = connection?.Session;
  const ancestors = [];
  let pack = active;
  for (; app?.PackageTreeNode && pack && !(pack instanceof app.PackageTreeNode) && ancestors.length < 32; pack = pack.ParentNode)
    ancestors.push(pack);
  const model = app?.PackageTreeNode && pack instanceof app.PackageTreeNode ? pack.Package : undefined;
  const ownsPackage = () => live() && model?.$S && session && pack.Package === model
    && form.FReconnecting !== true && form.FMapTree.FServerConnection === connection
    && connection.Connected === true && connection.Session === session && pack.HasRunningNodes?.() === false;
  // Loginom reuses model proxies with the editor. Its weak proxy cache owns their lifetime.
  const rpc = async read => {
    if (!ownsPackage()) throw Error('Pre-save package read expired or lost its owner');
    const value = await read();
    if (value && typeof value === 'object' && value.$S !== model.$S) throw Error('Foreign package proxy');
    if (typeof value === 'string' && value.length > 1024) throw Error('Pre-save graph text outside bound');
    if (!ownsPackage()) throw Error('Pre-save package read expired or lost its owner');
    return value;
  };
  const readWorkflowPath = async () => {
    const module = ancestors.at(-1), item = module?.ModelUnitItem;
    if (!workflow || workflow.$S !== model.$S || item?.$S !== model.$S
      || !app.ModelUnitItemTreeNode || !(module instanceof app.ModelUnitItemTreeNode)
      || !app.WorkFlowTreeNode) return;
    let index = ancestors.findIndex(node => node instanceof app.WorkFlowTreeNode && node.WorkFlow === workflow);
    if (index < 0) return;
    const submodels = [];
    for (; index < ancestors.length - 2; index += 3) {
      const [flow, unit, owner] = ancestors.slice(index, index + 3);
      if (!app.ModelGenericNodeTreeNode || !(owner instanceof app.ModelGenericNodeTreeNode)
        || owner.UnitTreeNode !== unit || unit.WorkflowNode !== flow) return;
      submodels.unshift(owner);
    }
    if (index !== ancestors.length - 2 || ancestors[index] !== module.WorkflowNode) return;
    const id = await rpc(() => item.get_Guid());
    if (module.ModelUnitItem === item
      && ancestors.every((node, i) => node.ParentNode === (ancestors[i+1] ?? pack))) return [id, ...submodels.map(owner => owner.FGuid)];
  };
  if (ownsPackage()) try {
    const path = await bounded(readWorkflowPath);
    if (path && ownsPackage()) graph.workflowPath = path;
  } catch { /* Without the native path, the workflow comparison is unavailable. */ }
  const readNames = async (model, readCollection) => {
    const acquired = [];
    const own = async read => {
      if (!live()) throw Error('Sorting pre-save read expired');
      const proxy = await read();
      if (!proxy || typeof proxy.dispose !== 'function') throw Error('Sorting proxy unavailable');
      acquired.push(proxy);
      if (proxy.$S !== model.$S || !live()) throw Error('Sorting proxy owner changed');
      return proxy;
    };
    try {
      const collection = await readCollection(own);
      const count = await collection.get_Count();
      if (!Number.isSafeInteger(count) || count < 0 || count > 128) return undefined;
      const names = [];
      for (let index = 0; index < count; index++) {
        const item = await own(() => collection.getItem(index));
        const name = await item.get_Name();
        if (typeof name !== 'string' || !name || name.length > 128 || !live()) return undefined;
        names.push(name);
      }
      if (new Set(names).size !== names.length) return undefined;
      return names;
    } catch { return undefined; }
    finally {
      let released = true;
      for (const proxy of acquired.reverse()) try { await proxy.dispose(); } catch { released = false; }
      if (!released) throw Error('Sorting proxy release unconfirmed');
    }
  };
  const readSorting = async () => {
    let bytes = 0;
    for (const [index, node] of nodes.entries()) {
      const snapshot = graph.nodes[index], model = node.data;
      if (!live()) break;
      if (!snapshot?.sorting || !model?.$S || !Array.isArray(node.FPorts) || node.FPorts.length > 16
        || node.FPorts.some(list => !Array.isArray(list.FCollection) || list.FCollection.length > 16)) continue;
      const ports = node.FPorts.flatMap(list => list.FCollection)
        .filter(port => port.parent === node && port.FType === 1 && port.FSubType === 1 && port.data?.$S === model.$S);
      const fields = ports.length === 1 ? await readNames(model, async own => {
        const socket = await own(() => ports[0].data.get_Socket());
        const output = await own(() => socket.get_Output());
        const source = await own(() => output.QueryInterface(bg.IBGCustomDerivedDataSource));
        const definitions = await own(() => source.get_ColumnDefs());
        if (await definitions.get_Count() !== 0 || await source.get_SyncThroughColumns() !== true) return definitions;
        const effective = await own(() => output.QueryInterface(bg.IBGDataSource));
        return own(() => effective.get_Columns());
      }).catch(() => undefined) : undefined;
      const keys = bg.IBGSortingEngine ? await readNames(model, async own => {
        const component = await own(() => model.get_Component());
        const engine = await own(() => component.get_Engine());
        const sorting = await own(() => engine.QueryInterface(bg.IBGSortingEngine));
        return own(() => sorting.get_SortingColumns());
      }).catch(() => undefined) : undefined;
      const order = {keys, fields};
      bytes += new TextEncoder().encode(JSON.stringify(order)).length;
      if (bytes > 16 * 1024) break;
      if (live() && nodes[index] === node && node.data === model && node.FGuid === snapshot.id && (keys || fields)) snapshot.sortingOrder = order;
    }
  };
  if (live() && graph.nodes.some(node => node.sorting)) await bounded(readSorting);
  if (!sameGraph()) throw Error('Pre-save diagram changed');
  if (!bg.IBGModelGenericComponentEngine || !ownsPackage()) return graph;
  let remaining = 760;
  const readItems = async (collection, readItem, limit) => {
    const count = await rpc(() => collection.get_Count());
    if (!Number.isSafeInteger(count) || count < 0 || count > limit || (remaining -= count) < 0)
      throw Error('Pre-save package inventory outside bound');
    const result = [];
    for (let start = 0; start < count; start += 8) {
      const batch = await Promise.all(Array.from({length:Math.min(count - start, 8)}, async (_, index) =>
        readItem(await rpc(() => collection.getItem(start + index)))));
      result.push(...batch);
    }
    if (await rpc(() => collection.get_Count()) !== count) throw Error('Pre-save package inventory changed');
    return result;
  };
  const readWorkflow = async (workflow, depth) => {
    if (depth > 32) throw Error('Pre-save package workflow depth outside bound');
    const readNode = async node => {
      const id = await rpc(() => node.get_Guid());
      const label = await rpc(() => node.get_DisplayName()) || await rpc(() => node.get_Name());
      return {id, label};
    };
    const readLink = async link => {
      const endpoint = async port => {
        const ports = await rpc(() => port.get_Parent());
        const node = await rpc(() => ports.get_ParentNode());
        return [await rpc(() => node.get_Guid()), await rpc(() => port.get_Guid())];
      };
      return [...await endpoint(await rpc(() => link.get_SourcePort())), ...await endpoint(await rpc(() => link.get_TargetPort()))];
    };
    const nodes = await readItems(await rpc(() => workflow.get_Nodes()), async node => {
      const entry = await readNode(node);
      const component = await rpc(() => node.get_Component());
      const engine = await rpc(() => component.get_Engine());
      const generic = engine && await rpc(() => engine.QueryInterface(bg.IBGModelGenericComponentEngine));
      if (generic) {
        const unit = await rpc(() => generic.get_Model());
        entry.workflow = await readWorkflow(await rpc(() => unit.get_WorkFlow()), depth + 1);
      }
      return entry;
    }, 200);
    const serviceNodes = await readItems(await rpc(() => workflow.get_ServiceNodes()), readNode, 200);
    const links = await readItems(await rpc(() => workflow.get_Links()), readLink, 500);
    const serviceLinks = await readItems(await rpc(() => workflow.get_ServiceLinks()), readLink, 500);
    return {nodes, serviceNodes, links, serviceLinks};
  };
  const readModules = async () => {
    const units = await rpc(() => model.get_ModelUnits());
    return readItems(units, async item => {
      const id = await rpc(() => item.get_Guid());
      const name = await rpc(() => item.get_Name());
      const label = await rpc(() => item.get_DisplayName()) || name;
      const unit = await rpc(() => item.get_ModelUnit());
      return {id, name, label, workflow:await readWorkflow(await rpc(() => unit.get_WorkFlow()), 0)};
    }, 64);
  };
  try {
    const modules = await bounded(readModules);
    if (ownsPackage() && modules?.length) graph.modules = modules;
  } catch { /* Leave the active workflow report available. */ }
  return graph;
}

async function readNativeSavedFile({path, limit, getStorage, verify, releaseState, readModified, findMissing = true, budgetMs = 9000}) {
  let readTimer, opening, disposal;
  const deadline = new Promise((_, reject) => {
    readTimer = setTimeout(() => reject(Error('Saved package read timed out')), budgetMs);
  });
  const dispose = () => disposal ??= (async () => {
    const release = async () => {
      const stream = await opening?.catch(() => null);
      if (stream && await ReleaseObject(stream, true) === false) throw Error('Saved package stream release refused');
      releaseState.released = true;
    };
    let cleanupTimer;
    const cleanupDeadline = new Promise((_, reject) => {
      cleanupTimer = setTimeout(() => reject(Error('Saved package stream cleanup timed out')), 2500);
    });
    try { await Promise.race([release(), cleanupDeadline]); }
    finally { clearTimeout(cleanupTimer); }
  })();
  try {
    verify();
    const name = path.split('/').at(-1), dir = path.slice(0, -name.length);
    const readMode = bg.TBGFileOpenMode.fomRead;
    if (readMode !== 0) throw Error('Native read-only mode changed');
    const storageRef = getStorage();
    const storage = typeof storageRef?.then === 'function' ? await Promise.race([storageRef, deadline]) : storageRef;
    const open = () => {
      const share = bg.TBGShareFileMode?.sfmShareDenyWrite;
      if (!Number.isInteger(share)) throw Error('Saved package read share mode unavailable');
      opening = Promise.resolve(storage.OpenFile(path, readMode, share));
      return Promise.race([opening, deadline]);
    };
    // The native Save observer already owns the exact path. Send OpenFile
    // directly from the fulfillment callback before reading file metadata.
    const pinnedStream = findMissing ? null : await open();
    if (!findMissing && !pinnedStream) return {fileExists:null};
    const fileVersion = async () => {
      const info = await storage.GetFileInfo(path);
      if (!info) return null;
      try {
        const size = await info.Size, attributes = await info.Attributes, time = await info.Time;
        const {fiaReadOnly, fiaHidden} = bg.TBGFileInfoAttributes ?? {};
        if (!Number.isInteger(fiaReadOnly) || !Number.isInteger(fiaHidden)
          || !Number.isInteger(attributes) || (attributes & ~(fiaReadOnly | fiaHidden)) !== 0
          || !(time instanceof Date)) throw Error('Saved package version unavailable');
        return {size, attributes, mtime:time.toISOString()};
      } finally { await ReleaseObject(info, true); }
    };
    const before = await Promise.race([fileVersion(), deadline]);
    verify();
    if (!before) {
      if (!findMissing) return {fileExists:null};
      const fileExists = await Promise.race([(async () => {
        if (await storage.DirectoryExists(dir.slice(0,-1) || '/') !== true) return null;
        const list = await storage.FileInfoList;
        const {fiaNormalFilesOnly, fiaHidden} = bg.TBGFileInfoAttributes;
        if (!Number.isInteger(fiaNormalFilesOnly) || !Number.isInteger(fiaHidden)) throw Error('Saved package listing flags unavailable');
        const items = await list.GetFileInfoItemsEx(dir, [name], fiaNormalFilesOnly | fiaHidden);
        if (!items) throw Error('Saved package directory listing unavailable');
        let shown = false, found = false;
        try {
          (await bg.selectAllAsync(items, item => [item.FileName]))(rows => {
            bg.forEach(rows, row => {
              if (typeof row.FileName !== 'string') throw Error('Invalid saved package directory listing');
              if (row.FileName.toLowerCase() === name.toLowerCase()) found = true;
            });
            shown = true;
          });
        } finally { await ReleaseObject(items, true); }
        return shown && !found ? false : null;
      })(), deadline]);
      verify();
      return {fileExists};
    }
    const {size, mtime, attributes} = before;
    if (!Number.isSafeInteger(size) || size < 1 || size > limit) throw Error('Saved package size outside bound');
    const stream = pinnedStream ?? await open();
    if (!stream) return {fileExists:null};
    verify();
    const verifyVersion = async () => {
      verify();
      const streamSize = await Promise.race([stream.Size, deadline]);
      if (streamSize !== undefined && streamSize !== size) throw Error('Saved package stream size changed');
      const current = await Promise.race([fileVersion(), deadline]);
      verify();
      if (current?.size !== size || current.mtime !== mtime || current.attributes !== attributes)
        throw Error('Saved package version changed while reading');
    };
    await verifyVersion();
    const bytes = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += 16384) {
      verify();
      const chunk = new Uint8Array(Math.min(16384, size-offset));
      await Promise.race([stream.ReadBuffer(chunk), deadline]);
      bytes.set(chunk, offset);
    }
    await verifyVersion();
    if (readModified) {
      await Promise.race([dispose(), deadline]);
      verify();
      const modified = await Promise.race([readModified(), deadline]);
      verify();
      if (modified === true) return {saveRequired:true};
      if (modified !== false) throw Error('Saved package modified state unavailable');
    }
    return {fileExists:true, mtime, size, bytes};
  } finally {
    clearTimeout(readTimer);
    await dispose();
  }
}

async function readSavedFileInTab({owner, files, requireClean, budgetMs}, readFile) {
  const verify = () => {
    owner.verify();
    if (owner.workspace.getActiveTab() !== (files ?? owner.card)) throw Error('Saved package read tab changed');
  };
  const {bytes, ...result} = await readFile({
    path:owner.path, limit:owner.limit, verify, releaseState:owner.release,
    getStorage:() => files ? files.Controller.FController.FFileStorage : owner.getStorage(),
    readModified:requireClean ? owner.readModified : undefined, budgetMs,
  });
  return bytes ? {...result,base64:bytes.toBase64()} : result;
}

async function watchNativeSaveVersion({command, binding, operationId, key, path, deadline, limit}, readFile) {
  const prep = globalThis.__loginomDockPreparationV1, app = globalThis.bg?.app;
  const form = app?.Application?.FInstance?.FMainForm, map = form?.FMapTree;
  const connection = map?.FServerConnection, session = connection?.Session;
  const tracker = prep?.packageSaveTrackers?.get(session)?.tracker;
  const capture = tracker?.versionCapture;
  if (command === 'cancel') {
    if (capture?.key !== key) return null;
    delete tracker.versionCapture;
    return {version:null,pendingRelease:capture.release?.released === false};
  }
  if (command === 'take') {
    if (capture?.key !== key) return null;
    // The menu can hide while its handler is still waiting on native work.
    let timer;
    try {
      if (!capture.pending) await Promise.race([capture.started,new Promise(resolve=>{
        timer = setTimeout(resolve,Math.max(0,Math.min(5000,deadline-Date.now())));
      })]);
    } finally { clearTimeout(timer); }
    const version = await capture.pending;
    if (tracker.versionCapture !== capture) return null;
    delete tracker.versionCapture;
    return {version: version ?? null, pendingRelease:capture.release?.released === false};
  }
  const connectionGuard = prep?.saveConnectionGuard;
  const ownsSession = () => location.origin === binding.origin && app?.Version === binding.loginom_build
    && globalThis.bg?.app === app && app.Application.FInstance.FMainForm === form
    && form.FReconnecting === false && form.FMapTree === map && map.FServerConnection === connection
    && connection?.Connected === true && connection.UserName === binding.loginom_account && connection.Session === session
    && globalThis.__loginomDockPreparationV1 === prep && prep?.document === document && prep.id === binding.document_id
    && prep.saveConnectionGuard === connectionGuard && connectionGuard?.key === binding.session_id+'/'+key
    && connectionGuard.readSession === session;
  const normalize = value => typeof value === 'string' && value
    ? '/' + value.replaceAll(String.fromCharCode(92), '/').replace(/^\/+/, '') : null;
  if (globalThis.__loginomDockSavedFileReadV1?.released === false) return {blocked:true};
  if (!tracker || tracker.uncertain || tracker.pending || !ownsSession()
    || !(globalThis.crypto?.subtle || globalThis.__loginomDockSha256)
    || !prep.packageSaveTrackers.get(session).hooks.every(({name,observe}) => session[name] === observe)) return null;
  const card = form.Items.Workspace.getActiveTab();
  let pack = card?.Controller?.Node?.data?.node;
  for (let depth = 0; pack && !(pack instanceof app.PackageTreeNode) && depth < 32; depth++) pack = pack.ParentNode;
  if (!(pack instanceof app.PackageTreeNode) || !pack.Package || pack.HasRunningNodes() !== false) return null;
  const proxy = pack.Package;
  const ownsPackage = [...prep.receipts.values()].some(receipt => receipt.phase === 'verified'
    && receipt.packageNode === pack && JSON.parse(receipt.request).session === binding.session_id)
    || (prep.savedPackageReopen?.packageNode === pack && prep.savedPackageReopen.connection === connection
      && prep.savedPackageReopen.serverSession === session && prep.savedPackageReopen.path === path);
  if (!ownsPackage) return null;
  let storage, timer;
  try {
    storage = await Promise.race([session.get_FileStorage(),new Promise(resolve=>{
      timer = setTimeout(resolve, Math.max(0, Math.min(1500,deadline-Date.now())));
    })]);
  } finally { clearTimeout(timer); }
  if (!storage || !ownsSession() || pack.Package !== proxy || tracker.pending) return null;
  let started;
  const observer = {
    key,
    started:new Promise(resolve=>{started=resolve;}),
    start(name, receiver, args) {
      if (tracker.versionCapture !== observer || receiver !== session || args[0] !== proxy
        || normalize(name === 'SavePackageAs' ? args[1] : pack.PackageFileName) !== path) return;
      const epoch = tracker.epoch;
      return () => {
        if (tracker.versionCapture !== observer) return;
        started();
        if (observer.pending || tracker.epoch !== epoch) {
          observer.pending = Promise.resolve(null);
          return;
        }
        // Start the FileStorage read in the native Save RPC's fulfillment callback.
        const verify = () => {
          if (!ownsSession() || tracker.epoch !== epoch || tracker.versionCapture !== observer)
            throw Error('Native Save changed during version capture');
        };
        if (Date.now() >= deadline || globalThis.__loginomDockSavedFileReadV1?.released === false) return;
        const release = {token:key,document,released:false};
        observer.release = globalThis.__loginomDockSavedFileReadV1 = release;
        observer.pending = readFile({path,limit,verify,releaseState:release,findMissing:false,getStorage:()=>storage,
          budgetMs:Math.min(9000,deadline-Date.now())})
          .then(async ({bytes,size,mtime}) => {
            if (!bytes) return null;
            const digest = new Uint8Array(await (crypto.subtle ? crypto.subtle.digest('SHA-256',bytes) : globalThis.__loginomDockSha256(bytes)));
            verify();
            const hash = Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('');
            return {operationId,path,file:{mtime,size,hash}};
          }).catch(() => null);
      };
    },
  };
  tracker.versionCapture = observer;
  return {armed:true};
}

export function nativeSaveVersionReaderCode() {
  return `options=>(${watchNativeSaveVersion.toString()})({...options,limit:${maxBytes}},${readNativeSavedFile.toString()})`;
}

async function inSavedFileTab(page, options, readFile) {
  const owner = await page.evaluateHandle(options => {
    const previousRead = globalThis.__loginomDockSavedFileReadV1;
    if (previousRead && !previousRead.released) throw Error('Previous saved package stream release is unconfirmed');
    const release = {token:options.token, document, released:false};
    globalThis.__loginomDockSavedFileReadV1 = release;
    try {
      const app = globalThis.bg?.app, prep = globalThis.__loginomDockPreparationV1;
      const form = app?.Application?.FInstance?.FMainForm, workspace = form?.Items?.Workspace;
      const card = workspace?.getActiveTab(), connection = form?.FMapTree?.FServerConnection;
      const session = connection?.Session;
      let pack = card?.Controller?.Node?.data?.node;
      for (let depth = 0; pack && !(pack instanceof app.PackageTreeNode) && depth < 32; depth++) pack = pack.ParentNode;
      const target = options.target;
      // Historical workflow ownership is independent of the currently selected
      // tab. That tab may have been opened by the user after the last preparation.
      const ownsWorkflow = receipt => ['verified', 'superseded'].includes(receipt?.phase) && receipt.packageNode === pack
        && JSON.parse(receipt.request).session === options.sessionId
        && (receipt.stepSession?.connection ?? receipt.openConnection) === connection
        && (receipt.stepSession?.nativeSession ?? receipt.openServerSession) === session;
      const ownsPackage = receipts => target
        ? ownsWorkflow(receipts.get(target.preparationId))
          && [...receipts.values()].some(receipt => receipt.workflowId === target.workflowId && ownsWorkflow(receipt))
        : [...receipts.values()].some(receipt => receipt.phase === 'verified' && receipt.packageNode === pack
          && JSON.parse(receipt.request).session === options.sessionId);
      const verify = () => {
        if (location.origin !== options.origin || app?.Version !== options.build || app.Version !== '7.4.2'
          || globalThis.__loginomDockPreparationV1 !== prep || prep?.document !== document || prep.id !== options.documentId
          || !ownsPackage(prep.receipts)
          || form.FReconnecting === true || form.FMapTree.FServerConnection !== connection
          || connection?.Connected !== true || connection.UserName !== options.account || connection.Session !== session
          || !(pack instanceof app.PackageTreeNode) || pack.HasRunningNodes() !== false
          || '/' + pack.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') !== options.path
          || !Array.from({length: form.FMapTree.PackageNodes.Count}, (_, index) => form.FMapTree.PackageNodes.Items(index)).includes(pack))
          throw Error('Saved package owner changed');
      };
      const readModified = async () => {
        verify();
        const proxy = pack.Package;
        if (!proxy || prep.packageStateRead) return null;
        let timer;
        try {
          const pending = Promise.resolve(session.IsPackageModified(proxy)).finally(() => { delete prep.packageStateRead; });
          prep.packageStateRead = pending;
          const modified = await Promise.race([
            pending,
            new Promise(resolve => { timer = setTimeout(resolve, 3000, null); }),
          ]);
          verify();
          return pack.Package === proxy ? modified : null;
        } finally {
          clearTimeout(timer);
        }
      };
      verify();
      const cards = workspace.items?.items;
      if (!Array.isArray(cards) || cards.length > 32 || !cards.includes(card)) throw Error('Workspace tab inventory unavailable');
      const initial = new Set(cards);
      const isFiles = candidate => candidate?.Controller?.FController?.constructor?.name === 'FileStorageForm';
      const inventory = () => {
        const current = app.Application.FInstance.FMainForm.Items.Workspace;
        if (current !== workspace || prep.document !== document) throw Error('Workspace changed during saved package read');
        return current.items.items;
      };
      const openedFiles = () => {
        const added = inventory().filter(candidate => !initial.has(candidate) && isFiles(candidate));
        if (added.length > 1) throw Error('Ambiguous new Files tabs');
        return added[0];
      };
      const getStorage = async () => {
        verify();
        const storage = await session.get_FileStorage();
        verify();
        return storage;
      };
      return {verify, readModified, getStorage, workspace, card, isFiles, inventory, openedFiles, path: options.path, limit: options.limit, release};
    } catch (error) {
      release.released = true;
      throw error;
    }
  }, options);
  let files, attempted = false, readerStarted = false;
  try {
    const tabTid = options.target ? await owner.evaluate(owner => owner.card.tab?.el?.dom?.getAttribute('data-tid')) : options.tabTid;
    if (!tabTid) throw Error('Save workflow tab is unavailable');
    const tab = page.locator('[data-tid='+JSON.stringify(tabTid)+']');
    // A quiet read checks the modified state once, after the bytes, and stays within its own budget.
    if (options.target && !options.quiet) {
      const modified = await owner.evaluate(owner => owner.readModified());
      if (modified === true) return {saveRequired:true};
      if (modified !== false) throw Error('Saved package modified state unavailable');
      if (await page.locator('[role="dialog"]:visible,.x-window:visible,.bg-dialog:visible').count())
        throw Error('Saved package window is blocked');
    }
    if (await tab.count() !== 1 || !await tab.evaluate((element, owner) =>
      owner.workspace.getActiveTab() === owner.card && owner.card.tab?.el?.dom === element
      && element.classList.contains('x-tab-active'), owner))
      throw Error('Save workflow tab is not active');
    // The completed Save already owns this workspace and its native session.
    // Quiet reads use the session's own storage, as the read after Save does: the person's window stays as it is.
    if (!options.afterSave && !options.quiet) {
      attempted = true;
      await page.locator('[data-tid="MF;cntMain;tlbMainToolbar;btnFilestorage"]').click({timeout: 1500});
      files = await page.waitForFunction(owner => {
        owner.verify();
        const card = owner.workspace.getActiveTab(), controller = card?.Controller?.FController;
        return controller?.constructor?.name === 'FileStorageForm' && controller.FFileStorage ? card : null;
      }, owner, {timeout: 2500});
    }
    readerStarted = true;
    return await page.evaluate(readFile, {owner, files, requireClean: !!options.target || options.afterSave === true,
      budgetMs: options.budgetMs});
  } finally {
    try {
      if (!readerStarted) await owner.evaluate(owner => { owner.release.released = true; });
      if (attempted) {
        const opened = await owner.evaluateHandle((owner, files) => {
          if (files) return owner.openedFiles() === files ? files : null;
          return owner.openedFiles() ?? null;
        }, files);
        try {
          try {
            if (await owner.evaluate((owner, files) => {
              const active = owner.workspace.getActiveTab();
              return (files ? active === files : owner.isFiles(active)) && owner.inventory().includes(owner.card);
            }, files)) {
              const original = await owner.evaluateHandle(owner => owner.card.tab?.el?.dom);
              try {
                await original.asElement()?.click({timeout: 1500});
                await page.waitForFunction(owner => owner.workspace.getActiveTab() === owner.card, owner, {timeout: 1500});
              } finally { await original.dispose(); }
            }
          } finally {
            if (await opened.evaluate((card, owner) => card !== null && owner.inventory().includes(card), owner)) {
              const close = await opened.evaluateHandle((card, owner) => {
                const buttons = card === owner.openedFiles() && card.tab?.el?.dom?.querySelectorAll('[data-ref="closeEl"]');
                return buttons?.length === 1 ? buttons[0] : null;
              }, owner);
              try {
                const button = close.asElement();
                if (!button) throw Error('Owned Files close control unavailable');
                await button.click({timeout: 1500});
                await page.waitForFunction(({owner, opened}) => !owner.inventory().includes(opened), {owner, opened}, {timeout: 1500});
              } finally { await close.dispose(); }
            }
          }
        } finally { await opened.dispose(); }
      }
    } finally {
      await files?.dispose();
      await owner.dispose();
    }
  }
}

export function makeSavedPackageGraphCode(options) {
  const reader = `input=>(${readSavedFileInTab.toString()})(input,${readNativeSavedFile.toString()})`;
  return `async page=>(${inSavedFileTab.toString()})(page,${JSON.stringify({...options, limit:maxBytes})},${reader})`;
}

export function makeSavedPackageReleaseCode(token) {
  return `async page=>page.evaluate(token=>{
    const read=globalThis.__loginomDockSavedFileReadV1;
    return {state:!read || read.token!==token || read.document!==document
      ? 'unavailable' : read.released===true ? 'released' : 'pending'};
  },${JSON.stringify(token)})`;
}

export function savedPackageReleaseState(response) {
  const [block, ...extra] = response?.content ?? [];
  if (response?.isError || extra.length || block?.type !== 'text' || typeof block.text !== 'string') return;
  return /^\{\s*"state"\s*:\s*"(released|pending|unavailable)"\s*\}$/.exec(resultText(block).trim())?.[1];
}

export function savedPackageReadRejected(response) {
  const [block, ...extra] = response?.content ?? [];
  if (response?.isError !== true || extra.length || block?.type !== 'text' || typeof block.text !== 'string') return false;
  const [heading, error] = block.text.split('\n', 2);
  return heading === '### Error' && [
    'Tool "browser_run_code_unsafe" not found',
    'Invalid arguments for tool "browser_run_code_unsafe":',
    'Error: Tool "browser_run_code_unsafe" does not handle the modal state.',
  ].includes(error);
}

const resultText = block => block.text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/)?.[1] ?? block.text;

export function parseSavedPackageRead(response) {
  if (!response?.isError) for (const block of response?.content ?? []) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    const text = resultText(block);
    if (text.length > Math.ceil(maxBytes / 3) * 4 + 160) continue;
    let result;
    try { result = JSON.parse(text); }
    catch { continue; }
    if (result?.saveRequired === true) throw Object.assign(Error('Save the package first'), {code:'PACKAGE_SCHEMA_SAVE_REQUIRED'});
    try {
      const {base64, fileExists, mtime, size} = result;
      if ((fileExists === false || fileExists === null) && base64 === undefined) return {fileExists};
      if (typeof base64 !== 'string') continue;
      const bytes = Buffer.from(base64, 'base64');
      if (!bytes.length || bytes.length > maxBytes || bytes.toString('base64') !== base64) continue;
      if (fileExists === undefined && mtime === undefined && size === undefined) return {fileExists:true, bytes};
      if (fileExists === true && size === bytes.length && typeof mtime === 'string' && new Date(mtime).toISOString() === mtime)
        return {fileExists:true, mtime, bytes};
    } catch {}
  }
  throw Error('Saved package read unavailable');
}

export function parseSavedPackageBytes(response) {
  const {bytes} = parseSavedPackageRead(response);
  if (!bytes) throw Error('Saved package read unavailable');
  return bytes;
}

const type = element => element?.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance', 'type');
const names = columns => items(columns).map(column => column.getAttribute('Name'));

function canonicalPackageGraph(modules) {
  const ordered = (values, key, read) => {
    const byKey = new Map();
    for (const value of values) {
      const id = key(value);
      if (byKey.has(id)) throw Error('Duplicate package graph identity');
      byKey.set(id, read(value));
    }
    return [...byKey.keys()].sort().map(id => [id, byKey.get(id)]);
  };
  const text = value => {
    if (typeof value !== 'string' || value.length > 1024) throw Error('Invalid package graph text');
    return value;
  };
  const workflow = graph => {
    const seen = new Set();
    const nodes = entries => ordered(entries, node => {
      const id = guid(node.id);
      if (seen.has(id)) throw Error('Duplicate workflow node');
      seen.add(id);
      return id;
    }, node => [text(node.label), node.workflow ? workflow(node.workflow) : null]);
    const model = nodes(graph.nodes), service = nodes(graph.serviceNodes);
    // A service link may start at a module-level connection (a REST or SOAP reference), which is not
    // a workflow node. Its source stays in the digest, marked as outside the workflow.
    const links = (entries, moduleSource = false) => entries.map(link => {
      const [source, sourcePort, target, targetPort] = link.map(guid);
      if (!seen.has(target) || !seen.has(source) && !moduleSource) throw Error('Incomplete workflow link');
      return [seen.has(source) ? source : 'module:' + source, sourcePort, target, targetPort].join('/');
    }).sort();
    return [model, service, links(graph.links), links(graph.serviceLinks, true)];
  };
  return JSON.stringify(ordered(modules, unit => guid(unit.id), unit => [text(unit.name), text(unit.label), workflow(unit.workflow)]));
}

function packageWorkflow(workflow) {
  const node = ({guid, label, submodel}) => ({id:guid, label, workflow:submodel && packageWorkflow(submodel)});
  const links = section => items(child(workflow.root, section)).map(link => {
    const source = child(link, 'SourcePort'), target = child(link, 'TargetPort');
    return [source?.getAttribute('NodeGuid'), source?.getAttribute('PortGuid'),
      target?.getAttribute('NodeGuid'), target?.getAttribute('PortGuid')];
  });
  return {nodes:workflow.nodes.map(node), serviceNodes:items(child(workflow.root, 'ServiceNodes')).map(readSavedNode).map(node),
    links:links('Links'), serviceLinks:links('ServiceLinks')};
}

async function savedGraphs(bytes, before) {
  if (bytes.length > maxBytes) throw Error('Saved package size outside bound');
  return withSavedPackage(bytes, 8 * maxBytes, async ({xml, units}) => {
    // Enumerate the actual entries so an incomplete index cannot hide a duplicate module GUID.
    const paths = await units({usePackageIndex:false});
    if (!paths.length) throw Error('Saved package XML inventory outside bound');
    const graphs = [];
    const walk = workflow => {
      if (!workflow.root) throw Error('Invalid package workflow');
      graphs.push(workflow);
      for (const node of workflow.nodes) if (node.submodel) walk(node.submodel);
    };
    const workflows = new Map();
    for (const path of paths) {
      const workflow = readSavedWorkflow(child(await xml(path+'/Unit.xml'), 'WorkFlow'), 32);
      workflows.set(path, workflow);
      walk(workflow);
    }
    if (!before) return {graphs, packageGraphMatch:false};
    for (const [path, workflow] of workflows) {
      workflow.module = null;
      try {
        const info = await xml(path+'/Info.xml');
        if (info?.localName === 'Info') {
          const {guid:id, name, label} = readSavedNode(info);
          workflow.module = {id:guid(id), name, label};
        }
      } catch { /* The unbound workflow still contributes to cold file facts. */ }
    }
    let packageGraphMatch = false;
    const expectedModules = before.modules;
    if (expectedModules?.length === paths.length) try {
      const zipPath = name => name.replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase();
      const indexed = new Set();
      const index = await xml('PackageIndex.xml');
      for (const item of items(child(index, 'Units'))) {
        const path = zipPath(item.getAttribute('BasePath'));
        if (indexed.has(path) || zipPath(child(item, 'Unit').getAttribute('XMLFile')) !== path+'/unit.xml'
          || zipPath(child(item, 'Info').getAttribute('XMLFile')) !== path+'/info.xml') throw Error('Invalid indexed module');
        indexed.add(path);
      }
      if (indexed.size !== paths.length || paths.some(path => !indexed.has(path.toLowerCase()))) throw Error('Incomplete package index');
      const modules = [];
      for (const workflow of workflows.values()) {
        if (!workflow.module) throw Error('Missing module identity');
        modules.push({...workflow.module, workflow:packageWorkflow(workflow)});
      }
      packageGraphMatch = canonicalPackageGraph(modules) === canonicalPackageGraph(expectedModules);
    } catch { /* An incomplete read cannot bind the digest to the Save. */ }
    return {graphs, packageGraphMatch};
  }, 'Saved package XML inventory outside bound');
}

function savedWorkflow(graphs, path) {
  if (!path?.length) throw Error('Pre-save workflow identity unavailable');
  const [module, ...submodels] = path.map(guid);
  const modules = graphs.filter(graph => graph.module !== undefined);
  const matching = modules.filter(graph => graph.module?.id === module);
  if (matching.length !== 1 || modules.some(graph => !graph.module)) throw Error('Saved workflow identity unavailable');
  let workflow = matching[0];
  for (const id of submodels) {
    const owners = workflow.nodes.filter(node => guid(node.guid) === id);
    if (owners.length !== 1 || !owners[0].submodel) throw Error('Saved workflow identity unavailable');
    workflow = owners[0].submodel;
  }
  return workflow;
}

function savedDiagramNodes({root, nodes}, expected) {
  // A native diagram can include service nodes that LGP stores separately.
  const visibleServiceNodes = items(child(root, 'ServiceNodes')).map(readSavedNode)
    .filter(node => expected.has(node.guid.toLowerCase()));
  return [...nodes, ...visibleServiceNodes];
}

export async function readSavedPackageFacts({file, before}) {
  const {fileExists, mtime, bytes} = file;
  if (!bytes) return {fileExists};
  let graphs, packageGraphMatch;
  try { ({graphs, packageGraphMatch} = await savedGraphs(bytes, before)); } catch { return {fileExists}; }
  if (mtime === undefined) return {fileExists, graphs};
  let workflowGuidMatch = null;
  if (before) try {
    const expected = new Set(before.nodes.map(node => guid(node.id)));
    if (expected.size === before.nodes.length) {
      const nodes = savedDiagramNodes(savedWorkflow(graphs, before.workflowPath), expected);
      const ids = new Set(nodes.map(node => guid(node.guid)));
      if (nodes.length === ids.size) workflowGuidMatch = expected.size === ids.size && [...expected].every(id => ids.has(id));
    }
  } catch {}
  return {fileExists, graphs, packageGraphMatch, evidence:{kind:'savedFileRead', scope:'package',
    nodeCount:graphs.reduce((count, graph) => count + graph.nodes.length, 0), workflowGuidMatch,
    file:{mtime, size:bytes.length, hash:createHash('sha256').update(bytes).digest('hex')}}};
}

export function savedNodeSettings(graphs) {
  const hash = element => createHash('sha256').update(element.toString()).digest('hex');
  return graphs.flatMap(graph => graph.nodes.flatMap(({guid,element}) => {
    const component = child(element,'Component'), engine = child(component,'Engine');
    return component && engine ? [{node_id:guid,component_sha256:hash(component),engine_sha256:hash(engine)}] : [];
  }));
}

export async function compareSavedPackageGraph({bytes, graphs, before, intendedLabels = new Map()}) {
  const expected = new Map(before.nodes.map(node => [guid(node.id), node]));
  if (expected.size !== before.nodes.length) throw Error('Pre-save node identity unavailable');
  const workflow = savedWorkflow(graphs ?? (await savedGraphs(bytes, before)).graphs, before.workflowPath);
  const {links} = workflow;
  const nodes = savedDiagramNodes(workflow, expected);
  const observed = new Map(nodes.map(node => [guid(node.guid), node]));
  if (observed.size !== nodes.length) throw Error('Duplicate saved node GUID');
  const changes = [], uncheckedSorting = [];
  const savedLabels = [];
  for (const [id, previous] of expected) {
    const node = observed.get(id);
    if (!node) { changes.push({kind:'node_missing', node_id:id, before:previous.label}); continue; }
    const {label,element} = node;
    if (!label) throw Error('Saved node name unavailable');
    savedLabels.push({node_id:id, label});
    const previousLabel = intendedLabels.get(id) ?? previous.label;
    if (label !== previousLabel || label !== previous.label) {
      const baseline = label !== previousLabel ? previousLabel : previous.label;
      changes.push({kind:'node_renamed', node_id:id, before:baseline, saved:label, observed_before_save:previous.label,
        repair:{label:'Попросить исправить', prompt:`Проверьте, можно ли восстановить имя ${JSON.stringify(baseline)} у узла ${id}, сейчас сохранённого как ${JSON.stringify(label)}.`}});
    }
    if (!previous.sorting) continue;
    const prior = previous.sortingOrder;
    const component = child(element, 'Component'), engine = child(component, 'Engine');
    const keys = child(engine, 'SortingColumns');
    const sheet = section => child(child(items(child(component, section)).find(socket => socket.getAttribute('Name') === 'DataSource'), 'Socket'), 'DataSource');
    const output = sheet('OutputSockets'), input = sheet('InputSockets');
    const columns = child(output, 'ColumnDefs');
    const savedOutput = columns && names(columns);
    const defined = child(input, 'ColumnDefs') && names(child(input, 'ColumnDefs'));
    // An autosynced input saves only its defined (key) columns; on reopen Loginom lists
    // them first, then the other synchronized columns in their previous order (i1359).
    const reopened = defined && input.getAttribute('SyncThroughColumns') === 'true'
      ? prior?.fields && [...defined, ...prior.fields.filter(name => !defined.includes(name))] : defined;
    const fields = savedOutput?.length === 0 && output.getAttribute('SyncThroughColumns') === 'true' ? reopened : savedOutput;
    if (type(engine) !== 'TBGSortingEngine') { uncheckedSorting.push(id); continue; }
    const orders = [['sorting_key_order', prior?.keys, keys && names(keys)], ['sorting_field_order', prior?.fields, fields]];
    if (orders.some(([, before, saved]) => !before || !saved || saved.some(name => !name))) uncheckedSorting.push(id);
    for (const [kind, before, saved] of orders) {
      if (before && saved && saved.every(Boolean) && JSON.stringify(before) !== JSON.stringify(saved))
        changes.push({kind, node_id:id, label, before, saved});
    }
  }
  const edge = values => values.map(guid).join('/');
  const oldLinks = new Set(before.links.map(edge));
  const savedLinks = new Set(links.map(link => [
    link.source_node_guid, link.source_port_guid, link.target_node_guid, link.target_port_guid,
  ]).filter(([source,,target]) => observed.has(source.toLowerCase()) && observed.has(target.toLowerCase())).map(edge));
  for (const [kind, left, right] of [['link_removed', oldLinks, savedLinks], ['link_added', savedLinks, oldLinks]])
    for (const link of left) if (!right.has(link)) changes.push({kind, endpoints:link.split('/')});
  for (const id of observed.keys()) if (!expected.has(id)) changes.push({kind:'node_added', node_id:id});
  return {scope:'active_workflow', saved_labels:savedLabels, changes, unchecked_sorting:uncheckedSorting};
}

export function savedGraphMessage(report, mask = value => value) {
  if (report.status === 'unavailable') return 'Пакет сохранён, но его сохранённую структуру не удалось сверить. Не повторяйте сохранение только ради сверки.';
  const label = value => [...mask(value).replace(/\s+/g, ' ').toWellFormed()].slice(0, 100).join('');
  const renames = report.changes.filter(change => change.kind === 'node_renamed');
  const order = report.changes.some(change => change.kind.startsWith('sorting_'));
  const links = report.changes.some(change => change.kind.startsWith('link_'));
  const added = report.changes.some(change => change.kind === 'node_added');
  return [...renames.slice(0, 3).map(rename => `В сохранённом пакете имя узла отличается: «${label(rename.before)}» → «${label(rename.saved)}».`),
    renames.length > 3 && `Другие отличия в именах: ${renames.length - 3}.`,
    order && 'В сохранённом пакете изменился порядок полей «Сортировки».',
    links && 'В сохранённом пакете изменились связи.',
    added && 'В сохранённом графе есть узлы, которых не было на схеме до сохранения.',
    !renames.length && !order && !links && !added && (report.changes.length ? 'Сохранённый граф отличается.' : 'В проверенной части сохранённого графа расхождений нет.'),
    report.changes.length > 0 && 'Дальше используйте имена из сохранённого пакета; не исправляйте автоматически.',
    report.unchecked_sorting.length > 0 && 'Порядок полей проверен не для всех узлов «Сортировки».',
  ].filter(Boolean).join(' ');
}
