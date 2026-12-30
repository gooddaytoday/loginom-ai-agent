// Runs in the Loginom page. A verified preparation receipt identifies the
// conversation's package even when another package is active.
export async function readPackageState({
  origin, build, documentId, operationId, account, sessionId, inventory = false, confirmedLogout = false,
  trackCopyPath = false, observedAt, observeSavesOnly = false,
}) {
  const normalizePath = value => typeof value === 'string' && value
    ? '/' + value.replaceAll('\\', '/').replace(/^\/+/, '') : null;
  const packagePath = node => normalizePath(node?.PackageFileName);
  // Observe the two native Save methods on this verified session instance.
  // Keep native Promise identity. For an owned capture, adopt a lazy
  // thenable once and give that same completion to the native caller.
  const nativeSaves = (preparation, session) => {
    const trackers = preparation.packageSaveTrackers ??= new WeakMap();
    if (!trackers.has(session)) {
      const tracker = { epoch: 0, pending: 0, expectedPaths: new WeakMap() };
      const hooks = [];
      try {
        for (const name of ['SavePackage', 'SavePackageAs']) {
          const method = session[name];
          const descriptor = Object.getOwnPropertyDescriptor(session, name);
          if (typeof method !== 'function' || descriptor && !('value' in descriptor)) throw Error('Save observer unavailable');
          const observe = function (...args) {
            tracker.epoch++;
            tracker.pending++;
            if (name === 'SavePackageAs') {
              const [target, filename] = args;
              const path = normalizePath(filename);
              if (target && typeof target === 'object' && path) tracker.expectedPaths.set(target, path);
              else tracker.uncertain = true;
            }
            let capture;
            try { capture = tracker.versionCapture?.start(name, this, args); } catch {}
            const settle = () => { tracker.pending--; };
            const saved = () => {
              settle();
              try { capture?.(); } catch {}
            };
            let result;
            try {
              result = method.apply(this, args);
            } catch (error) {
              settle();
              throw error;
            }
            let thenable = false;
            try {
              // Test the Promise brand without invoking a lazy thenable's `then`.
              thenable = !!result && typeof result.then === 'function';
              if (thenable) Promise.prototype.then.call(result, saved, settle);
              else settle();
            } catch {
              if (capture && thenable) return Promise.resolve(result).then(value => {
                saved();
                return value;
              }, error => {
                settle();
                throw error;
              });
              tracker.uncertain = true;
              settle();
            }
            return result;
          };
          Object.defineProperty(session, name, { ...(descriptor ?? { configurable: true, writable: true }), value: observe });
          hooks.push({ name, observe, descriptor });
        }
        trackers.set(session, { tracker, hooks });
      } catch {
        for (const { name, descriptor } of hooks) {
          if (descriptor) Object.defineProperty(session, name, descriptor);
          else delete session[name];
        }
        trackers.set(session, null);
      }
    }
    const installed = trackers.get(session);
    return installed?.hooks.every(({ name, observe }) => session[name] === observe) && !installed.tracker.uncertain
      ? installed.tracker : null;
  };
  const visible = element => element && element.getBoundingClientRect().width && element.getBoundingClientRect().height
    && getComputedStyle(element).visibility !== 'hidden';
  const blocked = () => inventory && [...document.querySelectorAll('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg')]
    .some(visible);
  if (blocked()) return null;
  if (confirmedLogout) {
    const app = globalThis.bg?.app;
    const form = app?.Application?.FInstance?.FMainForm;
    const map = form?.FMapTree;
    const preparation = globalThis.__loginomDockPreparationV1;
    const receipt = preparation?.receipts?.get(operationId);
    const cleanup = globalThis.__loginomDockCleanupV1;
    // Verify that the exact closed package is still absent on the sign-in screen.
    if (location.origin !== origin || app?.Version !== build || form?.FReconnecting === true
      || map?.PackageNodes?.Count !== 0 || map.FServerConnection?.Connected !== false
      || preparation?.document !== document || preparation.id !== documentId
      || !['verified', 'superseded'].includes(receipt?.phase) || !receipt.tab || !receipt.packageNode
      || JSON.parse(receipt.request).session !== sessionId
      || cleanup?.document !== document || cleanup.closed !== true || cleanup.tab !== receipt.tab
      || cleanup.packageNode !== receipt.packageNode || cleanup.connection !== receipt.stepSession?.connection
      || cleanup.serverSession !== receipt.stepSession?.nativeSession || document.contains(receipt.tab)
      || !visible(document.querySelector('[data-tid="LoginForm;Login;edtUsername"] input'))
      || visible(document.querySelector('[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]'))) return null;
    return { open: false, path: null, modified: null, packageCount: 0 };
  }
  if (inventory && !operationId) {
    const form = globalThis.bg?.app?.Application?.FInstance?.FMainForm;
    const map = form?.FMapTree;
    return location.origin === origin && form?.FReconnecting !== true && map?.FServerConnection?.Connected === true
      && map.PackageNodes?.Count === 0 ? { open: false, path: null, modified: null, packageCount: 0 } : null;
  }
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
    const items = Array.from({ length: map.PackageNodes.Count }, (_, i) => map.PackageNodes.Items(i));
    const open = items.includes(boundNode);
    // Close and Save on quit are bound to the exact prepared node.
    if (!trackCopyPath) return {
      preparation, receipt, node: boundNode, connection, session: connection.Session,
      proxy: open ? boundNode.Package : null, open, path: open ? packagePath(boundNode) : null, packageCount: items.length,
    };

    const bindings = preparation.packageStateBindings ??= new WeakMap();
    const previous = bindings.get(boundNode);
    // A native proxy can survive a tree rebuild. A new node or matching name
    // alone cannot establish that an opened package is the result of Save As.
    const proxy = previous?.proxy ?? boundNode.Package;
    const replacements = !open && proxy
      ? items.filter(candidate => candidate?.Package === proxy)
      : [];
    const node = open ? boundNode : replacements.length === 1 ? replacements[0] : null;
    // The first issued workflow ID for this native package is stable across branches.
    const workflowIds = [...new Set([...preparation.receipts.values()]
      .filter(entry => entry.packageNode === boundNode && entry.workflowId && ['verified', 'superseded'].includes(entry.phase)
        && (entry.stepSession?.connection ?? entry.openConnection) === connection
        && (entry.stepSession?.nativeSession ?? entry.openServerSession) === connection.Session
        && JSON.parse(entry.request).session === sessionId)
      .map(entry => entry.workflowId))];
    const saves = nativeSaves(preparation, connection.Session);
    const path = packagePath(node);
    const liveProxy = node?.Package;
    const expected = saves?.expectedPaths.get(liveProxy);
    const copyReady = !saves || (saves.pending === 0 && (expected === undefined || path === expected));
    return { preparation, receipt, boundNode, bindings, previous, inventory: items, node, connection,
      session: connection.Session, proxy: liveProxy, path, workflowIds, saves, saveEpoch: saves?.epoch, copyReady };
  };

  const remember = state => ({
    node: state.node, proxy: state.proxy, inventory: state.inventory,
    confirmation: state.saves && state.copyReady && state.path
      ? { path: state.path, observedAt, saves: state.saves, epoch: state.saveEpoch } : null,
  });
  const closedWithoutPath = { open: false, path: null, modified: null };
  const closed = (state, lastOpen) => {
    if (lastOpen?.unresolved || state.inventory.some(node => !lastOpen?.inventory.includes(node))) {
      state.bindings.set(state.boundNode, { ...lastOpen, unresolved: true });
      return null;
    }
    if (!lastOpen) return closedWithoutPath;
    state.bindings.set(state.boundNode, lastOpen);
    const proof = lastOpen.confirmation;
    // The detached node can retain its original filename across any number
    // of Save As operations. Only an open observation in this epoch can attest it.
    if (!proof || proof.saves !== state.saves || proof.epoch !== state.saveEpoch || !state.copyReady)
      return closedWithoutPath;
    try {
      if (packagePath(lastOpen.node) !== proof.path) return closedWithoutPath;
    } catch {
      return closedWithoutPath;
    }
    return { ...closedWithoutPath, workflowIds: state.workflowIds, savedPath: proof.path, pathObservedAt: proof.observedAt };
  };
  const before = snapshot();
  if (!before || observeSavesOnly) return null;
  if (inventory && (before.packageCount > (before.open ? 1 : 0) || before.open && before.node.HasRunningNodes() !== false)) return null;
  if (!trackCopyPath && !before.open) return { ...closedWithoutPath, packageCount: before.packageCount };
  if (trackCopyPath && !before.node) return closed(before, before.previous);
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
  if (!after) return null;
  if (trackCopyPath) {
    if (['preparation', 'receipt', 'boundNode', 'connection', 'session', 'previous'].some(key => before[key] !== after[key])
      || before.workflowIds.join() !== after.workflowIds.join()) return null;
    if (!after.node) return closed(after, remember(before));

    // The dirty reply describes the pre-await native package. Keep the fresh
    // path even when a rename, reopen or Save makes that reply unusable.
    if (before.node !== after.node || before.proxy !== after.proxy || before.path !== after.path
      || before.saves !== after.saves || before.saveEpoch !== after.saveEpoch) modified = null;
    after.bindings.set(after.boundNode, remember(after));
  } else if (Object.keys(before).some(key => before[key] !== after[key])
    || inventory && (blocked() || after.node.HasRunningNodes() !== false)) return null;
  // A pathless draft and a replacement node can have identical paths.
  if (preparation.packageStateIdentity?.node !== after.node) {
    preparation.packageStateIdentity = { node: after.node, id: (preparation.packageStateIdentity?.id ?? 0) + 1 };
  }
  const result = { open: true, path: after.path, modified, packageId: preparation.packageStateIdentity.id };
  return trackCopyPath ? {
    ...result,
    // A copy may follow a proxy through replacement, but Close requires the prepared node.
    packageCount: after.node === after.boundNode ? after.inventory.length : undefined,
    workflowIds: after.copyReady ? after.workflowIds : undefined,
    pathObservedAt: observedAt,
  }
    : { ...result, packageCount: after.packageCount };
}

export function packageTarget(metadata, page, origin) {
  const preparation = metadata.workspacePreparation;
  const prepared = preparation?.state;
  if (!prepared || metadata.workspaceReady !== true || !origin || !page || page.isClosed()
    || !URL.canParse(page.url()) || new URL(page.url()).origin !== origin) return null;
  return { page, owner: {
    origin, build: metadata.targetIdentity?.loginom_build, documentId: prepared.document_id,
    operationId: preparation.operation_id, account: prepared.loginom_account, sessionId: metadata.sessionId,
  } };
}

// The Host closes the whole managed Chromium with the conversation, so the
// window page answers for it only while no other tab is open.
export function ownsAllPages(page) {
  const pages = page.context().pages();
  return page.isClosed() ? pages.length === 0 : pages.length === 1 && pages[0] === page;
}

export function packageQuitTarget(runtimeId, documentId, observation) {
  if (runtimeId && documentId && observation?.open === true && observation.packageCount === 1
    && Number.isSafeInteger(observation.packageId) && observation.packageId > 0)
    return JSON.stringify([runtimeId, documentId, observation.packageId]);
}

export function createPackageStateReader(metadata, loginomUrl, { now = Date.now, isPreparationBound = () => true, runtimeId } = {}) {
  const origin = loginomUrl && new URL(loginomUrl).origin;
  const browserPending = Symbol('browser read pending');
  let evaluation;
  let dirty;
  let lastConfirmed;
  return async (page, lastConfirmedSave, busy, inventory = false, confirmedLogout = false, { save, openedPackage } = {}) => {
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
    if (!preparation && !busy && !inventory) observation = { open: false, path: null, modified: null };
    if (!busy && !confirmedLogout && page?.isClosed() && page.context().pages().length === 0) {
      observation = { open: false, path: null, modified: null };
    } else if (!busy && !evaluation && (stillPrepared() || inventory && !preparation)) {
      const target = packageTarget(metadata, page, origin);
      if (target || inventory && !preparation && page && !page.isClosed()) {
        let timer;
        try {
          evaluation = page.evaluate(readPackageState, {
            ...(target?.owner ?? { origin }), inventory, confirmedLogout, trackCopyPath: !inventory, observedAt: now(),
          })
            .finally(() => { evaluation = undefined; });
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
      if (metadata.workspacePreparation !== preparation || preparation && !stillPrepared()) observation = null;
    }

    if (inventory) {
      if (!observation || observation === browserPending || observation.modified === null && observation.open
        || page && !ownsAllPages(page)) return null;
      return { open: observation.open, path: observation.path, modified: observation.modified,
        targetId: packageQuitTarget(runtimeId, prepared?.document_id, observation) ?? null };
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
      targetId: packageQuitTarget(runtimeId, prepared?.document_id, observation) ?? null,
    };
    if (observation) lastConfirmed = { snapshot, at, identity, preparation };
    // A cached state can inform the UI, but cannot authorize a clipboard write.
    const workflowId = prepared?.workflow_ref?.workflow_id;
    const workflowIds = observation?.workflowIds;
    if (!stillPrepared() || !workflowId || !workflowIds?.includes(workflowId)) return snapshot;

    const documentId = prepared.document_id;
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
    const path = observation.open || !ownedSave || ownedSave.path === observedPath || pathObservedAt >= ownedSave.confirmedAt
      ? observedPath : undefined;
    return isPackagePath(path) ? { ...snapshot, copy: {
      document_id: documentId, workflow_id: workflowId, workflow_ids: workflowIds, path,
      lastSave: observation.modified !== false,
    } } : snapshot;
  };
}
