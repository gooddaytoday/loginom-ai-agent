// One package is open at a time: the bridge closes the previous package before it opens another. Fake browsers answer that
// close here; its real body is exercised in package-switch-close.test.mjs.
export function packageSwitchAnswer(code, {modified = false, nothingOpen = false} = {}) {
  if (!code.includes('async function closePackageForSwitch')) return undefined;
  const o = JSON.parse(code.slice(code.lastIndexOf(')(page,{') + 7, -1));
  const reason = nothingOpen ? 'NOTHING_OPEN' : modified ? 'UNSAVED_CHANGES' : o.dryRun ? 'WOULD_CLOSE' : null;
  return {version: 1, kind: 'package_switch_close', session_id: o.sessionId, document_id: o.documentId, package_path: o.packagePath,
    closed: reason === null, reason, effect_possible: reason === null};
}
