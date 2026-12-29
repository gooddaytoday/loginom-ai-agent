export async function* workspaceTabsInStudio(ui, task, createState, parseShareUrl, sharePatterns, closeTab, navigate, homeAction, readGrid, activatePackage) {
  const {need} = ui;
  const input = task.parameters;
  let effectPossible = false;
  const sameEntry = (a, b) => a?.card === b?.card && a?.tab === b?.tab && a?.el === b?.el
    && a?.cardEl === b?.cardEl && a?.output.tab_tid === b?.output.tab_tid
    && a?.node === b?.node && a?.pkg === b?.pkg
    && a?.output.package_path === b?.output.package_path
    && JSON.stringify(a?.output.navigation_path) === JSON.stringify(b?.output.navigation_path);
  const sameList = (a, b, same) => a.length === b.length && a.every((value, i) => same(value, b[i]));
  const samePackages = (a, b) => sameList(a.packages, b.packages, (x, y) => x === y)
    && JSON.stringify(a.output.packages) === JSON.stringify(b.output.packages);
  const sameTabs = (a, b) => a.root === b.root && sameList(a.entries, b.entries, sameEntry);
  const sameWorkspace = (a, b) => sameTabs(a, b) && samePackages(a, b) && sameEntry(a.active, b.active)
    && a.hash === b.hash && a.output.document_title === b.output.document_title;
  const sameGrid = (a, b) => a?.grid === b?.grid && sameList(a?.records ?? [], b?.records ?? [], (x, y) => x === y)
    && JSON.stringify(a?.values) === JSON.stringify(b?.values) && JSON.stringify(a?.output) === JSON.stringify(b?.output);
  const sameSnapshot = (a, b) => sameWorkspace(a, b) && sameGrid(a.grid, b.grid);
  const clear = (state, waitingForMask = false) => {
    need(!state.output.blocked || waitingForMask, 'WORKSPACE_UI_BLOCKED');
    need(!ui.all('.mxCellEditor').length, 'WORKSPACE_LABEL_EDIT_ACTIVE');
    need(!document.activeElement?.closest?.('input,textarea,select,[contenteditable="true"]'),
      'WORKSPACE_TEXT_INPUT_ACTIVE');
    need(!state.active || state.active.output.form_tid, 'WORKSPACE_ACTIVE_FORM_UNVERIFIED');
  };
  const routeMatches = async state => {
    if (!/^#packages(?:\/|$)/i.test(state.hash)) return null;
    const target = parseShareUrl(task.origin + state.hash, task.origin, task.account, sharePatterns);
    if (!target || target.package_path !== state.active?.output.package_path) return false;
    const segments = target.target_path ? target.target_path.toLowerCase().split('/') : [];
    const chain = state.active.chain.slice(0, -1).reverse();
    if (chain.length !== segments.length) return false;
    for (const [i, node] of chain.entries()) {
      const names = [await node.GetNodeName?.()].flat();
      if (!names.some(name => typeof name === 'string' && name.toLowerCase() === segments[i])) return false;
    }
    return true;
  };
  try {
    const base = createState(ui, task);
    const read = () => {
      const current = base.read();
      current.grid = readGrid(ui, task, current, base.normalizePath);
      if (current.grid?.kind === 'recent') current.output.recent = current.grid.output;
      if (current.grid?.kind === 'packages') current.output.package_list = current.grid.output;
      return current;
    };
    const state = {...base, read};
    const {prep, source} = state;
    const before = read();
    const beforeRoute = await routeMatches(before);
    need(sameSnapshot(before, read()), 'WORKSPACE_TAB_CHANGED');
    const key = 'workspaceTabsObservation';
    const observed = prep[key];
    let after = before;
    let closeResult;
    let packageListResult;
    let selectedForm;
    if (task.verifyOnly) {
      need(observed?.id === task.operationId && observed.source === source && sameSnapshot(observed.state, before)
        && observed.state.output.blocked === before.output.blocked && observed.receipt.output.route_consistent === beforeRoute,
        'WORKSPACE_TAB_PROOF_UNAVAILABLE');
      return observed.receipt;
    }

    if (input.command !== 'inspect') {
      const unchanged = () => {
        const fresh = read();
        need(sameSnapshot(before, fresh), 'WORKSPACE_TAB_CHANGED');
        clear(fresh);
      };
      const dispatch = (fn) => {
        unchanged();
        effectPossible = true;
        return fn();
      };
      const wait = async (probe, code) => {
        while (true) {
          const next = read();
          if (probe(next)) return next;
          need(Date.now() + 25 < task.deadline, code);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      };
      unchanged();
      need(beforeRoute !== false, 'WORKSPACE_ROUTE_MISMATCH');
      need(observed?.source === source && !observed.state.output.blocked && observed.id === input.observation_id
        && sameSnapshot(observed.state, before), 'WORKSPACE_TAB_OBSERVATION_STALE');
      const target = before.entries.find(entry => entry.output.tab_tid === input.tab_tid);
      if (['home_dialog_cancel', 'home_create_draft', 'home_open_file', 'recent_open', 'recent_remove',
        'package_list_open_cancel'].includes(input.command)) {
        // E020: a failed Ctrl gesture can affect the next Home transition.
        need(!['plain', 'context'].includes(input.modifier) || !prep.workspaceTabsFailedCtrl, 'WORKSPACE_HOME_MODIFIER_UNSETTLED');
        try {
          after = yield* homeAction({ui, input, before, state, wait, dispatch, sameSnapshot, sameWorkspace, sameEntry, sameList});
          if (after.recentOpenRefused) prep.workspaceTabsFailedCtrl = true;
        } catch (error) {
          if (effectPossible && input.modifier === 'ctrl') prep.workspaceTabsFailedCtrl = true;
          throw error;
        }
      } else if (input.command === 'package_list_activate') {
        ({after, packageListResult} = await activatePackage({
          ui, input, before, state, wait, dispatch, sameWorkspace, sameEntry, sameList, samePackages,
        }));
      } else if (['home', 'about', 'scroll', 'history', 'breadcrumb', 'return_parent', 'tab_key', 'packages'].includes(input.command)) {
        after = await navigate({ui, input, before, state, wait, dispatch, sameSnapshot, sameEntry, sameList, samePackages});
      } else {
        need(target && target.output.form_tid && !target.tab.disabled, 'WORKSPACE_TAB_TARGET_UNAVAILABLE');
        if (['close', 'close_package'].includes(input.command)) {
          ({after, closeResult} = await closeTab({ui, input, before, state, target, wait, unchanged, dispatch,
            sameEntry, sameList}));
        } else if (target !== before.active) {
          const returningToModel = before.active?.output.icon === 'maptree-icon-homepage'
            && before.active.output.form_tid?.endsWith(';HomePage') && !before.active.pkg
            && target.pkg && target.output.form_tid === target.output.card_tid + ';ModelForm';
          dispatch(() => target.el.click());
          after = await wait(next => {
            const selected = sameEntry(next.active, target);
            const sameForm = (a, b) => sameEntry(a, b) && a?.form === b?.form
              && a?.output.form_tid === b?.output.form_tid;
            const {blockingMasks, dialogs, menus} = next.overlays;
            const masks = state.withoutRecentCleanMask(next.active, blockingMasks);
            const sameRoute = next.hash === before.hash;
            const exactTarget = selected && sameForm(next.active, target);
            // Studio can briefly mask the active ModelForm root after hiding Home.
            const modelMask = returningToModel && exactTarget && sameRoute
              && !ui.visible(before.active.card.el.dom) && state.isTransitionMask(masks, target.form);
            const waitingForMask = !dialogs.length && !menus.length && (modelMask ||
              sameRoute && (sameForm(next.active, before.active) || exactTarget)
              && !state.readyAfterMask(masks, 'WORKSPACE_UI_BLOCKED'));
            clear(next, waitingForMask);
            need(next.root === before.root && sameList(before.entries, next.entries, sameForm) && samePackages(before, next)
              && (sameForm(next.active, before.active) || exactTarget), 'WORKSPACE_TAB_CHANGED');
            return exactTarget && !waitingForMask;
          }, 'WORKSPACE_TAB_UNCONFIRMED');
          selectedForm = target.form;
        }
      }
    }

    const route = after === before ? beforeRoute : await routeMatches(after);
    const confirmed = read();
    need(sameSnapshot(after, confirmed) && (!effectPossible || (
      !confirmed.output.blocked && confirmed.active?.form === after.active?.form
      && confirmed.active?.output.form_tid === after.active?.output.form_tid)), 'WORKSPACE_TAB_CHANGED');
    if (selectedForm) {
      need(confirmed.active.form === selectedForm
        && confirmed.active.output.form_tid === after.active.output.form_tid, 'WORKSPACE_TAB_CHANGED');
      clear(confirmed);
    }
    need(!effectPossible || route !== false, 'WORKSPACE_ROUTE_MISMATCH');
    if (after.recentOpenRefused) {
      return {status: 'FAILED', effectPossible, cleanupComplete: true, phase: 'verified', code: 'WORKSPACE_RECENT_OPEN_REFUSED'};
    }
    const receipt = {status: 'SUCCEEDED', effectPossible, output: {
      document_id: task.documentId, workflow_id: task.workflowRef.workflow_id ?? null, command: input.command,
      observation_id: task.operationId, ...after.output, route_consistent: route,
      ...(closeResult ? {close_result: closeResult} : {}),
      ...(input.command === 'recent_remove' ? {file_unchanged: true} : {}),
      ...(packageListResult ? {package_list_result: packageListResult} : {}),
    }};
    prep[key] = {id: task.operationId, source, state: after, receipt};
    return receipt;
  } catch (error) {
    return {
      status: effectPossible || task.verifyOnly ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible, cleanupComplete: !effectPossible && !task.verifyOnly,
      code: /^WORKSPACE_/.test(error.message) ? error.message : 'WORKSPACE_TABS_UNCONFIRMED',
    };
  }
}
