export async function navigateWorkspaceTabs(ctx) {
  const {ui, input, before, state, wait, dispatch, sameSnapshot, sameEntry, sameList, samePackages} = ctx;
  const {need} = ui;
  const homeTab = entry => entry?.output.icon === 'maptree-icon-homepage'
    && entry.output.form_tid?.endsWith(';HomePage') && !entry.pkg;
  const isMainBackdrop = (mask, root) => mask.parentElement === root
    && mask.getAttribute('data-tid') === null && mask.getAttribute('role') === 'presentation'
    && mask.matches('.x-mask.x-border-box:not(.bg-mask-message)');
  if (input.command === 'packages') {
    const isList = entry => entry?.output.form_tid?.endsWith(';PackagesListForm')
      && entry.output.icon === 'maptree-icon-packages' && !entry.pkg;
    const existing = ui.one(before.entries.filter(isList), 'Packages list tab');
    if (existing && existing === before.active) {
      need(before.grid?.kind === 'packages', 'WORKSPACE_PACKAGE_LIST_UNVERIFIED');
      return before;
    }
    const panelTid = 'MF;MapTreeForm';
    need(!ui.exact(panelTid).length, 'WORKSPACE_NAVIGATOR_ALREADY_OPEN');
    const toggle = ui.control(document, 'MF;cntMain;tlbMainToolbar;btnNavigator');
    const root = toggle.closest('[data-tid="MF"]');
    const findPanel = () => ui.one(ui.exact(panelTid));
    const inScope = next => sameSnapshot(before, next) && before.active?.form === next.active?.form;
    const routeUnavailable = 'WORKSPACE_PACKAGE_LIST_ROUTE_UNAVAILABLE';
    const quiet = (next, expectedPanel, code) => {
      need(ui.visible(root) && toggle.closest('[data-tid="MF"]') === root
        && (!expectedPanel || (expectedPanel.matches('.x-layer')
          && expectedPanel.parentElement?.closest('[data-tid]') === root)), code);
      const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: expectedPanel});
      const backdrop = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
      need(!overlays.foreignDialogs.length && overlays.menus.every(element => expectedPanel?.contains(element))
        && backdrop.length <= 1 && backdrop.every(mask => isMainBackdrop(mask, root)), code);
      const masks = state.withoutRecentCleanMask(next.active, overlays.blockingMasks);
      if (!masks.length) return true;
      // The main form can still be masked while its navigator is appearing.
      need(expectedPanel && masks.length === 1 && masks[0] === root
        && root.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') && root.getAttribute('role') === null, code);
      return false;
    };
    let panel;
    dispatch(() => toggle.click());
    await wait(next => {
      need(inScope(next), 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED');
      panel = findPanel();
      quiet(next, panel, routeUnavailable);
      return !!panel;
    }, 'WORKSPACE_NAVIGATOR_UNAVAILABLE');
    const readyLink = next => {
      need(inScope(next) && findPanel() === panel, routeUnavailable);
      if (!quiet(next, panel, routeUnavailable)) return null;
      const tree = ui.inside(panel, panelTid + ';tree');
      const link = ui.inside(tree, panelTid + ';colNavigation_Сервер>Пакеты;TreeText');
      return link && ui.text(link) === 'Пакеты' && ui.hitPoint(link) ? link : null;
    };
    let link;
    await wait(next => (link = readyLink(next)), routeUnavailable);
    need(readyLink(state.read()) === link, routeUnavailable);
    if (input.modifier === 'ctrl') link.dispatchEvent(new MouseEvent('click', {
      ctrlKey: true, bubbles: true, cancelable: true,
    }));
    else link.click();
    const reached = await wait(next => {
      const beforeWithoutHome = before.entries.filter(entry => !homeTab(entry));
      const survivors = next.entries.filter(entry => beforeWithoutHome.some(old => old.card === entry.card));
      const added = next.entries.filter(entry => !before.entries.some(old => sameEntry(old, entry)));
      const visiblePanel = findPanel();
      need(samePackages(before, next) && sameList(beforeWithoutHome, survivors, sameEntry)
        && added.length <= (existing ? 0 : 1) && added.every(isList)
        && (!visiblePanel || visiblePanel === panel)
        && quiet(next, visiblePanel, 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED')
        && (sameEntry(next.active, before.active) || isList(next.active)),
      'WORKSPACE_NAVIGATOR_SCOPE_CHANGED');
      return isList(next.active) && (existing ? sameEntry(next.active, existing) : next.active === added[0])
        && next.grid?.kind === 'packages';
    }, 'WORKSPACE_PACKAGE_LIST_UNCONFIRMED');
    if (!ui.visible(panel)) return reached;
    const fresh = state.read();
    need(sameSnapshot(reached, fresh) && findPanel() === panel
      && quiet(fresh, panel, 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED'), 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED');
    toggle.click();
    return wait(next => {
      need(sameSnapshot(reached, next), 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED');
      return !ui.visible(panel) && !next.output.blocked;
    }, 'WORKSPACE_NAVIGATOR_CLOSE_UNCONFIRMED');
  }
  const sendKey = (element, key, keyCode, ctrlKey = false) => {
    dispatch(() => {
      element.focus({preventScroll: true});
      const focused = state.read();
      need(element.contains(document.activeElement) && !focused.output.blocked && sameSnapshot(before, focused),
        'WORKSPACE_KEY_FOCUS_UNVERIFIED');
      element.dispatchEvent(new KeyboardEvent('keydown', {key, keyCode, ctrlKey, bubbles: true, cancelable: true}));
    });
  };
  if (input.command === 'tab_key') {
    const active = before.active;
    const left = input.direction === 'left';
    const target = active && before.entries[before.entries.indexOf(active) + (left ? -1 : 1)];
    need(target?.output.form_tid && !target.tab.disabled, 'WORKSPACE_TAB_NEIGHBOR_UNAVAILABLE');
    sendKey(active.el, left ? 'ArrowLeft' : 'ArrowRight', left ? 37 : 39);
    return wait(next => {
      need(samePackages(before, next) && sameList(before.entries, next.entries, sameEntry)
        && (sameEntry(active, next.active) || sameEntry(target, next.active)), 'WORKSPACE_TAB_CHANGED');
      return !next.output.blocked && sameEntry(target, next.active);
    }, 'WORKSPACE_TAB_KEY_UNCONFIRMED');
  }
  if (input.command === 'return_parent') {
    const active = before.active;
    const source = state.source;
    const parent = source.navigationParentWorkflow;
    need(active && active.el === source.tab && active.node === source.nodeTargetWorkflowNode
      && active.pkg === source.packageNode && parent && active.chain.slice(1).includes(parent),
    'WORKSPACE_PARENT_UNVERIFIED');
    const diagram = ui.inside(active.card.el.dom, active.output.card_tid + ';ModelForm;cmpDiagram');
    need(diagram && active.model?.FDiagram?.FmxGraph?.container === diagram, 'WORKSPACE_KEY_FOCUS_UNVERIFIED');
    const existing = ui.one(before.entries.filter(entry => entry.node === parent && entry.pkg === active.pkg), 'parent scenario');
    sendKey(diagram, 'Backspace', 8, true);
    return wait(next => {
      const removed = before.entries.filter(entry => !next.entries.some(tab => sameEntry(entry, tab)));
      const added = next.entries.filter(entry => !before.entries.some(tab => sameEntry(entry, tab)));
      need(samePackages(before, next) && removed.length <= (existing ? 0 : 1) && removed.every(homeTab)
        && added.length <= (existing ? 0 : 1) && added.every(entry => entry.node === parent && entry.pkg === active.pkg)
        && (sameEntry(next.active, active) || (next.active?.node === parent && next.active.pkg === active.pkg
          && (existing ? sameEntry(next.active, existing) : next.active === added[0]))),
      'WORKSPACE_PARENT_SCOPE_CHANGED');
      return !next.output.blocked && next.active?.node === parent && next.active.output.form_tid?.endsWith(';ModelForm');
    }, 'WORKSPACE_PARENT_UNCONFIRMED');
  }
  if (input.command === 'history' || input.command === 'breadcrumb') {
    const active = before.active;
    need(active && active.output.navigation_path.length, 'WORKSPACE_HISTORY_UNAVAILABLE');
    const card = active.card.el.dom;
    const prefix = active.output.card_tid;
    let expectedPath;
    let button;
    if (input.command === 'breadcrumb') {
      const path = active.output.navigation_path;
      const index = path.findIndex(crumb => crumb.tid === input.crumb_tid);
      need(index >= 0 && index < path.length - 1, 'WORKSPACE_BREADCRUMB_UNAVAILABLE');
      button = ui.control(card, input.crumb_tid);
      expectedPath = path.slice(0, index + 1);
    } else {
      button = ui.control(ui.inside(card, prefix + ';NavigationBar'), prefix + ';' + input.direction);
    }
    dispatch(() => button.click());
    return wait(next => {
      need(next.active?.card === active.card && next.active.pkg === active.pkg && samePackages(before, next)
        && sameList(before.entries, next.entries, (a, b) => a.card === active.card ? b.card === a.card : sameEntry(a, b)),
      'WORKSPACE_HISTORY_SCOPE_CHANGED');
      const reached = expectedPath ? JSON.stringify(next.active.output.navigation_path) === JSON.stringify(expectedPath)
        : !sameEntry(active, next.active);
      return !next.output.blocked && next.active.output.form_tid && reached;
    }, 'WORKSPACE_HISTORY_UNCONFIRMED');
  }
  if (input.command === 'scroll') {
    const {scroller} = before;
    const left = input.direction === 'left';
    const old = before.output.scroll_left;
    const control = ui.one(ui.all('.x-box-scroller-' + input.direction, before.root));
    need(scroller && control && (left ? old > 0 : old < scroller.scrollWidth - scroller.clientWidth),
      'WORKSPACE_SCROLL_EDGE');
    dispatch(() => { scroller.scrollLeft = old + (left ? -20 : 20); });
    return wait(next => {
      need(sameSnapshot(before, next) && next.scroller === scroller && !next.output.blocked, 'WORKSPACE_TAB_CHANGED');
      return left ? next.output.scroll_left < old : next.output.scroll_left > old;
    }, 'WORKSPACE_SCROLL_UNCONFIRMED');
  }
  const about = input.command === 'about';
  const serviceTab = about ? entry => entry?.output.icon === 'maptree-icon-about'
    && entry.output.form_tid?.endsWith(';About') && !entry.pkg : homeTab;
  const existing = ui.one(before.entries.filter(serviceTab), 'service tab');
  if (existing && existing === before.active) return before;
  const appMenu = 'MF;AppMenuForm';
  const avatar = ui.control(document, 'MF;cntMain;tlbMainToolbar;btnAvatar');
  const menuRoot = avatar.closest('[data-tid="MF"]');
  let menu;
  dispatch(() => avatar.click());
  const menuOpen = await wait(next => {
    need(sameSnapshot(before, next), 'WORKSPACE_TAB_CHANGED');
    menu = ui.one(ui.exact(appMenu));
    return !!menu;
  }, 'WORKSPACE_APP_MENU_UNAVAILABLE');
  const fresh = state.read();
  const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: menu});
  const backdrop = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
  need(!overlays.foreignDialogs.length && !state.withoutRecentCleanMask(fresh.active, overlays.blockingMasks).length
    && backdrop.length <= 1 && backdrop.every(mask => isMainBackdrop(mask, menuRoot)
      && menu.parentElement?.closest('[data-tid]') === menuRoot)
    && overlays.menus.every(element => menu.contains(element))
    && ui.one(ui.exact(appMenu)) === menu && menuOpen.active?.form === fresh.active?.form
    && sameSnapshot(menuOpen, fresh), 'WORKSPACE_APP_MENU_BLOCKED');
  ui.control(menu, appMenu + (about ? ';btnAbout' : ';btnHomePage'), about ? 'О программе' : 'Начало').click();
  let createdHome;
  return wait(next => {
    need(samePackages(before, next) && sameList(before.entries,
      next.entries.filter(entry => before.entries.some(old => old.card === entry.card)), sameEntry),
    'WORKSPACE_TAB_CHANGED');
    const added = next.entries.filter(entry => !before.entries.some(old => old.card === entry.card));
    const [created] = added;
    need(added.length <= (existing ? 0 : 1) && (!createdHome || (
      created?.card === createdHome.card && created.tab === createdHome.tab && created.el === createdHome.el
      && created.output.tab_tid === createdHome.output.tab_tid && (!createdHome.output.active || next.active === created)
    )), 'WORKSPACE_TAB_CHANGED');
    if (!about && created) {
      createdHome = created;
      // Studio activates the Home card before rendering its icon and form.
      if (next.active === created && !created.pkg && created.output.icon === null && created.output.form_tid === null
        && created.el.querySelectorAll('.x-tab-icon-el.icon-tab').length === 1) return false;
    }
    need(added.every(serviceTab), 'WORKSPACE_TAB_CHANGED');
    if (!sameEntry(next.active, before.active)) {
      need(serviceTab(next.active) && (existing ? sameEntry(existing, next.active) : next.active === added[0]),
        'WORKSPACE_TAB_CHANGED');
    }
    return !next.output.blocked && !ui.visible(menu) && serviceTab(next.active);
  }, 'WORKSPACE_SERVICE_TAB_UNCONFIRMED');
}
