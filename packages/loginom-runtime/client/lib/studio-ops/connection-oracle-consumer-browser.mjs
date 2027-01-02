export function oracleConsumerSurface(ui, root, base, locator, settings, variableSurface, spec) {
  const panelNames = { import: 'DBImportWizard', export: 'DBExportParamsWizard', sql: 'SQLScriptQueryWizard' };
  const kind = settings.consumer_kind;
  const panelName = panelNames[kind];
  const exact = (tid, within = root) => ui.inside(within, tid);
  const isFilter = settings.import_view === 'filter' && exact(base + ';DBImportFilterWizard');
  const tid = base + ';' + (isFilter ? 'DBImportFilterWizard' : panelName);
  const panel = exact(tid);
  const el = name => ui.inside(panel, tid + ';' + name);
  const component = name => ui.native(el(name));
  const read = name => component(name)?.getValue?.();
  const number = (name, unlimited = true) => {
    const value = read(name + ';ValueControl');
    if (unlimited && value === -1 || value === null || value === '') return null;
    return Number.isSafeInteger(value) ? value : undefined;
  };
  const exportRadios = () => Array.from({ length: 6 }, (_, index) =>
    component('rbgExportType;radiofield' + (index ? '-' + index : '')));
  const ignoreErrorsControl = () => {
    const field = 'pedSilentActivation;ValueControl';
    return locator(el(field + ';DisplayEl') ?? component(field)?.inputEl?.dom, component(field));
  };
  return (command, value) => {
    if (command === 'consumerNext') {
      const tune = kind !== 'import' && !panel && exact(base + ';TuneDataSourceInputPortWizard');
      const toFilter = kind === 'import' && !isFilter && panel && settings.import_view === 'filter' && read('rbSQL') === false;
      return (tune || toFilter) && locator(exact(base + ';btnNext'));
    }
    if (!ui.native(panel)) return null;
    if (command.startsWith('variable') && settings.consumer_variable) {
      const field = settings.consumer_variable;
      const suffix = spec.consumerVariables[kind]?.[field];
      return suffix && variableSurface(ui, root, panel, locator, { controls: { [field]: suffix + ';ValueControl' } },
        { variable_field: field }, command, value);
    }
    if (command === 'consumerExportRadios') {
      return kind === 'export' && settings.variable_name && exportRadios().every(radio =>
        radio?.getValue?.() === false && (radio.disabled || radio.isDisabled?.()));
    }
    const numberName = kind === 'import' && !isFilter && settings.timeout_entry !== undefined && value === 'timeout' ? 'pedTimeout'
      : kind === 'export' && settings.batch_size !== undefined && value === 'batch_size' ? 'pedMaxParamSets' : null;
    if (numberName) {
      const field = component(numberName + ';ValueControl');
      if (command === 'consumerNumberInput') return locator(field?.inputEl?.dom, field);
      if (command === 'consumerNumberBounds') {
        return Number.isSafeInteger(field?.minValue) && Number.isSafeInteger(field?.maxValue)
          ? { min: field.minValue, max: field.maxValue } : null;
      }
    }
    if (command === 'consumerRadio' && kind === 'import' && !isFilter) {
      return locator(el(value === 'sql' ? 'rbSQL;DisplayEl' : 'rbTable;DisplayEl') ?? el(value === 'sql' ? 'rbSQL' : 'rbTable'));
    }
    if (kind === 'sql' && settings.action === 'update_consumer') {
      if (command === 'consumerIgnoreErrors') return ignoreErrorsControl();
      if (command === 'consumerDone') {
        const done = exact(base + ';btnDone');
        return read('pedSilentActivation;ValueControl') === settings.ignore_errors && ui.text(done) === 'Готово' && locator(done);
      }
    }
    const connection = component('edtConnection');
    const address = connection?.getValue?.();
    if (command === 'consumerActivate' || command === 'consumerTestAddress') {
      const eligibleAddress = settings.import_view === 'activate_live' ? typeof address === 'string' && address.trim()
        : settings.import_view === 'activate_cancel' && /^(?:SYNTHETIC_TNS|127\.0\.0\.1:1[/:][A-Za-z0-9_]+)$/.test(address ?? '');
      if (kind !== 'import' || !settings.source_node_id || !eligibleAddress
        || ui.text(el('btnConnect')) !== 'Активировать') return null;
      return command === 'consumerActivate' ? locator(el('btnConnect')) : address;
    }
    if (command !== 'consumerState') return null;
    const connected = settings.source_node_id !== undefined;
    const warning = 'Нет подключения к базе данных';
    const missing = !connected && (
      kind === 'sql' && ui.text(el('lblNoDBConnection')) === warning
      || kind === 'import' && !settings.import_view && ui.all('[data-tid]', panel)
        .some(element => ui.visible(element) && ui.text(element) === warning)
    );
    if (missing && kind === 'import') return { connected, connection_read_only: true, missing_connection: true };
    if (connected ? typeof address !== 'string' || !address.trim() : !missing && typeof address !== 'string') return null;
    const connection_read_only = connection?.readOnly === true || connection?.disabled === true || Boolean(missing);
    if (!connection_read_only) return null;
    const state = { connected, connection_read_only, ...(missing && { missing_connection: true }) };
    if (kind === 'import') {
      if (settings.import_view === 'filter' && !isFilter) return null;
      const can_preview = Boolean(locator(el('btnPreview')
        ?? (isFilter && ui.one(ui.all('[data-tid$=";FilterDataPanel;btnPreview"]', panel)))));
      const can_activate = ui.text(el('btnConnect')) === 'Активировать' && Boolean(locator(el('btnConnect')));
      if (isFilter) return { ...state, mode: 'filter', can_activate, can_preview };
      const mode = read('rbSQL'), timeout = number('pedTimeout');
      const store = component('viewTables')?.getStore?.();
      const tree_count = store?.getCount?.();
      const loading = store?.isLoading?.();
      if (typeof mode !== 'boolean' || timeout === undefined || loading
        || settings.import_view === 'activate_live' && loading !== false
        || !mode && !Number.isSafeInteger(tree_count)) return null;
      return { ...state, mode: mode ? 'sql' : 'table', timeout, can_activate, can_preview,
        ...(Number.isSafeInteger(tree_count) && { tree_count }) };
    }
    if (kind === 'export') {
      const commit_every = number('pedRecordCountForCommit'), batch_size = number('pedMaxParamSets');
      if (!Number.isSafeInteger(commit_every) || !Number.isSafeInteger(batch_size)) return null;
      const modes = exportRadios().map(radio => radio?.getValue?.());
      return { ...state, commit_every, batch_size, can_create_table: Boolean(locator(el('btnCreateTable'))),
        mode_count: modes.filter(mode => typeof mode === 'boolean').length, export_mode: modes.indexOf(true) };
    }
    const timeout = number('pedTimeout'), transaction_block_size = number('pedTransactionBlockSize', false);
    const run_each_row = read('pedRun4EachRow;ValueControl'), split_query = read('pedSplitQuery;ValueControl');
    const silent_activation = read('pedSilentActivation;ValueControl');
    if ([timeout, transaction_block_size].includes(undefined)
      || [run_each_row, split_query, silent_activation].some(flag => typeof flag !== 'boolean')) return null;
    return { ...state, timeout, transaction_block_size, run_each_row, split_query, silent_activation,
      ignore_errors_editable: Boolean(ignoreErrorsControl()) };
  };
}
