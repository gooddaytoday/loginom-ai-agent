export async function runClickHouse(page, task, runtime, poll, _evaluate, bind, receipt, guid, safeAddress, spec, secrets) {
  const p = task.parameters, { action, scope } = p, patch = p.settings ?? {};
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fail = code => { throw Error(code); };
  let handle, target, card, output, failure, dialogState, tested, sslControls;
  let changed = false, pending = false, clean = false, restoring = false, deactivated = false;
  const send = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (step, ms = 5000) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 10000)), step);
  const selector = name => send('control', name);
  const gesture = async (name, { method = 'click', value, arm, address, effect = false } = {}) => {
    const control = await wait(() => selector(name));
    const locator = page.locator(control);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await selector(name) !== control) fail('CLICKHOUSE_CONTROL_CHANGED');
    if (arm && !await send('arm', { button: arm, address })) fail('CLICKHOUSE_CONTROL_CHANGED');
    if (effect) pending = true;
    if (method === 'fill') {
      await locator.fill(String(value), options);
      await locator.press('Tab', options);
    } else if (method === 'blur') {
      await locator.focus(options);
      await locator.press('Tab', options);
    } else if (method === 'escape') {
      await locator.press('Escape', options);
    } else await locator[method](options);
  };
  const where = () => send('where');
  const ready = name => wait(async () => await where() === name && await send('quiet'));
  const current = () => wait(() => send('row'));
  const select = async () => {
    if (await selector('groupExpand')) await gesture('groupExpand');
    await gesture('row');
    await wait(() => send('selected'));
  };
  const enterModule = async () => {
    if (await selector('crumb')) await gesture('crumb');
    else {
      if (await selector('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await ready('module');
  };
  const open = async () => {
    const wasPending = pending;
    const active = (await current()).status === 'on';
    if (active && !p.allow_deactivate) fail('CLICKHOUSE_ACTIVE_DEACTIVATE_REQUIRED');
    await select();
    await gesture('listConfig', { arm: 'listConfig', effect: active });
    const stage = await wait(async () => await where() === 'wizard' ? 'wizard'
      : await selector('deactivateNo') ? 'warning' : null);
    if (stage === 'warning') {
      if (!p.allow_deactivate) {
        await gesture('deactivateNo');
        await ready('list');
        fail('CLICKHOUSE_ACTIVE_DEACTIVATE_REQUIRED');
      }
      await gesture('deactivateYes', { effect: true });
    }
    await ready('wizard');
    if (active || stage === 'warning') deactivated = changed = true;
    pending = wasPending;
  };
  const close = async verify => {
    const before = verify ? await wait(() => send('snapshot')) : null;
    await gesture('close', { arm: 'close' });
    await wait(() => selector('closeYes'));
    if (verify) {
      await gesture('closeNo');
      await ready('wizard');
      if (!equal(await wait(() => send('snapshot')), before)) fail('CLICKHOUSE_UNCONFIRMED');
      await gesture('close', { arm: 'close' });
    }
    await gesture('closeYes');
    await ready('list');
  };

  const field = name => wait(() => send('field', name));
  const set = async (name, value) => {
    if (name === 'lock_timeout' && value === 2147483647) value = 'infinite';
    const state = await field(name);
    if (equal(state.value, value)) return;
    if (!state.editable) fail('CLICKHOUSE_FIELD_DISABLED');
    const wire = spec.choices[name]?.[value];
    if (wire !== undefined) {
      await gesture(['picker', name]);
      await gesture(['option', name, wire]);
    } else if (typeof value === 'boolean') await gesture(['display', name]);
    else await gesture(['input', name], { method: 'fill', value });
    await wait(async () => equal((await send('field', name))?.value, value));
  };
  const fillSecret = async (name, value) => {
    await gesture(['input', name], { method: 'fill', value });
    await wait(() => send('secretEquals', { name, value }));
  };
  const autoTitle = () => wait(async () => {
    const settings = await send('snapshot');
    return settings && (settings.label_mode !== 'auto' ||
      settings.title === (settings.connection_string.trim() ? settings.connection_string : 'ClickHouse')) && settings;
  });

  const editPath = async request => {
    const source = (await field('connection_string')).value;
    // The dialog splits the source, so a credential fragment may look safe on its own.
    const showInitial = safeAddress(source);
    if (!showInitial && request.action === 'inspect') {
      return { initial_server: '', initial_database: '', applied_string: null };
    }
    await gesture('pathOpen', { arm: 'pathOpen' });
    const initial_server = showInitial ? (await field('server')).value : '';
    const initial_database = showInitial ? (await field('database')).value : '';
    let applied_string = null;
    if (request.server !== undefined) await set('server', request.server);
    if (request.database !== undefined) await set('database', request.database);
    if (request.action === 'apply') {
      // Ext may reuse the form, including edits from a prior Cancel.
      if (!safeAddress(request.server) || !safeAddress(request.database) || (await field('server')).value !== request.server || (await field('database')).value !== request.database) {
        fail('CLICKHOUSE_PATH_UNCONFIRMED');
      }
      await gesture('pathApply');
      await ready('wizard');
      await gesture(['input', 'connection_string'], { method: 'blur' });
      applied_string = (await autoTitle()).connection_string;
      const expected = request.database ? request.server + ':' + request.database : request.server;
      if (applied_string !== expected) fail('CLICKHOUSE_PATH_UNCONFIRMED');
    } else {
      await gesture('pathCancel');
      await ready('wizard');
      if ((await field('connection_string')).value !== source) fail('CLICKHOUSE_PATH_UNCONFIRMED');
    }
    return { initial_server, initial_database, applied_string };
  };
  const ssl = async (edits, keyPassword) => {
    const changed = Object.keys(edits ?? {}).length > 0 || keyPassword !== undefined;
    const cancel = changed && p.cancel_ssl === true;
    const originalSummary = cancel ? (await field('summary')).value : null;
    await gesture('sslOpen', { arm: 'sslOpen' });
    const original = cancel ? await wait(() => send('ssl')) : null;
    for (const [name, value] of Object.entries(edits ?? {})) await set(name, value);
    if (keyPassword !== undefined) await fillSecret('keyPassword', keyPassword);
    const settings = await wait(() => send('ssl'));
    if (p.include_controls) sslControls = await wait(() => send('sslControls'));
    if (action === 'ssl_files') {
      for (const name of spec.sslPickers) {
        await gesture(['sslPicker', name]);
        await gesture('sslFileCancel');
        if (!equal(settings, await wait(() => send('ssl')))) fail('CLICKHOUSE_SSL_ROLLBACK_UNCONFIRMED');
      }
    }
    await gesture(changed && !cancel ? 'sslApply' : 'sslCancel');
    await ready('wizard');
    if (cancel) {
      const restored = await ssl();
      if (!equal(restored, { ...original, summary: originalSummary })) fail('CLICKHOUSE_SSL_ROLLBACK_UNCONFIRMED');
      return restored;
    }
    return { ...settings, summary: (await field('summary')).value };
  };
  const readSettings = async () => ({ ...await wait(() => send('snapshot')), ssl: await ssl() });
  const verifyResize = async () => {
    const baseline = await wait(() => send('snapshot'));
    const width = await wait(() => send('width'));
    await gesture('resize');
    await wait(async () => {
      const current = await send('width');
      return current && current !== width && equal(await send('snapshot'), baseline);
    });
    await gesture('resize');
    await wait(async () => await send('width') === width && equal(await send('snapshot'), baseline));
  };
  const configure = async () => {
    if (secrets.password !== undefined || patch.login_prompt === false) {
      const policy = await wait(() => send('passwordPolicy'));
      if (!policy.promptEditable || (policy.prompt === false && !policy.passwordEditable)) {
        fail('CLICKHOUSE_PASSWORD_SAVE_DISABLED');
      }
    }
    if (patch.connection_string !== undefined) await set('connection_string', patch.connection_string);
    if (p.connection_dialog) dialogState = await editPath(p.connection_dialog);
    if (patch.label_mode !== undefined || patch.title !== undefined || p.refresh_title) {
      await set('label_mode', patch.label_mode ?? 'custom');
    }
    if (p.refresh_title && (await field('title')).value !== 'ClickHouse') await gesture('refreshTitle');
    if (p.refresh_title) await wait(async () => (await field('title')).value === 'ClickHouse');
    const busyFirst = patch.single_session === false && patch.busy_timeout !== undefined;
    for (const name of Object.keys(spec.fields)) {
      if (busyFirst && name === 'single_session') await set('busy_timeout', patch.busy_timeout);
      if (busyFirst && name === 'busy_timeout') continue;
      if (Object.hasOwn(patch, name) && !['connection_string', 'label_mode', 'login_prompt'].includes(name)) {
        await set(name, patch[name]);
      }
    }
    if (patch.login_prompt !== undefined || secrets.password !== undefined) {
      await set('login_prompt', patch.login_prompt ?? false);
    }
    if (secrets.password !== undefined || patch.login_prompt === false) {
      const policy = await wait(() => send('passwordPolicy'));
      if (!policy.passwordEditable && !policy.prompt) fail('CLICKHOUSE_PASSWORD_SAVE_DISABLED');
      if (policy.prompt) fail('CLICKHOUSE_PASSWORD_EDIT_UNAVAILABLE');
      if (secrets.password !== undefined) await fillSecret('password', secrets.password);
    }
    return { ...await autoTitle(), ssl: await ssl(patch.ssl, secrets.keyPassword) };
  };

  const runTest = async () => {
    const cluster = p.cluster_probe === true;
    const address = scope === 'list'
      ? (await current()).path
      : (await wait(() => send('snapshot'))).connection_string;
    if (!safeAddress(address)) fail('CLICKHOUSE_UNSAFE_ADDRESS');
    await gesture(cluster ? 'clusterPicker' : scope === 'list' ? 'listTest' : 'test', {
      arm: cluster ? 'cluster' : 'test', address, effect: true,
    });
    let result = await wait(() => send('result'), 68000);
    if (result === 'prompt') {
      if (p.prompt_auth?.action !== 'submit') await gesture('promptCancel');
      else {
        if (p.prompt_auth.login !== undefined) await set('promptLogin', p.prompt_auth.login);
        await fillSecret('promptPassword', secrets.promptPassword);
        await gesture('promptApply');
      }
      result = await wait(async () => {
        const next = await send('result');
        return next !== 'prompt' && next;
      }, 68000);
    }
    if (!result.test_passed && await selector('details')) {
      await gesture('details');
      result = await wait(async () => await send('detailsVisible') && await send('result'));
    }
    if (cluster) {
      if (result.test_passed) await gesture('clusterInput', { method: 'escape' });
      else if (await selector('clusterClose')) await gesture('clusterClose');
      await wait(async () => !await selector('clusterInput'));
    } else await gesture('resultOK');
    await ready(scope === 'list' ? 'list' : 'wizard');
    if (cluster) result.cluster_editable = (await field('cluster')).editable;
    if (action === 'test' || result.test_passed) {
      pending = false;
      changed = true;
    }
    return result;
  };

  try {
    if (action === 'connect' && scope === 'list' && p.verify === true) fail('CLICKHOUSE_VERIFY_REQUIRES_WIZARD');
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${guid},${JSON.stringify(spec)})`);
    await ready('scenario');
    await enterModule();
    await gesture('connections', { method: 'dblclick' });
    await ready('list');
    const initial = await wait(() => send('rows'));
    if (action === 'create') {
      if (initial.length >= 200) fail('CLICKHOUSE_CAPACITY');
      if (!await selector('vendor') && !await selector('vendorExpand')) await gesture('vendorsToggle');
      if (!await selector('vendor')) await gesture('vendorExpand');
      await gesture('vendor', { method: 'dblclick', effect: true });
      const ids = new Set(initial.map(row => row.connection_id));
      target = await wait(async () => {
        const added = (await send('rows'))?.filter(row => !ids.has(row.connection_id));
        return added?.length === 1 && added[0].clickhouse && added[0];
      });
      pending = false;
      changed = true;
    } else {
      const matches = initial.filter(row => p.connection_id ? row.connection_id === guid(p.connection_id) : row.label === p.label);
      if (matches.length > 1) fail('CLICKHOUSE_LABEL_AMBIGUOUS');
      if (!matches[0]?.clickhouse) fail('CLICKHOUSE_NOT_FOUND');
      [target] = matches;
    }
    await send('target', target.connection_id);
    const verified = action === 'connect' && scope === 'wizard' && p.verify !== false;
    if (action === 'disconnect' || (action === 'connect' && scope === 'list')) {
      const activate = action === 'connect';
      if ((target.status === 'on') !== activate) {
        await select();
        await gesture('listConnect', { arm: 'listConnect', effect: true });
        await wait(async () => (await send('row'))?.status === (activate ? 'on' : 'off'));
        pending = false;
        changed = true;
      }
      output = activate ? { live_verified: false } : {};
    } else if (action === 'test' && scope === 'list') {
      if (target.status === 'on') fail('CLICKHOUSE_TEST_UNAVAILABLE');
      await select();
      output = await runTest();
    } else if (action === 'connect' && !verified && !p.settings && target.status === 'on') {
      output = { live_verified: false };
    } else {
      let properties;
      if (p.include_properties) {
        await select();
        const wasOpen = await wait(() => send('inspector'));
        if (!wasOpen.open) await gesture('inspectorToggle');
        try { properties = await wait(() => send('properties')); }
        finally { if (!wasOpen.open) await gesture('inspectorToggle'); }
      }
      await open();
      let settings, controls;
      if (action === 'connect') {
        if (patch.connection_string !== undefined) await set('connection_string', patch.connection_string);
        if (patch.connection_timeout !== undefined) await set('connection_timeout', patch.connection_timeout);
        const draft = p.settings && await autoTitle();
        if (verified) tested = await runTest();
        if (verified && !tested.test_passed) {
          failure = 'CLICKHOUSE_CONNECT_TEST_FAILED';
          await close();
        } else {
          await gesture('execute', { arm: 'execute', effect: true });
          await ready('list');
          await wait(async () => {
            const active = await send('row');
            return active?.status === 'on' && (!draft || active.path === draft.connection_string);
          });
          pending = false;
          changed = true;
          output = { live_verified: verified };
        }
      } else {
        const before = await readSettings();
        if (action === 'read' || action === 'ssl_files') {
          if (p.include_controls) {
            const observed = await wait(() => send('controls'));
            controls = { ...observed, ssl: sslControls.fields,
              variable_sources: { ...observed.variable_sources, ...sslControls.variable_sources } };
          }
          if (p.connection_dialog) dialogState = await editPath(p.connection_dialog);
          await close();
          settings = before;
        } else {
          const trial = await configure();
          if (action === 'resize') await verifyResize();
          if (action === 'test') tested = await runTest();
          const write = action === 'update' || (action === 'create' &&
            (p.settings || p.connection_dialog?.action === 'apply' || p.refresh_title || Object.keys(secrets).length));
          if (write) {
            await gesture('done', { arm: 'done', effect: true });
            await ready('list');
          } else await close(p.verify_stay_open);
          await open();
          settings = await readSettings();
          await close();
          const expected = write ? { ...trial } : before;
          if (write && expected.label_mode === 'custom' && expected.title === '') expected.title = 'ClickHouse';
          const applied = await current();
          if (applied.path !== expected.connection_string ||
              (write && applied.label !== trial.title && applied.label !== expected.title)) fail('CLICKHOUSE_UNCONFIRMED');
          // Password writes cannot be verified by the reopened snapshot.
          const zeroReopenedEmpty = write && patch.lock_timeout === 0 && expected.lock_timeout === 0 &&
            settings.lock_timeout === null && applied.status !== 'on' && Object.keys(secrets).length === 0 &&
            equal({ ...expected, lock_timeout: null }, settings);
          if (!zeroReopenedEmpty && !equal(expected, settings)) fail('CLICKHOUSE_UNCONFIRMED');
          pending = false;
          if (write) changed = true;
          if (zeroReopenedEmpty) fail('CLICKHOUSE_LOCK_TIMEOUT_ZERO_NOT_APPLIED');
          if (action === 'test') output = { ...tested, tested_settings: trial };
        }
        output = { ...output, settings, ...(properties && { properties }), ...(controls && { controls }),
          ...(dialogState && { connection_dialog_state: dialogState }),
          ...(p.cancel_ssl && { ssl_dialog_cancelled: true }),
          ...(action === 'ssl_files' && { ssl_file_pickers: spec.sslPickers }),
          ...(action === 'resize' && { resize_verified: true }),
          ...(p.verify_stay_open && { stayed_open: true }),
          ...(secrets.password !== undefined && { secret_applied: true }),
          ...(secrets.keyPassword !== undefined && { ssl_key_secret_applied: true }) };
      }
    }
    card = await current();
    if (failure === 'CLICKHOUSE_CONNECT_TEST_FAILED') {
      if (card.path !== target.path) fail('CLICKHOUSE_UNCONFIRMED');
      changed = deactivated || card.status !== target.status;
      pending = false;
    }
  } catch (error) {
    failure = /^CLICKHOUSE_[A-Z_]+$/.test(error.message) ? error.message : 'CLICKHOUSE_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (handle) {
        if (await selector('deactivateNo')) await gesture('deactivateNo');
        if (await selector('pathCancel')) await gesture('pathCancel');
        if (await selector('sslFileCancel')) await gesture('sslFileCancel');
        if (await selector('sslCancel')) await gesture('sslCancel');
        if (await selector('promptCancel')) {
          await gesture('promptCancel');
          if (p.cluster_probe) await wait(() => send('result'));
          else await wait(() => selector('resultOK'));
        }
        if (await selector('clusterClose')) await gesture('clusterClose');
        if (await selector('clusterInput')) await gesture('clusterInput', { method: 'escape' });
        if (await selector('resultOK')) await gesture('resultOK');
        if (await selector('submitErrorOK')) await gesture('submitErrorOK');
        if (await selector('closeYes')) await gesture('closeYes');
        if (await where() === 'wizard') await close();
        if (await where() === 'list') await enterModule();
        if (await where() === 'module') await gesture('scenario', { method: 'dblclick' });
        await ready('scenario');
      }
      clean = true;
    } catch { failure = 'CLICKHOUSE_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }

  const ambiguous = pending || !clean || failure === 'CLICKHOUSE_UNCONFIRMED';
  if (failure) {
    output = failure === 'CLICKHOUSE_CONNECT_TEST_FAILED' ? { ...tested, live_verified: false } : {};
    if (changed && target) output.connection_id = target.connection_id;
  } else {
    output = {
      ...output, document_id: p.document_id, workflow_id: p.workflow_id, action, scope,
      connection_id: card.connection_id, provider: 'clickhouse', label: card.label,
      status: card.status, active: card.status === 'on',
    };
  }
  if (deactivated && clean) output.deactivated_for_edit = true;

  // Native messages and password controls never contribute strings to the receipt.
  const unsafeAddresses = [card?.path, output.settings?.connection_string, output.tested_settings?.connection_string,
    dialogState?.applied_string].filter(address => typeof address === 'string' && !safeAddress(address));
  const redact = value => {
    if (typeof value === 'string') {
      return /\x1b|\b(?:password|passwd|pwd|token|secret|authorization)\s*=|(?:^|\/\/|\s)[^\s:/@]*:[^\s:/@]*@/iu.test(value) ||
        unsafeAddresses.some(address => value.includes(address)) ||
        Object.values(secrets).some(secret => value.includes(secret)) ? '[redacted]' : value;
    }
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      const hideInitial = typeof value.applied_string === 'string' && !safeAddress(value.applied_string);
      return Object.fromEntries(Object.entries(value).map(([k, v]) => {
        if (hideInitial && (k === 'initial_server' || k === 'initial_database')) return [k, ''];
        return [k, ['label', 'title', 'comment', 'connection_string', 'login', 'cluster', 'summary', 'initial_server', 'initial_database',
          'applied_string', 'name', 'ca_cert_path', 'client_cert_path', 'client_key_path'].includes(k) ||
          (v && typeof v === 'object') ? redact(v) : v];
      }));
    }
    return value;
  };
  return receipt(task, {
    actionKey: 'connection.clickhouse',
    status: ambiguous ? 'AMBIGUOUS' : failure ? (changed ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED',
    output: redact(output), code: ambiguous ? 'CLICKHOUSE_UNCONFIRMED' : failure,
    effectPossible: changed || ambiguous, cleanupComplete: clean,
  });
}

export function bindClickHouse(task, runtime, guid, spec) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = ui.requireSession();
  const module = workflow.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.ParentNode === pkg && module.FWorkflowNode === workflow &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm';
  const F = W + ';ClickHouseDBConnectionWizard', R = F + ';pedDatabasePath;DatabasePathForm';
  const S = W + ';SSLParamsForm', P = 'DBLoginPromptForm';
  const vendorBranch = C + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
  const id = async model => guid(await model?.Guid) ?? guid(await model?.FConnectionNode?.Guid);
  const tid = el => el?.getAttribute('data-tid');
  const exact = (name, root = document) => ui.inside(root, name);
  const ends = (root, suffix) => root ? ui.one(ui.all('[data-tid]', root).filter(el => tid(el).endsWith(suffix))) : null;
  const enabled = el => ui.visible(el) && !el.disabled && !ui.native(el)?.disabled &&
    !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]');
  const control = (el, caption) => {
    if (!enabled(el) || (caption && ui.text(el) !== caption)) return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el
      ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const errorBox = () => ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const errors = spec.errors.map(([key, pattern]) => [key, new RegExp(pattern, 'i')]);
  const category = message => errors.find(([, pattern]) => pattern.test(message))[0];
  const timeouts = ['send_timeout', 'recv_timeout', 'connection_timeout', 'busy_timeout'];
  const flags = ['login_prompt', 'local_timezone', 'system_tables', 'quote_names',
    'without_client', 'single_session', 'use_ssl'];
  let target, submission, sslPickerArmed;

  function checkSession() {
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.document === document && prep.id === task.documentId && prep.receipts.get(task.sourceOperation) === prepare &&
      !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom === tab &&
      ui.visible(tab) && tab.classList.contains('x-tab-active') && pkg.ReadOnly === false &&
      pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');
  }

  function completeRows(store) {
    const rows = ui.readCompleteStoreRows(store);
    if (rows.complete) return rows.items;
    // Studio populates local Ext stores with add(), without a load cycle.
    if (rows.reason !== 'store_not_loaded' || store.isLoaded !== undefined || store.complete !== undefined ||
        store.loadCount !== undefined || store.isFiltered?.()) return null;
    const range = store.getRange?.();
    return Array.isArray(range) && range.length === store.getCount?.() && !(store.getTotalCount?.() > range.length) &&
      range.length <= 200 ? range : null;
  }

  return async (command, value) => {
    checkSession();
    const controller = card.Controller, node = controller?.Node?.data?.node, view = controller?.FController;
    const wizardNode = node?.ParentNode;
    const where = node === workflow ? 'scenario' : node === module ? 'module'
      : node === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : wizardNode?.ParentNode === connections && view?.FModelNode === wizardNode.FConnectionNode &&
        await id(wizardNode) === target ? 'wizard' : null;
    checkSession();
    const sameView = () => card.Controller === controller && controller.FController === view && controller.Node?.data?.node === node;
    if (!where || !sameView()) return null;

    const wizard = where === 'wizard' && exact(W), root = view?.FView?.el?.dom;
    const overlays = ui.classifyOverlays();
    const picker = wizard && sslPickerArmed && exact('OpenDialogForm');
    if (picker) {
      const sslParent = exact(S), box = ui.native(picker), manager = globalThis.Ext.WindowManager;
      const layer = ui.classifyOverlays({ prep, ownedWizard: wizard, expectedModal: picker });
      if (submission?.button !== 'sslOpen' || sslPickerArmed !== sslParent ||
          !overlays.dialogs.includes(picker) || !overlays.dialogs.includes(sslParent) ||
          box?.$className !== 'bg.filedialog.view.OpenDialogForm' || box.modal !== true ||
          box.zIndexManager !== manager || manager?.getActive?.() !== box || layer.menus.length ||
          layer.foreignDialogs.some(el => el !== sslParent) ||
          layer.blockingMasks.some(el => el !== sslParent || !el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))) return null;
      return command === 'control' && value === 'sslFileCancel'
        ? control(exact('OpenDialogForm;btnCancel', picker), 'Отмена') : null;
    }
    const dialog = ui.one(overlays.dialogs, 'Studio dialog');
    const quiet = !overlays.hasBlockingOverlay;
    const maskSelector = '.bg-mask-message:not(.x-mask):not(.x-mask-msg)';
    const listMask = where === 'list' && root?.closest(maskSelector);
    const cardMask = card.el?.dom?.matches(maskSelector) && card.el.dom;
    const modal = dialog && ui.classifyOverlays({
      ownedWizard: wizard || cardMask || listMask, expectedModal: dialog,
    });
    const expected = modal && modal.foreignDialogs.length === 0 && modal.menus.length === 0 &&
      modal.blockingMasks.every(mask => where === 'list' && mask === listMask);
    const box = expected && ui.native(dialog), armed = submission?.button;
    const ownedNormal = box && box === globalThis.Ext.Msg && submission && box.cfg !== submission.normal;
    const ownedError = box && box === errorBox() && submission && box.cfg !== submission.error;
    const message = ui.text(box?.msg?.el?.dom ?? dialog);
    const msg = (suffix, caption) => {
      const button = ends(dialog, ';tlb;' + suffix);
      return /^msgbox(?:-\d+)?;/.test(tid(button) ?? '') ? control(button, caption) : null;
    };
    const warning = ownedNormal && where === 'list' && armed === 'listConfig' &&
      message.includes('Настройка узла приведет к его деактивации.');
    const closeConfirm = wizard && armed === 'close' && ownedNormal &&
      ui.findCloseConfirmDialog({ prep, ownedWizard: wizard })?.dialog === dialog;
    const path = wizard && box && armed === 'pathOpen' && dialog === exact(R) &&
      box.$className === 'bg.wizards.connection.view.DatabasePathForm';
    const ssl = wizard && box && armed === 'sslOpen' && dialog === exact(S) &&
      box.$className === 'bg.wizards.connection.view.SSLParamsForm';
    const promptPath = box && dialog === exact(P) && ui.native(exact(P + ';edtDatabasePath', dialog));
    const prompt = promptPath?.readOnly === true && ['test', 'cluster'].includes(armed) &&
      box.$className === 'bg.app.view.DBLoginPromptForm' &&
      ui.native(exact(P + ';edtDatabaseTag', dialog))?.readOnly === true &&
      promptPath.getValue?.() === submission.address;
    const passed = ownedNormal && armed === 'test' && message.includes('Тестирование соединения прошло успешно');
    const failed = armed === 'test' && ownedError;
    const detail = ends(dialog, ';cmpDetailText');
    const diagnostics = failed ? [message, ui.text(ends(dialog, ';MessagesView')), ui.text(detail)].join(' ') : '';
    const clusterToast = armed === 'cluster' && wizard && ui.one([...new Set(ui.all('.bg-notify-msg-color-error')
      .filter(el => /кластер|cluster/i.test(ui.text(el)) && !submission.toasts.includes(el))
      .map(el => el.closest('.x-window') ?? el))], 'cluster notification');
    const clusterOverlay = clusterToast && ui.classifyOverlays({ prep, ownedWizard: wizard, expectedModal: clusterToast });
    const ownsClusterToast = clusterOverlay && !clusterOverlay.hasBlockingOverlay;
    const clusterField = armed === 'cluster' && wizard && exact(F + ';' + spec.fields.cluster, wizard);
    const clusterCmp = ui.native(clusterField);
    const clusterPicker = clusterCmp?.isExpanded && clusterCmp.getPicker?.()?.el?.dom;

    const field = name => {
      if (wizard && quiet && spec.fields[name]) return exact(F + ';' + spec.fields[name], wizard);
      if (path && spec.pathFields[name]) return exact(R + ';' + spec.pathFields[name], dialog);
      if (ssl && spec.sslFields[name]) return exact(S + ';' + spec.sslFields[name], dialog);
      if (prompt && spec.promptFields[name]) return exact(P + ';' + spec.promptFields[name], dialog);
      return null;
    };
    const secretField = name => ['password', 'keyPassword', 'promptPassword'].includes(name);
    const controlEditable = el => enabled(el) && ui.native(el)?.readOnly !== true;
    const inputEditable = el => controlEditable(el) && ui.native(el)?.inputEl?.dom?.readOnly !== true;
    const state = name => {
      if (secretField(name)) return null;
      const el = field(name), cmp = ui.native(el);
      if (typeof cmp?.getValue !== 'function') return null;
      const raw = cmp.getValue();
      const choices = spec.choices[name];
      let v = choices ? Object.keys(choices).find(key => String(choices[key]) === String(raw)) : raw;
      if (name === 'lock_timeout' && v === undefined && raw !== undefined) v = raw === null || raw === '' ? null : Number(raw);
      if (!choices && v == null) v = spec.strings.includes(name) ? '' : null;
      const editable = choices || typeof v === 'boolean' ? controlEditable(el) : inputEditable(el);
      return v !== undefined ? { value: v, editable } : null;
    };
    const snapshot = names => {
      const entries = names.map(name => [name, state(name)?.value]);
      const incomplete = entries.some(([name, value]) => {
        // CH-78 permits a null lock timeout once the other wizard fields have loaded.
        if (name === 'lock_timeout' && value === null) return false;
        if (value == null) return true;
        if (timeouts.includes(name)) return !Number.isInteger(value);
        if (flags.includes(name)) return typeof value !== 'boolean';
        return false;
      });
      return incomplete ? null : Object.fromEntries(entries);
    };
    const raw = (root, tid) => ui.one([...root.querySelectorAll('[data-tid=' + JSON.stringify(tid) + ']')]);
    const variableSources = (root, base, names) => Object.fromEntries(Object.entries(names).map(([name, suffix]) => {
      const property = base + ';ped' + suffix;
      const toggle = raw(root, property + ';SwitchButton');
      const selector = raw(root, property + ';VariableControl');
      const store = ui.native(selector)?.getStore?.(), count = store?.getCount?.();
      return [name, {
        switch_visible: ui.visible(toggle), selector_visible: ui.visible(selector),
        option_count: !store?.isLoading?.() && Number.isInteger(count) && count >= 0 ? count : null,
      }];
    }));
    const availability = (el, editable) => ({ present: Boolean(el), visible: ui.visible(el), editable });

    if (command === 'where') return where;
    if (command === 'quiet') return quiet;
    if (command === 'target' && where === 'list' && quiet) { target = value; return true; }
    if (command === 'arm' && quiet) {
      const store = value.button === 'cluster' && ui.native(field('cluster'))?.getStore?.();
      submission = { ...value, normal: globalThis.Ext.Msg?.cfg, error: errorBox()?.cfg,
        toasts: ui.all('.bg-notify-msg-color-error'), store, loadCount: store?.loadCount, loaded: store?.isLoaded?.() };
      sslPickerArmed = null;
      return true;
    }
    if (command === 'field') return state(value);
    if (command === 'snapshot' && wizard && quiet) return snapshot(spec.snapshotFields);
    if (command === 'width' && wizard && quiet) {
      return exact(W + ';cntCenter', wizard)?.getBoundingClientRect().width || null;
    }
    if (command === 'ssl' && ssl) return snapshot(spec.sslNames);
    if (command === 'sslControls' && ssl) return {
      fields: Object.fromEntries(Object.entries(spec.sslFields).map(([name, suffix]) => {
        const el = raw(dialog, S + ';' + suffix);
        return [name, availability(el, ['use_ssl', 'cert_check_mode'].includes(name) ? controlEditable(el) : inputEditable(el))];
      })),
      variable_sources: variableSources(dialog, S, spec.sslVariableSources),
    };
    if (command === 'controls' && wizard && quiet) {
      const fields = Object.fromEntries(Object.entries(spec.availability).map(([name, suffix]) => {
        const el = raw(wizard, F + ';' + suffix);
        const editable = name === 'password' || name === 'busy_timeout' ? inputEditable(el) : controlEditable(el);
        return [name, availability(el, editable)];
      }));
      return { ...fields, variable_sources: variableSources(wizard, F, spec.variableSources) };
    }
    if (command === 'passwordPolicy' && wizard && quiet) {
      const loginPrompt = state('login_prompt'), password = field('password');
      return loginPrompt && password && { prompt: loginPrompt.value, promptEditable: loginPrompt.editable, passwordEditable: inputEditable(password) };
    }
    if (command === 'secretEquals' && secretField(value.name)) {
      const cmp = ui.native(field(value.name));
      return cmp?.inputEl?.dom?.type === 'password' && cmp.getValue?.() === value.value;
    }
    if (command === 'detailsVisible') return Boolean(failed && detail);
    if (command === 'result') {
      if (prompt) return 'prompt';
      if (passed) return { test_passed: true };
      if (failed) return { test_passed: false, test_error_category: category(diagnostics) };
      if (ownsClusterToast) return { test_passed: false, test_error_category: category(ui.text(clusterToast)) };
      if (quiet && ui.visible(clusterPicker)) {
        const store = clusterCmp.getStore?.(), rows = ui.readCompleteStoreRows(store);
        const newLoad = store !== submission.store || store?.loadCount > (submission.loadCount ?? 0) ||
          (submission.loaded === false && store?.isLoaded?.() === true);
        if (newLoad && rows.complete) return { test_passed: true, cluster_count: rows.items.length };
      }
      return null;
    }

    if (command === 'control') {
      if (closeConfirm && value === 'closeYes') return msg('yes', 'Да');
      if (closeConfirm && value === 'closeNo') return msg('no', 'Нет');
      if (warning && value === 'deactivateNo') return msg('cancel', 'Нет');
      if ((passed || failed) && value === 'resultOK') return msg('ok');
      if (ownedError && ['done', 'execute', 'listConnect'].includes(armed) && value === 'submitErrorOK') return msg('ok');
      if (failed && value === 'details' && !detail && category(diagnostics) === 'other') {
        return control(ends(dialog, 'DetailPanel;btnDetais'));
      }
      if (path && value === 'pathApply') return control(exact(R + ';btnApply', dialog));
      if (path && value === 'pathCancel') return control(exact(R + ';btnCancel', dialog), 'Отмена');
      if (ssl && value === 'sslApply') return control(exact(S + ';btnApply', dialog));
      if (ssl && value === 'sslCancel') return control(exact(S + ';btnCancel', dialog), 'Отмена');
      if (prompt && value === 'promptApply') return control(exact(P + ';btnApply', dialog), 'Подключиться');
      if (prompt && value === 'promptCancel') return control(exact(P + ';btnCancel', dialog), 'Отмена');
      if (ownsClusterToast && value === 'clusterClose') return control(ends(clusterToast, ';p.h;close'));
      if (quiet && value === 'clusterInput' && ui.visible(clusterPicker)) return control(clusterCmp.inputEl?.dom);
      if (Array.isArray(value)) {
        const [kind, name, choice] = value, el = field(name), cmp = ui.native(el);
        if (kind === 'sslPicker' && ssl && task.parameters.action === 'ssl_files' && spec.sslPickers.includes(name)) {
          const button = control(exact(S + ';' + spec.sslFields[name] + ';trg_picker', dialog));
          if (button) sslPickerArmed = dialog;
          return button;
        }
        if (!(kind === 'input' ? inputEditable(el) : controlEditable(el))) return null;
        if (kind === 'input') {
          const input = cmp?.inputEl?.dom;
          return input && (input.type === 'password') === secretField(name) ? control(input) : null;
        }
        if (kind === 'display') return control(exact(tid(el) + ';DisplayEl', el));
        if (kind === 'picker') return control(exact(tid(el) + ';trg_picker', el));
        if (kind === 'option') {
          const picker = cmp?.isExpanded && cmp.getPicker?.()?.el?.dom;
          const store = cmp?.getStore?.();
          if (!ui.visible(picker) || !store || store.isLoading?.() || store.getRemoteFilter?.() ||
              store.isBufferedStore || store.getProxy?.()?.enablePaging) return null;
          let rows = completeRows(store);
          if (!rows) {
            // Studio filters out the signature-only certificate mode for ClickHouse.
            const range = store.getRange?.();
            if (!Array.isArray(range) || range.length !== store.getCount?.() || range.length > 200 ||
                store.isLoaded === false || !(store.isFiltered?.() || store.getTotalCount?.() > range.length)) return null;
            rows = range;
          }
          const record = ui.one(rows.filter(row => String(row.get(cmp.valueField)) === String(choice)));
          if (!record) return null;
          const caption = String(record.get(cmp.displayField)).trim();
          return control(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === caption)));
        }
        return null;
      }
      if (quiet && wizard) {
        const buttons = {
          close: W + ';btnClose', done: W + ';btnDone', execute: W + ';btnExecute',
          test: F + ';btnTestConnection', pathOpen: F + ';pedDatabasePath;ValueControl;trg_picker',
          sslOpen: F + ';edtSSLParams;trg_btnSSLOpenParams', refreshTitle: F + ';fldLabel;trg_trgReturnDefaultConnectionTitle',
          clusterPicker: F + ';' + spec.fields.cluster + ';trg_picker',
          resize: W + ';btnResize',
        };
        return buttons[value] ? control(exact(buttons[value], wizard)) : null;
      }
      if (quiet && (where === 'scenario' || where === 'list')) {
        const tree = exact('MF;MapTreeForm;tree');
        if (value === 'crumb') return control(ui.one(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
          .filter(el => ui.native(el)?._node?.data?.node === module)));
        if (value === 'navigator') return !tree && control(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
        if (value === 'navigatorRow' && tree) {
          const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
          return control(ui.one(ui.all('[data-tid$=";TreeText"]', tree).filter(el =>
            render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
        }
      }
      if (quiet && where === 'module' && (value === 'connections' || value === 'scenario') && root) {
        const caption = value === 'connections' ? 'Подключения' : task.workflowRef.navigation_path.at(-1).label;
        return control(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root).filter(el => ui.text(el) === caption)));
      }
    }

    if (where !== 'list' || !ui.visible(root) || (!quiet && !warning)) return null;
    if (quiet && command === 'control') {
      if (value === 'vendor') return control(exact(vendorBranch + '>ClickHouse;TreeText', root));
      if (value === 'vendorExpand') return control(exact(vendorBranch + ';TreeExpander', root));
      if (value === 'vendorsToggle') return control(exact(C + ';tbrActions;btnShowVendors', root));
    }
    const source = ext.GetStoreSource?.(view.Store) ?? view.Store;
    if (view.Store?.isLoading?.() || view.Store?.getRemoteFilter?.() || view.Store?.isBufferedStore) return null;
    const records = completeRows(source);
    if (!records) return null;
    const rows = await Promise.all(records.map(async ({ data }) => ({
      connection_id: await id(data.Data), label: data.Title, path: data.ConnectionPath,
      clickhouse: data.IconCls === 'bg-vendor-icon-clickhousedbconnection' && data.Group === 'ClickHouse',
      status: spec.statuses[data.ConnectionStatus],
    })));
    checkSession();
    const after = completeRows(source);
    if (!sameView() || (ext.GetStoreSource?.(view.Store) ?? view.Store) !== source || after?.length !== records.length ||
        !records.every((record, i) => after[i] === record) || rows.some(row => !row.connection_id || !row.status) ||
        new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (command === 'rows') return rows;
    const index = rows.findIndex(row => row.connection_id === target && row.clickhouse);
    if (index === -1) return null;
    const row = rows[index], record = records[index], list = view.ListView, render = list.getView?.() ?? list;
    const selected = () => {
      const selection = ext.GetSelectedGridRecords(list);
      return selection?.length === 1 && selection[0] === record;
    };
    if (command === 'row') return row;
    if (command === 'selected') return selected();
    if (command === 'control' && value === 'row' && quiet) {
      const el = render.getNode(record);
      return el && root.contains(el) && render.getRecord(el) === record && control(el);
    }
    if (command === 'control' && value === 'groupExpand' && quiet && !ui.visible(render.getNode(record))) {
      return control(exact(C + ';cntTile;ListView;tbl;GroupHeader;ClickHouse', root));
    }
    if (!selected()) return null;
    const inspectorButton = exact(C + ';btnShowDescription', root);
    if (command === 'inspector' && quiet) return inspectorButton && { open: inspectorButton.classList.contains('x-btn-pressed') };
    if (command === 'properties' && quiet) {
      const inspector = view.FPropertyInspector;
      const propertyNode = inspector?.FModelNode;
      if (!propertyNode || (propertyNode !== record.data.Data && await id(propertyNode) !== target)) return null;
      checkSession();
      if (!sameView() || !selected() || inspector.FModelNode !== propertyNode || ui.classifyOverlays().hasBlockingOverlay) return null;
      const tree = ui.native(exact(C + ';PropertyInspector;trpInspector', root)) ??
        ui.native(exact(C + ';PropertyInspector;trpInspector;tree', root));
      const propertyRoot = tree?.getStore?.()?.getRoot?.() ?? tree?.getRootNode?.();
      if (!propertyRoot?.childNodes?.length) return null;
      let collapsed;
      propertyRoot.cascadeBy(node => {
        if (!collapsed && node !== propertyRoot && node.isLeaf?.() === false && node.isExpanded?.() === false) collapsed = node;
      });
      if (collapsed) {
        if (!collapsed.isLoading?.()) collapsed.expand(false);
        return null;
      }
      const properties = [];
      propertyRoot.cascadeBy(node => {
        if (node === propertyRoot) return;
        const name = node.data.text ?? node.data.Name;
        if (typeof name !== 'string') return;
        const raw = node.data.DisplayValue ?? node.data.TuneValue ?? node.data.value;
        const safe = (name === 'Настройка кавычек' && raw === 'Двойные кавычки') ||
          (/^(?:Системные таблицы|Использовать кавычки|Без клиента)$/iu.test(name) && typeof raw === 'boolean');
        properties.push({ name, depth: Math.max(0, node.getDepth() - 1), ...(safe ? { value: raw } : { value_redacted: true }) });
      });
      return properties.length && properties.length <= 400 ? properties : null;
    }
    if (command !== 'control') return null;
    if (warning && value === 'deactivateYes' && row.status === 'on' && task.parameters.allow_deactivate) return msg('yes', 'Да');
    if (!quiet) return null;
    if (value === 'inspectorToggle') return control(inspectorButton);
    if ((value === 'listConfig' && row.status === 'on' && !task.parameters.allow_deactivate) ||
        (value === 'listTest' && row.status === 'on') ||
        (value === 'listConnect' && (row.status === 'on') !== (task.parameters.action === 'disconnect'))) return null;
    const buttons = { listConfig: 'btnConfigConnection', listTest: 'btnTestConnection', listConnect: 'btnConnect' };
    return buttons[value] ? control(exact(C + ';tbrActions;' + buttons[value], root)) : null;
  };
}
