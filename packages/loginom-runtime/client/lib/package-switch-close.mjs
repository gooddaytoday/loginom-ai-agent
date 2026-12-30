// One open package at a time (owner decision 13.12.2026). Before dock_prepare opens another
// package, close the package this session prepared — only when it is provably owned, quiet and
// unmodified. This is not session cleanup: it never logs out and never touches the cleanup latch,
// so the shutdown cleanup later closes the newly opened package as usual.

const PATH = /^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/;

export function makePackageSwitchCloseCode(options) {
  const {sessionId, documentId, account, packagePath, tabTid, loginomUrl, loginomBuild, unsavedDraft, timeoutMs = 8000, dryRun = false} = options;
  if (![sessionId, documentId, account, tabTid].every(v => typeof v === 'string' && v.length > 0 && v.length <= 200)
      || typeof unsavedDraft !== 'boolean'
      || (unsavedDraft ? packagePath !== null : typeof packagePath !== 'string' || !PATH.test(packagePath)
        || packagePath.split('/').some(p => p === '.' || p === '..'))
      || loginomBuild !== '7.4.2' || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000 || typeof dryRun !== 'boolean')
    throw Error('Exact package switch identity required');
  const url = new URL(loginomUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid package switch origin');
  const bound = {sessionId, documentId, account, packagePath, origin: url.origin, loginomBuild, tabTid, unsavedDraft, timeoutMs, dryRun};
  return `async page=>(${closePackageForSwitch.toString()})(page,${JSON.stringify(bound)})`;
}

async function closePackageForSwitch(page, o) {
  const deadline = Date.now() + o.timeoutMs;
  const result = (closed, reason, effectPossible) => ({version: 1, kind: 'package_switch_close', session_id: o.sessionId,
    document_id: o.documentId, package_path: o.packagePath, closed, reason, effect_possible: effectPossible});
  const started = await page.evaluate(async o => {
    const app = globalThis.bg?.app, m = app?.Application?.FInstance?.FMainForm?.FMapTree, prep = globalThis.__loginomDockPreparationV1;
    if (location.origin !== o.origin || app?.Version !== o.loginomBuild) return {reason: 'DOCUMENT_IDENTITY_CHANGED'};
    // Nothing to close: the user closed the package, or a reload replaced the page and its session (Loginom shows the login page).
    if (m ? m.PackageNodes?.Count === 0 && m.FServerConnection?.Connected === true && m.FServerConnection.UserName === o.account
      : prep?.document !== document) return {reason: 'NOTHING_OPEN'};
    if (prep?.document !== document || prep.id !== o.documentId) return {reason: 'DOCUMENT_IDENTITY_CHANGED'};
    if (m?.FServerConnection?.UserName !== o.account || m.FServerConnection.Connected !== true) return {reason: 'ACCOUNT_CHANGED'};
    if (m.PackageNodes?.Count !== 1) return {reason: 'PACKAGE_INVENTORY_CHANGED'};
    const node = m.PackageNodes.Items(0);
    const file = node?.PackageFileName;
    const path = typeof file === 'string' && file ? '/' + file.replaceAll('\\', '/').replace(/^\/+/, '') : null;
    if (path !== o.packagePath) return {reason: 'PACKAGE_CHANGED'};
    const owned = prep.receipts instanceof Map && [...prep.receipts.values()].find(r => {
      try {
        return JSON.parse(r.request).session === o.sessionId && r.packageNode === node && ['verified', 'superseded'].includes(r.phase)
          && r.tab?.getAttribute('data-tid') === o.tabTid && document.contains(r.tab);
      } catch { return false; }
    });
    if (!owned) return {reason: 'PACKAGE_OWNER_CHANGED'};
    const visible = e => { const r = e.getBoundingClientRect(); return !!r.width && !!r.height && getComputedStyle(e).visibility !== 'hidden'; };
    if ([...document.querySelectorAll('[role="dialog"],.x-message-box,.x-window')].some(visible)) return {reason: 'DIALOG_OPEN'};
    if (node.HasRunningNodes() !== false || m.HasRunningNodes() !== false) return {reason: 'RUNNING_NODES'};
    const modified = await m.FServerConnection.Session.IsPackageModified(node.Package);
    if (modified !== false) return {reason: modified === true ? 'UNSAVED_CHANGES' : 'MODIFIED_STATE_UNKNOWN'};
    if (m.PackageNodes.Count !== 1 || m.PackageNodes.Items(0) !== node || node.HasRunningNodes() !== false
        || m.FServerConnection.UserName !== o.account || !document.contains(owned.tab)) return {reason: 'PACKAGE_CHANGED_DURING_CHECK'};
    // A dry run stops after the same checks: it proves closability before an earlier effect.
    if (o.dryRun) return {reason: 'WOULD_CLOSE'};
    const state = {done: false, closed: false, failed: false};
    globalThis.__loginomDockPackageSwitchV1 = state;
    Promise.resolve().then(() => m.ClosePackage(node, false, true)).then(
      value => { state.closed = value === true && m.PackageNodes.Count === 0; state.done = true; },
      () => { state.failed = true; state.done = true; });
    return {started: true};
  }, o);
  if (started?.started !== true) return result(false, started?.reason ?? 'SWITCH_CLOSE_UNAVAILABLE', false);
  // Close is dispatched. An unmodified owned package closes without a prompt; anything else is
  // an uncertain effect that the caller must not paper over by opening another package.
  for (;;) {
    const s = await page.evaluate(() => {
      const st = globalThis.__loginomDockPackageSwitchV1, m = globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree;
      const visible = e => { const r = e.getBoundingClientRect(); return !!r.width && !!r.height && getComputedStyle(e).visibility !== 'hidden'; };
      return {done: st?.done === true, closed: st?.closed === true, failed: st?.failed === true, count: m?.PackageNodes?.Count,
        dialog: [...document.querySelectorAll('[role="dialog"],.x-message-box')].some(visible)};
    });
    if (s.done && s.closed && s.count === 0) return result(true, null, true);
    if (s.done) return result(false, s.failed ? 'CLOSE_FAILED' : 'CLOSE_REFUSED', true);
    if (s.dialog) return result(false, 'CLOSE_PROMPT_SHOWN', true);
    if (Date.now() >= deadline) return result(false, 'CLOSE_UNCONFIRMED', true);
    await page.waitForTimeout(50);
  }
}

export function parsePackageSwitchCloseResult(response, expected) {
  if (response?.isError) throw Error('Package switch close response failed');
  for (const block of response?.content ?? []) {
    if (block.type !== 'text') continue;
    let value;
    try { value = JSON.parse(block.text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/)?.[1] ?? block.text); } catch { continue; }
    if (value?.version !== 1 || value.kind !== 'package_switch_close' || value.session_id !== expected.sessionId
        || value.document_id !== expected.documentId || value.package_path !== expected.packagePath
        || typeof value.closed !== 'boolean' || typeof value.effect_possible !== 'boolean'
        || (value.closed ? value.reason !== null : typeof value.reason !== 'string')) continue;
    return value;
  }
  throw Error('Bound package switch close receipt missing');
}
