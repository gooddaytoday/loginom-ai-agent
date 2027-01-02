export async function runKafkaWizard(page, task, runtime, poll, _evaluate, bind, receipt, spec, guid,
  formFor, allowedProperty, safePath, guard, binding, secrets, editProperties, writesSaslFields) {
  const request = task.parameters;
  const { action, document_id, workflow_id } = request;
  const patch = request.settings ?? {};
  const applying = action === 'create' || action === 'update';
  let browser, target, row, output, failure, restoring = false, clean = false, effect = false;
  let closeSent = false, closeAnswered = false;
  let deactivated = false, filePending = false, resultAnswered = false, submitting = false;
  const trace = [];
  let stage = 'prepare_scenario';
  const read = (command, value) => browser.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const waitDeadline = long => Math.min(
    Date.now() + (long ? 45_000 : 4500), task.deadline - (restoring ? 0 : 8000));
  const wait = (fn, long = false, deadline = waitDeadline(long)) => poll(page, deadline, fn);
  const until = (command, value) => wait(() => read(command, value));
  const workspace = (stage, long = false, deadline) =>
    wait(async () => await read('where') === stage && await read('quiet'), long, deadline);
  const current = () => wait(async () => (await read('rows'))?.rows.find(row => row.connection_id === target.connection_id));

  async function gesture(command, value, {
    method = 'click', fill, key = 'Tab', arm, mutation = false, button, modifiers, before, deadline,
  } = {}) {
    const selector = await wait(() => read(command, value), false, deadline);
    if (command === 'vendorExpand' && selector === 'visible') return;
    const locator = page.locator(selector);
    const options = () => ({ timeout: Math.max(1, Math.min(3000, (deadline ?? task.deadline) - Date.now())) });
    const clickOptions = () => ({ ...options(), button, modifiers });
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...clickOptions(), trial: true });
    const current = await read(command, value);
    if (command === 'vendorExpand' && current === 'visible') return;
    if (current !== selector) throw Error('KAFKA_CONTROL_CHANGED');
    if (arm && !await read('arm', arm)) throw Error('KAFKA_CONTROL_CHANGED');
    if (deadline !== undefined && Date.now() >= deadline) throw Error('KAFKA_CONTROL_CHANGED');
    if (mutation) effect = true;
    if (arm && ['apply', 'test', 'connect', 'disconnect'].includes(arm)) submitting = true;
    before?.();
    if (method === 'fill') {
      try {
        await locator.fill(fill, options());
        await locator.press(key, options());
      } catch {
        throw Error('KAFKA_EDIT_UNAVAILABLE');
      }
    } else await locator[method](method === 'click' || method === 'dblclick' ? clickOptions() : options());
  }

  function sendNavigatorControl(command, selector, screen, deadline) {
    return poll(page, deadline, async () => {
      const result = await read(command, { selector, deadline, screen });
      if (result === 'list-masked') return null;
      if (result === true || (command === 'navigatorOpen' && result?.[0] === 'crumb')) return result;
      throw Error('KAFKA_CONTROL_CHANGED');
    });
  }

  async function clickModuleControl(command, selector, screen) {
    const deadline = Math.min(Date.now() + 3000, task.deadline);
    const options = () => ({ timeout: Math.max(1, deadline - Date.now()) });
    const locator = page.locator(selector);
    const element = await locator.elementHandle(options());
    try {
      const openingNavigator = command === 'navigator';
      const ready = async () => {
        if (await read('where') !== screen) throw Error('KAFKA_CONTROL_CHANGED');
        const current = await read(openingNavigator ? 'navigatorOpenReady' : command, { screen });
        if (!current) return false;
        if (current !== selector ||
            !await locator.evaluate((node, pinned) => node === pinned, element, options())) {
          throw Error('KAFKA_CONTROL_CHANGED');
        }
        return true;
      };
      const trial = async () => {
        if (!await ready()) return false;
        await element.click({ ...options(), trial: true });
        return openingNavigator || ready();
      };
      if (restoring) await poll(page, deadline, trial);
      else if (!await trial()) throw Error('KAFKA_CONTROL_CHANGED');
      if (Date.now() >= deadline) throw Error('KAFKA_CONTROL_CHANGED');
      if (openingNavigator) return await sendNavigatorControl('navigatorOpen', selector, screen, deadline);
      await element.click(options());
    } finally {
      try { await element.dispose(); } catch {}
    }
  }

  async function toModule() {
    let step = 'module_route';
    try {
      const screen = restoring ? 'list' : 'scenario';
      let [route, selector] = await until('moduleRoute', { screen });
      if (route === 'navigator') {
        step = 'module_click';
        const opened = await clickModuleControl(route, selector, screen);
        if (opened === true) {
          step = 'module_navigator_row';
          route = 'navigatorRow';
          selector = await until(route, { screen });
        } else {
          [route, selector] = opened;
        }
      }
      if (route === 'crumb') {
        step = 'module_click';
        await clickModuleControl(route, selector, screen);
      } else {
        step = 'module_navigator_row';
        const deadline = Math.min(Date.now() + 3000, task.deadline);
        if (Date.now() >= deadline) throw Error('KAFKA_CONTROL_CHANGED');
        await page.locator(selector).click({ trial: true, timeout: Math.max(1, deadline - Date.now()) });
        await sendNavigatorControl('navigatorRowClick', selector, screen, deadline);
      }
      step = 'module_confirm';
      if (restoring && route !== 'crumb') {
        const deadline = Math.min(Date.now() + 4500, task.deadline);
        const checkReturn = (selector, settling = false) => read('navigatorReturn', { selector, deadline, settling });
        const mark = stage => trace.push({ event: 'kafka_navigator_return', stage });
        mark('module_confirm_poll');
        let result = await poll(page, deadline, () => checkReturn());
        if (result !== 'done' && result !== 'settling') {
          if (Date.now() >= deadline) throw Error('KAFKA_CONTROL_CHANGED');
          mark('module_confirm_trial');
          await page.locator(result).click({ trial: true, timeout: deadline - Date.now() });
          mark('module_confirm_recheck');
          result = await checkReturn(result);
        }
        if (result === 'sent' || result === 'settling') {
          mark('module_confirm_wait_hidden');
          let settling = result === 'settling';
          await poll(page, deadline, async () => {
            const state = await checkReturn(undefined, settling);
            if (settling && state !== 'settling' && state !== 'done') throw Error('KAFKA_CONTROL_CHANGED');
            settling ||= state === 'settling';
            return state === 'done';
          });
        } else if (result !== 'done') {
          throw Error('KAFKA_CONTROL_CHANGED');
        }
      } else {
        await workspace('module');
      }
    } catch (error) {
      trace.push({ event: 'kafka_module_failure', stage: step });
      throw error;
    }
  }

  async function open() {
    stage = 'open_wizard';
    const active = (await current()).status === 'on';
    if (active && !request.allow_deactivate) throw Error('KAFKA_ACTIVE_CARD');
    closeSent = closeAnswered = false;
    await gesture('row');
    await gesture('open', undefined, { arm: 'configure', mutation: active });
    if (active) {
      const stage = await wait(async () => await read('where') === 'wizard' ? 'wizard'
        : await read('deactivateYes') ? 'confirm' : null);
      if (stage === 'confirm') await gesture('deactivateYes');
      deactivated = true;
    }
    await workspace('wizard');
  }

  async function close(keep = false) {
    if (!restoring) stage = 'close_wizard';
    if (!closeSent) {
      await gesture('close', undefined, { arm: 'close', before() { closeSent = true; } });
    }
    if (!closeAnswered) {
      const next = await wait(async () => await read('where') === 'list' ? 'list' :
        await read('closeYes') ? 'confirm' : null);
      if (next === 'confirm') {
        await gesture(keep ? 'closeNo' : 'closeYes', undefined, { before() { closeAnswered = true; } });
        if (keep) {
          await workspace('wizard');
          closeSent = closeAnswered = false;
          await until('snapshot', 'applied');
          await close();
          return true;
        }
      }
    }
    await workspace('list');
    return false;
  }

  async function edit(name, value) {
    if (await read('matches', [name, value])) return;
    if (['label_mode', 'protocol', 'mechanism'].includes(name)) {
      await gesture('picker', name);
      await gesture('option', [name, value]);
    } else {
      await gesture('input', name, { method: 'fill', fill: value });
    }
    await until('matches', [name, value]);
  }

  async function setFile(name, value) {
    if (!patch.select_files || !value) return edit(name, value);
    await until('fileField', name);
    filePending = true;
    await gesture('picker', name);
    await gesture('fileName', undefined, { method: 'fill', fill: value });
    await gesture(patch.cancel_file_selection ? 'fileCancel' : 'fileOpen');
    await workspace('wizard');
    await until('fileApplied', [name, patch.cancel_file_selection ? undefined : value]);
    filePending = false;
  }

  async function configure(settings) {
    const protocol = patch.protocol ?? settings.protocol;
    if (!protocol.startsWith('SASL') && writesSaslFields) throw Error('KAFKA_SASL_PROTOCOL_REQUIRED');
    const usernameSet = patch.username === undefined ? settings.username_set === true : Boolean(patch.username.trim());
    if (['update', 'test', 'connect'].includes(action) && protocol.startsWith('SASL') &&
        (!Object.hasOwn(secrets, 'password') || !usernameSet)) {
      throw Error(settings.blocked_properties ? 'KAFKA_PROPERTY_BLOCKED' : 'KAFKA_SASL_INCOMPLETE');
    }
    if (patch.brokers !== undefined) await edit('brokers', patch.brokers);
    if (patch.label_mode !== undefined || patch.title !== undefined || patch.reset_title) {
      await edit('label_mode', patch.label_mode ?? 'manual');
    }
    for (const name of ['title', 'comment']) {
      if (patch[name] !== undefined) await edit(name, patch[name]);
    }
    if (patch.reset_title) {
      await gesture('input', 'title', { method: 'hover' });
      await gesture('resetTitle');
      await until('matches', ['title', 'Kafka']);
      await until('matches', ['label_mode', 'manual']);
    }
    const ssl = ['cert_path', 'key_path', 'clear_key_password'].some(name => patch[name] !== undefined) ||
      Object.hasOwn(secrets, 'key_password');
    const useSasl = patch.clear_password || protocol.startsWith('SASL');
    const useSsl = ssl || protocol.endsWith('SSL');
    const editingProtocol = useSasl ? useSsl ? 'SASL_SSL' : 'SASL_PLAINTEXT' : useSsl ? 'SSL' : 'PLAINTEXT';
    await edit('protocol', editingProtocol);
    for (const name of ['mechanism', 'username']) {
      if (patch[name] !== undefined) await edit(name, patch[name]);
    }
    for (const name of ['cert_path', 'key_path']) {
      if (patch[name] !== undefined) await setFile(name, patch[name]);
    }
    for (const name of spec.secretFields) {
      if (!Object.hasOwn(secrets, name) && !patch['clear_' + name]) continue;
      await gesture('input', name, { method: 'fill', fill: secrets[name] ?? '' });
      await until('authoredSecret', name);
    }
    if (editingProtocol !== protocol) await edit('protocol', protocol);
    await editProperties(gesture, read, until, request.properties ?? [], patch.ca_path);
    if (patch.brokers !== undefined || patch.label_mode === 'auto') {
      await until('autoTitle');
      await page.waitForTimeout(300);
      await until('autoTitle');
    }
    for (const name of ['brokers', 'label_mode', 'title', 'comment', 'protocol', 'mechanism', 'username', 'cert_path', 'key_path']) {
      const cancellingFile = patch.cancel_file_selection && ['cert_path', 'key_path'].includes(name);
      if (patch[name] !== undefined && !cancellingFile) await until('matches', [name, patch[name]]);
    }
    return until('snapshot', 'draft');
  }

  async function acknowledgeResult(deadline) {
    await gesture('resultOK', undefined, { deadline, before() { resultAnswered = true; } });
  }

  async function network(control, expected) {
    const before = (await currentIfList())?.status ?? (deactivated ? 'off' : target.status);
    const wizardConnect = control === 'connect';
    const match = wizardConnect ? 'draft' : request.scope === 'list' && action !== 'disconnect' ? 'list' : undefined;
    let busy = false, changed = false, rejectedSince;
    resultAnswered = false;
    await gesture(control, undefined, { arm: action, mutation: true });
    const deadline = waitDeadline(true);
    const answer = await wait(async () => {
      const response = await read('result');
      if (response) return response;
      if (!await read('quiet')) {
        busy ||= await read('busy');
        rejectedSince = undefined;
        return null;
      }
      const row = await read('networkRow', match);
      if (row && row.status !== before) changed = true;
      if (!row || !expected.includes(row.status) || (!changed && !busy)) {
        rejectedSince = undefined;
        return null;
      }
      if (wizardConnect && row.status === 'error') {
        // Give a fresh ErrorMsg time to appear after the wizard returns to the list.
        rejectedSince ??= Date.now();
        if (Date.now() - rejectedSince < 300) return null;
      }
      return { status: row.status, diagnostic: row.status === 'error' ? 'KAFKA_STUDIO_REJECTED' : undefined };
    }, true, deadline);
    if (!answer.status) await acknowledgeResult(deadline);
    const status = answer.status ?? (answer.diagnostic ? 'error' : 'off');
    await workspace(control === 'test' ? 'wizard' : 'list', true, deadline);
    if (control === 'listTest') {
      await wait(() => read('networkRow', match), true, deadline);
    } else if (control !== 'test' && action !== 'disconnect') {
      await wait(async () => (await read('networkRow', match))?.status === status, true, deadline);
    }
    submitting = false;
    return { status, diagnostic: answer.diagnostic };
  }

  async function currentIfList() {
    if (await read('where') !== 'list') return null;
    return (await read('rows'))?.rows.find(row => row.connection_id === target.connection_id);
  }

  async function execute() {
    browser = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${JSON.stringify(spec)},${guid},
      ${formFor},${allowedProperty},${safePath},${guard},${binding},${JSON.stringify(secrets)})`);
    await workspace('scenario');
    stage = 'enter_module';
    await toModule();
    stage = 'enter_connections';
    await gesture('tile', 'Подключения', { method: 'dblclick' });
    await workspace('list');
    const initial = await until('rows');
    if (action === 'create') {
      if (initial.total >= 200) throw Error('KAFKA_CAPACITY');
      stage = 'open_catalog';
      let catalog = await until('catalog');
      if (catalog === 'hidden') {
        await gesture('showVendors');
        catalog = await wait(async () => {
          const state = await read('catalog');
          return state === 'hidden' ? null : state;
        });
      }
      if (catalog === 'collapsed') await gesture('vendorExpand');
      stage = 'create_card';
      if (request.create_via === 'drag') {
        const source = await until('vendor'), destination = await until('vendorDrop');
        const vendor = page.locator(source), drop = page.locator(destination);
        if (!await read('dragArm') || await read('vendor') !== source || await read('vendorDrop') !== destination) {
          throw Error('KAFKA_CONTROL_CHANGED');
        }
        effect = true;
        await vendor.dragTo(drop, { timeout: 4500 });
        const connection_id = await until('dragCard');
        target = { connection_id, status: 'untested' };
      } else {
        await gesture('vendor', undefined, { method: 'dblclick', mutation: true });
        target = await wait(async () => {
          const after = await read('rows');
          if (after?.total !== initial.total + 1 || after.rows.length !== initial.rows.length + 1) return null;
          const added = after.rows.filter(row => !initial.rows.some(old => old.connection_id === row.connection_id));
          return added.length === 1 && added[0].blank ? added[0] : null;
        });
      }
    } else {
      stage = 'find_card';
      target = initial.rows.find(row => row.connection_id === guid(request.connection_id));
    }
    if (!target) throw Error('KAFKA_NOT_FOUND');
    if (request.create_via !== 'drag') await until('target', target.connection_id);

    if (action === 'disconnect') {
      stage = 'disconnect';
      if (target.status === 'on') {
        await gesture('row');
        const { diagnostic } = await network('listConnect', ['off', 'untested']);
        if (diagnostic || (await current()).status === 'on') throw Error('KAFKA_UNCONFIRMED');
      }
      output = { settings_applied: false };
      return;
    }
    if (action === 'connect' && target.status === 'on' &&
        !Object.keys(patch).length && !request.properties?.length && !Object.keys(secrets).length) {
      output = { settings_applied: false };
      return;
    }
    if (request.create_via === 'drag') await workspace('wizard');
    else await open();
    stage = 'read_settings';
    const settings = await until('snapshot', 'initial');
    if (action === 'read') {
      await close();
      output = { settings, settings_applied: false };
      return;
    }
    if (request.scope === 'list') {
      await until('snapshot', 'list');
      await close();
      await until('rowMatches', 'list');
      await gesture('row');
      stage = action === 'test' ? 'list_test' : 'list_connect';
      const { diagnostic } = await network(action === 'test' ? 'listTest' : 'listConnect',
        action === 'test' ? [] : ['on', 'error']);
      output = { settings_applied: false, ...(action === 'test' ? { test_passed: !diagnostic } : {}),
        ...(diagnostic ? { diagnostic } : {}) };
      return;
    }

    stage = 'edit_settings';
    const draft = await configure(settings);
    if (applying) {
      await gesture('apply', undefined, { arm: 'apply', mutation: true });
      const stage = await wait(async () => await read('where') === 'list' && await read('quiet') ? 'list'
        : await read('result') ? 'rejected' : null);
      if (stage === 'rejected') {
        await acknowledgeResult();
        submitting = false;
        throw Error('KAFKA_STUDIO_REJECTED');
      }
      submitting = false;
    }
    if (action === 'connect') {
      const { status, diagnostic } = await network('connect', ['on', 'error']);
      if (status !== 'on') {
        await open();
        await until('snapshot', 'applied');
        await close();
      }
      output = { settings_applied: true, ...(diagnostic ? { diagnostic } : {}) };
      return;
    }

    const { diagnostic } = action === 'test' ? await network('test', []) : {};
    const keptOpen = !applying && await close(request.close_decision === 'keep_then_discard');
    if (request.close_decision && !keptOpen) throw Error('KAFKA_UNCONFIRMED');
    if (applying) await until('rowMatches');
    if (action === 'create') {
      await wait(async () => {
        const after = await read('rows');
        if (after?.total !== initial.total + 1 || after.rows.length !== initial.rows.length + 1) return false;
        return after.rows.some(row => row.connection_id === target.connection_id) &&
          initial.rows.every(row => after.rows.some(current => current.connection_id === row.connection_id));
      });
    }
    await open();
    stage = 'verify_settings';
    const verified = await until('snapshot', applying ? 'applied' : 'discarded');
    await close();
    if (!applying && !deactivated) {
      const { status } = await current();
      const errorReset = target.status === 'error' && status === 'untested';
      if (status !== target.status && !errorReset) throw Error('KAFKA_UNCONFIRMED');
    }
    output = { settings: verified, settings_applied: applying,
      ...(action === 'test' ? { tested_settings: draft, test_passed: !diagnostic, ...(diagnostic ? { diagnostic } : {}) } : {}),
      ...(request.close_decision ? { kept_open: keptOpen } : {}),
    };
  }

  try {
    await execute();
    stage = 'verify_card';
    row = await current();
    if ((action === 'disconnect' || deactivated && action !== 'connect') && row.status === 'on') throw Error('KAFKA_UNCONFIRMED');
  } catch (error) {
    trace.push({ event: 'kafka_primary_failure', stage });
    const codes = ['KAFKA_CAPACITY', 'KAFKA_NOT_FOUND', 'KAFKA_ACTIVE_CARD', 'KAFKA_SASL_INCOMPLETE', 'KAFKA_SASL_PROTOCOL_REQUIRED',
      'KAFKA_BROKERS_REQUIRED', 'KAFKA_PROPERTY_INDEX', 'KAFKA_PROPERTY_BLOCKED', 'KAFKA_STUDIO_REJECTED'];
    failure = codes.includes(error.message) ? error.message : effect ? 'KAFKA_UNCONFIRMED' : 'KAFKA_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    let recoveryStage = 'resolve_dialogs';
    try {
      if (browser) {
        if (!resultAnswered && await read('resultOK')) await acknowledgeResult();
        if (submitting) throw Error('KAFKA_UNCONFIRMED');
        if (await read('deactivateNo')) await gesture('deactivateNo');
        if (await read('gridClearNo')) await gesture('gridClearNo');
        if (filePending && await read('fileCancel')) await gesture('fileCancel');
        recoveryStage = 'recognize_screen';
        let screen = await wait(() => read('where'));
        if (screen === 'wizard') {
          recoveryStage = 'close_wizard';
          await close();
          screen = 'list';
        }
        if (screen === 'list') {
          recoveryStage = 'return_to_module';
          await toModule();
          screen = 'module';
        }
        recoveryStage = 'return_to_scenario';
        if (screen === 'module') {
          await gesture('tile', task.workflowRef.navigation_path.at(-1).label, { method: 'dblclick' });
        }
        await workspace('scenario');
        clean = true;
        trace.push({ event: 'kafka_recovery_confirmed', stage: 'scenario' });
      }
    } catch {
      trace.push({ event: 'kafka_recovery_failure', stage: recoveryStage });
      failure ??= 'KAFKA_UNCONFIRMED';
    }
    try { await browser?.dispose(); } catch {}
  }
  return receipt(task, {
    actionKey: 'connection.kafka',
    status: !clean || (failure && effect) ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    effectPossible: effect || !clean, cleanupComplete: clean, code: failure, trace,
    output: clean && !failure ? { ...output, document_id, workflow_id, action, connection_id: row.connection_id,
      status: row.status, connected: row.status === 'on', ...(deactivated ? { deactivated_for_edit: true } : {}) } : {},
  });
}
