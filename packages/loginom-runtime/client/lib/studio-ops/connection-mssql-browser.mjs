export async function runMsSql(page, task, runtime, poll, _evaluate, bind, wizard, receipt, list, guid, safeText, safeAddress, spec) {
  const p = task.parameters;
  let handle, target, card, output, failure, effect = false, pending = false, restoring = false, clean = true, deactivated = false;
  let stage = 'prepare', diagnostic = {};
  const read = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (step, ms = 5000) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 12000)), step);
  const until = (command, value) => {
    if (!restoring) stage = command;
    return wait(() => read(command, value));
  };
  const at = where => until('at', where);
  const fail = code => { throw Error(code); };
  const gesture = async (control, value, { method = 'click', input, arm, mutation = false } = {}) => {
    const selector = await until(control, value);
    const locator = page.locator(selector);
    const timeout = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...timeout, trial: true });
    if (await read(control, value) !== selector || arm && !await read('armMsSql', arm)) fail('MSSQL_CONTROL_CHANGED');
    if (mutation) pending = true;
    if (method === 'fill') {
      await locator.fill(input, timeout);
      if (control !== 'modalControl') await locator.press('Tab', timeout);
    } else if (method === 'press') await locator.press(input, timeout);
    else await locator[method](timeout);
  };
  const module = async () => {
    if (await read('crumb')) await gesture('crumb');
    else {
      if (await read('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await at('module');
  };
  const ready = name => wait(async () => await read('at', name) && await read('quietMsSql'));
  const close = async keep => {
    const launch = () => gesture('wizardControl', 'close', { arm: 'close', method: 'press', input: 'Enter' });
    await launch();
    if (keep) {
      await gesture('modalControl', 'closeNo');
      await ready('wizard');
      await until('matchesRemembered', 'discard');
      await launch();
    }
    const next = await wait(async () => await read('modalControl', 'closeYes') ? 'confirm'
      : await read('at', 'list') && await read('quietMsSql') ? 'closed' : null);
    if (next === 'confirm') await gesture('modalControl', 'closeYes');
    await ready('list');
  };
  const select = async () => {
    if (!await read('cardRow')) await until('exposeCard');
    await gesture('cardRow');
    await until('selectedCard');
  };
  const open = async () => {
    card = await until('mssqlCard');
    if (card.active && !p.allow_deactivate) fail('MSSQL_DEACTIVATE_REQUIRED');
    await select();
    const via = p.open_via ?? 'button';
    const options = { arm: { type: 'config', active: card.active }, mutation: card.active };
    if (via === 'double_click') await gesture('cardRow', undefined, { ...options, method: 'dblclick' });
    else if (via === 'enter') await gesture('cardRow', undefined, { ...options, method: 'press', input: 'Enter' });
    else await gesture('boundButton', 'btnConfigConnection', options);
    const next = await wait(async () => await read('modalControl', 'deactivateNo') ? 'warning'
      : await read('at', 'wizard') && await read('quietMsSql') ? 'wizard' : null);
    if (next === 'warning') await gesture('modalControl', p.allow_deactivate ? 'deactivateYes' : 'deactivateNo');
    if (next === 'warning' && !p.allow_deactivate) fail('MSSQL_DEACTIVATE_REQUIRED');
    await ready('wizard');
    if (card.active) { deactivated = effect = true; pending = false; }
  };
  const snapshot = async (blank = false) => {
    stage = 'snapshot';
    let previous;
    return wait(async () => {
      const current = await read('snapshot');
      const stable = current && previous && JSON.stringify(current) === JSON.stringify(previous);
      previous = current;
      if (blank && (!current || current.connection_timeout !== 20 || current.language !== 'Russian' ||
        current.mode !== 'odbc' || current.login_prompt !== true || current.trust_server_certificate !== true)) return null;
      return stable && current;
    });
  };

  const set = async (name, value) => {
    if (await read('fieldMatches', [name, value])) return;
    if (await until('fieldEditable', name) !== 'editable') fail('MSSQL_FIELD_DISABLED');
    const options = {
      label_mode: { auto: 'Автоматическая метка', custom: 'Пользовательская метка' },
      lock_timeout: { default: 'По умолчанию', infinite: '∞' },
      language: value === '' ? {} : { [value]: value },
    };
    const caption = options[name]?.[value];
    if (caption) {
      await gesture('editControl', ['picker', name]);
      await gesture('option', [name, caption]);
    } else if (typeof value === 'boolean' || name === 'mode') {
      await gesture('editControl', ['flag', name]);
    } else await gesture('editControl', ['input', name], { method: 'fill', input: String(value) });
    await until('fieldMatches', [name, value]);
  };
  const editPath = async (path, source) => {
    await gesture('wizardControl', 'pathOpen', { arm: 'path' });
    const initial = await until('pathState', safeAddress(source, safeText) && source !== '[redacted]');
    for (const name of ['server', 'database']) {
      if (path[name] !== undefined) await gesture('pathInput', name, { method: 'fill', input: path[name] });
    }
    if (path.action === 'apply') {
      const pair = [path.server, path.database];
      await until('pathPairMatches', pair);
      await gesture('pathApply', pair);
      const expected = path.database ? (path.server || 'null') + ':' + path.database : path.server;
      await until('pathMatches', expected);
      pathView = initial;
      return;
    }
    if (path.inspect_servers) {
      await gesture('pathServerPicker');
      const list = await until('pathServerOptions');
      initial.server_options_count = list.count;
      await gesture('pathServerPicker');
    }
    await gesture('pathCancel');
    await ready('wizard');
    if (source !== '[redacted]') await until('fieldMatches', ['connection_string', source]);
    pathView = initial;
  };
  let pathView;
  const configure = async initial => {
    const patch = p.settings ?? {};
    if (patch.mode !== undefined && patch.mode !== initial.mode) {
      if (patch.mode === 'odbc' && initial.encrypt && !initial.trust_server_certificate &&
        patch.trust_server_certificate !== true) fail('MSSQL_TRUST_CHANGE_REQUIRED');
      await set('mode', patch.mode);
      await wait(async () => {
        const next = await read('snapshot');
        return next && next.mode === patch.mode &&
          (next.mode === 'direct' ? next.editable.trust_server_certificate && next.editable.lock_timeout &&
            next.trust_server_certificate === false : !next.editable.trust_server_certificate &&
            !next.editable.lock_timeout && next.trust_server_certificate === true);
      });
    }
    if (patch.connection_string !== undefined) await set('connection_string', patch.connection_string);
    if (p.path_dialog) await editPath(p.path_dialog, (await snapshot()).connection_string);
    if (patch.label_mode !== undefined || patch.title !== undefined || p.reset_title) {
      await set('label_mode', patch.label_mode ?? 'custom');
    }
    if (p.reset_title) {
      await gesture('wizardControl', 'resetTitle');
      await until('fieldMatches', ['title', 'MS SQL']);
    }
    // Clear-pool is writable before entering single-session mode. A busy timeout
    // left in the pool must be entered before switching out of single-session mode.
    const order = ['title', 'comment', 'login', 'login_prompt', 'encrypt', 'trust_server_certificate',
      'system_tables', 'quote_names', 'language', 'connection_timeout', 'lock_timeout'];
    if (patch.single_session === false) order.push('busy_timeout', 'single_session', 'clear_pool_on_deactivate');
    else order.push('clear_pool_on_deactivate', 'single_session', 'busy_timeout');
    for (const name of order) {
      if (Object.hasOwn(patch, name)) await set(name, patch[name]);
    }
    if (patch.connection_string !== undefined || patch.label_mode === 'auto' || p.path_dialog?.action === 'apply') {
      const expected = patch.connection_string ?? (await snapshot()).connection_string;
      await until('pathMatches', expected);
    }
    const draft = await snapshot();
    if (patch.title !== undefined && draft.title !== patch.title) fail('MSSQL_TITLE_UNCONFIRMED');
    return draft;
  };

  const create = async inventory => {
    if (!inventory.tree_visible) {
      await until('arm', 'restoreCatalog');
      await gesture('button', 'btnShowVendors');
    }
    await until('prepareCreate');
    let draggedId;
    if (p.create_via === 'drag') {
      const points = await until('dragPoints');
      await page.mouse.move(points.from.x, points.from.y);
      await page.waitForTimeout(140);
      if (JSON.stringify(await read('dragPoints')) !== JSON.stringify(points) || !await read('armMsSql', 'drag'))
        fail('MSSQL_CONTROL_CHANGED');
      pending = true;
      await page.mouse.down();
      try { await page.mouse.move(points.to.x, points.to.y, { steps: 14 }); }
      finally { await page.mouse.up(); }
      draggedId = await until('wizardId');
      await snapshot(true);
      await close();
    } else await gesture('msSqlProvider', undefined, { method: 'dblclick', arm: 'create', mutation: true });
    const created = await until('created');
    if (draggedId && draggedId !== created.connection_id) fail('MSSQL_CREATE_UNCONFIRMED');
    effect = true;
    pending = false;
    return created;
  };

  const runTest = async (control, button) => {
    await gesture(control, button, { arm: 'test', mutation: true });
    let result = await wait(() => read('testResult'), 68000);
    if (result === 'prompt') {
      if (p.prompt === 'submit_empty') {
        await gesture('modalControl', 'promptInput', { method: 'fill', input: '' });
        await gesture('modalControl', 'promptSubmit');
      } else if (p.prompt !== 'wait') await gesture('modalControl', 'promptCancel');
      result = await wait(async () => {
        const next = await read('testResult');
        return next !== 'prompt' && next;
      }, 68000);
    }
    if (await read('modalControl', 'details')) {
      await gesture('modalControl', 'details');
      result = await until('testResult');
    }
    await gesture('modalControl', 'resultOK');
    await ready(p.scope);
    effect ||= result.test_passed || !['empty_address', 'driver_missing', 'prompt_cancelled', 'prompt_timeout']
      .includes(result.test_error_category);
    pending = false;
    return result;
  };
  const connect = async (control, button) => {
    await gesture(control, button, { arm: 'connect', mutation: true });
    const connected = await wait(async () => {
      if (await read('modalControl', 'promptCancel')) return 'prompt';
      if (await read('modalControl', 'resultOK')) return 'error';
      return await read('at', 'list') && await read('quietMsSql') && (await read('mssqlCard'))?.active && 'active';
    });
    if (connected === 'prompt') {
      await gesture('modalControl', 'promptCancel');
      await until('testResult');
    }
    if (connected !== 'active') {
      const result = await until('testResult');
      await gesture('modalControl', 'resultOK');
      diagnostic = result.test_error_category ? { test_error_category: result.test_error_category } : {};
      // Connection commands may change a list status even after an error.
      effect = true;
      pending = false;
      fail('MSSQL_CONNECT_FAILED');
    }
    pending = false;
    effect = true;
    return { live_verified: false };
  };

  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${wizard},${list},${guid},${safeText},${safeAddress},${JSON.stringify(spec)})`);
    await ready('scenario');
    await module();
    await gesture('tile', 'Подключения', { method: 'dblclick' });
    await ready('list');
    const inventory = await until('inventory');
    await until('saveSelection');
    const creating = p.action === 'create';
    target = creating ? await create(inventory) : await until('targetCard');
    await until('bindMsSql', target.connection_id);
    if (p.scope === 'list') {
      await select();
      const before = await until('mssqlCard');
      if (before.active) fail('MSSQL_LIST_ACTION_UNAVAILABLE');
      if (!before.address_matches) fail('MSSQL_ADDRESS_MISMATCH');
      output = p.action === 'test' ? await runTest('boundButton', 'btnTestConnection') : await connect('boundButton', 'btnConnect');
      card = await until('mssqlCard');
      effect ||= before.status !== card.status;
    } else if (p.action === 'connect') {
      await open();
      await snapshot();
      if (!await read('fieldMatches', ['connection_string', p.expected_address])) fail('MSSQL_ADDRESS_MISMATCH');
      output = await connect('wizardControl', 'connect');
      card = await until('mssqlCard');
    } else {
      await open();
      const before = await snapshot(creating);
      const buttons = await until('buttons');
      let settings = before;
      await until('remember', 'baseline');
      if (p.action === 'read' && p.path_dialog) await editPath(p.path_dialog, before.connection_string);
      const apply = p.action === 'update' || creating && p.finish === 'apply';
      if (p.action === 'cancel' || p.action === 'test' || creating && !apply && (p.settings || p.path_dialog || p.reset_title)) {
        const draft = await configure(before);
        if (p.action === 'test' && !await read('fieldMatches', ['connection_string', p.expected_address]))
          fail('MSSQL_ADDRESS_MISMATCH');
        const result = p.action === 'test' ? await runTest('wizardControl', 'test') : {};
        if (p.keep_then_discard) await until('remember', 'discard');
        await close(p.keep_then_discard);
        await open();
        settings = await snapshot();
        await until('matchesRemembered', 'baseline');
        output = { ...result, applied: false, draft, kept_then_discarded: Boolean(p.keep_then_discard) };
      }
      if (apply) {
        const draft = await configure(before);
        await until('remember', 'apply');
        await gesture('wizardControl', 'done', { arm: 'done', mutation: true });
        let finish;
        try {
          finish = await wait(async () => await read('applyWarning') ? 'warning'
            : await read('at', 'list') && await read('quietMsSql') ? 'list' : null);
        } catch (error) {
          if (draft.connection_string !== '' || before.connection_string === '' ||
            !await read('at', 'wizard') || !await read('quietMsSql')) throw error;
          finish = 'empty';
        }
        const warning = finish === 'warning';
        if (finish === 'empty' || warning && !p.allow_odbc_warning) {
          await close();
          await open();
          await until('matchesRemembered', 'baseline');
          await close();
          pending = false;
          fail(warning ? 'MSSQL_ODBC_WARNING_REQUIRED' : 'MSSQL_EMPTY_ADDRESS_REJECTED');
        }
        if (warning) await gesture('wizardControl', 'acceptWarning', undefined);
        await ready('list');
        if (!await until('appliedRow', [draft.connection_string, draft.title, draft.label_mode]))
          fail('MSSQL_APPLY_UNCONFIRMED');
        await open();
        settings = await snapshot();
        await until('matchesRemembered', 'apply');
        pending = false;
        effect = true;
        output = { applied: true, warning_accepted: warning, draft };
      }
      await close();
      card = await until('mssqlCard');
      output = { ...output, settings, buttons, ...(creating && { created: true }), ...(pathView && { path_dialog: pathView }) };
    }
  } catch (error) {
    const knownListErrors = ['CONNECTION_CAPACITY', 'CONNECTION_LABEL_AMBIGUOUS', 'CONNECTION_NOT_FOUND',
      'CONNECTION_HIDDEN_BY_FILTER', 'CONNECTION_GROUP_COLLAPSED'];
    failure = /^MSSQL_[A-Z_]+$/.test(error.message) || knownListErrors.includes(error.message)
      ? error.message : 'MSSQL_ACTION_UNCONFIRMED';
  } finally {
    restoring = true;
    try {
      if (handle) {
        if (await read('modalControl', 'promptCancel')) {
          await gesture('modalControl', 'promptCancel');
          await until('testResult');
        }
        if (await read('modalControl', 'resultOK')) await gesture('modalControl', 'resultOK');
        if (await read('wizardId')) await ready('wizard');
        if (await read('pathCancel')) await gesture('pathCancel');
        if (await read('modalControl', 'deactivateNo')) await gesture('modalControl', 'deactivateNo');
        if (await read('modalControl', 'closeYes')) {
          await gesture('modalControl', 'closeYes');
          await ready('list');
        } else if (await read('at', 'wizard')) await close();
        if (await read('at', 'list')) {
          await until('restoreExposure');
          await until('restoreCatalogBranches');
          if (await until('restoreCatalogState') === 'open') {
            await gesture('button', 'btnShowVendors');
            await until('restoreCatalogState', 'closed');
          }
          await until('restoreSelection');
          await module();
        }
        if (await read('at', 'module')) {
          await gesture('tile', task.workflowRef.navigation_path.at(-1).label, { method: 'dblclick' });
        }
        await ready('scenario');
      }
    } catch { clean = false; }
    try { await handle?.dispose(); } catch {}
  }

  const uncertain = pending || !clean;
  if (output?.draft && output.settings) {
    for (const name of ['connection_string', 'title', 'comment']) {
      if (output.draft[name] === output.settings[name]) delete output.draft[name];
    }
  }
  return receipt(task, {
    actionKey: task.key,
    status: uncertain ? 'AMBIGUOUS' : failure ? (effect ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED',
    output: failure || uncertain ? { ...diagnostic, ...(effect && target && { connection_id: target.connection_id }) } : {
      document_id: p.document_id, workflow_id: p.workflow_id, action: p.action, scope: p.scope,
      connection_id: card.connection_id, provider: 'mssql', status: card.status, active: card.active,
      ...(deactivated && { deactivated_for_edit: true }), ...output,
    },
    effectPossible: effect || uncertain, cleanupComplete: clean,
    code: uncertain ? 'MSSQL_UNCONFIRMED' : failure,
    message: (failure || uncertain) && 'MS SQL action could not be confirmed (' + stage + ')',
  });
}
