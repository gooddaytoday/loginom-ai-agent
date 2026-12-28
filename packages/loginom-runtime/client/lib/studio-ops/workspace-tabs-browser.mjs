export async function workspaceTabsInStudio(ui, task, createState, parseShareUrl, sharePatterns, closeTab, navigate) {
  const {need} = ui;
  const input = task.parameters;
  let effectPossible = false;
  const sameEntry = (a, b) => a?.card === b?.card && a?.tab === b?.tab && a?.el === b?.el
    && a?.node === b?.node && a?.pkg === b?.pkg
    && a?.output.package_path === b?.output.package_path
    && JSON.stringify(a?.output.navigation_path) === JSON.stringify(b?.output.navigation_path);
  const sameList = (a, b, same) => a.length === b.length && a.every((value, i) => same(value, b[i]));
  const samePackages = (a, b) => sameList(a.packages, b.packages, (x, y) => x === y)
    && JSON.stringify(a.output.packages) === JSON.stringify(b.output.packages);
  const sameTabs = (a, b) => a.root === b.root && sameList(a.entries, b.entries, sameEntry);
  const sameSnapshot = (a, b) => sameTabs(a, b) && samePackages(a, b) && sameEntry(a.active, b.active)
    && a.hash === b.hash && a.output.document_title === b.output.document_title;
  const clear = state => {
    need(!state.output.blocked, 'WORKSPACE_UI_BLOCKED');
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
    const state = createState(ui, task);
    const {read, prep, source} = state;
    const before = read();
    const beforeRoute = await routeMatches(before);
    need(sameSnapshot(before, read()), 'WORKSPACE_TAB_CHANGED');
    const key = 'workspaceTabsObservation';
    const observed = prep[key];
    let after = before;
    let closeResult;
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
      if (['home', 'about', 'scroll', 'history', 'breadcrumb', 'return_parent', 'tab_key'].includes(input.command)) {
        after = await navigate({ui, input, before, state, wait, dispatch, sameSnapshot, sameEntry, sameList, samePackages});
      } else {
        need(target && target.output.form_tid && !target.tab.disabled, 'WORKSPACE_TAB_TARGET_UNAVAILABLE');
        if (['close', 'close_package'].includes(input.command)) {
          ({after, closeResult} = await closeTab({ui, input, before, state, target, wait, unchanged, dispatch,
            sameEntry, sameList}));
        } else if (target !== before.active) {
          dispatch(() => target.el.click());
          after = await wait(next => {
            clear(next);
            need(sameTabs(before, next) && samePackages(before, next)
              && (sameEntry(next.active, before.active) || sameEntry(next.active, target)), 'WORKSPACE_TAB_CHANGED');
            return sameEntry(next.active, target);
          }, 'WORKSPACE_TAB_UNCONFIRMED');
        }
      }
    }

    const route = after === before ? beforeRoute : await routeMatches(after);
    const confirmed = read();
    need(sameSnapshot(after, confirmed) && (!effectPossible || !confirmed.output.blocked), 'WORKSPACE_TAB_CHANGED');
    need(!effectPossible || route !== false, 'WORKSPACE_ROUTE_MISMATCH');
    const receipt = {status: 'SUCCEEDED', effectPossible, output: {
      document_id: task.documentId, workflow_id: task.workflowRef.workflow_id ?? null, command: input.command,
      observation_id: task.operationId, ...after.output, route_consistent: route,
      ...(closeResult ? {close_result: closeResult} : {}),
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
