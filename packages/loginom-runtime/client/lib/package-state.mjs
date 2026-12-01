// Runs in the Loginom page. A verified preparation receipt identifies the
// conversation's package even when another package is active.
export async function readPackageState({ origin, build, documentId, operationId, account, sessionId, inventory = false, confirmedLogout = false }) {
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
    const node = receipt.packageNode;
    const open = Array.from({ length: map.PackageNodes.Count }, (_, i) => map.PackageNodes.Items(i)).includes(node);
    const path = open && typeof node.PackageFileName === 'string' && node.PackageFileName
      ? '/' + node.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '')
      : null;
    return { preparation, receipt, node, connection, session: connection.Session, proxy: open ? node.Package : null, open, path,
      packageCount: map.PackageNodes.Count };
  };

  const before = snapshot();
  if (!before) return null;
  if (inventory && (before.packageCount > (before.open ? 1 : 0) || before.open && before.node.HasRunningNodes() !== false)) return null;
  if (!before.open) return { open: false, path: null, modified: null, packageCount: before.packageCount };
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
  if (!after || Object.keys(before).some(key => before[key] !== after[key])
    || inventory && (blocked() || after.node.HasRunningNodes() !== false)) return null;
  // A pathless draft and a replacement node can have identical paths.
  if (preparation.packageStateIdentity?.node !== before.node) {
    preparation.packageStateIdentity = { node: before.node, id: (preparation.packageStateIdentity?.id ?? 0) + 1 };
  }
  return { open: true, path: before.path, modified, packageId: preparation.packageStateIdentity.id, packageCount: before.packageCount };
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
  return async (page, lastConfirmedSave, busy, inventory = false, confirmedLogout = false) => {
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
          evaluation = page.evaluate(readPackageState, { ...(target?.owner ?? { origin }), inventory, confirmedLogout })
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
    return snapshot;
  };
}
