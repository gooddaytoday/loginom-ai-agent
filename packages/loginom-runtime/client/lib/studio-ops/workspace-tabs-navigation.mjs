export async function navigateWorkspaceTabs(ctx) {
  const {ui, input, before, state, wait, dispatch, sameSnapshot, sameEntry, sameList, samePackages} = ctx;
  const {need} = ui;
  const homeTab = entry => entry?.output.icon === 'maptree-icon-homepage'
    && entry.output.form_tid?.endsWith(';HomePage') && !entry.pkg;
  const surfaceQuiet = (root, control) => {
    let backdrop;
    return (next, surface, shown, roots, code) => {
      need((!root || ui.visible(root)) && control.closest('[data-tid="MF"]') === root
        && (!shown || (surface.parentElement?.closest('[data-tid]') ?? null) === root), code);
      const overlays = ui.classifyOverlays({prep: state.prep, expectedModal: shown ? surface : null});
      const backdrops = overlays.masks.filter(mask => !overlays.blockingMasks.includes(mask));
      need(!overlays.foreignDialogs.length && overlays.menus.every(element => shown && surface.contains(element))
        && backdrops.length <= 1 && backdrops.every(mask => state.isMainBackdrop(mask)
          && (!backdrop || backdrop === mask)), code);
      backdrop ??= backdrops[0];
      const remaining = overlays.blockingMasks.filter(mask => mask !== backdrop || !state.isMainBackdrop(mask));
      const masks = state.withoutRecentCleanMask(next.active, remaining);
      const ready = state.readyAfterMask(masks, roots, code);
      return ready && (shown || !overlays.masks.includes(backdrop));
    };
  };
  const serviceCandidate = (entry, icon, suffix) => !entry.pkg
    && (entry.output.icon === null || entry.output.icon === icon)
    && (entry.output.form_tid === null || entry.output.form_tid === entry.output.card_tid + suffix)
    && (!!entry.output.icon || !!entry.output.form_tid || entry.el.querySelectorAll('.x-tab-icon-el.icon-tab').length === 1);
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
    need(ui.visible(root), 'WORKSPACE_PACKAGE_LIST_ROUTE_UNAVAILABLE');
    const findPanel = () => ui.one(ui.exact(panelTid));
    const scope = 'WORKSPACE_NAVIGATOR_SCOPE_CHANGED';
    const routeUnavailable = 'WORKSPACE_PACKAGE_LIST_ROUTE_UNAVAILABLE';
    const quiet = surfaceQuiet(root, toggle);
    const inScope = next => sameSnapshot(before, next);
    let panel;
    const panelNow = code => {
      const current = findPanel();
      need(!current || (current.matches('.x-layer') && (!panel || panel === current)), code);
      return current;
    };
    dispatch(() => toggle.click());
    await wait(next => {
      need(inScope(next), panel ? routeUnavailable : scope);
      const current = panelNow(routeUnavailable);
      need(!panel || panel === current, routeUnavailable);
      panel ??= current;
      return quiet(next, panel, !!current, state.maskRoots(), routeUnavailable) && !!current;
    }, () => panel ? routeUnavailable : 'WORKSPACE_NAVIGATOR_UNAVAILABLE');
    const readyLink = (next, expected) => {
      need(inScope(next) && panelNow(routeUnavailable) === panel, routeUnavailable);
      if (!quiet(next, panel, true, state.maskRoots(), routeUnavailable)) return null;
      const tree = ui.inside(panel, panelTid + ';tree');
      const link = ui.inside(tree, panelTid + ';colNavigation_Сервер>Пакеты;TreeText');
      const ready = link && ui.text(link) === 'Пакеты' && ui.hitPoint(link) ? link : null;
      need(!expected || ready === expected, routeUnavailable);
      return ready;
    };
    let link;
    await wait(next => (link = readyLink(next)), routeUnavailable);
    await wait(next => {
      if (!readyLink(next, link)) return false;
      if (input.modifier === 'ctrl') link.dispatchEvent(new MouseEvent('click', {
        ctrlKey: true, bubbles: true, cancelable: true,
      }));
      else link.click();
      return true;
    }, routeUnavailable);

    let panelHidden = false;
    const activePanel = () => {
      const shown = !!panelNow(scope);
      need(!shown || !panelHidden, scope);
      panelHidden ||= !shown;
      return shown;
    };
    const trackCreated = state.trackNewCard(scope);
    const beforeWithoutHome = before.entries.filter(entry => !homeTab(entry));
    const reached = await wait(next => {
      const survivors = next.entries.filter(entry => beforeWithoutHome.some(old => old.card === entry.card));
      const keptHome = next.entries.filter(homeTab).filter(entry => before.entries.some(old => old.card === entry.card));
      const added = next.entries.filter(entry => !survivors.includes(entry) && !keptHome.includes(entry));
      const [created] = added;
      const target = existing ? next.entries.find(entry => sameEntry(existing, entry)) : created;
      const atTarget = !!target && next.active === target;
      const shown = activePanel();
      need(next.root === before.root && samePackages(before, next) && sameList(beforeWithoutHome, survivors, sameEntry)
        && keptHome.every(entry => before.entries.some(old => sameEntry(old, entry)))
        && added.length <= (existing ? 0 : 1)
        && (!created || serviceCandidate(created, 'maptree-icon-packages', ';PackagesListForm'))
        && (atTarget || sameEntry(next.active, before.active) && (!before.grid || next.grid?.grid === before.grid.grid))
        && (next.hash === before.hash || atTarget && !next.hash), scope);
      trackCreated(created);
      if (!quiet(next, panel, shown, state.maskRoots(before.active, target), scope)) return false;
      return atTarget && isList(target) && next.grid?.kind === 'packages';
    }, 'WORKSPACE_PACKAGE_LIST_UNCONFIRMED');
    const closeReady = next => {
      need(sameSnapshot(reached, next), scope);
      const shown = activePanel();
      return quiet(next, panel, shown, state.maskRoots(reached.active), scope);
    };
    const closeCode = 'WORKSPACE_NAVIGATOR_CLOSE_UNCONFIRMED';
    let clickedClose = false;
    const closeFrom = await wait(next => {
      if (!closeReady(next)) return false;
      if (panelHidden) return true;
      need(ui.control(document, 'MF;cntMain;tlbMainToolbar;btnNavigator') === toggle, scope);
      toggle.click();
      clickedClose = true;
      return true;
    }, closeCode);
    if (!clickedClose) return closeFrom;
    return wait(next => closeReady(next) && panelHidden, closeCode);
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
      const code = 'WORKSPACE_TAB_CHANGED';
      const selected = sameEntry(target, next.active);
      need(next.root === before.root && samePackages(before, next) && sameList(before.entries, next.entries, sameEntry)
        && (sameEntry(active, next.active) || selected) && (next.hash === before.hash || selected && !next.hash), code);
      return state.quiet(next, state.maskRoots(active, target), code) && selected;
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
    const scope = 'WORKSPACE_PARENT_SCOPE_CHANGED';
    const trackCreated = state.trackNewCard(scope);
    const ancestors = active.chain.slice(1);
    sendKey(diagram, 'Backspace', 8, true);
    return wait(next => {
      const target = existing && next.entries.find(tab => state.sameCard(existing, tab));
      const sameParent = target && target.pkg === active.pkg && (!target.node || ancestors.includes(target.node))
        && (!target.output.form_tid || target.output.form_tid === target.output.card_tid + ';ModelForm');
      const matches = (entry, tab) => entry === existing && tab === target ? sameParent : sameEntry(entry, tab);
      const removed = before.entries.filter(entry => !next.entries.some(tab => matches(entry, tab)));
      const added = next.entries.filter(tab => !before.entries.some(entry => matches(entry, tab)));
      const [created] = added;
      const atParent = next.active?.pkg === active.pkg && ancestors.includes(next.active.node);
      need(next.root === before.root && samePackages(before, next)
        && sameList(before.entries.filter(entry => !removed.includes(entry)),
          next.entries.filter(entry => !added.includes(entry)), matches)
        && removed.length <= (existing ? 0 : 1) && removed.every(homeTab)
        && added.length <= (existing ? 0 : 1) && (!created || (
          !before.entries.some(entry => entry.card === created.card)
          && (!created.node || ancestors.includes(created.node)) && (!created.pkg || created.pkg === active.pkg)
          && (!created.output.form_tid || created.output.form_tid === created.output.card_tid + ';ModelForm')
          && (!created.output.icon || created.output.icon === 'maptree-icon-workflow')))
        && (sameEntry(next.active, active) || (existing ? next.active === target : next.active === created))
        && (next.hash === before.hash || atParent && !next.hash), scope);
      trackCreated(created);
      return state.quiet(next, state.maskRoots(active, target ?? created), scope)
        && atParent && next.active.output.form_tid?.endsWith(';ModelForm');
    }, 'WORKSPACE_PARENT_UNCONFIRMED');
  }
  if (input.command === 'history' || input.command === 'breadcrumb') {
    const active = before.active;
    need(active && active.output.navigation_path.length, 'WORKSPACE_HISTORY_UNAVAILABLE');
    const card = active.card.el.dom;
    const prefix = active.output.card_tid;
    const relativeCrumbs = (path, cardTid) => path.map(c => ({rel: c.tid.slice(cardTid.length), label: c.label}));
    let expectedPath;
    let dedupTarget;
    let button;
    if (input.command === 'breadcrumb') {
      const path = active.output.navigation_path;
      const index = path.findIndex(crumb => crumb.tid === input.crumb_tid);
      need(index >= 0 && index < path.length - 1, 'WORKSPACE_BREADCRUMB_UNAVAILABLE');
      button = ui.control(card, input.crumb_tid);
      expectedPath = path.slice(0, index + 1);
      const expectedRel = JSON.stringify(relativeCrumbs(expectedPath, prefix));
      const matches = before.entries.filter(entry => entry !== active
        && (entry.pkg === active.pkg || !entry.pkg && expectedPath.length <= 2)
        && JSON.stringify(relativeCrumbs(entry.output.navigation_path, entry.output.card_tid)) === expectedRel);
      dedupTarget = matches.length === 1 ? matches[0] : null;
    } else {
      const bar = ui.inside(card, prefix + ';NavigationBar');
      button = ui.inside(bar, prefix + ';' + input.direction);
      const control = ui.native(button);
      need(button && control && !control.isDisabled?.() && control.disabled !== true && !button.disabled
        && !button.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'),
      'WORKSPACE_HISTORY_UNAVAILABLE');
    }
    const survivors = before.entries.filter(entry => entry !== active);
    dispatch(() => button.click());
    return wait(next => {
      const code = 'WORKSPACE_HISTORY_SCOPE_CHANGED';
      const inPlace = state.sameCard(active, next.active)
        && (!next.active.pkg || !active.pkg || next.active.pkg === active.pkg)
        && sameList(before.entries, next.entries, (a, b) => a === active ? b === next.active : sameEntry(a, b));
      const dedup = state.sameCard(dedupTarget, next.active);
      const dedupClosed = dedup && sameList(survivors, next.entries, sameEntry);
      const dedupClosing = dedup && sameList(before.entries, next.entries,
        (a, b) => a === active ? state.sameCard(a, b) : sameEntry(a, b));
      need(next.root === before.root && samePackages(before, next) && (next.hash === before.hash || !next.hash)
        && (inPlace || dedupClosed || dedupClosing), code);
      const targetPrefix = inPlace ? prefix : dedupTarget.output.card_tid;
      const formTid = next.active.output.form_tid;
      const validForm = !!formTid && formTid.startsWith(targetPrefix + ';') && !formTid.includes(';WizrdMCF');
      const quiet = state.quiet(next, state.maskRoots(active, next.active), code);
      need(validForm || formTid === null && !quiet, code);
      if (!quiet || !validForm) return false;
      if (!inPlace) return dedupClosed && sameEntry(dedupTarget, next.active);
      const reached = expectedPath ? JSON.stringify(next.active.output.navigation_path) === JSON.stringify(expectedPath)
        : !sameEntry(active, {...next.active, form: active.form});
      return reached;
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
      const code = 'WORKSPACE_TAB_CHANGED';
      need(sameSnapshot(before, next) && next.scroller === scroller, code);
      if (!state.quiet(next, state.maskRoots(), code)) return false;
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
  const quiet = surfaceQuiet(menuRoot, avatar);
  const menuCode = 'WORKSPACE_APP_MENU_BLOCKED';
  const buttonTid = appMenu + (about ? ';btnAbout' : ';btnHomePage');
  const label = about ? 'О программе' : 'Начало';
  let menu;
  const readyChoice = next => {
    const currentMenu = ui.one(ui.exact(appMenu));
    need(sameSnapshot(before, next) && (!menu || menu === currentMenu), menuCode);
    menu ??= currentMenu;
    if (!quiet(next, menu, !!currentMenu, state.maskRoots(), menuCode) || !currentMenu || !ui.inside(menu, buttonTid)) return null;
    return ui.control(menu, buttonTid, label);
  };
  dispatch(() => avatar.click());
  let choice;
  await wait(next => (choice = readyChoice(next)), 'WORKSPACE_APP_MENU_UNAVAILABLE');
  await wait(next => {
    const current = readyChoice(next);
    if (!current) return false;
    need(current === choice, menuCode);
    choice.click();
    return true;
  }, 'WORKSPACE_APP_MENU_UNAVAILABLE');

  const code = 'WORKSPACE_TAB_CHANGED';
  const trackCreated = state.trackNewCard(code);
  const icon = about ? 'maptree-icon-about' : 'maptree-icon-homepage';
  const suffix = about ? ';About' : ';HomePage';
  const optionalHome = about && !existing ? before.entries.filter(homeTab) : [];
  const required = before.entries.filter(entry => !optionalHome.includes(entry));
  return wait(next => {
    const survivors = next.entries.filter(entry => required.some(old => old.card === entry.card));
    const keptHome = next.entries.filter(entry => optionalHome.some(old => old.card === entry.card));
    const added = next.entries.filter(entry => !survivors.includes(entry) && !keptHome.includes(entry));
    const [created] = added;
    const target = existing ? next.entries.find(entry => sameEntry(existing, entry)) : created;
    const atTarget = !!target && next.active === target;
    const currentMenu = ui.one(ui.exact(appMenu));
    need(next.root === before.root && samePackages(before, next) && sameList(required, survivors, sameEntry)
      && keptHome.every(entry => optionalHome.some(old => sameEntry(old, entry)))
      && added.length <= (existing ? 0 : 1) && (!created || serviceCandidate(created, icon, suffix))
      && (sameEntry(next.active, before.active) || atTarget) && (!currentMenu || currentMenu === menu)
      && (next.hash === before.hash || atTarget && !next.hash), code);
    trackCreated(created);
    if (!quiet(next, menu, !!currentMenu, state.maskRoots(before.active, target), menuCode)) return false;
    return !currentMenu && atTarget && serviceTab(target);
  }, 'WORKSPACE_SERVICE_TAB_UNCONFIRMED');
}
