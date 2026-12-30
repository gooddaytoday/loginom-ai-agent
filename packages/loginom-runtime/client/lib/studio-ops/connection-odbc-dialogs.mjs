export function bindOdbcDialogs(ui, select, spec) {
  const P = 'DBLoginPromptForm';
  const errorBox = () => globalThis.bg.ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  let previous, intent, path, detailsRequested;
  const patterns = spec.testCategories.map(([name, pattern]) => [name, new RegExp(pattern, 'iu')]);
  const arm = (action, connectionPath) => {
    previous = [globalThis.Ext.Msg?.cfg, errorBox()?.cfg];
    intent = action;
    path = connectionPath;
    detailsRequested = false;
  };
  const lookup = (root, suffix) => ui.one(ui.all('[data-tid]', root).filter(element =>
    /^msgbox(?:-\d+)?;/.test(element.getAttribute('data-tid')) &&
    element.getAttribute('data-tid').endsWith(';' + suffix)));
  const inspect = (root, command, value) => {
    if (!intent || !root) return null;
    const overlay = ui.classifyOverlays();
    if (overlay.dialogs.length !== 1 || overlay.menus.length) return null;
    const [dialog] = overlay.dialogs;
    const ownedWizard = root;
    const state = ui.classifyOverlays({ ownedWizard, expectedModal: dialog });
    // The test can retain the Studio form mask while showing its credential dialog.
    if (state.foreignDialogs.length || state.blockingMasks.some(mask =>
      !mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') || !mask.contains(root))) return null;
    const cmp = ui.native(dialog);
    const msg = ui.text(cmp?.msg?.el?.dom ?? lookup(dialog, 'cnt;cnt;cmp') ?? dialog);
    const normal = cmp && cmp === globalThis.Ext.Msg && cmp.cfg && cmp.cfg !== previous[0];
    const error = cmp && cmp === errorBox() && cmp.cfg && cmp.cfg !== previous[1];

    if (intent === 'configure') {
      if (!normal || !msg.includes('Настройка узла приведет к его деактивации.')) return null;
      if (command === 'control' && value === 'deactivateYes') return select(lookup(dialog, 'tlb;yes'));
      return command === 'deactivation' && true;
    }
    const prompt = dialog.getAttribute('data-tid') === P && cmp?.$className === 'bg.app.view.DBLoginPromptForm';
    if (prompt) {
      const address = ui.native(ui.inside(dialog, P + ';edtDatabasePath'));
      const label = ui.native(ui.inside(dialog, P + ';edtDatabaseTag'));
      if (address?.readOnly !== true || label?.readOnly !== true || address.getValue?.() !== path) return null;
      if (command === 'testResult') return { category: 'prompt_required', prompt: true };
      if (command === 'control' && value === 'promptCancel') return select(ui.inside(dialog, P + ';btnCancel'));
      return null;
    }
    const passed = normal && msg.includes('Тестирование соединения прошло успешно');
    if (!passed && !error) return null;
    const detail = ui.inside(dialog, 'DetailPanel;cmpDetailText');
    const category = passed ? null : patterns.find(([, pattern]) => pattern.test(msg + ' ' + ui.text(dialog) + ' ' + ui.text(detail)))?.[0] ?? 'driver_error';
    if (command === 'testResult') return { category, prompt: false };
    if (command === 'control' && value === 'testOK') return select(lookup(dialog, 'tlb;ok'));
    if (command === 'control' && value === 'testDetails' && error && category === 'driver_error' && !detailsRequested) {
      return select(ui.inside(dialog, 'DetailPanel;btnDetais'));
    }
    return null;
  };
  return { arm, inspect, markDetails() { detailsRequested = true; } };
}
