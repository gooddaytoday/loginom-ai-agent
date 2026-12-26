export async function runWarehouse(page, task, runtime, poll, _evaluate, bind, receipt, guid, safeAddress, spec, secrets) {
  const p = task.parameters;
  const { action, scope } = p;
  const patch = p.settings ?? {};
  const clearPassword = p.auth?.clear_password === true;
  const commitClear = clearPassword && (action === 'create' || action === 'update');
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fail = code => { throw Error(code); };
  let handle, target, card, output, failure, dialogState, tested;
  let changed = false, pending = false, clean = false, restoring = false, deactivated = false, secretApplied = false;
  const send = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (step, ms = 5000) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 10000)), step);
  const selector = name => send('control', name);
  const gesture = async (name, method = 'click', value, arm, effect) => {
    const control = await wait(() => selector(name));
    const locator = page.locator(control);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method !== 'fill') await locator[method]({ ...options, trial: true });
    if (await selector(name) !== control) fail('WAREHOUSE_CONTROL_CHANGED');
    if (arm) await send('arm', arm);
    effect?.();
    if (method === 'fill') {
      await locator.fill(value, options);
      await locator.press('Tab', options);
    } else await locator[method](options);
  };
  const where = () => send('where');
  const ready = name => wait(async () => await where() === name && await send('quiet'));
  const rows = () => wait(() => send('rows'));
  const current = () => wait(() => send('row'));
  const select = async () => {
    await send('target', target.connection_id);
    if (await selector('groupExpand')) await gesture('groupExpand');
    await gesture('row');
    await wait(() => send('selected'));
  };
  const goModule = async () => {
    if (await selector('crumb')) await gesture('crumb');
    else {
      if (await selector('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await ready('module');
  };
  const open = async () => {
    const priorPending = pending;
    if ((await current()).status === 'on' && !p.allow_deactivate) fail('WAREHOUSE_ACTIVE_DEACTIVATE_REQUIRED');
    await select();
    const row = await current();
    // Opening an active card can deactivate it even when the warning was previously disabled.
    await gesture('listConfig', 'click', undefined, 'config', () => { pending = priorPending || row.status === 'on'; });
    const stage = await wait(async () => await where() === 'wizard' ? 'wizard'
      : await selector('deactivateNo') ? 'warning' : null);
    if (stage === 'warning') {
      await gesture(p.allow_deactivate ? 'deactivateYes' : 'deactivateNo');
      if (!p.allow_deactivate) fail('WAREHOUSE_ACTIVE_DEACTIVATE_REQUIRED');
      pending = true;
    }
    await ready('wizard');
    if (row.status === 'on' || stage === 'warning') {
      deactivated = changed = true;
      pending = priorPending;
    }
    // Loginom hydrates both credential fields after the initial empty render.
    await wait(() => send('credentialFields'));
    await page.waitForTimeout(1500);
    return wait(() => send('snapshot'));
  };
  const close = async (verify = false) => {
    await gesture('close', 'click', undefined, 'close');
    const stage = await wait(async () => await selector('closeYes') ? 'confirm' : await where() === 'list' && 'list');
    if (stage === 'list' && verify) fail('WAREHOUSE_CLOSE_CONFIRM_UNAVAILABLE');
    if (stage === 'confirm') {
      if (verify) {
        await gesture('closeNo');
        await ready('wizard');
        await gesture('close', 'click', undefined, 'close');
      }
      await gesture('closeYes');
    }
    await ready('list');
  };

  const field = name => wait(() => send('field', name));
  const set = async (name, value, kind = 'input') => {
    if (equal((await field(name)).value, value)) return;
    if (kind === 'combo' && value !== null) {
      await gesture(['picker', name]);
      await gesture(['option', name, value]);
    } else if (kind === 'check') await gesture(['display', name, value]);
    else await gesture(['input', name], 'fill', value ?? '');
    await wait(async () => {
      const actual = (await send('field', name))?.value;
      return equal(actual, value) || (name === 'connection_string' && !value.trim() && actual === '');
    });
  };
  const autoTitle = () => wait(async () => {
    const model = await send('snapshot');
    return model && (model.settings.label_mode !== 'auto' ||
      model.settings.title === (model.settings.connection_string.trim() ? model.settings.connection_string : spec.vendor)) && model;
  });
  const editPath = async request => {
    const source = (await field('connection_string')).value;
    await gesture('pathOpen', 'click', undefined, 'path');
    const first = await wait(() => send('path'));
    const result = {
      initial_mode: first.mode, initial_protocol: first.protocol, initial_server: first.server,
      initial_database: first.database, applied_string: null,
    };
    if ((request.action ?? 'apply') !== 'apply') {
      if (request.action === 'cancel') {
        if (request.mode !== undefined) await set('mode', request.mode, 'check');
        if (request.protocol !== undefined) await set('protocol', request.protocol, 'combo');
        if (request.server !== undefined) await set('server', request.server);
        if (request.database !== undefined) await set('database', request.database);
      }
      await gesture('pathCancel');
      await ready('wizard');
      if ((await field('connection_string')).value !== source) fail('WAREHOUSE_PATH_UNCONFIRMED');
      return result;
    }

    if (request.mode !== undefined) await set('mode', request.mode, 'check');
    const mode = request.mode ?? first.mode;
    if (mode === 'remote') {
      if (request.protocol !== undefined) await set('protocol', request.protocol, 'combo');
      // The form's initial parse can drop the port from a TCP/IP address.
      const originalServer = /^([^:/\\\s]+\/\d+):/.exec(source)?.[1];
      const server = request.server ?? originalServer ?? (first.mode === 'remote' && first.server ? first.server : undefined);
      if (server !== undefined) await set('server', server);
    } else if (request.server !== undefined || request.protocol !== undefined) {
      fail('WAREHOUSE_PATH_REMOTE_REQUIRED');
    }
    if (request.database !== undefined) await set('database', request.database);
    const path = await wait(() => send('path'));
    await gesture('pathApply');
    await ready('wizard');
    let applied = (await autoTitle()).settings.connection_string;
    if (path.mode === 'remote' && path.protocol === 'tcpip' && /\/\d+$/.test(path.server) &&
        applied !== path.server + ':' + path.database) {
      await set('connection_string', path.server + ':' + path.database);
      applied = (await autoTitle()).settings.connection_string;
    }
    result.applied_string = applied;
    return result;
  };

  const configure = async before => {
    if (clearPassword && (patch.login_prompt ?? before.settings.login_prompt) !== true) {
      fail('WAREHOUSE_PASSWORD_CLEAR_REQUIRES_LOGIN_PROMPT');
    }
    if (patch.connection_string !== undefined) await set('connection_string', patch.connection_string);
    if (p.connection_dialog) dialogState = await editPath(p.connection_dialog);
    if (patch.label_mode !== undefined || patch.title !== undefined) {
      await set('label_mode', patch.label_mode ?? 'custom', 'combo');
    }
    if (p.refresh_title && before.settings.label_mode === 'custom' && patch.label_mode !== 'auto') {
      await set('label_mode', 'auto', 'combo');
      await autoTitle();
      await set('label_mode', 'custom', 'combo');
    }
    if (patch.title !== undefined) await set('title', patch.title);
    for (const name of ['comment', 'system_tables', 'quote_names', 'clear_pool', 'character_set']) {
      if (Object.hasOwn(patch, name)) await set(name, patch[name], spec.fieldKinds[name]);
    }
    if (patch.login !== undefined || action === 'create') await set('login', patch.login ?? '');
    if (clearPassword) await set('login_prompt', false, 'check');
    else if (patch.login_prompt !== undefined) await set('login_prompt', patch.login_prompt, 'check');
    const prompt = (await field('login_prompt')).value;
    if (secrets.password !== undefined && prompt) fail('WAREHOUSE_PASSWORD_EDIT_UNAVAILABLE');
    if (clearPassword || (!prompt && (secrets.password !== undefined || action === 'create'))) {
      const password = secrets.password ?? '';
      await gesture(['input', 'password'], 'fill', password);
      await wait(() => send('passwordEquals', password));
      secretApplied = secrets.password !== undefined;
    }
    if (clearPassword && !commitClear) await set('login_prompt', true, 'check');
    return autoTitle();
  };

  const runTest = async () => {
    await gesture(scope === 'list' ? 'listTest' : 'test', 'click', undefined, 'test');
    let verdict = await wait(() => send('result'), 68000);
    let noAuth = false;
    if (verdict === 'prompt') {
      noAuth = !p.prompt_auth;
      if (noAuth || p.prompt_auth.action === 'cancel') await gesture('promptCancel', 'click', undefined, 'test');
      else {
        if (p.prompt_auth.login !== undefined) await gesture(['input', 'promptLogin'], 'fill', p.prompt_auth.login);
        await gesture(['input', 'promptPassword'], 'fill', secrets.promptPassword);
        await wait(() => send('promptPasswordEquals', secrets.promptPassword));
        await gesture('promptApply', 'click', undefined, 'test');
      }
      verdict = await wait(async () => {
        const result = await send('result');
        return result && result !== 'prompt' && result;
      }, 68000);
    }
    if (noAuth) failure = 'WAREHOUSE_PASSWORD_PROMPT_REQUIRED';
    if (verdict === 'failed' && await selector('details')) {
      await gesture('details');
      await send('markDetails');
    }
    const result = await wait(() => send('testOutput'));
    await gesture('resultOK');
    await ready(scope === 'list' ? 'list' : 'wizard');
    return result;
  };

  const inspectProperties = async () => {
    await select();
    const wasOpen = await wait(() => send('inspector'));
    if (!wasOpen.open) await gesture('inspectorToggle');
    try { return await wait(() => send('properties')); }
    finally {
      if (!wasOpen.open) {
        await gesture('inspectorToggle');
        await wait(async () => (await send('inspector'))?.open === false);
      }
    }
  };

  const switchList = async status => {
    await select();
    await gesture('listConnect', 'click', undefined, 'listConnect', () => { pending = true; });
    card = await wait(async () => {
      if (await selector('activationOK')) await gesture('activationOK');
      const row = await send('row');
      return row && (row.status === status || (status === 'on' && row.status === 'error')) && row;
    });
    pending = false;
    changed = true;
  };

  const submit = async command => {
    await gesture(command, 'click', undefined, command, () => {
      pending = true;
      if (commitClear) changed = true;
    });
    await wait(async () => {
      if (await selector('activationOK')) await gesture('activationOK');
      return await where() === 'list' && await send('quiet');
    });
  };

  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${guid},${safeAddress},${JSON.stringify(spec)})`);
    await ready('scenario');
    await goModule();
    await gesture('connections', 'dblclick');
    await ready('list');
    const initial = await rows();
    if (action === 'create') {
      if (initial.length >= 200) fail('CONNECTION_CAPACITY');
      if (!await selector('vendor') && !await selector('vendorExpand')) await gesture('vendorsToggle');
      if (!await selector('vendor')) await gesture('vendorExpand');
      await gesture('vendor', 'dblclick', undefined, null, () => { pending = true; });
      const ids = new Set(initial.map(row => row.connection_id));
      target = await wait(async () => {
        const next = await send('rows');
        const added = next?.filter(row => !ids.has(row.connection_id));
        return added?.length === 1 && added[0].warehouse && added[0];
      });
      pending = false;
      changed = true;
    } else {
      const matches = initial.filter(row => p.connection_id ? row.connection_id === guid(p.connection_id) : row.label === p.label);
      if (matches.length > 1) fail('CONNECTION_LABEL_AMBIGUOUS');
      if (!matches[0]?.warehouse) fail('CONNECTION_NOT_FOUND');
      [target] = matches;
    }
    await send('target', target.connection_id);
    const verifiedConnect = action === 'connect' && scope === 'wizard' && p.verify !== false;
    if (action === 'disconnect' || (action === 'connect' && scope === 'list')) {
      const status = action === 'disconnect' ? 'off' : 'on';
      if ((target.status === 'on') !== (status === 'on')) await switchList(status);
      output = action === 'connect' ? { live_verified: false } : {};
    } else if (action === 'test' && scope === 'list') {
      if (target.status === 'on') fail('WAREHOUSE_TEST_UNAVAILABLE');
      await select();
      output = tested = await runTest();
    } else if (action === 'connect' && !verifiedConnect && target.status === 'on') {
      output = { live_verified: false };
    } else {
      const properties = p.include_properties ? await inspectProperties() : null;
      const before = await open();
      const blankCreate = action === 'create' && !p.settings && !p.auth && secrets.password === undefined && !p.connection_dialog;
      const trial = action === 'read' || action === 'connect' || blankCreate ? before : await configure(before);
      if (action === 'read' && p.connection_dialog) dialogState = await editPath(p.connection_dialog);
      if (action === 'test' || verifiedConnect) tested = await runTest();
      if (verifiedConnect && !tested.test_passed) failure ??= 'WAREHOUSE_CONNECT_TEST_FAILED';
      if (!failure && (action === 'connect' || (['create', 'update'].includes(action) && !blankCreate))) {
        await submit(action === 'connect' ? 'execute' : 'done');
        card = await current();
        if (!commitClear) pending = false;
        changed = true;
        if (action === 'connect') {
          if (!(verifiedConnect ? card.status === 'on' : ['on', 'error'].includes(card.status))) fail('WAREHOUSE_UNCONFIRMED');
          output = { live_verified: verifiedConnect };
        } else {
          const expected = { ...trial.settings };
          if (commitClear) {
            // Studio skips the disabled password field when the prompt is enabled at Done.
            const mid = await open();
            if (mid.settings.login_prompt !== false) fail('WAREHOUSE_UNCONFIRMED');
            await set('login_prompt', true, 'check');
            await submit('done');
            expected.login_prompt = true;
          }
          const persisted = await open();
          await close();
          card = await current();
          // The list retains an empty title; the wizard displays the provider name on reopen.
          if (expected.label_mode === 'custom' && expected.title === '' && card.label === '') expected.title = spec.vendor;
          if (!expected.connection_string.trim() && card.path === '') expected.connection_string = '';
          const clearUnconfirmed = commitClear && !persisted.passwordMasked;
          if (!equal(persisted.settings, expected) || persisted.login !== trial.login || card.path !== expected.connection_string ||
              clearUnconfirmed) fail('WAREHOUSE_UNCONFIRMED');
          pending = false;
          output = { settings: persisted.settings, snapshot: persisted };
        }
      } else {
        await close(p.verify_stay_open === true);
        if (action === 'test' || action === 'cancel' || (action === 'connect' && failure)) {
          const original = await open();
          await close();
          if (!equal(original, before)) fail('WAREHOUSE_UNCONFIRMED');
        }
        output = { settings: before.settings, snapshot: before };
        if (properties) output.properties = properties;
        if (action === 'test') Object.assign(output, tested, { tested_settings: trial.settings, snapshot: trial });
        if (p.verify_stay_open) output.stayed_open = true;
      }
    }
    card = await current();
    if (action === 'test' && scope === 'list' && card.status === 'on') fail('WAREHOUSE_UNCONFIRMED');
  } catch (error) {
    // A prior test failure cannot confirm the state if verification throws after a change.
    if (changed) failure = 'WAREHOUSE_UNCONFIRMED';
    else if (/^WAREHOUSE_[A-Z_]+$|^CONNECTION_(CAPACITY|NOT_FOUND|LABEL_AMBIGUOUS)$/.test(error.message)) failure = error.message;
    else failure ??= 'WAREHOUSE_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (handle) {
        await wait(where);
        if (await selector('deactivateNo')) await gesture('deactivateNo');
        if (await selector('pathCancel')) await gesture('pathCancel');
        if (await selector('promptCancel')) {
          await gesture('promptCancel', 'click', undefined, 'test');
          await wait(async () => await selector('ownedErrorOK') || await send('quiet'));
        }
        if (await selector('resultOK')) await gesture('resultOK');
        if (await selector('ownedErrorOK')) await gesture('ownedErrorOK');
        if (await selector('closeYes')) await gesture('closeYes');
        if (await where() === 'wizard') await close();
        if (await where() === 'list') await goModule();
        if (await where() === 'module') await gesture('scenario', 'dblclick');
        await ready('scenario');
      }
      clean = true;
    } catch { failure = 'WAREHOUSE_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }

  if (failure) {
    output = failure === 'WAREHOUSE_CONNECT_TEST_FAILED' ? tested : {};
    if (clean && changed && target) output = { ...output, connection_id: target.connection_id };
  } else {
    const { snapshot, ...fields } = output;
    output = {
      ...fields, document_id: p.document_id, workflow_id: p.workflow_id, action, scope,
      connection_id: card.connection_id, provider: 'warehouse', label: card.label,
      status: card.status, active: card.status === 'on',
      ...(dialogState && { connection_dialog_state: dialogState }),
      ...(snapshot && { auth: {
        login_set: snapshot.login.length > 0, password_masked: snapshot.passwordMasked,
        secret_applied: secretApplied, login_prompt: snapshot.settings.login_prompt,
      } }),
    };
  }
  if (deactivated && clean) output.deactivated_for_edit = true;

  // Native diagnostics can contain a stored credential. Only fixed messages cross the browser boundary.
  const redact = value => {
    if (typeof value === 'string') {
      const embedded = /[^\s:/\\;=@]+:[^\s:/\\;=@]*@|\bpassword\s*=/iu.test(value);
      return embedded || Object.values(secrets).some(secret => value.includes(secret)) ? '[redacted]' : value;
    }
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) =>
      [k, ['label', 'title', 'comment', 'connection_string', 'initial_server', 'initial_database', 'applied_string', 'name', 'value'].includes(k)
        ? redact(v) : typeof v === 'object' ? redact(v) : v]));
    return value;
  };
  const ambiguous = pending || !clean || failure === 'WAREHOUSE_UNCONFIRMED';
  return receipt(task, {
    actionKey: 'connection.warehouse',
    status: ambiguous ? 'AMBIGUOUS' : failure ? (changed ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED',
    output: redact(output), code: ambiguous ? 'WAREHOUSE_UNCONFIRMED' : failure,
    effectPossible: changed || ambiguous, cleanupComplete: clean,
  });
}

export function bindWarehouse(task, runtime, guid, safeAddress, spec) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = ui.requireSession();
  const module = workflow.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.ParentNode === pkg && module.FWorkflowNode === workflow &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm', F = W + ';class_1';
  const R = F + ';pedDatabasePath;InterbasePathForm', P = 'DBLoginPromptForm';
  const vendorBranch = C + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Хранилища_данных';
  const crumbPrefix = prefix + ';cnrNaviMode;b.s_';
  const statuses = ['untested', 'on', 'off', 'error'];
  const messagePrefix = /^msgbox(?:-\d+)?;/;
  const id = async model => guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  const tid = el => el?.getAttribute('data-tid');
  const exact = (name, root = document) => ui.inside(root, name);
  const onscreen = el => {
    const rect = el?.getBoundingClientRect();
    return ui.visible(el) && rect.width > 0 && (rect.left ?? rect.x) > -1000;
  };
  const enabled = cmp => cmp && !cmp.disabled && !cmp.readOnly;
  const control = (el, caption) => {
    if (!onscreen(el) || el.disabled || ui.native(el)?.disabled ||
        el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]') || (caption && ui.text(el) !== caption)) return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el
      ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const isWarehouse = data => data.IconCls === 'bg-vendor-icon-fbddwconnection' && data.Group === spec.vendor;
  const get = el => ui.native(el)?.getValue?.();
  const errorBox = () => ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const resultErrors = spec.errors.map(([key, pattern, message]) => [key, new RegExp(pattern, 'i'), message]);
  const classifyError = message => resultErrors.find(([, pattern]) => pattern.test(message));
  const inspectorValueNames = /^(?:кодовая страница|кодировка|системные таблицы|очистить пул соединений|использовать кавычки|настройка кавычек|без клиента)$/iu;
  let target, submission, detailExpanded;

  function completeRows(store, limit = 200) {
    const source = ext.GetStoreSource?.(store) ?? store;
    if (store?.isLoading?.() || source?.isLoading?.() || store?.isBufferedStore || source?.isBufferedStore ||
        store?.getRemoteFilter?.() || store?.getProxy?.()?.enablePaging) return null;
    const complete = ui.readCompleteStoreRows(source, { maxItems: limit });
    if (complete.complete) return { source, items: [...complete.items] };
    // Local Ext collections expose a range without store load markers.
    if (complete.reason !== 'store_not_loaded' || source.isLoaded !== undefined || source.complete !== undefined ||
        source.loadCount !== undefined) return null;
    const rows = source.getRange?.();
    if (!Array.isArray(rows) || rows.length !== source.getCount?.() || source.getTotalCount?.() > rows.length ||
        source.isFiltered?.() || rows.length > limit) return null;
    return { source, items: [...rows] };
  }

  return async (command, value) => {
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation &&
      !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom === tab &&
      ui.visible(tab) && tab.classList.contains('x-tab-active') && pkg.ReadOnly === false &&
      pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');

    const controller = card.Controller, current = controller?.Node?.data?.node, view = controller?.FController;
    if (!current || !view) return null;
    const ownerNode = current?.ParentNode;
    const where = current === workflow ? 'scenario' : current === module ? 'module'
      : current === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : ownerNode?.ParentNode === connections && view?.FModelNode === ownerNode.FConnectionNode &&
        await id(ownerNode) === target ? 'wizard' : null;
    const sameView = () => card.Controller === controller && controller.FController === view && controller.Node?.data?.node === current;
    if (!sameView()) return null;

    const wizard = where === 'wizard' && exact(W), root = view?.FView?.el?.dom;
    const overlays = ui.classifyOverlays();
    const dialogs = overlays.dialogs.filter(onscreen);
    const dialog = dialogs.length === 1 ? dialogs[0] : null;
    const ownedRoot = wizard || card.el?.dom;
    const masks = (dialog ? ui.classifyOverlays({ ownedWizard: ownedRoot, expectedModal: dialog }) : overlays)
      .blockingMasks.filter(onscreen);
    const rootMask = '.bg-mask-message:not(.x-mask):not(.x-mask-msg)';
    const listMask = where === 'list' && root?.closest?.(rootMask);
    const quiet = !dialogs.length && !masks.length && !overlays.menus.length;
    const modal = dialog && !overlays.menus.length &&
      masks.every(mask => mask.matches(rootMask) && (mask === root || mask === card.el?.dom || mask === listMask));
    const box = modal && ui.native(dialog);
    const title = box?.cfg?.title ?? box?.title ?? '';
    const msgTids = box ? ui.all('[data-tid]', dialog).filter(el => messagePrefix.test(tid(el))) : [];
    const msg = (suffix, caption) => control(ui.one(msgTids.filter(el => tid(el).replace(messagePrefix, '') === suffix)), caption);
    const message = ui.text(box?.msg?.el?.dom ?? dialog);
    const armed = submission?.button;
    const ownedNormal = Boolean(box && box === globalThis.Ext.Msg && submission && box.cfg !== submission.normal);
    const ownedError = Boolean(box && box === errorBox() && submission && box.cfg !== submission.error);
    const path = wizard && modal && dialog === exact(R) && armed === 'path' &&
      box?.$className === 'bg.wizards.connection.view.InterbasePathForm';
    const prompt = modal && dialog === exact(P) && armed === 'test' &&
      box?.$className === 'bg.app.view.DBLoginPromptForm' && title === 'Подключение к БД' &&
      ui.native(exact(P + ';edtDatabaseTag', dialog))?.readOnly === true &&
      ui.native(exact(P + ';edtDatabasePath', dialog))?.readOnly === true;
    const warning = ownedNormal && where === 'list' && armed === 'config' &&
      message.includes('Настройка узла приведет к его деактивации.');
    const closeConfirm = ownedNormal && wizard && armed === 'close' &&
      message.includes('Вы действительно хотите закрыть мастер настройки?');
    const passed = ownedNormal && armed === 'test' && message.includes('Тестирование соединения прошло успешно');
    const failed = ownedError && armed === 'test';
    const visibleSuffix = suffix => ui.one(ui.all('[data-tid$=' + JSON.stringify(';' + suffix) + ']', dialog).filter(onscreen));
    const detailText = ownedError && visibleSuffix('MessagesView');
    const technicalText = ownedError &&
      (exact('DetailPanel;cmpDetailText', dialog) ?? visibleSuffix('DetailPanel;cmpDetailText'));
    const fullMessage = ownedError
      ? [ui.text(detailText), onscreen(technicalText) ? ui.text(technicalText) : '', ui.text(dialog)].join('\n')
      : '';
    const activationError = ownedError && ['listConnect', 'execute'].includes(armed) &&
      /не указана строка подключения/i.test(fullMessage);

    const field = name => {
      if (wizard && quiet && spec.fields[name]) return exact(F + ';' + spec.fields[name], wizard);
      if (path && spec.pathFields[name]) return exact(R + ';' + spec.pathFields[name], dialog);
      if (prompt && (name === 'promptLogin' || name === 'promptPassword')) {
        return exact(P + (name === 'promptLogin' ? ';edtLogin' : ';edtPassword'), dialog);
      }
      return null;
    };
    const fieldState = name => {
      if (name === 'mode' && path) {
        const local = get(exact(R + ';rbLocal', dialog)), remote = get(exact(R + ';rbRemote', dialog));
        return local === true ? { value: 'local' } : remote === true ? { value: 'remote' } : null;
      }
      const cmp = ui.native(field(name));
      if (typeof cmp?.getValue !== 'function') return null;
      const raw = cmp.getValue();
      if (name === 'label_mode') return typeof raw === 'boolean' || /^(true|false)$/.test(raw)
        ? { value: String(raw) === 'true' ? 'auto' : 'custom' } : null;
      if (name === 'protocol') return { value: raw == null || raw === '' ? null : spec.protocols[raw] };
      if (name === 'character_set') return raw == null || raw === '' || spec.characterSets.includes(raw)
        ? { value: raw || null } : null;
      return { value: raw ?? '' };
    };

    if (command === 'where') return where;
    if (command === 'quiet') return quiet;
    if (command === 'target') { target = value; return true; }
    if (command === 'arm') {
      submission = { button: value, normal: globalThis.Ext.Msg?.cfg, error: errorBox()?.cfg };
      detailExpanded = false;
      return true;
    }
    if (command === 'markDetails') { detailExpanded = true; return true; }
    if (command === 'credentialFields') return wizard && Boolean(field('login') && field('password'));
    if (command === 'field') return fieldState(value);
    if (command === 'passwordEquals' || command === 'promptPasswordEquals') {
      const cmp = ui.native(field(command === 'passwordEquals' ? 'password' : 'promptPassword'));
      return cmp?.inputEl?.dom?.type === 'password' && cmp.getValue?.() === value;
    }
    if (command === 'snapshot' && wizard && quiet) {
      const values = spec.snapshotFields.map(name => [name, fieldState(name)?.value]);
      const login = fieldState('login')?.value, password = ui.native(field('password'));
      if (values.some(([, entry]) => entry === undefined) || typeof login !== 'string' ||
          password?.inputEl?.dom?.type !== 'password' || typeof password.getValue !== 'function') return null;
      const settings = Object.fromEntries(values);
      if (settings.without_client !== false) return null;
      const rawPassword = password.getValue();
      return {
        settings, login, passwordSet: Boolean(rawPassword),
        passwordMasked: /^(?:\x1b{8}|\*{8}|•{8}|●{8})$/u.test(rawPassword),
      };
    }
    if (command === 'path' && path) {
      const mode = fieldState('mode')?.value, protocol = fieldState('protocol')?.value;
      const server = fieldState('server')?.value, database = fieldState('database')?.value;
      return mode && protocol !== undefined && safeAddress(server) && safeAddress(database)
        ? { mode, protocol, server, database } : null;
    }
    if (command === 'result') return prompt ? 'prompt' : passed ? 'passed' : failed ? 'failed' : null;
    if (command === 'testOutput') {
      if (passed) return { test_passed: true, test_message: 'Тестирование соединения прошло успешно' };
      if (!failed || (detailExpanded && !onscreen(technicalText) && !detailText)) return null;
      const [test_error_category, , test_message] = classifyError(fullMessage);
      return { test_passed: false, test_message, test_error_category };
    }

    if (command === 'control') {
      if (value === 'closeYes' && closeConfirm) return msg('tlb;yes', 'Да');
      if (value === 'closeNo' && closeConfirm) return msg('tlb;no', 'Нет');
      if (value === 'deactivateNo' && warning) return msg('tlb;cancel', 'Нет');
      if (value === 'activationOK' && activationError) return msg('tlb;ok', 'OK');
      if (value === 'ownedErrorOK' && ownedError) return msg('tlb;ok', 'OK');
      if (value === 'resultOK' && (passed || failed)) return msg('tlb;ok', 'OK');
      if (value === 'details' && failed && !onscreen(technicalText) &&
          (!detailText || classifyError(ui.text(detailText))[0] === 'other')) {
        return control(exact('DetailPanel;btnDetais', dialog) ?? visibleSuffix('DetailPanel;btnDetais'));
      }
      if (path && value === 'pathApply') return control(exact(R + ';btnApply', dialog));
      if (path && value === 'pathCancel') return control(exact(R + ';btnCancel', dialog), 'Отмена');
      if (prompt && value === 'promptApply') return control(exact(P + ';btnApply', dialog), 'Подключиться');
      if (prompt && value === 'promptCancel') return control(exact(P + ';btnCancel', dialog), 'Отмена');
      if (Array.isArray(value)) {
        const [kind, name, choice] = value;
        if (kind === 'display' && name === 'mode' && path) {
          return control(exact(R + (choice === 'local' ? ';rbLocal;DisplayEl' : ';rbRemote;DisplayEl'), dialog));
        }
        const element = field(name), cmp = ui.native(element);
        if (!enabled(cmp)) return null;
        if (kind === 'input') {
          const input = cmp.inputEl?.dom, sensitive = name === 'password' || name === 'promptPassword';
          return input && (input.type === 'password') === sensitive ? control(input) : null;
        }
        if (kind === 'display') return control(exact(tid(element) + ';DisplayEl', element));
        if (kind === 'picker') return control(exact(tid(element) + ';trg_picker', element));
        if (kind === 'option') {
          const picker = cmp.isExpanded && cmp.getPicker?.()?.el?.dom;
          if (!ui.visible(picker)) return null;
          if (name === 'character_set') return control(exact(tid(element) + ';boundlist;' + choice, picker));
          const store = completeRows(cmp.getStore?.(), 100);
          if (!store) return null;
          const wire = name === 'label_mode' ? String(choice === 'auto') : String(spec.protocols.indexOf(choice));
          const matches = store.items.filter(row => String(row.get(cmp.valueField)) === wire);
          if (matches.length !== 1) return null;
          const caption = String(matches[0].get(cmp.displayField));
          return control(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === caption)));
        }
        return null;
      }
      if (quiet && wizard) {
        const buttons = {
          pathOpen: 'class_1;pedDatabasePath;ValueControl;trg_picker', test: 'class_1;btnTestConnection',
          close: 'btnClose', done: 'btnDone', execute: 'btnExecute',
        };
        return buttons[value] ? control(exact(W + ';' + buttons[value], wizard)) : null;
      }
      if (quiet && (where === 'scenario' || where === 'list')) {
        if (value === 'crumb') return control(ui.one(ui.all('[data-tid^=' + JSON.stringify(crumbPrefix) + ']')
          .filter(el => ui.native(el)?._node?.data?.node === module)));
        const tree = exact('MF;MapTreeForm;tree');
        if (value === 'navigator') return !tree && control(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
        if (value === 'navigatorRow' && tree) {
          const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
          return control(ui.one(ui.all('[data-tid$=";TreeText"]', tree).filter(el =>
            render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
        }
      }
      if (quiet && where === 'module' && (value === 'connections' || value === 'scenario')) {
        const caption = value === 'connections' ? 'Подключения' : task.workflowRef.navigation_path.at(-1).label;
        return control(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root)
          .filter(el => ui.text(el) === caption)));
      }
    }

    if (where !== 'list' || !ui.visible(root) || (!quiet && !warning)) return null;
    if (quiet && command === 'control') {
      if (value === 'vendor') return control(exact(vendorBranch + '>Deductor_Warehouse_[Firebird];TreeText', root));
      if (value === 'vendorExpand') return control(exact(vendorBranch + ';TreeExpander', root));
      if (value === 'vendorsToggle') return control(exact(C + ';tbrActions;btnShowVendors', root));
    }
    const inventory = completeRows(view.Store, 200);
    if (!inventory) return null;
    const { source: store, items: records } = inventory;
    const rows = await Promise.all(records.map(async ({ data }) => ({
      connection_id: await id(data.Data), warehouse: isWarehouse(data), label: data.Title,
      status: statuses[data.ConnectionStatus], path: data.ConnectionPath,
    })));
    if (!sameView()) return null;
    const after = completeRows(view.Store, 200);
    if (!after || after.source !== store || after.items.length !== records.length ||
        !records.every((record, index) => after.items[index] === record) ||
        rows.some(row => !row.connection_id || !row.status) || new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (command === 'rows') return rows;
    const index = rows.findIndex(row => row.connection_id === target && row.warehouse);
    if (index === -1) return null;
    const row = rows[index], record = records[index], list = view.ListView, render = list.getView?.() ?? list;
    const selected = () => {
      const matches = ext.GetSelectedGridRecords(list);
      return matches?.length === 1 && matches[0] === record;
    };
    if (command === 'row') return row;
    if (command === 'selected') return selected();
    if (command === 'control' && (value === 'row' || value === 'groupExpand')) {
      const element = render.getNode(record);
      if (value === 'row') return element && root.contains(element) && render.getRecord(element) === record && control(element);
      const group = exact(C + ';cntTile;ListView;tbl;GroupHeader;' + spec.vendor, root);
      return !onscreen(element) && group && control(group);
    }
    if (!selected()) return null;
    const inspectorButton = exact(C + ';btnShowDescription', root);
    if (command === 'inspector') return inspectorButton && { open: inspectorButton.classList.contains('x-btn-pressed') };
    if (command === 'properties') {
      const inspector = view.FPropertyInspector;
      const tree = ui.native(exact(C + ';PropertyInspector;trpInspector', root)) ??
        ui.native(exact(C + ';PropertyInspector;trpInspector;tree', root));
      const propertyRoot = tree?.getStore?.()?.getRoot?.() ?? tree?.getRootNode?.();
      if (!propertyRoot?.childNodes?.length || (inspector?.FModelNode && await id(inspector.FModelNode) !== target &&
          inspector.FModelNode !== record.data.Data) || !sameView() || !selected()) return null;
      const collapsed = [];
      propertyRoot.cascadeBy(node => {
        if (node !== propertyRoot && node.isLeaf?.() === false && node.isExpanded?.() === false) collapsed.push(node);
      });
      if (collapsed.length) {
        for (const node of collapsed) node.expand(false);
        return null;
      }
      const properties = [];
      propertyRoot.cascadeBy(node => {
        if (node === propertyRoot) return;
        const data = node.data, name = data.text ?? data.Name ?? data.name;
        if (typeof name !== 'string') return;
        const leaf = node.isLeaf?.() ?? data.leaf === true;
        const raw = data.DisplayValue ?? data.TuneValue ?? data.value ?? null;
        const safe = inspectorValueNames.test(name) &&
          (typeof raw === 'boolean' || /^(?:true|false|да|нет)$/i.test(raw) || spec.characterSets.includes(raw));
        const depth = Math.max(0, node.getDepth() - 1);
        properties.push({ name, depth, ...(safe ? { value: raw } : leaf ? { value_redacted: true } : {}) });
      });
      return properties.length && properties.length <= 400 ? properties : null;
    }
    if (command === 'control') {
      if (value === 'deactivateYes' && warning && row.status === 'on' && task.parameters.allow_deactivate) {
        return msg('tlb;yes', 'Да');
      }
      if (!quiet) return null;
      if (value === 'inspectorToggle') return control(inspectorButton);
      const buttons = { listConfig: 'btnConfigConnection', listTest: 'btnTestConnection', listConnect: 'btnConnect' };
      if (value === 'listTest' && row.status === 'on') return null;
      if (value === 'listConfig' && row.status === 'on' && !task.parameters.allow_deactivate) return null;
      if (value === 'listConnect' && (row.status === 'on') !== (task.parameters.action === 'disconnect')) return null;
      return buttons[value] ? control(exact(C + ';tbrActions;' + buttons[value], root)) : null;
    }
    return null;
  };
}
