// Runs in the Loginom page. A verified preparation receipt identifies the
// conversation's package even when another package is active.
export async function readPackageState({ origin, build, documentId, operationId, account, sessionId, observedAt }) {
  const packagePath = node => {
    const path = node?.PackageFileName;
    return typeof path === 'string' && path ? '/' + path.replaceAll('\\', '/').replace(/^\/+/, '') : null;
  };
  const snapshot = () => {
    const app = globalThis.bg?.app;
    const form = app?.Application?.FInstance?.FMainForm;
    const map = form?.FMapTree;
    const connection = map?.FServerConnection;
    const preparation = globalThis.__loginomDockPreparationV1;
    const receipt = preparation?.receipts?.get(operationId);
    if (location.origin !== origin || app?.Version !== build || form?.FReconnecting === true
      || preparation?.document !== document || preparation?.id !== documentId
      || !['verified', 'superseded'].includes(receipt?.phase)
      || JSON.parse(receipt.request).session !== sessionId
      || connection?.Connected !== true || connection.UserName !== account
      || !connection.Session || receipt.stepSession?.connection !== connection
      || receipt.stepSession.nativeSession !== connection.Session
      || !receipt.packageNode || !Number.isSafeInteger(map.PackageNodes?.Count) || map.PackageNodes.Count < 0) return null;
    const boundNode = receipt.packageNode;
    const inventory = Array.from({ length: map.PackageNodes.Count }, (_, i) => map.PackageNodes.Items(i));
    const bindings = preparation.packageStateBindings ??= new WeakMap();
    const previous = bindings.get(boundNode);
    // A native proxy can survive a tree rebuild. A new node or matching name
    // alone cannot establish that an opened package is the result of Save As.
    const proxy = previous?.proxy ?? boundNode.Package;
    const replacements = !inventory.includes(boundNode) && proxy
      ? inventory.filter(candidate => candidate?.Package === proxy)
      : [];
    const node = inventory.includes(boundNode) ? boundNode : replacements.length === 1 ? replacements[0] : null;
    // The first issued workflow ID for this native package is stable across branches.
    const workflowIds = [...new Set([...preparation.receipts.values()]
      .filter(entry => entry.packageNode === boundNode && entry.workflowId && ['verified', 'superseded'].includes(entry.phase)
        && (entry.stepSession?.connection ?? entry.openConnection) === connection
        && (entry.stepSession?.nativeSession ?? entry.openServerSession) === connection.Session
        && JSON.parse(entry.request).session === sessionId)
      .map(entry => entry.workflowId))];
    return { preparation, receipt, boundNode, bindings, previous, inventory, node, connection,
      session: connection.Session, proxy: node?.Package, path: packagePath(node), workflowIds };
  };

  const remember = state => ({ node: state.node, proxy: state.proxy, inventory: state.inventory, path: state.path, observedAt });
  const closed = (state, lastOpen) => {
    const unresolved = () => {
      state.bindings.set(state.boundNode, { ...lastOpen, unresolved: true });
      return null;
    };
    if (lastOpen?.unresolved || state.inventory.some(node => !lastOpen?.inventory.includes(node))) return unresolved();
    if (!lastOpen) return { open: false, path: null, modified: null };

    let previous = lastOpen;
    if (lastOpen.node) {
      // Save As and closure can both happen between observations. Check the
      // last observed node once, before keeping its closed-package path.
      const { node, fromPreparation, ...saved } = lastOpen;
      previous = saved;
      try {
        const path = packagePath(node);
        if ((fromPreparation || path !== saved.path) && (!saved.proxy || node.Package !== saved.proxy)) return unresolved();
        if (path !== saved.path) {
          if (!/^\/[^\r\n]+\.lgp$/i.test(path ?? '')) return unresolved();
          previous = { ...saved, path, observedAt };
        }
      } catch {
        return unresolved();
      }
    }
    if (previous) state.bindings.set(state.boundNode, previous);
    return { open: false, path: null, modified: null, workflowIds: state.workflowIds,
      savedPath: previous?.path, pathObservedAt: previous?.observedAt };
  };
  const before = snapshot();
  if (!before) return null;
  if (!before.node) return closed(before, before.previous);
  const { preparation } = before;
  let modified = null;
  // The RPC deadline only bounds the wait. Keep the native read registered
  // until Loginom settles it, even when a new preparation receipt is active.
  if (before.proxy && !preparation.packageStateRead) {
    let timer;
    try {
      const pending = Promise.resolve(before.session.IsPackageModified(before.proxy))
        .finally(() => { delete preparation.packageStateRead; });
      preparation.packageStateRead = pending;
      const value = await Promise.race([
        pending,
        new Promise(resolve => { timer = setTimeout(resolve, 3000); }),
      ]);
      if (typeof value === 'boolean') modified = value;
    } catch {
      // The inventory can still establish that the package is open.
    } finally {
      clearTimeout(timer);
    }
  }
  const after = snapshot();
  if (!after || ['preparation', 'receipt', 'boundNode', 'connection', 'session', 'previous'].some(key => before[key] !== after[key])
    || before.workflowIds.join() !== after.workflowIds.join()) return null;
  if (!after.node) return closed(after, remember(before));

  // The dirty reply describes the pre-await native package. Keep the fresh
  // path even when a rename or reopen makes that reply unusable.
  if (before.node !== after.node || before.proxy !== after.proxy || before.path !== after.path) modified = null;
  after.bindings.set(after.boundNode, remember(after));
  // A pathless draft and a replacement node can have identical paths.
  if (preparation.packageStateIdentity?.node !== after.node) {
    preparation.packageStateIdentity = { node: after.node, id: (preparation.packageStateIdentity?.id ?? 0) + 1 };
  }
  return { open: true, path: after.path, modified, packageId: preparation.packageStateIdentity.id,
    workflowIds: after.workflowIds, pathObservedAt: observedAt };
}

export function createPackageStateReader(metadata, loginomUrl, { now = Date.now, isPreparationBound = () => true } = {}) {
  const origin = loginomUrl && new URL(loginomUrl).origin;
  const browserPending = Symbol('browser read pending');
  let evaluation;
  let dirty;
  let lastConfirmed;
  const confirmedPaths = new Map();
  return async (context, lastConfirmedSave, busy, { save, openedPackage } = {}) => {
    const lastSave = lastConfirmedSave ? { path: lastConfirmedSave.path, confirmedAt: lastConfirmedSave.confirmedAt } : null;
    const preparation = metadata.workspacePreparation;
    const prepared = preparation?.state;
    const stillPrepared = () => !!prepared && metadata.workspaceReady === true
      && metadata.workspacePreparation === preparation && isPreparationBound(preparation);
    const cachedSnapshot = () => ({
      ...lastConfirmed.snapshot,
      lastSave,
      staleForSeconds: Math.floor(Math.max(0, now() - lastConfirmed.at) / 1000),
    });
    let observation = evaluation ? browserPending : null;
    if (!preparation && !busy) observation = { open: false, path: null, modified: null };
    if (stillPrepared() && origin && !busy && !evaluation) {
      const pages = context.pages().filter(page => URL.canParse(page.url()) && new URL(page.url()).origin === origin);
      if (pages.length === 1) {
        let timer;
        try {
          evaluation = pages[0].evaluate(readPackageState, {
            origin,
            build: metadata.targetIdentity?.loginom_build,
            documentId: prepared.document_id,
            operationId: preparation.operation_id,
            account: prepared.loginom_account,
            sessionId: metadata.sessionId,
            observedAt: now(),
          }).finally(() => { evaluation = undefined; });
          observation = await Promise.race([
            evaluation,
            // Bound the browser round trip, including time before page code can run.
            new Promise(resolve => { timer = setTimeout(resolve, 4000, browserPending); }),
          ]);
        } catch {
          observation = null;
        } finally {
          clearTimeout(timer);
        }
      }
      if (!stillPrepared()) observation = null;
    }

    if (stillPrepared() && lastConfirmed?.preparation === preparation) {
      if (busy || observation === browserPending) return cachedSnapshot();
      // Without a valid binding, future requests need a fresh observation.
      if (observation === null) lastConfirmed = undefined;
    }
    if (observation === browserPending) observation = null;

    const identity = JSON.stringify([prepared?.document_id, prepared?.loginom_account, observation?.packageId, observation?.path]);
    if (observation?.open && observation.modified === null && lastConfirmed?.identity === identity
      && typeof lastConfirmed.snapshot.modified === 'boolean') {
      // The browser verified the same package under this preparation.
      lastConfirmed.preparation = preparation;
      return cachedSnapshot();
    }
    if (observation?.open === false || observation?.modified === false) dirty = undefined;
    const at = now();
    const savedAt = lastSave?.path === observation?.path ? lastSave?.confirmedAt : undefined;
    if (observation?.modified === true
      && (dirty?.identity !== identity || (savedAt !== undefined && dirty.savedAt !== savedAt))) {
      dirty = { identity, at, savedAt };
    }
    const snapshot = {
      open: observation?.open ?? null,
      path: observation?.path ?? null,
      modified: observation?.modified ?? null,
      modifiedDetectedAt: observation?.modified === true ? dirty.at : null,
      lastSave,
      staleForSeconds: null,
    };
    if (observation) lastConfirmed = { snapshot, at, identity, preparation };
    // A cached state can inform the UI, but cannot authorize a clipboard write.
    const workflowId = prepared?.workflow_ref?.workflow_id;
    const workflowIds = observation?.workflowIds;
    if (!stillPrepared() || !workflowId || !workflowIds?.includes(workflowId)) return snapshot;

    const documentId = prepared.document_id;
    const packageKey = JSON.stringify([documentId, prepared.loginom_account, workflowIds[0]]);
    const ownsPath = (document, workflow) => document === documentId && workflowIds.includes(workflow);
    const ownedSave = save && ownsPath(save.document_id, save.workflow_id) ? save : undefined;
    const opened = openedPackage && ownsPath(openedPackage.documentID, openedPackage.workflowID) ? openedPackage.path : undefined;
    const knownPath = ownedSave?.path ?? opened;
    const isPackagePath = (path) => typeof path === 'string' && /^\/[^\r\n]+\.lgp$/i.test(path);
    const nativePath = observation.open ? observation.path : observation.savedPath;
    const observedPath = isPackagePath(nativePath)
      && (isPackagePath(knownPath) || prepared.package_ref?.path === null || prepared.package_ref?.persisted === true)
      ? nativePath : undefined;
    const pathObservedAt = observation.pathObservedAt ?? at;
    if (observedPath && pathObservedAt >= (confirmedPaths.get(packageKey)?.at ?? 0))
      confirmedPaths.set(packageKey, { path: observedPath, at: pathObservedAt });
    const confirmed = confirmedPaths.get(packageKey);
    const path = observation.open ? observedPath
      : confirmed && confirmed.at >= (ownedSave?.confirmedAt ?? 0) ? confirmed.path : knownPath;
    return isPackagePath(path) ? { ...snapshot, copy: {
      document_id: documentId, workflow_id: workflowId, workflow_ids: workflowIds, path,
      lastSave: observation.modified !== false,
    } } : snapshot;
  };
}
