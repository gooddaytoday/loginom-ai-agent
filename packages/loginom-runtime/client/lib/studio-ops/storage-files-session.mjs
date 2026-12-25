export function prepareStorageFiles({getStorageBinding, studioWorkspace}) {
  const binding = getStorageBinding();
  const meta = studioWorkspace?.metadata;
  const source = meta?.workspacePreparation;
  const state = source?.state;
  const url = studioWorkspace?.loginomUrl && new URL(studioWorkspace.loginomUrl);
  if (!binding || !meta?.workspaceReady || state?.status !== 'READY'
    || state.document_id !== binding.document_id || meta.sessionId !== binding.session_id
    || state.loginom_account !== binding.loginom_account || state.target?.loginom_build !== binding.loginom_build
    || url?.origin !== binding.origin || !source.operation_id) {
    throw Error('A matching prepared Loginom session is required');
  }
  return {binding, sourceOperation: source.operation_id, pathname: url.pathname};
}

// The prepared workflow need not be active during a Files operation, but
// the document and all native session objects must belong to preparation.
export function storageFilesSession(rt, task) {
  const {binding, sourceOperation, pathname, deadline} = task;
  const prep = globalThis.__loginomDockPreparationV1;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const prepare = prep?.receipts?.get(sourceOperation);
  const owner = prepare?.stepSession;

  function guard() {
    rt.need(Date.now() < deadline && location.origin === binding.origin && location.pathname === pathname
      && globalThis.bg?.app === app && app?.Version === binding.loginom_build
      && app.Application.FInstance.FMainForm === main
      && globalThis.__loginomDockPreparationV1 === prep && prep?.document === document
      && prep.id === binding.document_id && prepare?.phase === 'verified'
      && prep.receipts.get(sourceOperation) === prepare && !prep.stepActivation
      && !prep.connectionGuard?.get(binding.session_id)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && conn?.Connected === true && conn.UserName === binding.loginom_account
      && owner?.account === binding.loginom_account && owner.connection === conn && conn.Session
      && owner.nativeSession === conn.Session && owner.local === conn.FSession && owner.remote === conn.FRemoteSession
      && main.FReconnecting !== true && main.FMapTree.FServerConnection === conn, 'The prepared Loginom session changed');
  }

  return {guard, prep, main, conn};
}
