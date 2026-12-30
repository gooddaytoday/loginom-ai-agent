export async function reportsSurface(rt, {task, step, path, name, before, open, toggle}) {
  const {action, members} = task.parameters;
  const {all, exact, inside, one, native, visible, hitPoint, need, requireSession, classifyOverlays, text} = rt;
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const tail = (root, suffix) => one(all('[data-tid]', root).filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const nodeClass = node => node?.activeNodeCls ?? node?.constructor?.name;
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const clear = () => !classifyOverlays().hasBlockingOverlay;
  const hasScenarioCanvas = (app, model, prefix) =>
    model instanceof app.ModelForm && Boolean(one(exact(prefix + ';ModelForm;cmpDiagram')));
  const navigatorState = overlays => {
    const button = one(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
    const pressed = native(button)?.pressed;
    const panel = one(exact('MF;MapTreeForm'));
    const tree = one(exact('MF;MapTreeForm;tree'));
    if (pressed === false && !panel && !tree && !overlays.hasBlockingOverlay)
      return {button, open: false};

    const component = native(panel);
    const [mask] = overlays.blockingMasks;
    // The active component can be a QuickTip while the panel still owns this mask.
    if (pressed === true && tree && panel?.contains(tree) && component?.$className === 'bg.app.view.MapTreeForm'
      && !overlays.foreignDialogs.length && !overlays.menus.length && overlays.blockingMasks.length === 1
      && mask === component.zIndexManager?.mask?.dom
      && mask.matches('div.x-mask.x-border-box:not(.x-mask-msg):not(.bg-mask-message)')
      && mask.getAttribute('data-tid') === null && !text(mask)
      && mask.parentElement === panel.parentElement && mask.parentElement === document.body && tid(document.body) === 'MF')
      return {button, open: true};
    return null;
  };
  const prep = globalThis.__loginomDockPreparationV1;
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const binding = prepared?.reportsGroupsBinding;
  if (step === 'bind') {
    const session = requireSession({writable: task.writable});
    const {app, controller, model, prefix} = session;
    if (!hasScenarioCanvas(app, model, prefix)
      || !app.TabForm || !(controller instanceof app.TabForm)
      || typeof controller.SetNode !== 'function' || controller.SetNode !== app.TabForm.prototype.SetNode) return null;
    const overlays = classifyOverlays();
    const navigatorOpen = overlays.hasBlockingOverlay && navigatorState(overlays)?.open === true;
    if (overlays.hasBlockingOverlay && !navigatorOpen) return null;
    prepared.reportsGroupsBinding = {id: task.operationId, session, root: null};
    return {navigatorOpen};
  }
  need(binding?.id === task.operationId, 'The Reports navigation binding expired. Prepare the scenario again.');
  const {session} = binding;
  const {app, main, pkg, workflow, card, controller, conn, owner, tab, prefix} = session;
  const active = controller.Node?.data?.node;
  const actualPath = [];
  let ancestor = active;
  const visited = new Set();
  while (nodeClass(ancestor) === 'ReportsGroupTreeNode' && !visited.has(ancestor)) {
    visited.add(ancestor);
    const label = ancestor.FDisplayName ?? ancestor.DisplayName;
    if (typeof label !== 'string' || !label.trim()) break;
    actualPath.unshift(label);
    ancestor = ancestor.ParentNode;
  }

  if (active === workflow) {
    const current = requireSession({writable: task.writable});
    need(current.card === card && current.controller === controller && current.workflow === workflow
      && current.pkg === pkg && current.tab === tab && current.owner === owner,
      'The original scenario, package or tab changed. Prepare the scenario again.');
  } else {
    // Reports is a sibling of the workflow. Preserve the shared guard's identity
    // checks using the original in-page objects and the exact Reports root.
    const pkgFile = pkg.PackageFileName;
    const packagePath = pkgFile ? '/' + String(pkgFile).replaceAll('\\', '/').replace(/^\/+/, '') : null;
    need(ancestor === binding.root && ancestor?.ParentNode === pkg
      && Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
      && prep === session.prep && prep.document === document && prep.id === task.documentId
      && prepared === session.prepare && prepared.phase === 'verified' && prepared.stepSession === owner
      && prepared.workflowId === task.workflowRef.workflow_id
      && (prepared.nodeTargetWorkflowNode ?? prepared.stepWorkflowNode) === workflow
      && JSON.parse(prepared.request).session === task.sessionId
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && globalThis.bg?.app === app && app.Version === task.build && app.Application.FInstance.FMainForm === main
      && main.FReconnecting !== true && main.FMapTree.FServerConnection === conn && conn.Connected === true
      && conn.UserName === task.account && owner.account === task.account && owner.connection === conn
      && conn.Session && conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote
      && conn.FSession === owner.local && (!task.writable || pkg.ReadOnly === false) && packagePath === task.packagePath
      && (prepared.boundPackagePath === undefined || packagePath === prepared.boundPackagePath)
      && prepared.packageNode === pkg && prepared.tab === tab && one(exact(task.workflowRef.tab_tid)) === tab
      && tab.classList.contains('x-tab-active') && main.Items.Workspace.getActiveTab() === card
      && card.Controller === controller && card.tab?.el?.dom === tab,
    'The original Reports tab, package or session changed. Inspect the prepared scenario before retrying.');
  }

  const model = controller.FController;
  const form = model?.FView?.el?.dom;
  const onReports = ancestor === binding.root && binding.root && model?.constructor?.name === 'ReportsForm'
    && visible(form) && tid(form) === prefix + ';ReportsForm';
  if (step === 'scenario')
    return active === workflow && clear() && hasScenarioCanvas(app, model, prefix);
  if (step === 'navigator') {
    const state = active === workflow && hasScenarioCanvas(app, model, prefix) && navigatorState(classifyOverlays());
    if (!toggle) return state?.open === open;
    const button = state?.button;
    need(state && state.open !== open && native(button)?.isDisabled?.() !== true && hitPoint(button),
      'Cannot safely toggle the Navigator. Check the original scenario, toolbar button and any blocking overlay.');
    button.click();
    return true;
  }
  if (step === 'open_root') {
    if (active !== workflow || !clear()) return null;
    const parent = main.FMapStore?.GetNodeByRef?.(pkg);
    if (!parent) return null;
    need(parent.data?.node === pkg, 'The Studio map store returned a different package. Prepare the scenario again.');
    const reportsRecord = () => one((parent.childNodes ?? []).filter(({data}) =>
      nodeClass(data?.node) === 'ReportsTreeNode' && data.node.ParentNode === pkg), 'package Reports root');
    let record = reportsRecord();
    if (!record && parent.isExpanded?.() === false && !binding.expanded && typeof parent.expandAsync === 'function') {
      binding.expanded = true;
      await parent.expandAsync();
      const current = requireSession({writable: task.writable});
      need(current.controller === controller && current.card === card && current.pkg === pkg,
        'The Reports navigation owner changed.');
      if (!clear()) return null;
      record = reportsRecord();
    }
    if (!record) return null;
    binding.root = record.data.node;
    const tabRecord = controller.FMapStore?.GetNodeByRef(binding.root);
    await controller.SetNode(tabRecord?.data?.node === binding.root ? tabRecord : record);
    return true;
  }
  if (step === 'return_scenario') {
    if (!onReports || !clear()) return null;
    const record = controller.FMapStore?.GetNodeByRef(workflow);
    if (record?.data?.node !== workflow) return null;
    await controller.SetNode(record);
    return true;
  }
  if (!onReports || !same(actualPath, path)) return null;
  if (step === 'write_conflict') {
    return Boolean(binding.seenNotices && all('.bg-notify-msg-text').some(notice =>
      !binding.seenNotices.has(notice) && /уже существует в этой группе/i.test(text(notice))));
  }
  let dialog;
  if (step === 'prompt_ok' || step === 'prompt_cancel') {
    const {dialogs} = classifyOverlays();
    if (step === 'prompt_cancel' && !dialogs.length) return {closed: true};
    if (binding.promptOwner !== model || dialogs.length !== 1) return null;
    [dialog] = dialogs;
    if (text(inside(dialog, 'msgbox;p.h;p.t')) !== 'Создание группы'
      || classifyOverlays({expectedModal: dialog, ownedWizard: form}).hasBlockingOverlay) return null;
    if (binding.prompt && binding.prompt !== dialog) return null;
    binding.prompt = dialog;
    if (step === 'prompt_cancel') return hitPoint(inside(dialog, 'msgbox;tlb;cancel'));
  } else if (!clear()) return null;

  const views = tail(form, 'cntViews');
  const container = views && tail(views, 'cntViewCard');
  if (!container || !model.FReportCards || !model.FGroupCards) return null;
  const cards = [];
  const cardKind = el => {
    const match = /(?:^|;)Report(Group|Analytic)Card(?:-\d+)?$/.exec(tid(el));
    return match && (match[1] === 'Group' ? 'group' : 'report');
  };
  const rendered = new Set(all('[data-tid]', container).filter(cardKind));
  for (const [kind, entries] of [['group', model.FGroupCards], ['report', model.FReportCards]]) {
    for (const entry of Object.values(entries)) {
      const el = entry.FView?.el?.dom;
      if (!rendered.delete(el) || cardKind(el) !== kind
        || el.classList.contains('bg-reports-form-group') !== (kind === 'group')) return null;
      const title = tail(el, 'dspViewerDisplayName');
      if (!title || typeof entry.FDisplayName !== 'string'
        || title.textContent.trim() !== entry.FDisplayName.trim()) return null;
      cards.push({kind, name: entry.FDisplayName, el});
    }
  }
  if (rendered.size) return null;
  const rows = cards.map(({kind, name}) => ({kind, name}));
  if (step === 'inventory') return rows;
  const pointFor = (el, options) => {
    el.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
    const center = hitPoint(el, options);
    if (!center) return null;
    const rect = el.getBoundingClientRect();
    const info = tail(el, 'cntInfo');
    const safeBody = point => {
      const hit = document.elementFromPoint(point.x, point.y);
      return hit && el.contains(hit) && !info?.contains(hit)
        && !hit.closest('button,a,input,[role="button"]');
    };
    const upper = {...center, x: rect.x + rect.width / 4, y: rect.y + rect.height / 4};
    if (safeBody(upper)) return upper;
    return safeBody(center) ? center : null;
  };
  if (step === 'enter_group') {
    const card = one(cards.filter(card => card.kind === 'group' && card.name === name), 'direct group');
    return card ? pointFor(card.el, {double: true}) : {missing: true};
  }

  if (rows.some(card => card.name === name))
    throw Error('The group name is already occupied under this parent. Choose a free name.');
  if (!same(rows, before))
    throw Error('The parent composition changed. Read the parent and select the direct cards again.');
  if (action === 'group') {
    const wanted = new Set(members.map(member => {
      const match = cards.filter(card => card.kind === member.kind && card.name === member.name);
      need(match.length === 1,
        'A requested direct card is missing or ambiguous. Read the parent and supply unique names and kinds.');
      const [card] = match;
      need(!card.el.disabled && !native(card.el)?.isDisabled?.()
        && !card.el.closest('.x-item-disabled,[aria-disabled="true"]'),
      'A requested direct card is disabled. Choose selectable cards under the same parent.');
      return card;
    }));
    const mismatch = cards.filter(card => card.el.classList.contains('bg-visualizers-card-selected') !== wanted.has(card));
    if (step === 'select_next') {
      const point = mismatch.length ? pointFor(mismatch[0].el) : null;
      return mismatch.length && !point ? null : {point, remaining: mismatch.length};
    }
    need(!mismatch.length, 'Studio selection differs from members. Read the parent and select the direct cards again.');
  }
  if (step === 'open_prompt') {
    const button = tail(form, action === 'group' ? 'btnGrouping' : 'btnAddGroup');
    const component = native(button);
    if (!component || component.isDisabled?.() || !hitPoint(button))
      throw Error('The requested group command is unavailable. Check the writable package and exact selection.');
    binding.promptOwner = model;
    button.click();
    return true;
  }
  if (step === 'prompt_ok') {
    const field = inside(dialog, 'msgbox;cnt;cnt;txt');
    const input = field && one(all('input', field));
    const editor = native(field);
    if (!input || input.disabled || typeof editor?.setValue !== 'function') return null;
    editor.setValue(name);
    if (editor.getValue?.() !== name || input.value !== name)
      throw Error('Studio changed the entered name. Choose a name the prompt can preserve exactly.');
    const point = hitPoint(inside(dialog, 'msgbox;tlb;ok'));
    if (point) binding.seenNotices = new Set(all('.bg-notify-msg-text'));
    return point;
  }
  return null;
}

export function reportsComposition(rows) {
  return rows.map(({kind, name}) => JSON.stringify([kind, name])).sort().join('\n');
}

export async function runReports(page, task, runtime, poll, evaluate, surface, receipt, composition) {
  const {document_id, workflow_id, group_path, action, name, members: requested = []} = task.parameters;
  const actionKey = task.actionKey;
  const read = (step, args) => evaluate(page, task, runtime, surface, {task, step, ...args});
  const wait = (step, args, label, cleanup = false) => poll(page,
    Math.min(task.deadline - (cleanup ? 0 : 5000), Date.now() + 4500),
    () => read(step, args), {label});
  const waitNavigator = (open, cleanup = false) => wait('navigator', {open},
    open ? 'the Navigator to reopen on the original scenario' : 'the Navigator to close and clear its mask', cleanup);
  let restoreNavigator = false;
  let attemptedNavigation = false;
  const atComposition = (path, expected, label) => poll(page,
    Math.min(task.deadline - 5000, Date.now() + 4500), async () => {
      const current = await read('inventory', {path});
      return current && composition(current) === composition(expected) ? current : null;
    }, {label});
  let cleanupComplete = true;
  let effectPossible = false;
  let promptOpened = false;
  let cards;
  let members;
  let message;
  try {
    const prepared = await wait('bind', {}, 'the prepared scenario without a foreign mask, loading indicator, dialog or menu');
    restoreNavigator = prepared.navigatorOpen;
    if (restoreNavigator) {
      await read('navigator', {open: false, toggle: true});
      await waitNavigator(false);
    }
    attemptedNavigation = true;
    await wait('open_root', {}, 'the prepared package’s Reports root in the Studio map store');
    const path = [];
    for (const name of group_path) {
      const point = await wait('enter_group', {path, name}, 'a visible, direct group');
      if (point.missing) throw Error('A path segment is missing. Read its parent and supply a complete Reports group path.');
      await page.mouse.click(point.x, point.y, {clickCount: 2});
      path.push(name);
    }
    cards = await wait('inventory', {path}, 'complete cards at the requested Reports path');
    if (action) {
      const args = {path, name, before: cards};
      if (action === 'group') {
        let selection = await wait('select_next', args, 'the exact direct selection');
        while (selection.remaining) {
          await page.keyboard.down('Control');
          try {
            await page.mouse.click(selection.point.x, selection.point.y);
          } finally {
            await page.keyboard.up('Control');
          }
          const remaining = selection.remaining - 1;
          selection = await poll(page, Math.min(task.deadline - 5000, Date.now() + 1500), async () => {
            const next = await read('select_next', args);
            return next?.remaining === remaining ? next : null;
          }, {label: 'Studio to reflect the requested selection'});
        }
      }
      promptOpened = true;
      await wait('open_prompt', args, 'the report group command');
      const ok = await wait('prompt_ok', args, 'the owned Create Group prompt');
      effectPossible = true;
      await page.mouse.click(ok.x, ok.y);
      const neighbors = cards.filter(card => !requested.some(member => member.kind === card.kind && member.name === card.name));
      const expected = composition([...neighbors, {kind: 'group', name}]);
      const previous = composition(cards);
      let conflict = false;
      const parent = await poll(page, Math.min(task.deadline - 5000, Date.now() + 4500), async () => {
        conflict ||= await read('write_conflict', {path}) === true;
        const current = await read('inventory', {path});
        if (!current) return null;
        const observed = composition(current);
        if (conflict && observed === previous) return {refused: true};
        return observed === expected ? {cards: current} : null;
      }, {label: 'the updated parent composition'});
      if (parent.refused) {
        effectPossible = false;
        throw Error('Studio rejected the occupied group name. Choose a free name in this parent.');
      }
      cards = parent.cards;
      const point = await wait('enter_group', {path, name}, 'the new group card');
      if (point.missing) throw Error('The new group disappeared before verification.');
      await page.mouse.click(point.x, point.y, {clickCount: 2});
      members = await atComposition([...path, name], requested, 'the new group composition');
    }
  } catch (error) {
    message = error.message;
  } finally {
    if (attemptedNavigation || restoreNavigator) {
      try {
        if (attemptedNavigation) {
          if (promptOpened && !effectPossible) {
            const cancel = await wait('prompt_cancel', {path: group_path}, 'the owned prompt or its closure', true);
            if (!cancel.closed) await page.mouse.click(cancel.x, cancel.y);
          }
          if (!await read('scenario')) await wait('return_scenario', {}, 'return to the prepared scenario', true);
          await wait('scenario', {}, 'the original scenario and canvas', true);
        }
        if (restoreNavigator) {
          if (!attemptedNavigation) await waitNavigator(false, true);
          await read('navigator', {open: true, toggle: true});
          await waitNavigator(true, true);
        }
      } catch (error) {
        cleanupComplete = false;
        message = [message, error.message].filter(Boolean).join(' ');
      }
    }
  }
  if (message) return receipt(task, {
    actionKey, status: effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED',
    code: effectPossible ? 'REPORTS_GROUPS_UNCONFIRMED' : 'NOT_APPLIED',
    effectPossible, cleanupComplete,
    message: message + (effectPossible
      ? ' Inspect the original operation and both groups before any further write.'
      : ' Check the original scenario and exact Reports path before retrying.'),
  });
  return receipt(task, {
    actionKey, status: 'SUCCEEDED', effectPossible,
    output: {document_id, workflow_id, group_path, cards, returned_to_scenario: true,
      ...(action ? {action, name, members} : {})},
  });
}
