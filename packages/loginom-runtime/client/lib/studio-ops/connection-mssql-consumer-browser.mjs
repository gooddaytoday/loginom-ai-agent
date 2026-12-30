export async function runMsSqlConsumer(page, task, runtime, poll, _evaluate, bind, bindLinks, receipt, key) {
  const { document_id, workflow_id, node_id, kind, action } = task.parameters;
  const activate = action === 'activate_import';
  const wizardAction = action === 'inspect' || activate;
  const removal = action === 'unlink' || action === 'preview_unlink';
  let removalOpened = false;
  let handle, result, effect = false, clean = false, started = false, closing = false;
  const read = (command) => handle.evaluate((dispatch, value) => dispatch(value), command);
  const until = (step, ms = 7000) => poll(page, Math.min(task.deadline - (closing ? 0 : 8000), Date.now() + ms), step);
  const wait = (command) => until(() => read(command));
  async function click(command, options = {}, effectful = false) {
    const selector = await wait(command);
    const locator = page.locator(selector);
    const timeout = () => Math.max(1, Math.min(3000, task.deadline - Date.now()));
    await locator.click({ ...options, trial: true, timeout: timeout() });
    if (await read(command) !== selector) throw Error('Studio control changed');
    if (effectful) effect = true;
    await locator.click({ ...options, timeout: timeout() });
  }
  try {
    if (action === 'link' || removal) {
      handle = await page.evaluateHandle(`(${bindLinks})(${JSON.stringify(task)},${runtime})`);
      if (removal) {
        const point = await wait('edgePoint');
        started = true;
        await page.mouse.click(point.x, point.y);
        removalOpened = true;
        await click('openRemoval');
        const removed = action === 'unlink';
        await click(removed ? 'confirmRemoval' : 'cancelRemoval', {}, removed);
        await wait(removed ? 'unlinked' : 'unchanged');
        result = { source_node_id: task.parameters.source_node_id, link_id: task.parameters.link_id, removed };
      } else {
        const points = await wait('points');
        const { from, to } = points;
        started = true;
        await page.mouse.move(from.x, from.y);
        if (JSON.stringify(await read('points')) !== JSON.stringify(points)) throw Error('Connection ports changed');
        try {
          effect = true;
          await page.mouse.down();
          await page.mouse.move(to.x, to.y, { steps: 12 });
          await wait('dropReady');
        } catch (error) {
          await page.mouse.move(from.x, from.y, { steps: 6 });
          throw error;
        } finally {
          await page.mouse.up();
        }
        result = { source_node_id: task.parameters.source_node_id, link_id: await wait('linked') };
      }
    } else {
      if (activate) {
        handle = await page.evaluateHandle(`(${bindLinks})(${JSON.stringify(task)},${runtime})`);
        await wait('bound');
        await handle.dispose();
        handle = null;
      }
      handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime})`);
      await wait('canvas');
      started = true;
      await click('node', { button: 'right' });
      await click('setup');
      const pageKind = await until(async () => await read('connection') ? 'connection' : await read('inputStep') && 'input');
      if (pageKind === 'input') await click('nextInput');
      const connection = await wait('connection');
      if (activate) {
        await click('activate', {}, true);
        const status = await until(async () => {
          const state = await read('connection');
          return state?.state === 'error' && state;
        }, 25_000);
        result = { initial_connection: connection, connection: status, source_node_id: task.parameters.source_node_id };
      } else {
        result = { connection };
      }
      if (kind === 'import' && !activate) {
        const requested = task.parameters.import_mode;
        const before = await wait('importMode');
        if (requested !== undefined && requested !== before.mode) {
          await click('importModeToggle');
          await until(async () => (await read('importMode'))?.mode === requested);
        }
        result.import = await wait('importMode');
      }
      if (task.parameters.ignore_errors !== undefined) {
        const requested = task.parameters.ignore_errors;
        const before = await wait('ignoreErrors');
        if (before.checked !== requested) await click('ignoreToggle');
        await until(async () => (await read('ignoreErrors'))?.checked === requested);
        result.ignore_errors = requested;
      }
      if (task.parameters.import_table_name !== undefined) {
        const input = page.locator(await wait('importTableInput'));
        const timeout = Math.max(1, Math.min(3000, task.deadline - Date.now()));
        await input.fill(task.parameters.import_table_name, { timeout });
        await input.press('Tab', { timeout });
        await click('nextFilter');
        const step = await until(async () => await read('importFilter') ? 'filter' : await read('filterWarning') && 'warning');
        if (step === 'warning') {
          await click('filterWarning');
          const advanced = await until(async () => await read('importFilter') ? 'filter' : await read('nextFilter') && 'next');
          if (advanced === 'next') await click('nextFilter');
        }
        result.import_filter = await wait('importFilter');
      }
      if (kind === 'export') {
        const requested = task.parameters.export_mode;
        if (requested !== undefined) {
          if (await wait('exportSource') === 'variable') await click('exportSwitch');
          const manual = await wait('exportManual');
          if (manual.mode !== requested) await click('exportMode');
          result.export = await until(async () => {
            const current = await read('exportManual');
            return current?.mode === requested && current;
          });
        } else if (task.parameters.export_variable !== undefined && !(await wait('export')).variable_matches) {
          if (await wait('exportSource') === 'manual') await click('exportSwitch');
          await click('exportPicker');
          await click('exportChoice');
          await until(async () => (await read('export'))?.variable_matches === true);
        }
        result.export ??= await wait('export');
      }
      if (kind === 'script') {
        const requested = task.parameters.run_for_each_row;
        const before = await wait('script');
        if (requested !== undefined && requested !== before.run_for_each_row) {
          await click('scriptToggle');
          await until(async () => (await read('script'))?.run_for_each_row === requested);
        }
        result.script = await wait('script');
      }
    }
  } catch {
    result = null;
    // Cleanup below only handles UI opened by this action.
  } finally {
    closing = true;
    clean = !started;
    if (started) {
      try {
        if (removalOpened && !await read('canvas') && await read('cancelRemoval')) await click('cancelRemoval');
        if (wizardAction && await read('ownMenu')) await page.keyboard.press('Escape');
        if (wizardAction && !await read('canvas')) {
          if (activate && await read('cancelLogin')) await click('cancelLogin');
          await click('close');
          const state = await until(async () => await read('canvas') ? 'canvas' : await read('confirmClose') && 'confirm');
          if (state === 'confirm') await click('confirmClose');
        }
        clean = await wait('canvas');
      } catch {
        clean = false;
      }
    }
    await handle?.dispose().catch(() => {});
  }
  return receipt(task, {
    actionKey: key, cleanupComplete: clean, effectPossible: effect,
    status: result && clean ? 'SUCCEEDED' : clean && !effect ? 'NOT_APPLIED' : 'AMBIGUOUS',
    output: result && clean ? { document_id, workflow_id, node_id, kind, action, ...result } : {},
    code: result && clean ? null : clean && !effect ? 'MSSQL_CONSUMER_UNAVAILABLE' : 'MSSQL_CONSUMER_UNCONFIRMED',
  });
}

export function bindMsSqlConsumer(task, runtime) {
  const ui = runtime(task);
  const { app, workflow, model, prefix } = ui.requireSession();
  const { kind, node_id, expected_address } = task.parameters;
  const form = prefix + ';ModelForm';
  const base = prefix + ';WizrdMCF';
  const diagram = model.FDiagram, graph = diagram?.FmxGraph;
  const canvas = ui.inside(document, form + ';cmpDiagram');
  const node = ui.one((diagram?.FNodes?.FCollection ?? []).filter(node => node.FGuid === node_id));
  ui.need(node && canvas && graph?.container === canvas, 'Consumer is outside the prepared scenario');
  const suffix = (root, name) => ui.one(ui.all('[data-tid]', root)
    .filter(el => el.getAttribute('data-tid')?.endsWith(';' + name)));
  const disabled = el => el.disabled || ui.native(el)?.disabled === true
    || Boolean(el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const selector = el => {
    if (!ui.visible(el) || disabled(el)) return null;
    const tid = el.getAttribute('data-tid');
    if (el.id) return '[id=' + JSON.stringify(el.id) + ']:visible';
    return tid && ui.exact(tid).length === 1 ? '[data-tid=' + JSON.stringify(tid) + ']:visible' : null;
  };
  const names = { import: 'DBImportWizard', export: 'DBExportParamsWizard', script: 'SQLScriptQueryWizard' };
  let setupArmed = false, closeArmed = false, connectArmed = false, filterArmed = false;

  return command => {
    const current = ui.requireSession({ allowNested: true });
    const overlay = ui.classifyOverlays();
    if (current.active === workflow && current.model === model) {
      const menu = model.FNodeContextMenu?.el?.dom;
      const ownMenu = setupArmed && overlay.menus.length === 1 && overlay.menus[0] === menu
        && !overlay.dialogs.length && !overlay.blockingMasks.length;
      if (command === 'ownMenu') return ownMenu;
      if (command === 'setup') {
        const picked = graph.getSelectionCells?.();
        return ownMenu && picked?.length === 1 && picked[0] === node.FCell
          ? selector(ui.inside(menu, 'mn;mniSetupNode')) : null;
      }
      if (overlay.hasBlockingOverlay || ui.inside(document, base)
        || ui.inside(document, form + ';cmpDiagram') !== canvas) return null;
      if (command === 'canvas') return true;
      if (command !== 'node' || node.FRunning || !diagram.FNodes.FCollection.includes(node)) return null;
      const drawing = graph.view.getState(node.FCell)?.shape?.node;
      const rect = drawing?.matches('rect') ? drawing : drawing && ui.one(ui.all('rect', drawing));
      if (!rect || !canvas.contains(rect)) return null;
      setupArmed = true;
      return selector(rect) ?? selector(drawing);
    }

    const owner = current.active?.ParentNode;
    if (!setupArmed || !(current.active instanceof app.WizardTreeNode)
      || owner?.ParentNode !== workflow || owner.FGuid !== node_id || owner.FModelNode !== current.model?.FModelNode) {
      return null;
    }
    const root = ui.inside(document, base);
    if (!root || root !== current.model?.FView?.el?.dom) return null;
    if (command === 'confirmClose') {
      return closeArmed && selector(ui.findCloseConfirmDialog({ prep: current.prep, ownedWizard: root })?.yesButton);
    }
    if (command === 'cancelLogin') {
      if (!connectArmed) return null;
      const dialog = ui.inside(document, 'DBLoginPromptForm');
      if (!dialog || ui.native(dialog)?.$className !== 'bg.app.view.DBLoginPromptForm'
        || ui.classifyOverlays({ prep: current.prep, ownedWizard: root, expectedModal: dialog }).hasBlockingOverlay) return null;
      const path = ui.native(ui.inside(dialog, 'DBLoginPromptForm;edtDatabasePath'));
      return path?.readOnly && path.getValue?.() === expected_address
        && selector(ui.inside(dialog, 'DBLoginPromptForm;btnCancel'));
    }
    if (command === 'filterWarning') {
      const [dialog] = overlay.dialogs;
      if (!filterArmed || overlay.dialogs.length !== 1 || ui.native(dialog)?.$className !== 'Ext.window.MessageBox'
        || ui.classifyOverlays({ prep: current.prep, ownedWizard: root, expectedModal: dialog }).hasBlockingOverlay) return null;
      const text = ui.text(suffix(dialog, 'cnt;cnt;cmp') ?? suffix(dialog, 'cnt;cnt'));
      if (text !== 'Необходимо выбрать поля для импорта') return null;
      const ok = suffix(dialog, 'tlb;ok');
      return /^(OK|ОК)$/iu.test(ui.text(ok)) ? selector(ok) : null;
    }
    if (ui.classifyOverlays({ prep: current.prep, ownedWizard: root }).hasBlockingOverlay
      || globalThis.Ext?.Ajax?.isLoading?.()) return null;
    if (command === 'close') {
      closeArmed = true;
      return selector(ui.inside(root, base + ';btnClose'));
    }
    const pane = ui.inside(root, base + ';' + names[kind]);
    const inputStep = kind !== 'import' && !pane && ui.inside(root, base + ';TuneDataSourceInputPortWizard');
    if (command === 'inputStep') return Boolean(inputStep);
    if (command === 'nextInput') return inputStep && selector(ui.inside(root, base + ';btnNext'));
    if (command === 'importFilter' && filterArmed) {
      const filter = ui.inside(root, base + ';DBImportFilterWizard');
      const filterPanel = filter && suffix(filter, 'FilterDataPanel'), connect = filter && suffix(filter, 'btnConnect');
      if (!filterPanel || !connect) return null;
      return { visible_rows: ui.all('.x-grid-data-row', filterPanel).length, connect_enabled: !disabled(connect) };
    }
    if (command === 'ignoreErrors' || command === 'ignoreToggle') {
      const field = suffix(root, 'pedSilentActivation;ValueControl');
      const checked = ui.native(field)?.getValue?.();
      if (typeof checked !== 'boolean') return null;
      return command === 'ignoreErrors' ? { checked } : selector(suffix(field, 'DisplayEl'));
    }
    if (!pane) return null;
    if (kind === 'import' && (command === 'importTableInput' || command === 'nextFilter')) {
      const address = ui.native(suffix(pane, 'edtConnection'))?.getValue?.();
      const table = ui.native(suffix(pane, 'rbTable'))?.getValue?.();
      if (!['Нет подключения', 'Ошибка'].includes(address) || table !== true) return null;
      const field = suffix(pane, 'pedTableName;ValueControl');
      const component = ui.native(field);
      if (command === 'importTableInput') {
        const input = component?.inputEl?.dom;
        return field && !disabled(field) && input && !input.readOnly && field.contains(input) ? selector(input) : null;
      }
      if (component?.getValue?.() !== task.parameters.import_table_name) return null;
      filterArmed = true;
      return selector(ui.inside(root, base + ';btnNext'));
    }
    if (kind === 'import' && command.startsWith('importMode')) {
      const table = suffix(pane, 'rbTable'), sql = suffix(pane, 'rbSQL');
      const tableSelected = ui.native(table)?.getValue?.(), sqlSelected = ui.native(sql)?.getValue?.();
      if (typeof tableSelected !== 'boolean' || typeof sqlSelected !== 'boolean' || tableSelected === sqlSelected) return null;
      if (command === 'importModeToggle') {
        const radio = task.parameters.import_mode === 'sql' ? sql : table;
        return selector(suffix(radio, 'DisplayEl'));
      }
      const editor = suffix(pane, 'cmpQueryCM');
      return { mode: sqlSelected ? 'sql' : 'table', query_editor_visible: Boolean(editor && ui.all('.CodeMirror', editor).length === 1) };
    }
    if (kind === 'export' && command.startsWith('export')) {
      const modeEditor = suffix(pane, 'pedExportType');
      const group = modeEditor && suffix(modeEditor, 'rbgExportType');
      if (!group) return null;
      const radios = Array.from({ length: 6 }, (_, index) =>
        suffix(group, index === 0 ? 'radiofield' : 'radiofield-' + index));
      const components = radios.map(ui.native);
      if (components.some((cmp, i) => String(cmp?.inputValue) !== String(i))) return null;
      const variable = task.parameters.export_variable;
      const switcher = suffix(modeEditor, 'SwitchButton');
      const source = ui.visible(switcher) ? (switcher.classList.contains('x-btn-pressed') ? 'variable' : 'manual') : null;
      const variableOn = source === 'variable';
      const varField = suffix(modeEditor, 'VariableControl');
      if (command === 'exportSource') return source;
      if (command === 'exportSwitch') return source && variableOn !== (variable !== undefined) && selector(switcher);
      if (command === 'exportPicker') return variableOn && varField && selector(suffix(varField, 'trg_picker'));
      if (command === 'exportChoice') {
        const picker = ui.native(varField)?.getPicker?.()?.el?.dom;
        if (!variableOn || !ui.visible(picker)) return null;
        return selector(ui.one(ui.all('.x-boundlist-item', picker).filter(item => ui.text(item) === variable)));
      }
      if (command === 'exportManual' || command === 'exportMode') {
        if (source !== 'manual' || radios.some(disabled)) return null;
        if (command === 'exportMode') {
          const target = radios[task.parameters.export_mode];
          return target ? selector(suffix(target, 'DisplayEl') ?? target) : null;
        }
      }
      const checked = components.map((cmp, i) => cmp.getValue?.() === true ? i : null).filter(i => i !== null);
      const max = ui.native(suffix(pane, 'pedMaxParamSets;ValueControl'))?.getValue?.();
      const commit = ui.native(suffix(pane, 'pedRecordCountForCommit;ValueControl'))?.getValue?.();
      const create = suffix(pane, 'btnCreateTable');
      if (checked.length > 1 || !Number.isInteger(max) || max < 0 || !Number.isInteger(commit) || commit < 0 || !create) return null;
      if (variableOn && (checked.length || radios.some(radio => !disabled(radio)))) return null;
      return {
        mode: checked[0] ?? null, max_param_sets: max, commit_count: commit, create_table_enabled: !disabled(create),
        ...(variable !== undefined && { variable_matches: variableOn && ui.native(varField)?.getRawValue?.() === variable }),
      };
    }
    if (kind === 'script' && (command === 'script' || command === 'scriptToggle')) {
      const row = suffix(pane, 'pedRun4EachRow;ValueControl');
      const run = ui.native(row)?.getValue?.();
      const transactions = ui.native(suffix(pane, 'pedTransactionBlockSize;ValueControl'))?.getRawValue?.();
      if (typeof run !== 'boolean' || typeof transactions !== 'string') return null;
      if (command === 'scriptToggle') {
        return run !== task.parameters.run_for_each_row && selector(suffix(row, 'DisplayEl'));
      }
      return { run_for_each_row: run, script_controls_transactions: transactions === 'Управляется скриптом' };
    }
    if (!['connection', 'activate'].includes(command)) return null;
    const field = ui.native(suffix(pane, 'edtConnection') ?? suffix(root, 'edtConnection'));
    const button = suffix(pane, 'btnConnect') ?? suffix(root, 'btnConnect');
    const value = field?.getValue?.();
    if (!field?.readOnly || !button || typeof value !== 'string' || value === '') return null;
    const state = value === 'Нет подключения' ? 'none' : value === 'Ошибка' ? 'error' : 'configured';
    if (command === 'activate') {
      if (task.parameters.action !== 'activate_import' || kind !== 'import' || state !== 'configured'
        || value !== expected_address || ui.text(button) !== 'Активировать') return null;
      connectArmed = true;
      return selector(button);
    }
    return {
      state, address_matches: expected_address === undefined ? null : state === 'configured' && value === expected_address,
      connect_enabled: !disabled(button),
    };
  };
}
