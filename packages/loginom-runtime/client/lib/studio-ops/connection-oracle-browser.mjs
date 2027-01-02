export async function runOracle(page, task, runtime, poll, _evaluate, bind, receipt,
  bindDialog, bindList, bindTest, bindEditors, guid, sensitive, sqliteValue, spec, promptPassword) {
  const request = task.parameters;
  const { action, document_id, workflow_id } = request;
  const patch = request.settings ?? {};
  let handle, connectionId, status, failure, output = {};
  let pending = false, changed = false, clean = true, restoring = false, listEntered = false;
  const fail = code => { throw Error(code); };
  const send = (name, value) => handle.evaluate((dispatch, args) => dispatch(...args), [name, value]);
  const wait = (step, ms = 4500) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 12000)), step);
  const until = (name, value) => wait(() => send(name, value));
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const gesture = async (name, value, { method = 'click', input, arm, effect = false } = {}) => {
    const selector = await until(name, value);
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await send(name, value) !== selector) fail('ORACLE_CONTROL_CHANGED');
    if (arm && !await send(typeof arm === 'string' ? 'armDialog' : 'oracleTestArm', arm)) fail('ORACLE_CONTROL_CHANGED');
    if (effect) pending = true;
    if (method === 'fill') {
      await locator.fill(input === null ? '' : String(input), options);
      await locator.press('Tab', options);
    } else if (method === 'press') await locator.press(input, options);
    else await locator[method](options);
  };
  const navigateModule = async () => {
    if (await send('crumb')) await gesture('crumb');
    else {
      if (await send('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await until('at', 'module');
  };
  const selected = async () => {
    if (action === 'update') {
      await until('prepareExposure');
      await until('exposeCard');
    }
    if (!await send('cardRow')) fail('ORACLE_CARD_NOT_VISIBLE');
    await gesture('cardRow');
    await until('selectedCard');
  };
  const open = async active => {
    await selected();
    await gesture('oracleConfig', active, { arm: 'warning', effect: active });
  };
  const discard = async (keep = false) => {
    const close = () => gesture('wizardButton', 'btnClose', { arm: 'close', method: 'press', input: 'Enter' });
    const before = keep ? await until('oracleSnapshot') : null;
    await close();
    if (keep) {
      await gesture('closeAnswer', 'no');
      await wait(async () => equal(await send('oracleSnapshot'), before));
      await close();
    }
    const dismiss = await wait(async () => await send('closeAnswer', 'yes') ? 'confirm'
      : await send('listQuiet') ? 'closed' : null);
    if (dismiss === 'confirm') await gesture('closeAnswer', 'yes');
    await until('listQuiet');
  };
  const set = async (name, value) => {
    const current = await until('oracleField', name);
    if (current.value === value) return;
    if (!current.editable) fail('ORACLE_FIELD_DISABLED');
    if (name === 'label_mode') {
      await gesture('modePicker');
      await gesture('modeOption', value);
    } else if (typeof value === 'boolean') await gesture('oracleToggle', name);
    else await gesture('oracleInput', name, { method: 'fill', input: value });
    const expected = typeof value === 'number' ? Math.round(value) : value;
    await wait(async () => (await send('oracleField', name))?.value === expected);
  };
  const configure = async before => {
    const applied = before.values;
    const single = patch.single_session ?? applied.single_session;
    const direct = patch.without_client ?? applied.without_client;
    if (single && Object.hasOwn(patch, 'clear_pool') && patch.clear_pool !== applied.clear_pool) {
      fail('ORACLE_CLEAR_POOL_REQUIRES_POOL');
    }
    if (Object.hasOwn(patch, 'login_prompt') && patch.login_prompt !== applied.login_prompt
      && !before.editable.login_prompt) fail('ORACLE_LOGIN_POLICY');
    if (!direct && !applied.without_client && Object.hasOwn(patch, 'connection_timeout')
      && patch.connection_timeout !== applied.connection_timeout) fail('ORACLE_TIMEOUT_REQUIRES_DIRECT');
    const edit = name => Object.hasOwn(patch, name)
      ? set(name, name === 'title' ? patch.title.slice(0, 5000) : patch[name]) : undefined;
    if (direct) await edit('without_client');
    await edit('connection_timeout');
    if (!direct) await edit('without_client');
    if (single) await edit('single_session');
    await edit('busy_timeout');
    if (!single) await edit('single_session');
    await edit('clear_pool');
    if (patch.title !== undefined || request.reset_title) await set('label_mode', 'manual');
    else await edit('label_mode');
    if (request.reset_title) await gesture('wizardButton', 'restore');
    for (const name of ['connection_string', 'login', 'login_prompt', 'system_tables', 'quote_names', 'title', 'comment']) {
      await edit(name);
    }
    const draft = await until('oracleSnapshot');
    if (request.reset_title && (draft.values.title !== 'Oracle' || draft.values.label_mode !== 'manual')) {
      fail('ORACLE_TITLE_RESET_UNCONFIRMED');
    }
    return draft;
  };
  const compareExpected = values => {
    if (request.expect) {
      output.matches = Object.fromEntries(Object.entries(request.expect).map(([name, value]) => [name, values[name] === value]));
    }
  };
  const readOutput = snapshot => {
    const { values, ...state } = snapshot;
    for (const name of spec.privateFields) state[name + '_present'] = Boolean(values[name]);
    const publicValues = Object.fromEntries(Object.entries(values).filter(([name]) => !spec.privateFields.includes(name)));
    output.settings = { ...publicValues, ...state };
    compareExpected(values);
  };

  const runTest = async (draft, list) => {
    const { connection_string: address, without_client: direct, login_prompt: loginPrompt, login } = draft.values;
    const live = request.prompt_auth;
    if (live && !address.trim()) fail('ORACLE_LIVE_TEST_REQUIRES_ADDRESS');
    if (address && !loginPrompt) fail('ORACLE_TEST_REQUIRES_LOGIN_PROMPT');
    const synthetic = request.test_oci_before_apply || request.prompt === 'submit_synthetic' || request.prompt === 'submit_synthetic_enter';
    if (synthetic && !(direct ? /^127\.0\.0\.1:1[/:][A-Za-z0-9_]+$/.test(address) : address === 'SYNTHETIC_TNS')) {
      fail('ORACLE_SYNTHETIC_TARGET_REQUIRED');
    }
    await gesture(list ? 'oracleListTest' : 'oracleButton', list ? undefined : 'test',
      { arm: { address, login, synthetic, live }, effect: true });
    const first = await wait(() => send('oracleTestState'), 68000);
    output.prompt_seen = first.prompt === true;
    const missingLogin = live && first.prompt && live.login === undefined && !first.loginPresent;
    let result = first;
    if (first.prompt) {
      output.prompt_initial_focus = first.focus;
      if (synthetic) {
        await gesture('oracleTestInput', 'login', { method: 'fill', input: 'synthetic-user' });
        await gesture('oracleTestInput', 'password', { method: 'fill', input: 'synthetic-value' });
        if (request.prompt === 'submit_synthetic_enter') {
          await gesture('oracleTestInput', 'password', { method: 'press', input: 'Enter' });
        } else await gesture('oracleTestSubmit');
      } else if (live && !missingLogin) {
        if (live.login !== undefined) await gesture('oracleTestInput', 'login', { method: 'fill', input: live.login });
        await gesture('oracleTestInput', 'password', { method: 'fill', input: promptPassword });
        await gesture('oracleTestSubmit');
      } else if (request.prompt !== 'wait') await gesture('oracleTestCancel');
      result = await wait(async () => {
        const state = await send('oracleTestState');
        return state?.result && state;
      }, 68000);
    }
    const acknowledge = async state => {
      if (await send('oracleTestDetails')) {
        await gesture('oracleTestDetails');
        state = await wait(async () => {
          const detailed = await send('oracleTestState');
          return detailed?.result && detailed;
        });
      }
      await gesture('oracleTestOK');
      return state.result;
    };
    let category = await acknowledge(result);
    // Cancellation and timeout can each be followed by a second owned result box.
    for (let count = 0; count < 2; count++) {
      let quietSince;
      const next = await wait(async () => {
        const state = await send('oracleTestState');
        if (state?.result) return state;
        if (!await send(list ? 'listQuiet' : 'oracleSnapshot')) {
          quietSince = undefined;
          return null;
        }
        quietSince ??= Date.now();
        return Date.now() - quietSince >= 160 ? 'ready' : null;
      });
      if (next === 'ready') break;
      const followup = await acknowledge(next);
      if (category === 'other') category = followup;
      else if (followup !== 'other' && followup !== category) fail('ORACLE_UNCONFIRMED');
    }
    await until(list ? 'listQuiet' : 'oracleSnapshot');
    if (missingLogin || (live && category === 'passed' && !first.prompt)) {
      pending = false;
      changed = list;
      fail(missingLogin ? 'ORACLE_PROMPT_LOGIN_REQUIRED' : 'ORACLE_PROMPT_REQUIRED');
    }
    output.test_result = category;
    output.live_verified = category === 'passed';
  };

  const listActivation = async status => {
    const activate = action === 'connect';
    if ((status === 'on') === activate) return status;
    await selected();
    await gesture('oracleListConnect', status, { effect: true });
    const after = await wait(async () => {
      const next = await send('targetStatus');
      return next === (activate ? 'on' : 'off') && next;
    });
    pending = false;
    changed = true;
    return after;
  };
  const warning = async status => {
    if (status !== 'on') fail('ORACLE_CARD_INACTIVE');
    // The Studio preference can be changed outside Dock. The shared flag only records Dock's own changes.
    if (request.decision === 'cancel') fail('ORACLE_WARNING_NOT_GUARANTEED');
    if (await send('warningSuppressed')) fail('ORACLE_WARNING_SUPPRESSED');
    await open(true);
    const stage = await wait(async () => await send('warningAnswer', 'no') ? 'warning'
      : await send('ownedWizard') ? 'wizard' : null);
    if (stage === 'wizard') {
      await discard();
      const after = await until('targetStatus');
      changed = after !== status;
      pending = false;
      fail('ORACLE_WARNING_SUPPRESSED');
    }
    pending = false;
    await gesture('warningAnswer', 'yes', { effect: true });
    await until('oracleSnapshot');
    await discard();
    const after = await until('targetStatus');
    if (after === 'on') fail('ORACLE_UNCONFIRMED');
    pending = false;
    changed = true;
    return after;
  };
  const apply = async (draft, exposure) => {
    if (draft.values.connection_string === '' && !request.allow_empty_address) fail('ORACLE_EMPTY_ADDRESS_REQUIRES_CONFIRMATION');
    if (!await send('oracleApplyExposure', exposure)) fail('ORACLE_UPDATE_EXPOSURE_UNVERIFIED');
    await gesture('oracleButton', 'done', { arm: 'apply', effect: true });
    const next = await wait(async () => await send('listQuiet') ? 'list'
      : await send('oracleButton', 'acceptEmpty') ? 'empty' : await send('applyError') ? 'error' : null);
    if (next === 'error') {
      await gesture('applyError');
      pending = false;
      fail('ORACLE_VALIDATION_FAILED');
    }
    if (next === 'empty') {
      if (!request.allow_empty_address) {
        pending = false;
        fail('ORACLE_EMPTY_ADDRESS_REQUIRES_CONFIRMATION');
      }
      await gesture('oracleButton', 'acceptEmpty');
    }
    await until('listQuiet');
  };
  const manageCard = async status => {
    if (action === 'disconnect' || action === 'connect' && request.scope !== 'wizard') {
      if (action === 'connect') output.live_verified = false;
      return listActivation(status);
    }
    if (action === 'active_warning') return warning(status);
    if (status === 'on') {
      if (action === 'connect' && !request.verify) { output.live_verified = false; return status; }
      fail('ORACLE_ACTIVE_DEACTIVATE_REQUIRED');
    }
    await open(false);
    const before = await until('oracleSnapshot');
    if (action === 'connect') {
      if (!before.values.connection_string.trim()) fail('ORACLE_ACTIVATION_REQUIRES_ADDRESS');
      if (request.verify) {
        await runTest(before, false);
        pending = false;
        if (output.test_result !== 'passed') fail('ORACLE_LIVE_TEST_FAILED');
        if (!equal((await until('oracleSnapshot')).values, before.values)) fail('ORACLE_UNCONFIRMED');
      } else output.live_verified = false;
      await gesture('oracleButton', 'execute', { arm: 'apply', effect: true });
      await wait(async () => await send('targetStatus') === 'on');
      pending = false;
      changed = true;
      return 'on';
    }
    if (action === 'read') {
      if (before.values.without_client) {
        const formats = await send('oracleDirectAddressHint');
        if (formats) output.direct_address_formats = formats;
      }
      if (request.inspect_tns) {
        if (before.values.without_client) fail('ORACLE_TNS_REQUIRES_OCI');
        await gesture('oracleTnsPicker');
        output.tns_choice_count = (await until('oracleTnsChoices')).count;
        await gesture('oracleTnsInput', undefined, { method: 'press', input: 'Escape' });
        await until('oracleSnapshot');
      }
      if (request.inspect_busy_timeout) {
        if (before.values.single_session) fail('ORACLE_BUSY_TIMEOUT_REQUIRES_POOL');
        await set('single_session', true);
        await set('single_session', false);
        const transitioned = await until('oracleField', 'busy_timeout');
        await discard();
        await open(false);
        const reopened = await until('oracleSnapshot');
        if (transitioned.value !== before.values.busy_timeout || !equal(reopened.values, before.values)) {
          fail('ORACLE_UNCONFIRMED');
        }
        output.busy_timeout_editable = {
          fresh: before.editable.busy_timeout, returned_to_pool: transitioned.editable, reopened: reopened.editable.busy_timeout,
        };
      }
      await discard();
      readOutput(before);
      return until('targetStatus');
    }
    if (action === 'test' && request.scope === 'list') {
      await discard();
      await selected();
      await runTest(before, true);
      const after = await wait(async () => {
        const status = await send('targetStatus');
        return status && (output.test_result !== 'prompt_cancelled' || status === 'error') && status;
      });
      compareExpected(before.values);
      changed = true;
      pending = false;
      return after;
    }
    const draft = Object.keys(patch).length || request.reset_title ? await configure(before) : before;
    const exposure = {
      pathChanged: draft.values.connection_string !== before.values.connection_string,
      titleEdited: draft.values.title !== before.values.title || draft.values.label_mode !== before.values.label_mode,
      title: draft.values.title,
      labelMode: draft.values.label_mode,
    };
    if (action === 'test' || request.test_oci_before_apply) {
      if (request.test_oci_before_apply) {
        if (draft.values.without_client || draft.values.connection_string !== 'SYNTHETIC_TNS') {
          fail('ORACLE_OCI_SYNTHETIC_TARGET_REQUIRED');
        }
        if (!await send('oracleApplyExposure', exposure)) fail('ORACLE_UPDATE_EXPOSURE_UNVERIFIED');
        await until('oraclePinTestWizard');
      }
      await runTest(draft, false);
      const afterTest = await until('oracleSnapshot');
      if (!equal(afterTest.values, draft.values)) fail('ORACLE_UNCONFIRMED');
      if (request.test_oci_before_apply && output.test_result !== 'oci_unavailable') {
        pending = false;
        fail('ORACLE_OCI_ERROR_REQUIRED');
      }
    }
    if (action === 'update') await apply(draft, exposure);
    else await discard(request.keep_then_discard);

    const expected = { ...(action === 'update' ? draft.values : before.values) };
    if (action === 'update' && !expected.without_client) {
      if (Object.hasOwn(patch, 'connection_timeout') && patch.connection_timeout !== before.values.connection_timeout) {
        output.connection_timeout_discarded = true;
      }
      expected.connection_timeout = before.values.connection_timeout;
    }
    if (action === 'update') {
      for (const name of ['busy_timeout', 'connection_timeout']) {
        if (expected[name] === null) expected[name] = 0;
      }
      if (expected.label_mode === 'manual' && expected.title === '') expected.title = 'Oracle';
    }
    await open(false);
    const reopened = await until('oracleSnapshot');
    if (!equal(reopened.values, expected)) fail('ORACLE_UNCONFIRMED');
    if (action === 'update' && exposure.titleEdited) await until('oracleConfirmExposure');
    await discard();
    readOutput(reopened);
    pending = false;
    changed = action !== 'cancel';
    if (action === 'cancel') {
      output.discarded = true;
      if (request.keep_then_discard) output.kept_draft = true;
    }
    return until('targetStatus');
  };

  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${bindDialog},${bindList},${bindTest},${bindEditors},${guid},${sensitive},${sqliteValue},${JSON.stringify(spec)})`);
    await until('at', 'scenario');
    await until('quiet');
    await navigateModule();
    await gesture('tile', 'Подключения', { method: 'dblclick' });
    await until('listQuiet');
    listEntered = true;
    const inventory = await until('inventory');
    if (action !== 'update') await until('saveSelection');
    if (action === 'create') {
      if (inventory.total_count >= 200) fail('ORACLE_CARD_CAPACITY');
      if (!inventory.tree_visible) await gesture('button', 'btnShowVendors', { arm: 'catalog' });
      await until('catalog');
      await until('oracleVendor');
      const ids = new Set((await until('oracleCards', 'before')).map(card => card.connection_id));
      await gesture('oracleVendor', undefined, { method: 'dblclick', effect: true });
      const created = await wait(async () => {
        const cards = await send('oracleCards');
        if (!cards) return null;
        const added = cards.filter(card => !ids.has(card.connection_id));
        return added.length === 1 && cards.length === ids.size + 1 && added[0].oracle && added[0].blank && added[0].status === 'untested' && added[0];
      });
      connectionId = created.connection_id;
      status = created.status;
      changed = true;
      pending = false;
    } else {
      connectionId = guid(request.connection_id);
      const cards = await until('oracleCards');
      const target = cards.find(card => card.connection_id === connectionId && card.oracle);
      if (!target) fail('ORACLE_CARD_NOT_FOUND');
      status = target.status;
      await until('bindTarget', connectionId);
      if (action === 'update') {
        const hidden = !inventory.visible_connections.some(row => row.connection_id === connectionId);
        if (!await send('oracleUpdateExposure', { hidden, hiddenCount: inventory.hidden_count, count: inventory.total_count })) {
          fail('ORACLE_UPDATE_EXPOSURE_UNVERIFIED');
        }
        await until('snapshotExposure');
      }
      status = await manageCard(target.status);
    }
  } catch (error) {
    failure = /^ORACLE_[A-Z_]+$/.test(error.message) ? error.message : 'ORACLE_UNCONFIRMED';
  } finally {
    restoring = true;
    if (handle) {
      try {
        if (await send('warningAnswer', 'no')) {
          await gesture('warningAnswer', 'no');
          await wait(async () => await send('targetStatus') === 'on');
        }
        if (await send('oracleTestCancel')) {
          await gesture('oracleTestCancel');
          await until('oracleTestOK');
        }
        if (await send('oracleTestOK')) await gesture('oracleTestOK');
        if (await send('oracleTnsInput')) await gesture('oracleTnsInput', undefined, { method: 'press', input: 'Escape' });
        if (await send('applyError')) await gesture('applyError');
        if (await send('closeAnswer', 'yes')) await gesture('closeAnswer', 'yes');
        if (await send('ownedWizard')) await discard();
        if (listEntered && await send('at', 'list')) {
          const restore = action === 'update' ? ['restoreExposure', 'restoreSelection', 'oracleVerifyLayout'] : ['restoreSelection'];
          for (const command of restore) {
            try { await until(command); }
            catch { clean = false; }
          }
          await until('restoreCatalogBranches');
          if (await until('restoreCatalogState') === 'open') {
            await gesture('button', 'btnShowVendors');
            await until('restoreCatalogState', 'closed');
          }
          await until('listCleanup');
        }
        if (await send('at', 'list')) await navigateModule();
        if (await send('at', 'module')) {
          await gesture('tile', task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий', { method: 'dblclick' });
        }
        await until('at', 'scenario');
        await until('quiet');
        await until('restoreFocus');
      } catch { clean = false; }
      await handle.dispose().catch(() => {});
    }
  }
  const ambiguous = pending || !clean || failure === 'ORACLE_UNCONFIRMED';
  return receipt(task, {
    actionKey: 'connection.oracle',
    status: ambiguous ? 'AMBIGUOUS' : failure ? (changed ? 'FAILED' : 'NOT_APPLIED') : 'SUCCEEDED',
    output: failure || ambiguous ? (changed && connectionId ? { connection_id: connectionId } : {})
      : { ...output, document_id, workflow_id, action, connection_id: connectionId, provider: 'oracle', status },
    effectPossible: changed || ambiguous, cleanupComplete: clean,
    code: ambiguous ? 'ORACLE_UNCONFIRMED' : failure,
  });
}
