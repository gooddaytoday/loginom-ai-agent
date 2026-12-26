export async function runConnectionDialog(page, task, runtime, poll, _evaluate, bind, receipt,
  bindList, listTask, guid, sensitive, buttonNames, sqliteValue) {
  const args = task.parameters;
  const { action, document_id, workflow_id } = args;
  const inspect = action === 'inspect_new_wizard';
  const warning = action === 'configure_active_warning';
  const trackExposure = warning || args.finish === 'apply';
  let handle, effect = false, clean = true, restoring = false, failure, output, baseline, target;
  let stage = 'prepare', cleanupStage, failedCleanupStage;
  const read = (command, value) => {
    if (restoring) cleanupStage = command;
    return handle.evaluate((dispatch, [name, arg]) => dispatch(name, arg), [command, value]);
  };
  const deadline = () => Math.min(Date.now() + 4500, task.deadline - (restoring ? 0 : 15000));
  const until = (command, value) => {
    if (restoring) cleanupStage = command;
    else stage = command;
    return poll(page, deadline(), () => read(command, value), { label: command });
  };
  const wait = fn => poll(page, deadline(), fn);
  const gesture = async (command, value, { method = 'click', input, arm, changes = false } = {}) => {
    const selector = await until(command, value);
    const locator = page.locator(selector);
    const end = deadline();
    if (method === 'click' || method === 'dblclick') await locator[method]({ trial: true, timeout: end - Date.now() });
    if (await read(command, value) !== selector || Date.now() >= end) throw Error('CONNECTION_DIALOG_CONTROL_CHANGED');
    if (arm && !await read('armDialog', arm)) throw Error('CONNECTION_DIALOG_CONTROL_CHANGED');
    if (changes) effect = true;
    const timeout = () => ({ timeout: Math.max(1, end - Date.now()) });
    if (method === 'fill') {
      await locator.fill(input, timeout());
      await locator.press('Tab', timeout());
    } else if (method === 'press') await locator.press(input, timeout());
    else await locator[method](timeout());
  };
  const navigateModule = async () => {
    if (await read('crumb')) await gesture('crumb');
    else {
      if (await read('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await until('at', 'module');
  };
  const listReady = async () => {
    await until('at', 'list');
    return until('inventory');
  };
  const open = async (via, active = false) => {
    if (!await read('cardRow')) {
      if (trackExposure) await until('prepareExposure');
      await until('exposeCard');
    }
    await gesture('cardRow');
    await until('selectedCard');
    const options = { arm: active ? 'warning' : 'open', changes: active };
    if (via === 'enter') await gesture('cardRow', undefined, { ...options, method: 'press', input: 'Enter' });
    else if (via === 'dblclick') await gesture('cardRow', undefined, { ...options, method: 'dblclick' });
    else await gesture('button', 'btnConfigConnection', options);
  };
  const discard = async (keep = false) => {
    // Studio 7.4.2 can throw reading Items on a mouse close after filtering.
    const close = () => gesture('wizardButton', 'btnClose', { arm: 'close', method: 'press', input: 'Enter' });
    await close();
    if (keep) {
      await gesture('closeAnswer', 'no');
      await until('fieldsPreserved');
      await close();
    }
    if (await wait(async () => await read('closeAnswer', 'yes') ? 'confirm'
      : await read('listQuiet') ? 'closed' : null) === 'confirm') await gesture('closeAnswer', 'yes');
    await listReady();
  };
  const fill = async (name, value) => {
    if (value === undefined || await read('fieldMatches', [name, value])) return;
    await gesture('fieldInput', name, { method: 'fill', input: value });
    await until('fieldMatches', [name, value]);
  };
  const setMode = async mode => {
    if (!mode || await read('fieldMatches', ['mode', mode])) return;
    await gesture('modePicker');
    await gesture('modeOption', mode);
    await until('fieldMatches', ['mode', mode]);
  };
  const foundCard = async () => {
    const card = await until('targetCard');
    await until('bindTarget', card.connection_id);
    return card;
  };
  const restore = async steps => {
    for (const step of steps) {
      try { await step(); }
      catch {
        clean = false;
        failedCleanupStage ??= cleanupStage;
      }
    }
  };
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${bindList},${JSON.stringify(listTask)},${guid},${sensitive},${JSON.stringify(buttonNames)},${sqliteValue})`);
    await until('quiet');
    await navigateModule();
    await gesture('tile', 'Подключения', { method: 'dblclick' });
    baseline = await listReady();
    if (!trackExposure) await until('saveSelection');
    if (inspect) {
      await until('prepareCreate');
      if (!baseline.tree_visible) await gesture('button', 'btnShowVendors', { arm: 'catalog' });
      await gesture('provider', args.provider_name, { method: 'dblclick', changes: true });
      const created = await until('created');
      await until('bindTarget', created.connection_id);
      await open('button');
      const initial = await until('snapshot');
      if (!await read('initialBlank')) throw Error('CONNECTION_DIALOG_EXPECTED_BLANK');
      await fill('label', args.draft_label);
      await fill('comment', args.draft_comment);
      const kept_open = args.close_action === 'keep_then_discard';
      if (kept_open) await until('rememberDraft');
      await discard(kept_open);
      output = {
        provider_name: args.provider_name, ...initial, path_empty: true, kept_open,
        count_before: baseline.total_count, count_after: (await listReady()).total_count,
      };
    } else {
      target = await foundCard();
      if (warning !== target.active) throw Error(warning ? 'CONNECTION_DIALOG_INACTIVE' : 'CONNECTION_DIALOG_ACTIVE');
      if (warning && await read('warningSuppressed')) {
        output = { warning_shown: false, connection_id: target.connection_id, status: await until('targetStatus') };
        throw Error('CONNECTION_DIALOG_WARNING_SUPPRESSED');
      }
      if (args.finish === 'apply' && !await read('canApply')) throw Error('CONNECTION_DIALOG_APPLY_REQUIRES_LOCAL_OR_BLANK');
      if (trackExposure) await until('snapshotExposure');
      await open(warning ? 'button' : args.open_via, warning);
      if (warning) {
        const observed = await until('warning');
        if (!observed.warning_shown) {
          failure = 'CONNECTION_DIALOG_WARNING_SUPPRESSED';
          output = { ...observed, connection_id: target.connection_id };
          await discard();
          output.status = await until('targetStatus');
        } else {
          effect = false;
          if (args.decision === 'yes_remember') await until('rememberSuppression');
          await gesture('warningAnswer', args.decision, { changes: args.decision !== 'no' });
          if (args.decision !== 'no') await discard();
          await listReady();
          const after = await until('targetStatus');
          if ((after === 'on') !== (args.decision === 'no')) throw Error('CONNECTION_DIALOG_UNEXPECTED_STATUS');
          output = { ...observed, connection_id: target.connection_id, status: after };
        }
      } else {
        const { initial } = await until('snapshot');
        if (args.finish === 'apply' && await until('applyEligibility') !== 'allowed')
          throw Error('CONNECTION_DIALOG_APPLY_REQUIRES_LOCAL_OR_BLANK');
        await setMode(args.label_mode ?? (args.label === undefined ? undefined : 'manual'));
        await fill('label', args.label);
        await fill('comment', args.comment);
        if (args.restore_auto_label) {
          await until('rememberFields');
          if (!await read('fieldMatches', ['mode', 'auto'])) {
            await gesture('wizardButton', 'restore');
            await setMode('auto');
          }
          await until('commentPreserved');
        }
        const { initial: edited } = await until('snapshot');
        if (args.finish === 'apply') {
          await until('rememberFields');
          await gesture('wizardButton', 'btnDone', { arm: 'apply', changes: true });
          const next = await wait(async () => await read('listQuiet') ? 'list'
            : await read('wizardButton', 'acceptEmpty') ? 'warning' : null);
          if (next === 'warning') await gesture('wizardButton', 'acceptEmpty');
          await listReady();
          if (await until('targetStatus') === 'on') throw Error('CONNECTION_DIALOG_UNEXPECTED_STATUS');
          await open('button');
          await until('appliedFields');
        }
        await discard();
        output = { connection_id: target.connection_id, initial, edited, finish: args.finish };
      }
    }
  } catch (error) {
    failure ??= /^CONNECTION_[A-Z_]+$/.test(error.message) ? error.message : 'CONNECTION_DIALOG_UNCONFIRMED';
  } finally {
    restoring = true;
    if (handle) {
      await restore([
        async () => {
          if (await read('warningAnswer', 'no')) await gesture('warningAnswer', 'no');
          if (await read('applyError')) await gesture('applyError');
          if (await read('closeAnswer', 'yes')) await gesture('closeAnswer', 'yes');
          else if (await read('ownedWizard')) await discard();
          await until('quiet');
        },
        async () => {
          if (!await read('at', 'list')) return;
          await restore([
            () => until('restoreExposure'),
            () => until('restoreCatalogBranches'),
            async () => {
              if (await until('restoreCatalogState') === 'open') {
                await gesture('button', 'btnShowVendors');
                await until('restoreCatalogState', 'closed');
              }
            },
            async () => {
              if (!baseline) return;
              const after = await listReady();
              const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
              const sameSort = same(after.sort, baseline.sort);
              if (args.verify_sort_preserved) {
                // Applying a new label can legitimately move the edited row.
                const order = view => view.visible_connections.map(card => card.connection_id)
                  .filter(id => !(args.finish === 'apply' && id === target?.connection_id));
                if (!sameSort || !same(order(after), order(baseline))) failure ??= 'CONNECTION_DIALOG_SORT_CHANGED';
                else if (output) output.sort_preserved = true;
              }
              if (after.view_mode !== baseline.view_mode) {
                await gesture('button', baseline.view_mode === 'table' ? 'btnTable' : 'btnMedium');
                await until('viewMode', baseline.view_mode);
              }
              if (!sameSort && baseline.sort) await until('setSort', baseline.sort);
              if (!sameSort && !baseline.sort) {
                await until('openSortMenu');
                await gesture('sortReset');
                await until('sortResetApplied');
              }
            },
            async () => {
              if (!output?.finish && !(warning && output)) return;
              const status = await until('targetStatus');
              if (warning ? status !== output.status : status === 'on') failure ??= 'CONNECTION_DIALOG_UNEXPECTED_STATUS';
              output.status = status;
            },
            () => until('restoreSelection'),
            async () => {
              await until('listCleanup');
              // Check the rendered order once readback and list restoration have finished.
              if (output?.finish === 'apply') await until('verifyView');
            },
          ]);
        },
        async () => {
          if (await read('at', 'list')) await navigateModule();
          if (await read('at', 'module')) {
            await gesture('tile', task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий', { method: 'dblclick' });
          }
          await until('at', 'scenario');
          await until('restoreFocus');
          await until('quiet');
        },
      ]);
      await handle.dispose().catch(() => {});
    }
  }
  failure ??= clean ? undefined : 'CONNECTION_DIALOG_CLEANUP_UNCONFIRMED';
  return receipt(task, {
    actionKey: task.key,
    status: !failure ? 'SUCCEEDED' : effect || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
    output: !failure || failure === 'CONNECTION_DIALOG_WARNING_SUPPRESSED'
      ? { document_id, workflow_id, action, ...output } : {},
    effectPossible: effect, cleanupComplete: clean, code: failure,
    message: failure && 'Connection dialog operation could not be confirmed (stage=' + (failedCleanupStage ?? stage) + ')',
  });
}

export function bindConnectionDialog(task, runtime, bindList, listTask, guid, sensitive, buttonNames, sqliteValue) {
  const ui = runtime(task);
  const original = ui.requireSession();
  const { workflow, card, prefix, prep } = original;
  const module = workflow.ParentNode, connections = module?.FConnectionsNode;
  const list = bindList(listTask, runtime, guid, sensitive, { label: 'Title', path: 'ConnectionPath', group: 'Group' });
  const ext = globalThis.bg.ext;
  const exact = (tid, root) => ui.one(ui.exact(tid, root));
  const ending = (root, suffix) => root && ui.one(ui.all('[data-tid]', root)
    .filter(el => el.getAttribute('data-tid').endsWith(';' + suffix)));
  const control = (el, cmp = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || el.readOnly || cmp?.disabled || cmp?.readOnly
      || el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    if (el.id) return '#' + CSS.escape(el.id) + ':visible';
    const tid = el.getAttribute('data-tid');
    return tid && exact(tid) === el ? '[data-tid=' + JSON.stringify(tid) + ']:visible' : null;
  };
  const wizardTid = prefix + ';WizardModelConnectionForm';
  const id = async model => guid(model) ?? guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  const activeElement = document.activeElement;
  const activeTid = activeElement?.getAttribute('data-tid');
  const statuses = ['untested', 'on', 'off', 'error'];
  const names = { mode: 'cbxConnectionTitleMode', label: 'fldLabel', comment: 'fldDescription' };
  const warningCaptions = { yes: ['yes', 'Да'], yes_remember: ['no', 'Да, больше не спрашивать'], no: ['cancel', 'Нет'] };
  const warningPrefix = 'Настройка узла приведет к его деактивации.';
  const closeText = 'Вы действительно хотите закрыть мастер настройки?';
  const sqliteIcon = 'bg-vendor-icon-sqliteunidacdbconnection';
  const warning = task.parameters.action === 'configure_active_warning';
  const trackExposure = warning || task.parameters.finish === 'apply';
  let target, submission, remembered, originalExposure, exposureAttempt, savedSelection;
  let exposureTouched = false, targetChanged = false;
  const expandedGroups = new Map();
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  const filterState = store => {
    const collection = store.getFilters?.();
    const filters = collection?.items ?? [];
    const filterKeys = filters.map(filter => JSON.stringify([
      filter.getProperty?.(), filter.getRoot?.(), filter.getOperator?.(), filter.getValue?.(),
      filter.getAnyMatch?.(), filter.getExactMatch?.(), filter.getCaseSensitive?.(),
    ], (_key, value) => value instanceof RegExp ? String(value) : value));
    return { collection, filters, filterKeys, disabled: filters.map(filter => filter.getDisabled?.()) };
  };
  const exposureState = async (view, layoutCommand = 'verifyView') => {
    const store = view.Store, source = store && ext.GetStoreSource(store);
    const layout = await list(layoutCommand);
    if (!source || !layout || store !== view.Store || source !== ext.GetStoreSource(store)) return null;
    const all = source.getRange(), filtered = store.getRange();
    const ids = new Map(await Promise.all(all.map(async record => [record, await id(record.data.Data)])));
    const allIds = [...ids.values()].sort();
    if (allIds.some(value => !value) || new Set(allIds).size !== layout.total_count
      || filtered.some(record => !ids.has(record)) || view !== card.Controller.FController
      || store !== view.Store || source !== ext.GetStoreSource(store)
      || source.getCount() !== all.length || !source.getRange().every((record, index) => record === all[index])
      || store.getCount() !== filtered.length || !store.getRange().every((record, index) => record === filtered[index])) return null;
    const groups = layout.group_by === 'none' ? [] : store.getGroups?.()?.items ?? [];
    if (layout.groups && groups.length !== layout.groups.length) return null;
    const visible = layout.visible_connections.map(row => row.connection_id);
    const { collection, filters, filterKeys, disabled } = filterState(store);
    return {
      collection, filters, ids,
      snapshot: {
        filterKeys, disabled,
        allIds, filtered: filtered.map(record => ids.get(record)),
        visible,
        groupBy: layout.group_by === 'none' ? null : store.getGrouper?.()?.getProperty?.(),
        groups: groups.map((group, index) => {
          const members = (group.getRange?.() ?? group.items).map(record => ids.get(record));
          return {
            key: String(group.getGroupKey?.() ?? group.getKey?.() ?? ''),
            collapsed: layout.groups?.[index].collapsed ?? !members.some(member => visible.includes(member)),
            ids: members,
          };
        }),
      },
    };
  };
  const setFiltersDisabled = (collection, changes) => {
    collection?.beginUpdate?.();
    try { for (const { filter, disabled } of changes) filter.setDisabled(disabled); }
    finally { collection?.endUpdate?.(); }
  };

  return async (command, value) => {
    const controller = card.Controller, current = controller?.Node?.data?.node, view = controller?.FController;
    const onList = current === connections;
    const parent = current?.ParentNode;
    const wizardRoot = parent?.ParentNode === connections && view?.FModelNode === parent.FConnectionNode
      && target && await id(parent) === target.id && exact(wizardTid);
    if (controller !== card.Controller || current !== controller.Node?.data?.node || view !== controller.FController) return null;
    // The list binder checks module and list ownership. For the nested connection form,
    // recheck the same prepared session before accepting its bound model identity.
    if (wizardRoot) {
      ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
        && globalThis.bg.app === original.app && original.app.Version === task.build
        && globalThis.__loginomDockPreparationV1 === prep && prep.document === document
        && prep.receipts.get(task.sourceOperation) === original.prepare && !prep.stepActivation
        && !prep.connectionGuard?.get(task.sessionId)?.pending
        && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
        && original.main.Items.Workspace.getActiveTab() === card && ui.visible(original.tab)
        && card.tab?.el?.dom === original.tab && original.tab.classList.contains('x-tab-active')
        && original.pkg.ReadOnly === false && original.pkg.PackageFileName === target.file
        && original.main.FMapTree.FServerConnection === original.conn && original.main.FReconnecting !== true
        && original.conn.Connected === true && original.conn.Session === original.owner.nativeSession
        && original.conn.FRemoteSession === original.owner.remote && original.conn.FSession === original.owner.local
        && original.conn.UserName === task.account, 'The original Studio session is unavailable');
    } else if (current === module || onList || current === workflow) {
      await list('at', onList ? 'list' : current === workflow ? 'scenario' : 'module');
    } else return null;

    const { dialogs } = ui.classifyOverlays();
    const [dialog] = dialogs;
    const box = ui.native(dialog), title = box?.cfg?.title ?? box?.title;
    const overlays = ui.classifyOverlays({ ownedWizard: wizardRoot, expectedModal: dialog ?? (wizardRoot || null) });
    const root = view?.FView?.el?.dom;
    const modalReady = dialogs.length === 1 && !overlays.foreignDialogs.length && !overlays.menus.length
      && overlays.blockingMasks.every(mask => (mask === root || mask === card.el?.dom)
        && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'));
    const quiet = !dialog && !overlays.hasBlockingOverlay;
    const ownedWizard = wizardRoot && ui.native(wizardRoot);
    const messageEl = box?.msg?.el?.dom ?? ending(dialog, 'cnt;cnt;cmp') ?? dialog;
    const message = messageEl?.innerText?.replace(/\s+/g, ' ').trim() ?? ui.text(messageEl);
    const msgButton = (name, caption) => {
      const el = dialog && ui.one(ui.all('[data-tid]', dialog).filter(el =>
        new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$').test(el.getAttribute('data-tid'))));
      return ui.text(el) === caption && ui.native(el) ? control(el) : null;
    };

    if (command === 'quiet') return quiet && !ownedWizard;
    if (command === 'listQuiet') return onList && quiet;
    if (command === 'ownedWizard') return Boolean(ownedWizard);
    if (command === 'at' && ownedWizard) return false;
    if (command === 'armDialog') {
      if (value === 'catalog' && onList && quiet) return list('arm', 'restoreCatalog');
      if (!quiet) return false;
      submission = { type: value, normal: globalThis.Ext?.Msg?.cfg,
        error: ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox?.cfg };
      return true;
    }
    if (command === 'restoreFocus') {
      if (!quiet || current !== workflow) return null;
      const restored = ui.visible(activeElement) ? activeElement : activeTid && exact(activeTid);
      restored?.focus?.();
      return true;
    }

    const normal = modalReady && box && box === globalThis.Ext.Msg && box.cfg !== submission?.normal;
    const isWarning = normal && onList && submission?.type === 'warning' &&
      title === 'Loginom ' + task.build && message.startsWith(warningPrefix);
    if (command === 'warningSuppressed') return prep.connectionDialogSuppressedSession === original.owner.nativeSession;
    if (command === 'rememberSuppression') {
      if (!isWarning || !msgButton(...warningCaptions.yes_remember)
        || task.parameters.decision !== 'yes_remember' || task.parameters.allow_session_suppression !== true) return null;
      prep.connectionDialogSuppressedSession = original.owner.nativeSession;
      return true;
    }
    if (command === 'warningAnswer') return isWarning && msgButton(...warningCaptions[value]);
    if (command === 'warning') {
      if (submission?.type === 'warning' && ownedWizard && quiet) return { warning_shown: false };
      if (!isWarning || !Object.values(warningCaptions).every(args => msgButton(...args))) return null;
      return { warning_shown: true, warning_text: sensitive(message) || message.length > 5000 ? '[redacted]' : message,
        warning_buttons: Object.values(warningCaptions).map(([, caption]) => caption) };
    }
    if (command === 'closeAnswer') {
      if (!normal || !ownedWizard || submission?.type !== 'close' || title !== 'Подтвердить' || !message.includes(closeText)) return null;
      const shared = ui.findCloseConfirmDialog({ prep, ownedWizard: wizardRoot });
      return value === 'yes' && shared ? control(shared.yesButton) : msgButton(value, value === 'yes' ? 'Да' : 'Нет');
    }
    if (command === 'applyError') {
      const errorBox = ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
      return ownedWizard && modalReady && submission?.type === 'apply' && box === errorBox && box?.cfg !== submission.error
        && title === 'Loginom ' + task.build && msgButton('ok', 'OK');
    }

    if (ownedWizard) {
      const el = suffix => ending(wizardRoot, suffix);
      const field = name => ui.native(el(names[name]));
      if (command === 'modeOption') {
        const combo = field('mode');
        const picker = combo?.isExpanded && combo.getPicker?.()?.el?.dom;
        if (!ui.visible(picker) || dialog || overlays.blockingMasks.length
          || overlays.menus.some(menu => menu !== picker && !picker.contains(menu))) return null;
        const caption = value === 'auto' ? 'Автоматическая метка' : 'Пользовательская метка';
        return control(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === caption)), combo);
      }
      if (!quiet) return null;
      if (command === 'wizardButton' && value === 'btnClose') return control(el(value));
      const locks = Object.getOwnPropertySymbols(ownedWizard).find(symbol => symbol.description === 'LockQueue');
      if (ownedWizard[locks]?.IsEmpty === false) return null;
      if (command === 'rememberDraft' || command === 'fieldsPreserved') {
        // After closing Ext.Msg, the visible draft can precede the component values.
        const draft = ['label', 'comment'].map(name => {
          const input = field(name)?.inputEl?.dom;
          return ui.visible(input) && wizardRoot.contains(input) ? input.value : undefined;
        });
        if (draft.some(value => typeof value !== 'string')) return null;
        if (command === 'fieldsPreserved') return draft.every((value, index) => value === remembered?.[index]);
        const expected = [task.parameters.draft_label, task.parameters.draft_comment];
        if (expected.some((value, index) => value !== undefined && value !== draft[index])) return null;
        remembered = draft;
        return true;
      }
      if (command === 'modePicker') return control(el('cbxConnectionTitleMode;trg_picker'), field('mode'));
      const readFields = () => {
        const auto = field('mode')?.getValue?.(), label = field('label')?.getValue?.();
        const comment = field('comment')?.getValue?.() ?? (field('comment') ? '' : undefined);
        if (typeof auto !== 'boolean' || typeof label !== 'string' || typeof comment !== 'string') return null;
        return { mode: auto ? 'auto' : 'manual', label, comment };
      };
      if (command === 'applyEligibility' || command === 'wizardButton' && value !== 'restore') {
        let allowed = target.canApply;
        if (allowed && target.icon === sqliteIcon) {
          const database = ui.native(el('pedDatabasePath;ValueControl'))?.getValue?.();
          const memory = ui.native(el('pedInMemoryDB;ValueControl'))?.getValue?.();
          if (typeof database !== 'string' || typeof memory !== 'boolean') return null;
          allowed = database === target.path && (target.blank || memory);
        }
        if (command === 'applyEligibility') return allowed ? 'allowed' : 'denied';
        if (!allowed) return null;
        if (value === 'btnDone' && ui.text(el(value)) === 'Готово') return control(el(value));
        if (value === 'acceptEmpty' && target.blank && submission?.type === 'apply') {
          const caption = {
            'bg-vendor-icon-restclientconnection': 'Не указан URL сервиса',
            [sqliteIcon]: 'Не указана строка подключения',
          }[target.icon];
          const done = el('btnDone');
          if (caption && ui.text(done) === 'Всё равно продолжить'
            && el('btnError')?.getAttribute('data-qtip')?.includes(caption)) return control(done);
        }
        return null;
      }
      if (command === 'wizardButton' && value === 'restore')
        return control(el('fldLabel;trg_trgReturnDefaultConnectionTitle'), field('label'));
      const fields = readFields();
      if (!fields) return null;
      if (command === 'fieldMatches') return fields[value[0]] === value[1];
      if (command === 'rememberFields') { remembered = fields; return true; }
      if (command === 'appliedFields') {
        if (JSON.stringify(fields) !== JSON.stringify(remembered)) return false;
        targetChanged = fields.label !== target.title;
        return true;
      }
      if (command === 'commentPreserved') return fields.comment === remembered?.comment;
      if (command === 'initialBlank') return target.blank && fields.comment === '';
      if (command === 'fieldInput' && Object.hasOwn(names, value)) {
        const cmp = field(value), input = cmp?.inputEl?.dom;
        return input?.type !== 'password' && cmp?.el?.dom?.contains(input) ? control(input, cmp) : null;
      }
      if (command === 'snapshot') {
        const needle = typeof target.path === 'string' ? target.path.trim().toLowerCase() : '';
        const redacted = (name, raw) => raw.length > 5000 || sensitive(raw) || /\p{Cc}/u.test(raw)
          || (needle && (raw.toLowerCase().includes(needle) || (name === 'label' && fields.mode === 'auto')))
          ? { [name + '_redacted']: true } : { [name]: raw };
        const initial = { label_mode: fields.mode, label_editable: Boolean(control(field('label')?.inputEl?.dom, field('label'))),
          ...redacted('label', fields.label), ...redacted('comment', fields.comment) };
        return { initial, buttons: Object.fromEntries(buttonNames.map(name => [name, Boolean(control(el(name)))])) };
      }
      return null;
    }

    const configButton = command === 'button' && value === 'btnConfigConnection';
    if (configButton || ['bindTarget', 'targetStatus', 'canApply', 'cardRow', 'selectedCard'].includes(command)) {
      if (!quiet || !onList) return null;
      const store = view.Store;
      const source = ext.GetStoreSource(store);
      const rows = source?.getRange?.();
      if (!Array.isArray(rows) || store.isLoading?.() || source.isLoading?.() || source.getCount?.() !== rows.length) return null;
      const wanted = command === 'bindTarget' ? value : target?.id;
      if (!wanted) return null;
      const matching = await Promise.all(rows.map(async record => await id(record.data.Data) === wanted ? record : null));
      if (card.Controller !== controller || controller.FController !== view || view.Store !== store
        || ext.GetStoreSource(store) !== source
        || source.getCount() !== rows.length || !source.getRange().every((record, index) => record === rows[index])) return null;
      const record = ui.one(matching.filter(Boolean), 'target card');
      if (!record) return null;
      if (configButton || command === 'selectedCard') {
        const selected = ext.GetSelectedGridRecords(view.ListView);
        const isTarget = selected?.length === 1 && selected[0] === record;
        return configButton ? isTarget && list(command, value) : isTarget;
      }
      if (command === 'cardRow') {
        const grid = view.ListView, render = grid.getView?.() ?? grid;
        let row = render.getNode(record);
        if (!ui.visible(row) || render.getRecord(row) !== record) {
          grid.ensureVisible?.(record, { select: false, focus: false, animate: false });
          row = render.getNode(record);
        }
        return row && grid.el?.dom?.contains(row) && render.getRecord(row) === record ? control(row) : null;
      }
      const { data } = record;
      const status = statuses[data.ConnectionStatus];
      if (command === 'targetStatus') {
        if (warning && status) targetChanged = status !== target.status;
        return status;
      }
      if (!status || typeof data.ConnectionPath !== 'string') return null;
      const path = data.ConnectionPath;
      const blank = path === '' && data.ConnectionStatus === 0;
      const sqliteCandidate = data.IconCls === sqliteIcon && !path.includes('/') && sqliteValue(path, 'memory');
      const canApply = data.ConnectionStatus !== 1 && (blank || sqliteCandidate);
      if (command === 'canApply') return canApply;
      target = { id: wanted, file: original.pkg.PackageFileName, path, blank, canApply, icon: data.IconCls, title: data.Title, status };
      return true;
    }

    if (trackExposure && command === 'restoreSelection') {
      if (!savedSelection) return true;
      if (!quiet || !onList) return null;
      const state = await exposureState(view, 'inventory');
      const grid = view.ListView, selection = grid.getSelectionModel?.();
      if (!state || !selection) return null;
      const current = ext.GetSelectedGridRecords(grid) ?? [];
      const byId = new Map([...state.ids].map(([record, id]) => [id, record]));
      if (!savedSelection.every(id => byId.has(id))) return null;
      // Studio can retain a filtered selection, but cannot select that row again after the wizard clears it.
      const expected = savedSelection.filter(id =>
        id !== target.id || state.snapshot.filtered.includes(id) || current.includes(byId.get(id)));
      if (!same(expected, current.map(record => state.ids.get(record)))) {
        selection.deselectAll();
        if (expected.length) selection.select(expected.map(id => byId.get(id)));
        return null;
      }
      savedSelection = null;
      return true;
    }
    if (trackExposure && command === 'listCleanup' && savedSelection) return false;
    if (trackExposure && ['snapshotExposure', 'prepareExposure', 'exposeCard', 'restoreExposure'].includes(command)) {
      if (command === 'restoreExposure' && !originalExposure) return true;
      if (!quiet || !onList) return null;
      if (command === 'snapshotExposure') {
        // Capture the filter state before the wizard can refresh the list.
        const before = await exposureState(view, 'inventory');
        if (!before?.snapshot.allIds.includes(target.id)) return null;
        const selected = (ext.GetSelectedGridRecords(view.ListView) ?? []).map(record => before.ids.get(record));
        if (!selected.every(Boolean)) return null;
        savedSelection = selected;
        originalExposure = before.snapshot;
        return true;
      }
      if (command === 'restoreExposure' && !exposureTouched && !warning) {
        const { filterKeys, disabled } = filterState(view.Store);
        if (same(originalExposure.filterKeys, filterKeys) && same(originalExposure.disabled, disabled)) return true;
      }
      const currentExposure = await exposureState(view);
      if (!currentExposure) return null;
      const { snapshot: state, filters, collection } = currentExposure;
      const original = originalExposure;
      const originalDisabled = new Map(original.filterKeys.map((key, index) => [key, original.disabled[index]]));
      if (originalDisabled.size !== original.filterKeys.length || state.filterKeys.length !== originalDisabled.size
        || new Set(state.filterKeys).size !== state.filterKeys.length
        || state.filterKeys.some(key => !originalDisabled.has(key))) return null;
      const sameCards = same(original.allIds, state.allIds) && state.allIds.includes(target.id);
      const sameGrouping = original.groupBy === state.groupBy;
      if (command !== 'restoreExposure' && (!sameCards || !sameGrouping)) return null;
      if (command === 'prepareExposure') {
        exposureAttempt = { filtersDisabled: false, expanded: new Set() };
        return true;
      }
      const grid = view.ListView, render = grid.getView?.() ?? grid;
      const isGrouping = feature => feature.ftype === 'grouping' || typeof feature.isExpanded === 'function';
      const feature = grid.groupingFeature ?? render.findFeature?.('grouping')
        ?? render.getFeatures?.()?.find?.(isGrouping) ?? render.features?.find?.(isGrouping);
      if (command === 'exposeCard') {
        if (!state.filtered.includes(target.id)) {
          const active = filters.filter((_, index) => state.disabled[index] === false);
          if (!active.length || exposureAttempt.filtersDisabled || active.some(filter => !filter.setDisabled))
            throw Error('CONNECTION_HIDDEN_BY_FILTER');
          exposureTouched = true;
          exposureAttempt.filtersDisabled = true;
          setFiltersDisabled(collection, active.map(filter => ({ filter, disabled: true })));
          return null;
        }
        const group = state.groups.find(group => group.collapsed && group.ids.includes(target.id));
        if (!group) return true;
        if (!feature?.expand || !feature?.collapse || exposureAttempt.expanded.has(group.key))
          throw Error('CONNECTION_GROUP_COLLAPSED');
        exposureTouched = true;
        exposureAttempt.expanded.add(group.key);
        expandedGroups.set(group.key, group.ids.length === 1 && expandedGroups.get(group.key) !== false);
        feature.expand(group.key);
        return null;
      }
      // Collapse groups while their rows are still exposed, before restoring the filters.
      for (const [key, onlyTarget] of expandedGroups) {
        if (!sameGrouping) return null;
        const group = state.groups.find(group => group.key === key);
        if (!group && !(targetChanged && onlyTarget)) return null;
        if (group && !group.collapsed) {
          feature?.collapse?.(key);
          return null;
        }
        expandedGroups.delete(key);
      }
      const changes = filters.flatMap((filter, index) => {
        const disabled = originalDisabled.get(state.filterKeys[index]);
        return state.disabled[index] === disabled ? [] : [{ filter, disabled }];
      });
      if (changes.length) {
        if (changes.some(({ filter, disabled }) => !filter.setDisabled || typeof disabled !== 'boolean')) return null;
        setFiltersDisabled(collection, changes);
        return null;
      }
      const withoutEditedCard = ids => targetChanged ? ids.filter(id => id !== target.id) : ids;
      const groups = state => state.groups.map(group => ({ ...group, ids: withoutEditedCard(group.ids) }))
        .filter(group => group.ids.length);
      if (!sameCards || !sameGrouping || !same(groups(original), groups(state))
        || !same(withoutEditedCard(original.filtered), withoutEditedCard(state.filtered))
        || !same(withoutEditedCard(original.visible), withoutEditedCard(state.visible))) return null;
      originalExposure = null;
      return true;
    }

    return list(command, value);
  };
}
