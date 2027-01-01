export async function runMySql(page, task, runtime, poll, _evaluate, bind, receipt, guid,
  safeAddress, hasCredentialAssignment, spec, secrets) {
  const p = task.parameters, { action, scope } = p, patch = p.settings ?? {};
  const writesSettings = action === 'create' || action === 'update';
  const requiresPoolMode = original => (patch.single_session ?? original.single_session) === true &&
    patch.clear_pool !== undefined && patch.clear_pool !== original.clear_pool;
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fail = code => { throw Error(code); };
  let handle, target, card, output, failure, dialogState, tested, consumers;
  let changed = false, pending = false, clean = false, restoring = false, deactivated = false;
  const send = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (step, ms = 5000) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 10000)), step);
  const selector = name => send('control', name);
  const gesture = async (name, { method = 'click', value, arm, address, effect = false } = {}) => {
    const control = await wait(() => selector(name));
    const locator = page.locator(control);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await selector(name) !== control) fail('MYSQL_CONTROL_CHANGED');
    if (arm && !await send('arm', { button: arm, address })) fail('MYSQL_CONTROL_CHANGED');
    if (effect) pending = true;
    if (method === 'fill') {
      await locator.fill(String(value), options);
      await locator.press('Tab', options);
    } else if (method === 'blur') {
      await locator.focus(options);
      await locator.press('Tab', options);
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
    if (active && !p.allow_deactivate) fail('MYSQL_ACTIVE_DEACTIVATE_REQUIRED');
    await select();
    await gesture('listConfig', { arm: 'listConfig', effect: active });
    const stage = await wait(async () => await where() === 'wizard' ? 'wizard'
      : await selector('deactivateNo') ? 'warning' : null);
    if (stage === 'warning') {
      if (!p.allow_deactivate) {
        await gesture('deactivateNo');
        await ready('list');
        fail('MYSQL_ACTIVE_DEACTIVATE_REQUIRED');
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
      if (!equal(await wait(() => send('snapshot')), before)) fail('MYSQL_UNCONFIRMED');
      await gesture('close', { arm: 'close' });
    }
    await gesture('closeYes');
    await ready('list');
  };

  const field = name => wait(() => send('field', name));
  const waitEditable = name => wait(async () => (await send('field', name))?.editable);
  const set = async (name, value) => {
    if (name === 'lock_timeout' && value === 2147483647) value = 'infinite';
    const state = await field(name);
    if (equal(state.value, value)) return;
    const wire = spec.choices[name]?.[value];
    if (!(wire === undefined ? state.editable : state.selectable)) fail('MYSQL_FIELD_DISABLED');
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
    // MYSQL-17: a single space is preserved literally as the automatic title.
    return settings && (settings.label_mode !== 'auto' ||
      settings.title === (settings.connection_string !== '' ? settings.connection_string : 'MySQL')) && settings;
  });

  const editPath = async request => {
    const source = (await field('connection_string')).value;
    await gesture('pathOpen', { arm: 'pathOpen' });
    // The dialog splits the source, so a credential fragment may look safe on its own.
    const showInitial = safeAddress(source);
    const initial_server = showInitial ? (await field('server')).value : '';
    const initial_database = showInitial ? (await field('database')).value : '';
    let applied_string = null;
    if (request.server !== undefined) await set('server', request.server);
    if (request.database !== undefined) await set('database', request.database);
    if (request.action === 'apply') {
      // Studio may reuse the dialog with stale cancelled values and writes "null:db" if server is empty.
      if (!safeAddress(request.server) || !safeAddress(request.database) ||
          (request.server === '' && request.database !== '') ||
          (await field('server')).value !== request.server ||
          (await field('database')).value !== request.database) {
        fail('MYSQL_PATH_UNCONFIRMED');
      }
      await gesture('pathApply');
      await ready('wizard');
      await gesture(['input', 'connection_string'], { method: 'blur' });
      applied_string = (await autoTitle()).connection_string;
      const expected = request.database ? request.server + ':' + request.database : request.server;
      if (applied_string !== expected) fail('MYSQL_PATH_UNCONFIRMED');
    } else {
      await gesture('pathCancel');
      await ready('wizard');
      if ((await field('connection_string')).value !== source) fail('MYSQL_PATH_UNCONFIRMED');
    }
    return { initial_server, initial_database, applied_string };
  };
  const ssl = async (edits, keyPassword) => {
    await gesture('sslOpen', { arm: 'sslOpen' });
    const entries = Object.entries(edits ?? {});
    if (edits?.use_ssl === true) await set('use_ssl', true);
    for (const [name, value] of entries) {
      if (name !== 'use_ssl') await set(name, value);
    }
    if (keyPassword !== undefined) await fillSecret('keyPassword', keyPassword);
    if (edits?.use_ssl === false) await set('use_ssl', false);
    const settings = await wait(() => send('ssl'));
    const apply = entries.length > 0 || keyPassword !== undefined;
    await gesture(apply ? 'sslApply' : 'sslCancel');
    await ready('wizard');
    const expectEmptySummary = !settings.use_ssl ||
      (settings.cert_check_mode === 'disable' && !settings.ca_cert_path &&
        !settings.client_cert_path && !settings.client_key_path);
    const summary = await wait(async () => {
      const state = await send('field', 'summary');
      if (!state || state.value == null) return null;
      return expectEmptySummary ? (state.value === '' ? state : null) : (state.value !== '' ? state : null);
    });
    return { ...settings, summary: summary.value };
  };
  const readSettings = async () => ({ ...await wait(() => send('snapshot')), ssl: await ssl() });
  const configure = async () => {
    if (secrets.password !== undefined || patch.login_prompt === false) {
      const policy = await wait(() => send('passwordPolicy'));
      if (!policy.promptEditable || (policy.prompt === false && !policy.passwordEditable)) {
        fail('MYSQL_PASSWORD_SAVE_DISABLED');
      }
    }
    if (patch.connection_string !== undefined) await set('connection_string', patch.connection_string);
    if (p.connection_dialog) dialogState = await editPath(p.connection_dialog);
    if (patch.label_mode === 'auto' && !safeAddress((await field('connection_string')).value)) {
      fail('MYSQL_UNSAFE_ADDRESS');
    }
    if (patch.label_mode !== undefined || patch.title !== undefined || p.refresh_title) {
      await set('label_mode', patch.label_mode ?? 'custom');
    }
    if (p.refresh_title && (await field('title')).value !== 'MySQL') await gesture('refreshTitle');
    if (p.refresh_title) await wait(async () => (await field('title')).value === 'MySQL');

    if (patch.single_session === false) {
      if (patch.busy_timeout !== undefined) await set('busy_timeout', patch.busy_timeout);
      await set('single_session', false);
      if (patch.clear_pool !== undefined) {
        await waitEditable('clear_pool');
        await set('clear_pool', patch.clear_pool);
      }
    } else if (patch.single_session === true) {
      // A wizard trial can still edit the flag before locking it because it discards the edits.
      if (!writesSettings && patch.clear_pool === false) await set('clear_pool', false);
      await set('single_session', true);
      if (patch.busy_timeout !== undefined) {
        await waitEditable('busy_timeout');
        await set('busy_timeout', patch.busy_timeout);
      }
    }

    const handled = new Set(['connection_string', 'label_mode', 'login_prompt']);
    if (patch.single_session !== undefined) {
      handled.add('single_session');
      handled.add('clear_pool');
      handled.add('busy_timeout');
    }
    for (const name of Object.keys(spec.fields)) {
      if (Object.hasOwn(patch, name) && !handled.has(name)) {
        await set(name, patch[name]);
      }
    }
    if (patch.login_prompt !== undefined || secrets.password !== undefined) {
      await set('login_prompt', patch.login_prompt ?? false);
    }
    if (secrets.password !== undefined || patch.login_prompt === false) {
      const policy = await wait(() => send('passwordPolicy'));
      if (!policy.passwordEditable && !policy.prompt) fail('MYSQL_PASSWORD_SAVE_DISABLED');
      if (policy.prompt) fail('MYSQL_PASSWORD_EDIT_UNAVAILABLE');
      if (secrets.password !== undefined) await fillSecret('password', secrets.password);
    }
    return { ...await autoTitle(), ssl: await ssl(patch.ssl, secrets.keyPassword) };
  };

  const runTest = async () => {
    const address = scope === 'list'
      ? (await current()).path
      : (await wait(() => send('snapshot'))).connection_string;
    if (!safeAddress(address)) fail('MYSQL_UNSAFE_ADDRESS');
    await gesture(scope === 'list' ? 'listTest' : 'test', { arm: 'test', address, effect: true });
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
    await gesture('resultOK');
    await ready(scope === 'list' ? 'list' : 'wizard');
    pending = false;
    if (scope === 'list') changed = true;
    return result;
  };

  try {
    if (action === 'connect' && scope === 'list' && p.verify === true) fail('MYSQL_VERIFY_REQUIRES_WIZARD');
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${guid},${JSON.stringify(spec)})`);
    await ready('scenario');
    if (action === 'create' && requiresPoolMode({ single_session: false, clear_pool: false })) {
      fail('MYSQL_POOL_MODE_REQUIRED');
    }
    if (action === 'delete' && p.confirm_delete) {
      consumers = await wait(() => send('consumers'));
    }
    await enterModule();
    await gesture('connections', { method: 'dblclick' });
    await ready('list');
    const initial = await wait(() => send('rows'));
    if (action === 'create') {
      if (initial.length >= 200) fail('MYSQL_CAPACITY');
      if (!await selector('vendor') && !await selector('vendorExpand')) await gesture('vendorsToggle');
      if (!await selector('vendor')) await gesture('vendorExpand');
      await gesture('vendor', { method: 'dblclick', effect: true });
      const ids = new Set(initial.map(row => row.connection_id));
      target = await wait(async () => {
        const added = (await send('rows'))?.filter(row => !ids.has(row.connection_id));
        return added?.length === 1 && added[0].mysql && added[0];
      });
      pending = false;
      changed = true;
    } else {
      const matches = initial.filter(row => p.connection_id ? row.connection_id === guid(p.connection_id) : row.label === p.label);
      if (matches.length > 1) fail('MYSQL_LABEL_AMBIGUOUS');
      if (!matches[0]?.mysql) fail('MYSQL_NOT_FOUND');
      [target] = matches;
    }
    await send('target', target.connection_id);
    const verified = action === 'connect' && scope === 'wizard' && p.verify !== false;
    if (action === 'delete') {
      if (p.confirm_delete) {
        if (consumers.incomplete || !['private', 'protected'].includes(target.access_modifier)) {
          fail('MYSQL_CONSUMERS_UNVERIFIABLE');
        }
        if (consumers.ids.includes(target.connection_id)) fail('MYSQL_HAS_CONSUMERS');
        if (!target.deletable) fail('MYSQL_DELETE_UNAVAILABLE');
      }
      await select();
      await gesture('listDelete', { arm: 'listDelete' });
      await wait(async () => await selector('deleteYes') && await selector('deleteNo'));
      if (p.confirm_delete) {
        await gesture('deleteYes', { effect: true });
        await ready('list');
        await wait(async () => {
          const rows = await send('rows');
          return rows?.length === initial.length - 1 && !rows.some(row => row.connection_id === target.connection_id);
        });
        pending = false;
        changed = true;
        card = target;
        output = { deleted: true, cancelled: false };
      } else {
        await gesture('deleteNo');
        await ready('list');
        await wait(async () => {
          const rows = await send('rows');
          return rows?.length === initial.length && rows.some(row => row.connection_id === target.connection_id);
        });
        card = await current();
        output = { deleted: false, cancelled: true };
      }
    } else if (action === 'disconnect' || (action === 'connect' && scope === 'list')) {
      const activate = action === 'connect';
      if ((target.status === 'on') !== activate) {
        await select();
        await gesture('listConnect', { arm: 'listConnect', effect: true });
        await wait(async () => {
          const status = (await send('row'))?.status;
          // MYSQL-164: after deactivation Studio may transition quickly from off to untested.
          return activate ? status === 'on' : (status === 'off' || status === 'untested');
        });
        pending = false;
        changed = true;
      }
      output = activate ? { live_verified: false } : {};
      card = await current();
    } else if (action === 'test' && scope === 'list') {
      if (target.status === 'on') fail('MYSQL_TEST_UNAVAILABLE');
      await select();
      output = await runTest();
      card = await current();
    } else if (action === 'connect' && !verified && target.status === 'on') {
      output = { live_verified: false };
      card = await current();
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
      let settings;
      if (action === 'connect') {
        if (verified) tested = await runTest();
        if (verified && !tested.test_passed) {
          failure = 'MYSQL_CONNECT_TEST_FAILED';
          await close();
        } else {
          await gesture('execute', { arm: 'execute', effect: true });
          await ready('list');
          if ((await current()).status !== 'on') fail('MYSQL_UNCONFIRMED');
          pending = false;
          changed = true;
          output = { live_verified: verified };
        }
      } else {
        const before = await readSettings();
        if (action === 'update' && requiresPoolMode(before)) fail('MYSQL_POOL_MODE_REQUIRED');
        let write = false;
        if (action === 'read') {
          if (p.connection_dialog) dialogState = await editPath(p.connection_dialog);
          await close();
          settings = before;
        } else {
          const trial = await configure();
          if (action === 'test') tested = await runTest();
          write = action === 'update' || (action === 'create' &&
            (p.settings || p.connection_dialog?.action === 'apply' || p.refresh_title || Object.keys(secrets).length));
          if (write) {
            await gesture('done', { arm: 'done', effect: true });
            await ready('list');
          } else await close(p.verify_stay_open);
          await open();
          settings = await readSettings();
          await close();
          const expected = write ? { ...trial } : before;
          if (write && expected.label_mode === 'custom' && expected.title === '') expected.title = 'MySQL';
          const comparable = value => {
            const { summary: _summary, ...sslConfig } = value.ssl;
            return { ...value, ssl: sslConfig };
          };
          const applied = await current();
          if (!equal(comparable(expected), comparable(settings)) || applied.path !== expected.connection_string ||
              (write && applied.label !== trial.title && applied.label !== expected.title)) fail('MYSQL_UNCONFIRMED');
          pending = false;
          if (write) changed = true;
          if (action === 'test') output = { ...tested, tested_settings: trial };
        }
        output = { ...output, settings, ...(properties && { properties }), ...(dialogState && { connection_dialog_state: dialogState }),
          ...(p.verify_stay_open && { stayed_open: true }),
          ...(write && secrets.password !== undefined && { secret_applied: true }),
          ...(write && secrets.keyPassword !== undefined && { ssl_key_secret_applied: true }) };
      }
      card = await current();
    }
  } catch (error) {
    failure = /^MYSQL_[A-Z_]+$/.test(error.message) ? error.message : 'MYSQL_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (handle) {
        if (await selector('deleteNo')) await gesture('deleteNo');
        if (await selector('deactivateNo')) await gesture('deactivateNo');
        if (await selector('pathCancel')) await gesture('pathCancel');
        if (await selector('sslCancel')) await gesture('sslCancel');
        if (await selector('promptCancel')) {
          await gesture('promptCancel');
          await wait(() => selector('resultOK'));
        }
        if (await selector('resultOK')) await gesture('resultOK');
        if (await selector('submitErrorOK')) await gesture('submitErrorOK');
        if (await selector('closeYes')) await gesture('closeYes');
        if (await where() === 'wizard') await close();
        if (await where() === 'list') await enterModule();
        if (await where() === 'module') await gesture('scenario', { method: 'dblclick' });
        await ready('scenario');
      }
      clean = true;
    } catch { failure = 'MYSQL_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }

  const ambiguous = pending || !clean || failure === 'MYSQL_UNCONFIRMED';
  if (failure) {
    output = failure === 'MYSQL_CONNECT_TEST_FAILED' ? { ...tested, live_verified: false } : {};
    if (changed && target) output.connection_id = target.connection_id;
  } else {
    output = {
      ...output, document_id: p.document_id, workflow_id: p.workflow_id, action, scope,
      connection_id: card.connection_id, provider: 'mysql', label: card.label,
      status: card.status, active: card.status === 'on',
    };
  }
  if (deactivated && clean) output.deactivated_for_edit = true;

  // Native messages and password controls never contribute strings to the receipt.
  const unsafeAddresses = [card?.path, output.settings?.connection_string, output.tested_settings?.connection_string,
    dialogState?.applied_string].filter(address => typeof address === 'string' && !safeAddress(address));
  const redact = value => {
    if (typeof value === 'string') {
      return /\x1b|(?:^|\/\/|\s)[^\s:/@]*:[^\s:/@]*@/iu.test(value) ||
        hasCredentialAssignment(value) ||
        unsafeAddresses.some(address => value.includes(address)) ||
        Object.values(secrets).some(secret => value.includes(secret)) ? '[redacted]' : value;
    }
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      const hideInitial = unsafeAddresses.length > 0 &&
        (typeof value.applied_string === 'string' ? !safeAddress(value.applied_string) : true);
      return Object.fromEntries(Object.entries(value).map(([k, v]) => {
        if (hideInitial && (k === 'initial_server' || k === 'initial_database')) return [k, ''];
        return [k, ['label', 'title', 'comment', 'connection_string', 'login', 'summary', 'initial_server', 'initial_database',
          'applied_string', 'name', 'ca_cert_path', 'client_cert_path', 'client_key_path'].includes(k) ||
          (v && typeof v === 'object') ? redact(v) : v];
      }));
    }
    return value;
  };
  return receipt(task, {
    actionKey: 'connection.mysql',
    status: ambiguous ? 'AMBIGUOUS' : failure ? (changed ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED',
    output: redact(output), code: ambiguous ? 'MYSQL_UNCONFIRMED' : failure,
    message: !ambiguous && failure === 'MYSQL_POOL_MODE_REQUIRED'
      ? 'Change clear_pool in pool mode before enabling single_session.' : undefined,
    effectPossible: changed || ambiguous, cleanupComplete: clean,
  });
}

export function bindMySql(task, runtime, guid, spec) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = ui.requireSession();
  const module = workflow.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.ParentNode === pkg && module.FWorkflowNode === workflow &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const C = prefix + ';ConnectionsViewWizard', W = prefix + ';WizardModelConnectionForm';
  const F = W + ';MySQLUniDACDBConnectionWizard', R = F + ';pedDatabasePath;DatabasePathForm';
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
  const timeouts = ['wait_timeout_transaction', 'connection_timeout', 'busy_timeout'];
  const flags = ['login_prompt', 'without_client', 'system_tables', 'quote_names',
    'clear_pool', 'single_session', 'use_ssl'];
  const access = ['private', 'protected', 'internal', 'public'];
  let target, submission;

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
    const deleteConfirm = ownedNormal && where === 'list' && armed === 'listDelete' &&
      Boolean(msg('yes', 'Удалить')) && Boolean(msg('no', 'Нет'));
    const closeConfirm = wizard && armed === 'close' && ownedNormal &&
      ui.findCloseConfirmDialog({ prep, ownedWizard: wizard })?.dialog === dialog;
    const path = wizard && box && armed === 'pathOpen' && dialog === exact(R) &&
      box.$className === 'bg.wizards.connection.view.DatabasePathForm';
    const ssl = wizard && box && armed === 'sslOpen' && dialog === exact(S) &&
      box.$className === 'bg.wizards.connection.view.SSLParamsForm';
    const promptPath = box && dialog === exact(P) && ui.native(exact(P + ';edtDatabasePath', dialog));
    const prompt = promptPath?.readOnly === true && armed === 'test' &&
      box.$className === 'bg.app.view.DBLoginPromptForm' &&
      ui.native(exact(P + ';edtDatabaseTag', dialog))?.readOnly === true &&
      promptPath.getValue?.() === submission.address;
    const passed = ownedNormal && armed === 'test' && message.includes('Тестирование соединения прошло успешно');
    const failed = armed === 'test' && ownedError;
    const detail = ends(dialog, ';cmpDetailText');
    const diagnostics = failed ? [message, ui.text(ends(dialog, ';MessagesView')), ui.text(detail)].join(' ') : '';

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
      if (name === 'lock_timeout' && v === undefined) v = raw == null || raw === '' ? null : Number(raw);
      if (!choices && v == null) v = spec.strings.includes(name) ? '' : null;
      return v !== undefined ? { value: v, editable: inputEditable(el), selectable: controlEditable(el) } : null;
    };
    const snapshot = names => {
      const entries = names.map(name => [name, state(name)?.value]);
      const incomplete = entries.some(([name, value]) => {
        // MYSQL-74/178 permits a null lock timeout once the other wizard fields have loaded.
        if (name === 'lock_timeout') {
          return value !== null && value !== 'default' && value !== 'infinite' &&
            !(Number.isInteger(value) && value >= 1 && value <= 2147483647);
        }
        if (value == null) return true;
        if (timeouts.includes(name)) return !Number.isInteger(value);
        if (flags.includes(name)) return typeof value !== 'boolean';
        return false;
      });
      return incomplete ? null : Object.fromEntries(entries);
    };

    if (command === 'where') return where;
    if (command === 'quiet') return quiet;
    if (command === 'target' && where === 'list' && quiet) { target = value; return true; }
    if (command === 'arm' && quiet) {
      submission = { ...value, normal: globalThis.Ext.Msg?.cfg, error: errorBox()?.cfg };
      return true;
    }
    if (command === 'consumers' && where === 'scenario' && quiet) {
      const nodes = view?.FDiagram?.FNodes?.FCollection;
      const subItems = workflow.FSubNodes ? workflow.FSubNodes.FItems : [];
      if (!Array.isArray(nodes) || nodes.length > 200) return { ids: [], incomplete: true };
      const observedNodes = [...nodes];
      const isSubmodel = item => item?.FIsSubmodel === true || item?.FIconCls === 'bg-vendor-icon-modelgeneric';
      let incomplete = !Array.isArray(subItems) || observedNodes.some(isSubmodel) || subItems.some(item =>
        isSubmodel(item) || Boolean(item?.UnitTreeNode?.WorkflowNode) ||
        (typeof app.ModelGenericNodeTreeNode === 'function' && item instanceof app.ModelGenericNodeTreeNode) ||
        (typeof app.WorkFlowTreeNode === 'function' && item instanceof app.WorkFlowTreeNode));
      const ids = await Promise.all(observedNodes.map(async node => {
        try {
          const nativeData = await node.data;
          const data = (await node.GetData?.()) ?? nativeData;
          let source = (await data?.SourceNode) ?? (await nativeData?.SourceNode) ?? (await node.SourceNode);
          let reference;
          if (source == null) {
            const component = (await data?.Component) ?? (await nativeData?.Component);
            if (component) {
              ui.need(globalThis.bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function',
                'Reference lookup unavailable');
              reference = await globalThis.safeCast(component, globalThis.bg.IBGReferenceNodeComponent);
              if (reference) source = await (await reference.Engine)?.ReferencedNode;
            }
          }
          const sourceId = await id(source);
          if (!data || (source != null && !sourceId)) incomplete = true;
          const dependencyIds = [sourceId];
          let linkedReference = false;
          for (const method of ['GetInheritanceInputPort', 'GetReferenceInputPort']) {
            const port = (await node[method]?.()) ?? (await data?.[method]?.()) ??
              (nativeData !== data ? await nativeData?.[method]?.() : null);
            if (!port) continue;
            const modelPort = (await port.GetData?.()) ?? (await port.data) ?? port;
            if (!('InputLink' in modelPort)) {
              incomplete = true;
              continue;
            }
            const link = await modelPort.InputLink;
            if (link == null) continue;
            const sourcePort = await link.SourcePort;
            const parent = await sourcePort?.Parent;
            const linkedId = await id(await parent?.ParentNode);
            if (!linkedId) incomplete = true;
            if (method === 'GetReferenceInputPort' && linkedId) linkedReference = true;
            dependencyIds.push(linkedId);
          }
          if (reference && !sourceId && !linkedReference) incomplete = true;
          return dependencyIds.filter(Boolean);
        } catch {
          incomplete = true;
          return [];
        }
      }));
      checkSession();
      return {
        ids: ids.flat(),
        incomplete: incomplete || !sameView() || nodes !== view?.FDiagram?.FNodes?.FCollection ||
          nodes.length !== observedNodes.length || !observedNodes.every((item, i) => nodes[i] === item),
      };
    }
    if (command === 'field') return state(value);
    if (command === 'snapshot' && wizard && quiet) return snapshot(spec.snapshotFields);
    if (command === 'ssl' && ssl) return snapshot(spec.sslNames);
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
      return null;
    }

    if (command === 'control') {
      if (closeConfirm && value === 'closeYes') return msg('yes', 'Да');
      if (closeConfirm && value === 'closeNo') return msg('no', 'Нет');
      if (warning && value === 'deactivateNo') return msg('cancel', 'Нет');
      if (deleteConfirm && value === 'deleteYes') return msg('yes', 'Удалить');
      if (deleteConfirm && value === 'deleteNo') return msg('no', 'Нет');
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
      if (Array.isArray(value)) {
        const [kind, name, choice] = value, el = field(name), cmp = ui.native(el);
        if (!(kind === 'picker' || kind === 'option' ? controlEditable(el) : inputEditable(el))) return null;
        if (kind === 'input') {
          const input = cmp?.inputEl?.dom;
          return input && (input.type === 'password') === secretField(name) ? control(input) : null;
        }
        if (kind === 'display') return control(exact(tid(el) + ';DisplayEl', el));
        if (kind === 'picker') return control(exact(tid(el) + ';trg_picker', el));
        if (kind === 'option') {
          const picker = cmp?.isExpanded && cmp.getPicker?.()?.el?.dom;
          const store = cmp?.getStore?.();
          if (!ui.visible(picker) || !store || store.isLoading?.()) return null;
          const rows = completeRows(store);
          if (!rows) return null;
          const record = ui.one(rows.filter(row => String(row.get(cmp.valueField)) === String(choice)));
          if (!record) return null;
          const caption = String(record.get(cmp.displayField));
          return control(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === caption)));
        }
        return null;
      }
      if (quiet && wizard) {
        const buttons = {
          close: W + ';btnClose', done: W + ';btnDone', execute: W + ';btnExecute',
          test: F + ';btnTestConnection', pathOpen: F + ';pedDatabasePath;ValueControl;trg_picker',
          sslOpen: F + ';edtSSLParams;trg_btnSSLOpenParams', refreshTitle: F + ';fldLabel;trg_trgReturnDefaultConnectionTitle',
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

    if (where !== 'list' || !ui.visible(root) || (!quiet && !warning && !deleteConfirm)) return null;
    if (quiet && command === 'control') {
      if (value === 'vendor') return control(exact(vendorBranch + '>MySQL;TreeText', root));
      if (value === 'vendorExpand') return control(exact(vendorBranch + ';TreeExpander', root));
      if (value === 'vendorsToggle') return control(exact(C + ';tbrActions;btnShowVendors', root));
    }
    const source = ext.GetStoreSource?.(view.Store) ?? view.Store;
    if (view.Store?.isLoading?.() || view.Store?.getRemoteFilter?.() || view.Store?.isBufferedStore) return null;
    const records = completeRows(source);
    if (!records) return null;
    const rows = await Promise.all(records.map(async ({ data }) => ({
      connection_id: await id(data.Data), label: data.Title, path: data.ConnectionPath,
      mysql: data.IconCls === 'bg-vendor-icon-myunidacdbconnection' && data.Group === 'MySQL',
      status: spec.statuses[data.ConnectionStatus], deletable: data.Deletable === true,
      access_modifier: access[await data.Data?.Visibility] ?? null,
    })));
    checkSession();
    const after = completeRows(source);
    if (!sameView() || (ext.GetStoreSource?.(view.Store) ?? view.Store) !== source || after?.length !== records.length ||
        !records.every((record, i) => after[i] === record) || rows.some(row => !row.connection_id || !row.status) ||
        new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (command === 'rows') return rows;
    const index = rows.findIndex(row => row.connection_id === target && row.mysql);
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
      return control(exact(C + ';cntTile;ListView;tbl;GroupHeader;MySQL', root));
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
      const booleanNames = [
        'Системные таблицы', 'Показывать системные таблицы', 'Использовать кавычки',
        'Обрамлять имена объектов', 'Обрамлять имена кавычками', 'Без клиента',
        'Не использовать клиент СУБД', 'Очищать пул при деактивации', 'Работать в одной сессии',
      ];
      const properties = [];
      propertyRoot.cascadeBy(node => {
        if (node === propertyRoot) return;
        const name = node.data.text ?? node.data.Name;
        if (typeof name !== 'string') return;
        const isBooleanProperty = booleanNames.includes(name);
        const { DisplayValue, TuneValue, value } = node.data;
        const raw = isBooleanProperty && typeof TuneValue === 'boolean' ? TuneValue : DisplayValue ?? TuneValue ?? value;
        const safe = (name === 'Настройка кавычек' && (raw === 'Обратные апострофы' || raw === 'Апострофы ``')) ||
          (isBooleanProperty && typeof raw === 'boolean');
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
        (value === 'listConnect' && (row.status === 'on') !== (task.parameters.action === 'disconnect')) ||
        (value === 'listDelete' && task.parameters.confirm_delete && !row.deletable)) return null;
    const buttons = {
      listConfig: 'btnConfigConnection',
      listTest: 'btnTestConnection',
      listConnect: 'btnConnect',
      listDelete: 'btnDeleteConnection',
    };
    return buttons[value] ? control(exact(C + ';tbrActions;' + buttons[value], root)) : null;
  };
}
