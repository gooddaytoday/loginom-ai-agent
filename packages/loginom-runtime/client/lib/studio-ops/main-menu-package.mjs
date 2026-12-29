export async function mainMenuPackage(ctx, treeClose) {
  const {ui, before, input, task, app, main, conn, prepared, click, wait, clear, snapshot, unchanged, pick,
    active, activeDialog} = ctx;
  const {need, text, inside, all, one} = ui;
  if (!['package_close', 'tree_close', 'packages_close_all_cancel', 'create_draft_control'].includes(input.command)) return null;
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
  const personalPath = path => typeof account === 'string' && account && !/[\\/]/.test(account)
    && !['.', '..', 'common', 'temp'].includes(account.toLowerCase()) && path.startsWith('/' + account + '/')
    && /\.lgp$/i.test(path) && !/[\\\x00-\x1f\x7f]/.test(path)
    && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..');
  const inPackage = (node, pkg) => {
    for (let depth = 0; node && depth < 32; node = node.ParentNode, depth++) {
      if (node === pkg) return true;
    }
    return false;
  };
  if (input.command === 'create_draft_control') {
    const caption = one(all('.x-tab-inner', before.tab)) ?? before.tab;
    need(input.confirm_create_draft === true && text(caption) === 'Начало'
      && inside(before.card.el?.dom, before.prefix + ';HomePage')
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
      return inPackage(next.node, added[0]) && {...snapshot(next), draft_created: true};
    };
  }
  if (input.command === 'packages_close_all_cancel') {
    const paths = input.package_paths;
    const session = conn.Session;
    const packages = inventory();
    const workspace = main.Items.Workspace;
    const tabs = workspace.items?.items;
    need(paths.every(personalPath) && paths.includes(task.packagePath) && packages.includes(pkg)
      && pathOf(pkg) === task.packagePath && prepared.tab === before.tab
      && (prepared.boundPackagePath === undefined || prepared.boundPackagePath === task.packagePath)
      && packages.length === 2 && Array.isArray(tabs) && tabs.includes(before.card),
    'MAIN_MENU_PACKAGE_UNVERIFIED');
    const tabsBefore = tabs.map(card => ({
      card, tab: card.tab?.el?.dom, node: card.Controller?.Node?.data?.node,
    }));
    const targets = paths.map(path => {
      const matches = packages.filter(node => pathOf(node) === path);
      need(matches.length === 1, 'MAIN_MENU_PACKAGE_UNVERIFIED');
      const node = matches[0];
      const ownedTabs = tabsBefore.filter(tab => inPackage(tab.node, node));
      need(ownedTabs.length === 1 && ui.visible(ownedTabs[0].tab), 'MAIN_MENU_PACKAGE_UNVERIFIED');
      return {node, path, handle: node.Package, tab: ownedTabs[0].tab};
    });
    const stable = () => {
      const currentTabs = workspace.items?.items;
      const currentPackages = inventory();
      return conn.Session === session && currentPackages.length === 2
        && targets.every(({node, path, handle, tab}) => handle && node.Package === handle
          && node.ReadOnly === false && node.HasRunningNodes?.() === false
          && pathOf(node) === path && currentPackages.includes(node) && ui.visible(tab))
        && currentTabs?.length === tabsBefore.length
        && tabsBefore.every(({card, tab, node}, index) => currentTabs[index] === card
          && card.tab?.el?.dom === tab && card.Controller?.Node?.data?.node === node && tab?.isConnected);
    };
    const checkClean = async () => {
      need(stable(), 'MAIN_MENU_PACKAGE_UNVERIFIED');
      for (const {handle} of targets) {
        need(await session.IsPackageModified(handle) === false, 'MAIN_MENU_PACKAGE_DIRTY_STATE');
        ctx.guard();
        need(stable(), 'MAIN_MENU_PACKAGE_UNVERIFIED');
      }
    };
    await checkClean();
    let current = ctx.state();
    need(current && unchanged(current) && current.panelRoot === before.panelRoot, 'MAIN_MENU_PACKAGE_UNVERIFIED');
    if (current.panel !== 'packages') {
      click(current.toolbarButton('btnPackagesMenu'));
      const panel = await wait(next => unchanged(next) && next.panel === 'packages' && next.panelRoot);
      await checkClean();
      current = ctx.state();
      need(current && unchanged(current) && current.panelRoot === panel, 'MAIN_MENU_PACKAGE_UNVERIFIED');
    }
    click(current.panelButton('btnCloseAllPackages'));
    const prompt = await wait(next => {
      const box = activeDialog();
      if (!stable() || !ctx.sameView(next) || !box
        || ui.native(box)?.$className !== 'Ext.window.MessageBox' || !clear(next, {modal: box})) return null;
      const title = inside(box, 'msgbox;p.h;p.t');
      const question = inside(box, 'msgbox;cnt;cnt;cmp');
      if (!active(title) || text(title) !== 'Loginom 7.4.2'
        || !active(question) || question.textContent !== 'Закрыть все пакеты?') return null;
      const footer = inside(box, 'msgbox;tlb');
      const confirm = inside(footer, 'msgbox;tlb;ok');
      const cancel = inside(footer, 'msgbox;tlb;cancel');
      const buttons = footer && all('[data-tid]', footer).filter(el =>
        active(el) && /^msgbox;tlb;[^;]+$/.test(ctx.tid(el)));
      return active(confirm) && active(cancel) && text(confirm) === 'Закрыть' && text(cancel) === 'Отмена'
        && buttons.length === 2 && {box, cancel};
    });
    click(prompt.cancel);
    const restored = next => unchanged(next) && stable() && !active(prompt.box);
    await wait(restored);
    await checkClean();
    return next => restored(next) && {...snapshot(next), close_all_cancelled: true};
  }
  const names = () => inventory().filter(node => pathOf(node) === path);
  const owns = (current, expectedMenu = null) => {
    if (!current || current.tab !== prepared.tab || !ctx.sameView(current) || !clear(current, {menu: expectedMenu})
      || pkg?.ReadOnly !== false
      || pkg?.HasRunningNodes?.() !== false || !pkg?.Package || pathOf(pkg) !== path) return false;
    const matches = names();
    if (matches.length !== 1 || matches[0] !== pkg) return false;
    return inPackage(current.node, pkg);
  };
  need(personalPath(path)
    && path === task.packagePath && (prepared.boundPackagePath === undefined || path === prepared.boundPackagePath)
    && owns(before), 'MAIN_MENU_PACKAGE_UNVERIFIED');

  const session = conn.Session;
  const handle = pkg.Package;
  const mode = input.close_mode;
  const name = pkg.PackageName ?? pkg.Text ?? pkg.Name;
  need(mode === 'clean' || typeof name === 'string' && name, 'MAIN_MENU_PACKAGE_UNVERIFIED');
  const checkDirty = async (panelRoot, menu = null) => {
    const dirty = await session.IsPackageModified(handle);
    const current = ctx.state();
    need(owns(current, menu) && pkg.Package === handle && conn.Session === session
      && current.panelRoot === panelRoot && dirty === (mode !== 'clean'), 'MAIN_MENU_PACKAGE_DIRTY_STATE');
    return current;
  };
  let current = await checkDirty(before.panelRoot);
  let menu = null;
  if (treeClose) {
    menu = await treeClose.open();
    current = await checkDirty(before.panelRoot, menu);
  } else if (current.panel !== 'packages') {
    click(current.toolbarButton('btnPackagesMenu'));
    const ready = await wait(next => owns(next) && next.panel === 'packages'
      && next.panelButton('btnClosePackage') && next);
    current = await checkDirty(ready.panelRoot);
  }
  const others = inventory().filter(node => node !== pkg);
  click(treeClose ? treeClose.button(current, menu) : current.panelButton('btnClosePackage'));
  if (mode !== 'clean') {
    const dialog = await wait(next => {
      const shown = activeDialog();
      return next.card === before.card && next.node === before.node && shown && clear(next, {modal: shown})
        && text(inside(shown, 'msgbox;cnt;cnt') ?? inside(shown, 'msgbox;cnt;cnt;cmp'))
          === 'Сохранить изменения в пакете "' + name + '"?' && shown;
    });
    const still = ctx.state();
    const button = inside(dialog, mode === 'cancel' ? 'msgbox;tlb;cancel' : 'msgbox;tlb;no');
    const matches = names();
    need(still && still.card === before.card && still.node === before.node && active(dialog)
      && clear(still, {modal: dialog}) && active(button)
      && pkg.Package === handle && pkg.ReadOnly === false && pkg.HasRunningNodes?.() === false
      && matches.length === 1 && matches[0] === pkg
      && text(button) === (mode === 'cancel' ? 'Отмена' : 'Не сохранять'), 'MAIN_MENU_PACKAGE_CLOSE_PROMPT_UNVERIFIED');
    click(button);
    if (mode === 'cancel') {
      const restored = next => owns(next) && !active(dialog);
      await wait(restored);
      need(await session.IsPackageModified(handle) === true, 'MAIN_MENU_PACKAGE_DIRTY_STATE');
      return next => restored(next) && {...snapshot(next), close_result: 'cancelled'};
    }
  }
  return next => clear(next) && next.tab !== before.tab && !before.tab.isConnected && !names().length
    && inventory().length === others.length && others.every(node => inventory().includes(node))
    && {...snapshot(next), close_result: mode === 'clean' ? 'closed' : 'discarded'};
}
