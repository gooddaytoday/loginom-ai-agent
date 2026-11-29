// Runs in the Loginom page. A verified preparation receipt identifies the
// conversation's package even when another package is active.
export async function readPackageState({ origin, build, documentId, operationId, account, sessionId }) {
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
      || !connection.Session || receipt.openConnection !== connection || receipt.openServerSession !== connection.Session
      || !receipt.packageNode || !Number.isSafeInteger(map.PackageNodes?.Count) || map.PackageNodes.Count < 0) return null;
    const node = receipt.packageNode;
    const open = Array.from({ length: map.PackageNodes.Count }, (_, i) => map.PackageNodes.Items(i)).includes(node);
    const path = open && typeof node.PackageFileName === 'string' && node.PackageFileName
      ? '/' + node.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '')
      : null;
    return { receipt, connection, session: connection.Session, node, form, proxy: open ? node.Package : null,
      open, path, packageCount: map.PackageNodes.Count };
  };

  const before = snapshot();
  if (!before) return null;
  if (!before.open) return { open: false, path: null, modified: null, packageCount: before.packageCount };
  const readModified = async (timeout = 3000) => {
    if (!before.proxy || timeout <= 0) return null;
    let timer;
    try {
      const value = await Promise.race([
        before.session.IsPackageModified(before.proxy),
        new Promise(resolve => { timer = setTimeout(resolve, timeout); }),
      ]);
      return typeof value === 'boolean' ? value : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const modified = await readModified();
  const after = snapshot();
  if (!after || Object.keys(before).some(key => before[key] !== after[key])) return null;
  return { open: true, path: before.path, modified };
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

export function createPackageStateReader(metadata, loginomUrl, now = Date.now) {
  const origin = loginomUrl && new URL(loginomUrl).origin;
  let dirty;
  return async (page, lastSavedPackage, busy) => {
    const preparation = metadata.workspacePreparation;
    const prepared = preparation?.state;
    const lastSave = lastSavedPackage ? { path: lastSavedPackage.path, confirmedAt: lastSavedPackage.confirmedAt } : null;
    let observation = null;
    if (!preparation && !busy) observation = { open: false, path: null, modified: null };
    const target = !busy && packageTarget(metadata, page, origin);
    if (target) {
      observation = await target.page.evaluate(readPackageState, target.owner).catch(() => null);
      if (metadata.workspacePreparation !== preparation || metadata.workspaceReady !== true) observation = null;
    }

    const identity = JSON.stringify([prepared?.document_id, prepared?.workflow_ref?.tab_tid, observation?.path]);
    if (observation?.open === false || observation?.modified === false) dirty = undefined;
    if (observation?.modified === true && dirty?.identity !== identity) dirty = { identity, at: now() };
    return {
      open: observation?.open ?? null,
      path: observation?.path ?? null,
      modified: observation?.modified ?? null,
      modifiedDetectedAt: observation?.modified === true ? dirty.at : null,
      lastSave,
    };
  };
}
