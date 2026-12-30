export function bigQueryConsumerControl(task, ui, selector, isolated, shell, base, command, arg, variableControl) {
  const { action, consumer, expected_project, missing_source, import_query } = task.parameters;
  const names = { import: 'DBImportWizard', export: 'DBExportParamsWizard', sql_script: 'SQLScriptQueryWizard' };
  const tid = base + ';' + names[consumer];
  const panel = ui.inside(shell, tid);
  const applying = action === 'apply_import' || action === 'apply_export';
  if (panel && consumer === 'export' && command.startsWith('variable')) {
    return variableControl(ui, selector, isolated, panel, tid + ';pedExportType', command, arg,
      ui.inside(panel, tid + ';rbgExportType'));
  }
  if (!isolated()) return null;
  if (applying) {
    if (shell.matches('.bg-mask-message') || ui.all('.bg-mask-message,.x-mask,.x-mask-msg', shell).length) return null;
    if (ui.inside(shell, base + ';btnError')) {
      if (action === 'apply_import') throw Error('BIGQUERY_IMPORT_VALIDATION');
      return null;
    }
    if (command === 'consumerAdvance' || command === 'consumerNext' && action === 'apply_export') {
      const [page, heading] = {
        import: ['DBImportWizard', 'Импорт из базы данных'],
        import_mapping: ['ColumnsMappingEngineOutputPortWizard', 'Настройка соответствия между столбцами'],
        export_input: ['TuneDataSourceInputPortWizard', 'Настройка входных столбцов'],
        export: ['DBExportParamsWizard', 'Экспорт в базу данных'],
        export_mapping: ['DBExportMappingWizard', 'Укажите соответствие исходных столбцов полям таблицы'],
        done: ['DoneWizard', 'Описание узла'],
      }[command === 'consumerNext' ? 'export_input' : arg];
      const control = ui.inside(shell, base + (arg === 'done' ? ';btnDone' : ';btnNext'));
      const step = ui.inside(shell, base + ';' + page);
      return ui.text(ui.inside(shell, base + ';cardWizardPanel;p.h;p.t')) === heading &&
        step && !step.closest('.x-hidden-offsets') && ui.text(control) === (arg === 'done' ? 'Готово' : 'Далее') && selector(control);
    }
  }
  if (command === 'consumerNext' && !panel && consumer !== 'import') {
    const { model } = ui.requireSession({ allowNested: true });
    const page = model.FCardLayout?.getActiveItem?.()?.el?.dom;
    const items = model.FWizardItems?.FItems ?? model.FWizardItems;
    const known = Array.isArray(items) && items.filter(item => item.FWizard?.constructor?.name === names[consumer]);
    const next = ui.inside(shell, base + ';btnNext');
    return known?.length === 1 && page !== shell && shell.contains(page) && ui.visible(page) &&
      ui.text(next) === 'Далее' && !ui.inside(shell, base + ';btnError') ? selector(next) : null;
  }
  if (!panel) return null;
  const control = name => ui.inside(panel, tid + ';' + name);
  const component = name => ui.native(control(name));
  const value = name => component(name)?.getValue?.();
  const enabled = name => Boolean(selector(control(name)));
  const availability = name => !control(name) ? 'hidden' : enabled(name) ? 'available' : 'disabled';
  const connection = component('edtConnection');
  const address = connection?.getValue?.();
  const inactive = address === 'Не активировано';
  if (action === 'apply_import' && !inactive) throw Error('BIGQUERY_INACTIVE_IMPORT_REQUIRED');
  const queryPanel = consumer === 'import' && control('cmpQueryCM');
  const editorElement = action === 'apply_import' && queryPanel &&
    ui.one(ui.all('.CodeMirror', queryPanel), 'BigQuery query editor');
  const query = editorElement?.CodeMirror;
  if (command === 'importQuery' || command === 'importQueryFocused') {
    if (action !== 'apply_import' || !query || query.getOption?.('readOnly') !== false ||
        component('rbSQL')?.checked !== true) return null;
    if (command === 'importQueryFocused') return editorElement.contains(document.activeElement);
    if (editorElement.id) return selector(editorElement);
    return enabled('cmpQueryCM') && !editorElement.closest('.x-hidden-offsets,.x-item-disabled,[aria-disabled="true"]') &&
      '[data-tid=' + JSON.stringify(tid + ';cmpQueryCM') + '] .CodeMirror:visible';
  }
  const radio = mode => 'rbgExportType;radiofield' + (mode ? '-' + mode : '');
  const scriptEditors = {
    run_each_row: 'pedRun4EachRow', split_query: 'pedSplitQuery', ignore_errors: 'pedSilentActivation',
    timeout: 'pedTimeout', transaction_block_size: 'pedTransactionBlockSize',
  };
  const edit = name => control(name + ';ValueControl') ? name + ';ValueControl' : name;
  const editor = name => {
    const raw = value(edit(name));
    const typed = typeof raw === 'boolean' || Number.isFinite(raw);
    return { availability: availability(name) === 'disabled' ? 'disabled' : availability(edit(name)),
      ...(typed ? { value: raw } : {}) };
  };
  const argumentsPanel = control('pnlArguments');
  const titles = { fields: 'Поля входного набора', variables: 'Переменные' };
  const tab = name => argumentsPanel && ui.one(ui.all('.x-tab', argumentsPanel).filter(el => ui.text(el) === titles[name]));
  if (command === 'consumerToggle' && (consumer === 'sql_script' || consumer === 'import' && arg === 'ignore_errors')) {
    const name = scriptEditors[arg];
    if (!name || editor(name).availability !== 'available' || typeof value(edit(name)) !== 'boolean') return null;
    return selector(control(edit(name) + ';DisplayEl'));
  }
  if (consumer === 'sql_script' && command === 'scriptTab') return selector(tab(arg));
  if (command === 'importMode' && consumer === 'import') return selector(control(arg === 'sql' ? 'rbSQL;DisplayEl' : 'rbTable;DisplayEl'));
  if (command === 'exportMode' && consumer === 'export' && enabled(radio(arg))) return selector(control(radio(arg) + ';DisplayEl'));
  if (command === 'exportValidate' && consumer === 'export' && task.parameters.check_export_next) {
    const name = task.parameters.export_variable;
    const raw = component('pedExportType;VariableControl')?.getRawValue?.();
    const next = ui.inside(shell, base + ';btnNext');
    return raw === name + ' ( 5 )' && !enabled(radio(5)) && ui.text(next) === 'Далее' ? selector(next) : null;
  }
  if (command !== 'consumerState') return null;
  if (typeof address !== 'string' || (connection.readOnly !== true && connection.disabled !== true)) return null;
  const modes = consumer === 'export' ? Array.from({ length: 6 }, (_, mode) =>
    ({ mode, selected: value(radio(mode)), available: enabled(radio(mode)) })) : null;
  if (modes?.some(item => typeof item.selected !== 'boolean')) return null;
  const missing = modes ? Boolean(missing_source) && modes.every(mode => !mode.available) : Boolean(control('lblNoDBConnection'));
  if (Boolean(missing_source) !== missing || (!missing && !address)) return null;
  const result = {
    missing_source: missing,
    activation_available: enabled('btnConnect'),
    ...(expected_project === undefined ? {} : { matches_expected_project: !inactive && address === expected_project }),
  };
  if (consumer === 'import') {
    const table = value('rbTable'), sql = value('rbSQL');
    if (typeof sql !== 'boolean' || table !== !sql) return null;
    return { ...result, import_mode: sql ? 'sql' : 'table', query_editor_visible: Boolean(queryPanel),
      ...(action === 'apply_import' && sql && component('rbSQL')?.checked === true && query?.getValue?.() === import_query
        ? { query_verified: true } : {}),
      ignore_errors: editor('pedSilentActivation'), timeout: editor('pedTimeout'),
      field_descriptions_visible: Boolean(control('colFieldDesc')),
      description_labels_visible: Boolean(control('pedFieldDescAsDisplayName')) };
  }
  if (modes) {
    return { ...result, export_modes: modes, create_table: availability('btnCreateTable'),
      batch_size: availability('pedMaxParamSets'), transaction_commit: availability('pedRecordCountForCommit'),
      fast_loader: availability('pedFastLoaderUsage') };
  }
  const active = ui.native(argumentsPanel)?.getActiveTab?.();
  const activeTitle = active?.getTitle?.() ?? active?.title;
  const argument_tab = Object.keys(titles).find(key => titles[key] === activeTitle && tab(key));
  return { ...result, argument_fields: Boolean(selector(tab('fields'))), argument_variables: Boolean(selector(tab('variables'))),
    ...(argument_tab ? { argument_tab } : {}),
    ...Object.fromEntries(Object.entries(scriptEditors).map(([field, name]) => [field, editor(name)])) };
}
