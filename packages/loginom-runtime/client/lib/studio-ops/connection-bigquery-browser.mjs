export async function runBigQuery(page, task, runtime, poll, _evaluate, bind, receipt, bindDialog, bindList, guid, spec,
  bindNode, canvasSurface, variableControl, consumerControl, bindingId) {
  const { action, scope, document_id, workflow_id, connection_id, node_id, settings = {}, keep_then_discard, file_picker,
    after_test_comment, project_variable, consumer, import_mode, export_mode, export_variable, check_export_next,
    return_to_manual, script_tab, script_modes, expected_project, validate_before_connect, import_ignore_errors,
    import_query, origin_marker, open_via } = task.parameters;
  const applyImport = action === 'apply_import';
  const applyExport = action === 'apply_export';
  let handle, output, status, networkResult, validationCode, settingsApplied, consumerState, failure;
  let submitted = false, networkSent = false, clean = true, restoring = false;
  const read = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const deadline = () => restoring ? task.deadline : task.deadline - 15000;
  const wait = (step, label) => poll(page, deadline(), step, { label });
  const until = (command, value) => wait(() => read(command, value), command);
  const fail = code => { throw Error(code); };
  const act = async (command, target, { method = 'click', value, before, button } = {}) => {
    const selector = await until(command, target);
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, deadline() - Date.now())), ...(button ? { button } : {}) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await read(command, target) !== selector) fail('BIGQUERY_CONTROL_CHANGED');
    before?.();
    if (method === 'fill') {
      await locator.fill(value == null ? '' : String(value), options);
      await locator.press('Tab', options);
    } else if (method === 'press') await locator.press(value, options);
    else await locator[method](options);
  };
  const module = async () => {
    if (await read('crumb')) await act('crumb');
    else {
      if (await read('navigator')) await act('navigator');
      await act('navigatorRow');
    }
    await until('at', 'module');
  };
  const scenario = () =>
    act('tile', task.workflowRef.navigation_path?.at(-1)?.label ?? 'Сценарий', { method: 'dblclick' });
  const bindInactiveCard = async () => {
    await until('listQuiet');
    const card = await until('targetCard');
    if (card.provider !== 'BigQuery') fail('BIGQUERY_WRONG_PROVIDER');
    if (card.active) fail('BIGQUERY_ACTIVE_CONNECTION');
    await until('bindTarget', connection_id);
  };
  const select = async () => {
    await bindInactiveCard();
    await act('cardRow');
    await until('selectedCard');
    if (await until('targetStatus') === 'on') fail('BIGQUERY_ACTIVE_CONNECTION');
  };
  const open = async () => {
    if (node_id) await act('openNode');
    else {
      if (open_via === 'palette') {
        await bindInactiveCard();
        await module();
        await scenario();
        await until('openPalette');
        await until('paletteTarget');
        await act('paletteRow');
        await until('armPalette');
        await act('paletteRow', undefined, { button: 'right' });
        await act('paletteSetup');
      } else {
        await select();
        await act('configureInactive');
      }
    }
    return until('snapshot');
  };
  const discard = async (keep = false) => {
    const close = async () => {
      await until('arm', 'close');
      await act('wizardButton', 'btnClose', { method: 'press', value: 'Enter' });
    };
    await close();
    if (keep) {
      await act('closeAnswer', 'no');
      await until('matches', 'draft');
      await close();
    }
    await act('closeAnswer', 'yes');
    await wait(async () => await read('listQuiet') ||
      (open_via === 'palette' && await read('at', 'scenario') && await read('quiet')), 'BigQuery wizard closed');
  };
  const pickFile = async (field, path) => {
    await until('remember', 'beforePicker');
    await until('arm', 'file');
    await act('fileTrigger', field);
    if (/\.p12$/i.test(path)) {
      await act('fileFilter');
      await act('fileFilterP12');
    }
    await act('fileRow', path);
    await until('fileSelected', path);
    if (task.parameters.cancel_file_picker) {
      await act('fileCancel');
      await until('matches', 'beforePicker');
    } else {
      await act('fileOpen', path);
      await until('fieldMatches', [field, path]);
    }
  };
  const set = async (field, value) => {
    if (value === undefined) return;
    if (field === file_picker) return pickFile(field, value);
    if (await read('fieldMatches', [field, value])) return;
    if (field === 'label_mode') {
      await act('modePicker');
      await act('modeChoice', value);
    } else if (typeof value === 'boolean') await act('toggle', field);
    else await act('input', field, { method: 'fill', value });
    await until('fieldMatches', [field, value]);
  };
  const reopen = async expected => {
    await open();
    await until('matches', expected);
    output = await until('snapshot');
    await discard();
  };
  const setVariable = async name => {
    const desired = name === null ? 'literal' : 'variable';
    if (await until('variableMode') !== desired) {
      await act('variableSwitch');
      await wait(async () => await read('variableMode') === desired, 'BigQuery variable mode');
    }
    if (name !== null && !await read('variableMatches', name)) {
      await act('variablePicker');
      await act('variableChoice', name);
      await until('variableMatches', name);
    }
  };
  const startConsumer = async () => {
    await act('openNode');
    const openingPage = await wait(async () => await read('consumerState') ?? (await read('consumerNext') && 'initial'),
      'BigQuery consumer page');
    if (openingPage !== 'initial') return openingPage;
    await act('consumerNext');
    return until('consumerState');
  };
  const inspectConsumer = async () => {
    const desiredImportMode = applyImport ? 'sql' : import_mode;
    const original = await startConsumer();
    if (desiredImportMode && original.import_mode !== desiredImportMode) {
      await act('importMode', desiredImportMode);
      await wait(async () => {
        const state = await read('consumerState');
        return state?.import_mode === desiredImportMode && state.query_editor_visible === (desiredImportMode === 'sql');
      }, 'BigQuery import mode');
    }
    if (applyImport && !(await until('consumerState')).query_verified) {
      await act('importQuery');
      if (!await read('importQueryFocused')) fail('BIGQUERY_CONTROL_CHANGED');
      await page.keyboard.press('ControlOrMeta+a');
      if (!await read('importQueryFocused')) fail('BIGQUERY_CONTROL_CHANGED');
      await page.keyboard.insertText(import_query);
    }
    if (export_mode !== undefined) {
      const option = original.export_modes?.find(item => item.mode === export_mode && item.available);
      if (!option) fail('BIGQUERY_EXPORT_MODE_DISABLED');
      if (!option.selected) await act('exportMode', export_mode);
      await wait(async () => (await read('consumerState'))?.export_modes?.some(item =>
        item.mode === export_mode && item.selected && item.available), 'BigQuery export mode');
    }
    if (applyExport && (!original.export_modes?.some(item => item.mode === 2 && item.available) ||
        !original.export_modes.some(item => item.mode === 5 && !item.available &&
          (export_mode === 0 || item.selected)))) fail('BIGQUERY_EXPORT_MODE_UNCONFIRMED');
    const proof = {};
    if (export_variable) {
      await setVariable(export_variable);
      await wait(async () => (await read('consumerState'))?.export_modes?.every(item => !item.available && !item.selected),
        'BigQuery export modes disabled by variable');
      proof.modes_locked_with_variable = true;
      if (check_export_next) {
        await act('exportValidate');
        await act('exportErrorDetails');
        await act('exportErrorOK');
        await until('consumerState');
        proof.export_next = 'update_not_supported';
      }
      if (return_to_manual) {
        await setVariable(null);
        await wait(async () => (await read('consumerState'))?.export_modes?.some(item => item.available && item.selected),
          'BigQuery manual export mode');
      }
    }
    const toggles = import_ignore_errors === undefined ? script_modes : { ignore_errors: import_ignore_errors };
    for (const [field, desired] of Object.entries(toggles ?? {})) {
      const state = (await until('consumerState'))[field];
      if (state?.availability !== 'available' || typeof state.value !== 'boolean') fail('BIGQUERY_CONSUMER_MODE_DISABLED');
      if (state.value !== desired) await act('consumerToggle', field);
      await wait(async () => (await read('consumerState'))?.[field]?.value === desired, 'BigQuery consumer mode');
    }
    if (script_tab) {
      if ((await until('consumerState')).argument_tab !== script_tab) await act('scriptTab', script_tab);
      await wait(async () => (await read('consumerState'))?.argument_tab === script_tab, 'BigQuery script tab');
    }
    if (applyImport) {
      const verified = async () => {
        const state = await read('consumerState');
        return state?.query_verified && state.ignore_errors?.value === import_ignore_errors && state;
      };
      await wait(verified, 'BigQuery SQL import settings');
      await act('consumerAdvance', 'import');
      await act('consumerAdvance', 'import_mapping');
      await act('consumerAdvance', 'done', { before: () => { submitted = true; } });
      await until('listQuiet');
      await act('openNode');
      consumerState = await wait(verified, 'BigQuery reopened SQL import settings');
    } else if (applyExport) {
      await act('consumerAdvance', 'export');
      await act('consumerAdvance', 'export_mapping');
      const step = await wait(async () => await read('exportMappingError') ? 'error'
        : await read('consumerAdvance', 'done') ? 'done' : null, 'BigQuery export mapping');
      if (step === 'error') {
        await act('exportMappingError');
        await act('exportMappingOK');
        fail('BIGQUERY_EXPORT_MAPPING_REQUIRED');
      }
      await act('consumerAdvance', 'done', { before: () => { submitted = true; } });
      await until('listQuiet');
      const reopened = await startConsumer();
      const expected = export_mode ?? 5;
      if (!reopened.export_modes?.some(item => item.mode === expected && item.selected && item.available === (expected === 0)))
        fail('BIGQUERY_EXPORT_MODE_UNCONFIRMED');
      consumerState = { ...reopened, export_verified: true };
    } else consumerState = { ...await until('consumerState'), ...proof };
    await discard();
    Object.assign(consumerState, await until('sourceNode'));
  };
  const resetDerived = async () => {
    const before = await open();
    await discard();
    if (before.project === expected_project) fail('BIGQUERY_RESET_PROJECT_ALREADY_MATCHES');
    submitted = true;
    await until('resetNode');
    await wait(async () => {
      const state = await read('resetStatus');
      if (state === 'unconfirmed') fail('BIGQUERY_UNCONFIRMED');
      return state === 'done';
    }, 'BigQuery derived reset');
    await open();
    await until('fieldMatches', ['project', expected_project]);
    output = await until('snapshot');
    await discard();
  };
  const done = async () => {
    await until('arm', 'validate');
    await act('wizardButton', 'btnDone', { before: () => { submitted = true; } });
    const next = await wait(async () => await read('listQuiet') ? 'list'
      : await read('validationDialog') ? 'dialog'
        : await read('wizardButton', 'btnError') ? 'details' : null, 'Done or validation details');
    if (next === 'list') return null;
    if (next === 'details') await act('wizardButton', 'btnError');
    const validation = await until('validationDialog');
    await act('validationOK');
    return validation;
  };
  const runWizard = async () => {
    if (action === 'connect') {
      await select();
      await until('rememberList');
    }
    const initial = await open();
    await until('remember', 'original');
    if (Object.hasOwn(settings, 'ca_path') && (initial.system_trust !== false || settings.system_trust === true))
      fail('BIGQUERY_CA_SYSTEM_TRUST');
    if (initial.bound_fields.some(field => Object.hasOwn(settings, field) &&
        (field !== 'project' || project_variable !== null))) fail('BIGQUERY_FIELD_USES_VARIABLE');
    const finalSingleSession = settings.single_session ?? initial.single_session;
    if (Object.hasOwn(settings, 'busy_timeout') && finalSingleSession !== true) fail('BIGQUERY_TIMEOUT_REQUIRES_SINGLE_SESSION');
    if (Object.hasOwn(settings, 'clear_pool') && initial.single_session !== false && finalSingleSession !== false)
      fail('BIGQUERY_CLEAR_POOL_REQUIRES_POOL');

    if (project_variable !== undefined) await setVariable(project_variable);

    // Pool cleanup must be set while pooling is enabled; timeout is set while single-session mode is enabled.
    if (settings.single_session === false) await set('single_session', false);
    await set('clear_pool', settings.clear_pool);
    if (settings.single_session === true) await set('single_session', true);
    for (const field of ['project', 'email', 'key_path', 'ca_path', 'system_trust', 'google_drive',
      'quote_names', 'busy_timeout', 'comment', 'label_mode']) await set(field, settings[field]);
    if (settings.label !== undefined && await read('fieldMatches', ['label', settings.label])) {
      await set('label_mode', 'manual');
    }
    await set('label', settings.label);
    if (settings.reset_label) {
      await act('resetLabel');
      await until('fieldMatches', ['label', 'BigQuery']);
    }
    if (settings.label !== undefined || settings.label_mode !== undefined || settings.project !== undefined) {
      await until('labelSettled', settings.label !== undefined ? 'manual' : settings.label_mode);
    }
    if (!Object.hasOwn(settings, 'ca_path')) await until('caPreserved');
    await until('remember', 'draft');
    const draft = await until('snapshot');
    if (scope === 'wizard') {
      if (validate_before_connect) {
        if (initial.key_path_configured !== false || initial.project !== '') fail('BIGQUERY_EMPTY_CARD_REQUIRED');
        validationCode = await done();
        if (validationCode !== 'BIGQUERY_STUDIO_PROJECT_AND_KEY_REQUIRED') fail('BIGQUERY_UNCONFIRMED');
        await until('matches', 'original');
        submitted = false;
      }
      await act('wizardNetwork', action, { before: () => { networkSent = true; } });
      networkResult = await wait(async () => await read('networkResult')
        || (action === 'connect' && await read('verifyList') && 'closed_unverified'), 'BigQuery network result');
      if (networkResult !== 'closed_unverified') await act('networkOK');
      if (action === 'connect') {
        if (await read('ownedWizard')) await discard();
        status = await until('verifyList');
        if (status !== 'on') await reopen('original');
        return;
      }
    }
    const apply = action === 'update' || after_test_comment !== undefined && networkResult !== 'validation';
    if (apply) {
      await set('comment', after_test_comment);
      await until('remember', 'draft');
      validationCode = await done();
      if (validationCode) await discard();
    } else await discard(keep_then_discard);
    if (action !== 'read') {
      await reopen(apply && !validationCode ? 'applied' : 'original');
      if (validationCode) {
        submitted = false;
        if (!networkSent) fail(validationCode);
      }
      if (action === 'test') settingsApplied = apply && !validationCode;
    } else output = draft;
    if (!node_id) {
      if (open_via === 'palette' && await read('at', 'scenario')) {
        await module();
        await act('tile', 'Подключения', { method: 'dblclick' });
        await until('listQuiet');
      }
      status = await until('targetStatus');
      if (status === 'on') fail('BIGQUERY_ACTIVE_CONNECTION');
    }
  };
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${bindDialog},${bindList},${guid},${JSON.stringify(spec)},${bindNode},${canvasSurface},${variableControl},${consumerControl},${bindingId})`);
    await until('quiet');
    if (!node_id) {
      await module();
      await act('tile', 'Подключения', { method: 'dblclick' });
      await until('listQuiet');
      await until('saveSelection');
    }
    if (scope === 'list') {
      await select();
      await until('rememberList');
      await act('listNetwork', undefined, { before: () => { networkSent = true; } });
      networkResult = await until('networkResult');
      await act('networkOK');
      status = await until('verifyList');
      if (networkResult === 'simba_driver_missing' && status !== 'error') fail('BIGQUERY_UNCONFIRMED');
    } else if (origin_marker) {
      await act('openOrigin');
      await until('listQuiet');
      if ((await until('targetCard')).provider !== 'BigQuery') fail('BIGQUERY_WRONG_PROVIDER');
      await until('bindTarget', connection_id);
      await until('selectedCard');
    } else if (consumer) {
      await inspectConsumer();
    } else if (action === 'reset_derived') {
      await resetDerived();
    } else {
      await runWizard();
    }
  } catch (error) {
    failure = /^BIGQUERY_[A-Z_]+$/.test(error.message) ? error.message : 'BIGQUERY_UNCONFIRMED';
  } finally {
    restoring = true;
    if (handle) {
      try {
        if (open_via === 'palette' && await read('transient')) await act('transient', undefined, { method: 'press', value: 'Escape' });
        if (await read('fileCancel')) await act('fileCancel');
        if ((project_variable || export_variable) && await read('variableEscape'))
          await act('variableEscape', undefined, { method: 'press', value: 'Escape' });
        if (await read('exportErrorOK')) await act('exportErrorOK');
        if (await read('exportMappingOK')) await act('exportMappingOK');
        if (networkSent && await read('networkOK')) await act('networkOK');
        if (await read('validationOK')) await act('validationOK');
        if (await read('closeAnswer', 'yes')) await act('closeAnswer', 'yes');
        else if (await read('ownedWizard')) await discard();
        if (await read('at', 'list')) {
          await until('restoreSelection');
          await module();
        }
        if (await read('at', 'module')) await scenario();
        await until('at', 'scenario');
        if (open_via === 'palette') await until('restorePalette');
        if (origin_marker) await until('originStable');
        await until('restoreFocus');
        await until('quiet');
      } catch {
        clean = false;
        failure ??= 'BIGQUERY_CLEANUP_UNCONFIRMED';
      }
      await handle.dispose().catch(() => {});
    }
  }
  return receipt(task, {
    actionKey: task.key,
    status: !failure ? 'SUCCEEDED' : submitted || networkSent || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
    code: failure, cleanupComplete: clean, effectPossible: submitted || networkSent || !clean,
    output: failure ? {} : { document_id, workflow_id, connection_id, action,
      ...(node_id ? { node_id } : { status }),
      ...(output ? { settings: output } : {}), ...(networkResult ? { scope, network_result: networkResult } : {}),
      ...(settingsApplied !== undefined ? { settings_applied: settingsApplied } : {}),
      ...(consumerState ? { consumer, consumer_state: consumerState } : {}),
      ...(origin_marker ? { origin_marker, origin_verified: true } : {}),
      ...(open_via ? { open_via } : {}),
      ...(action === 'reset_derived' ? { reset_project_verified: true } : {}),
      ...(validationCode ? { validation_code: validationCode } : {}),
      ...(keep_then_discard ? { kept_open: true } : {}) },
  });
}
