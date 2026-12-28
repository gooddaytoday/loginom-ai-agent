export async function mainMenuPackage(ctx, treeClose) {
  const {ui, before, input, task, app, main, conn, prepared, click, wait, clear, snapshot, unchanged, pick} = ctx;
  const {need, text, inside, one, all} = ui;
  if (!['package_close', 'tree_close', 'create_draft_control'].includes(input.command)) return null;
  const account = task.account;
  const path = input.package_path;
  const pkg = prepared.packageNode;
  const pathOf = node => typeof node?.PackageFileName === 'string' && node.PackageFileName
    ? '/' + node.PackageFileName.replaceAll('\\', '/').replace(/^\/+/, '') : null;
  const inventory = () => {
    const list = main.FMapTree.PackageNodes;
    need(Number.isSafeInteger(list?.Count) && list.Count >= 0 && list.Count <= 10000
      && typeof list.Items === 'function', 'MAIN_MENU_PACKAGE_UNVERIFIED');
    return Array.from({length: list.Count}, (_, index) => list.Items(index));
  };
  if (input.command === 'create_draft_control') {
    need(input.confirm_create_draft === true && text(before.tab) === 'Начало'
      && !pick('SaveDialogForm'), 'MAIN_MENU_HOME_UNVERIFIED');
    const original = inventory();
    if (before.panel !== 'packages') click(before.toolbarButton('btnPackagesMenu'));
    const current = await wait(next => unchanged(next) && next.panel === 'packages' && next);
    const latest = inventory();
    need(latest.length === original.length && original.every(node => latest.includes(node)),
      'MAIN_MENU_PACKAGE_UNVERIFIED');
    click(current.panelButton('btnCreateUnsavedPackage'), {ctrlKey: true});
    return next => {
      if (!clear(next) || next.tab === before.tab || !before.tab.isConnected || pick('SaveDialogForm')
        || !(next.node instanceof app.WorkFlowTreeNode) || !(next.card.Controller?.FController instanceof app.ModelForm)) return false;
      const after = inventory();
      const added = after.filter(node => !original.includes(node));
      if (after.length !== original.length + 1 || added.length !== 1
        || !(added[0] instanceof app.PackageTreeNode) || added[0].ReadOnly !== false || pathOf(added[0])) return false;
      for (let node = next.node, depth = 0; node && depth < 32; node = node.ParentNode, depth++) {
        if (node === added[0]) return {...snapshot(next), draft_created: true};
      }
      return false;
    };
  }
  const names = () => inventory().filter(node => pathOf(node) === path);
  const owns = (current, expectedMenu = null) => {
    if (!current || current.tab !== prepared.tab || !ctx.sameView(current) || !clear(current, {menu: expectedMenu})
      || pkg?.ReadOnly !== false
      || pkg?.HasRunningNodes?.() !== false || !pkg?.Package || pathOf(pkg) !== path) return false;
    const matches = names();
    if (matches.length !== 1 || matches[0] !== pkg) return false;
    for (let node = current.node, i = 0; node && i < 32; node = node.ParentNode, i++) {
      if (node === pkg) return true;
    }
    return false;
  };
  need(typeof account === 'string' && account && !/[\\/]/.test(account)
    && !['.', '..', 'common', 'temp'].includes(account.toLowerCase()) && path.startsWith('/' + account + '/')
    && /\.lgp$/i.test(path) && !/[\\\x00-\x1f\x7f]/.test(path)
    && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..')
    && path === task.packagePath && (prepared.boundPackagePath === undefined || path === prepared.boundPackagePath)
    && owns(before), 'MAIN_MENU_PACKAGE_UNVERIFIED');

  if (!treeClose && before.panel !== 'packages') click(before.toolbarButton('btnPackagesMenu'));
  const menu = treeClose ? await treeClose.open() : null;
  const ready = treeClose ? before : await wait(current => owns(current) && current.panel === 'packages'
    && current.panelButton('btnClosePackage') && current);
  const session = conn.Session;
  const handle = pkg.Package;
  const dirty = await session.IsPackageModified(handle);
  const current = ctx.state();
  const mode = input.close_mode;
  need(current && owns(current, menu) && pkg.Package === handle && conn.Session === session
    && current.panelRoot === ready.panelRoot && dirty === (mode !== 'clean'), 'MAIN_MENU_PACKAGE_DIRTY_STATE');
  const name = pkg.PackageName ?? pkg.Text ?? pkg.Name;
  need(mode === 'clean' || typeof name === 'string' && name, 'MAIN_MENU_PACKAGE_UNVERIFIED');
  const others = inventory().filter(node => node !== pkg);
  click(treeClose ? treeClose.button(current, menu) : current.panelButton('btnClosePackage'));
  if (mode !== 'clean') {
    const dialog = await wait(next => {
      const shown = one(all('.x-window.x-message-box'));
      return next.card === before.card && next.node === before.node && shown && clear(next, {modal: shown})
        && text(inside(shown, 'msgbox;cnt;cnt') ?? inside(shown, 'msgbox;cnt;cnt;cmp'))
          === 'Сохранить изменения в пакете "' + name + '"?' && shown;
    });
    const still = ctx.state();
    const button = inside(dialog, mode === 'cancel' ? 'msgbox;tlb;cancel' : 'msgbox;tlb;no');
    const matches = names();
    need(still && still.card === before.card && still.node === before.node && clear(still, {modal: dialog})
      && pkg.Package === handle && pkg.ReadOnly === false && pkg.HasRunningNodes?.() === false
      && matches.length === 1 && matches[0] === pkg
      && text(button) === (mode === 'cancel' ? 'Отмена' : 'Не сохранять'), 'MAIN_MENU_PACKAGE_CLOSE_PROMPT_UNVERIFIED');
    click(button);
    if (mode === 'cancel') {
      await wait(owns);
      need(await session.IsPackageModified(handle) === true, 'MAIN_MENU_PACKAGE_DIRTY_STATE');
      return next => owns(next) && !ui.visible(dialog) && {...snapshot(next), close_result: 'cancelled'};
    }
  }
  return next => clear(next) && next.tab !== before.tab && !before.tab.isConnected && !names().length
    && inventory().length === others.length && others.every(node => inventory().includes(node))
    && {...snapshot(next), close_result: mode === 'clean' ? 'closed' : 'discarded'};
}
