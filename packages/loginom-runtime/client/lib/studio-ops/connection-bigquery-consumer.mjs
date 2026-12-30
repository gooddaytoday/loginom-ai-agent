export function bigQueryConsumerControl(task, ui, selector, isolated, shell, base, command, arg, variableControl) {
  const { consumer, expected_project, missing_source } = task.parameters;
  const names = { import: 'DBImportWizard', export: 'DBExportParamsWizard', sql_script: 'SQLScriptQueryWizard' };
  const tid = base + ';' + names[consumer];
  const panel = ui.inside(shell, tid);
  if (panel && consumer === 'export' && command.startsWith('variable')) {
    return variableControl(ui, selector, isolated, panel, tid + ';pedExportType', command, arg,
      ui.inside(panel, tid + ';rbgExportType'));
  }
  if (!isolated()) return null;
  if (command === 'consumerNext' && !panel && consumer !== 'import') {
    const { model } = ui.requireSession({ allowNested: true });
    const page = model.FCardLayout?.getActiveItem?.()?.el?.dom;
    const known = model.FWizardItems?.filter(item => item.FWizard?.constructor?.name === names[consumer]);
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
  const connection = component('edtConnection');
  const address = connection?.getValue?.();
  if (typeof address !== 'string' || (connection.readOnly !== true && connection.disabled !== true)) return null;
  const modes = consumer === 'export' ? Array.from({ length: 6 }, (_, mode) =>
    ({ mode, selected: value(radio(mode)), available: enabled(radio(mode)) })) : null;
  if (modes?.some(item => typeof item.selected !== 'boolean')) return null;
  const missing = modes ? Boolean(missing_source) && modes.every(mode => !mode.available) : Boolean(control('lblNoDBConnection'));
  if (Boolean(missing_source) !== missing || (!missing && !address)) return null;
  const result = {
    missing_source: missing,
    activation_available: enabled('btnConnect'),
    ...(expected_project === undefined ? {} : { matches_expected_project: address === expected_project }),
  };
  if (consumer === 'import') {
    const table = value('rbTable'), sql = value('rbSQL');
    if (typeof sql !== 'boolean' || table !== !sql) return null;
    return { ...result, import_mode: sql ? 'sql' : 'table', query_editor_visible: Boolean(control('cmpQueryCM')),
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
  return { ...result, argument_fields: Boolean(tab('fields')), argument_variables: Boolean(tab('variables')),
    ...(argument_tab ? { argument_tab } : {}),
    ...Object.fromEntries(Object.entries(scriptEditors).map(([field, name]) => [field, editor(name)])) };
}
