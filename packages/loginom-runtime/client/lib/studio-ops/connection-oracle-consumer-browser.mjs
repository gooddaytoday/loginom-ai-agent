export function oracleConsumerSurface(ui, root, base, locator, settings) {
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
  return (command, value) => {
    if (command === 'consumerNext') {
      const tune = kind !== 'import' && !panel && exact(base + ';TuneDataSourceInputPortWizard');
      const toFilter = kind === 'import' && !isFilter && panel && settings.import_view === 'filter' && read('rbSQL') === false;
      return (tune || toFilter) && locator(exact(base + ';btnNext'));
    }
    if (!ui.native(panel)) return null;
    if (command === 'consumerRadio' && kind === 'import' && !isFilter) {
      return locator(el(value === 'sql' ? 'rbSQL;DisplayEl' : 'rbTable;DisplayEl') ?? el(value === 'sql' ? 'rbSQL' : 'rbTable'));
    }
    const connection = component('edtConnection');
    const address = connection?.getValue?.();
    if (command === 'consumerActivate' || command === 'consumerTestAddress') {
      if (settings.import_view !== 'activate_cancel' || !settings.source_node_id || !/^(?:SYNTHETIC_TNS|127\.0\.0\.1:1[/:][A-Za-z0-9_]+)$/.test(address ?? '')
        || ui.text(el('btnConnect')) !== 'Активировать') return null;
      return command === 'consumerActivate' ? locator(el('btnConnect')) : address;
    }
    if (command !== 'consumerState') return null;
    const connected = settings.source_node_id !== undefined;
    const missing = kind === 'sql' && ui.text(el('lblNoDBConnection')) === 'Нет подключения к базе данных';
    if (connected ? typeof address !== 'string' || !address.trim() : !missing && typeof address !== 'string') return null;
    const connection_read_only = connection?.readOnly === true || connection?.disabled === true || Boolean(missing);
    if (!connection_read_only) return null;
    const state = { connected, connection_read_only };
    if (kind === 'import') {
      if (settings.import_view === 'filter' && !isFilter) return null;
      const can_preview = Boolean(locator(el('btnPreview')
        ?? (isFilter && ui.one(ui.all('[data-tid$=";FilterDataPanel;btnPreview"]', panel)))));
      const can_activate = ui.text(el('btnConnect')) === 'Активировать' && Boolean(locator(el('btnConnect')));
      if (isFilter) return { ...state, mode: 'filter', can_activate, can_preview };
      const mode = read('rbSQL'), timeout = number('pedTimeout');
      const store = component('viewTables')?.getStore?.();
      const tree_count = store?.getCount?.();
      if (typeof mode !== 'boolean' || timeout === undefined || store?.isLoading?.()
        || !mode && !Number.isSafeInteger(tree_count)) return null;
      return { ...state, mode: mode ? 'sql' : 'table', timeout, can_activate, can_preview,
        ...(Number.isSafeInteger(tree_count) && { tree_count }) };
    }
    if (kind === 'export') {
      const commit_every = number('pedRecordCountForCommit'), batch_size = number('pedMaxParamSets');
      if (!Number.isSafeInteger(commit_every) || !Number.isSafeInteger(batch_size)) return null;
      const modes = Array.from({ length: 6 }, (_, index) =>
        ui.native(ui.one(ui.all('[data-tid]', panel).filter(element => element.getAttribute('data-tid')
          .endsWith(';rbgExportType;radiofield' + (index ? '-' + index : '')))))?.getValue?.());
      return { ...state, commit_every, batch_size, can_create_table: Boolean(locator(el('btnCreateTable'))),
        mode_count: modes.filter(mode => typeof mode === 'boolean').length, export_mode: modes.indexOf(true) };
    }
    const timeout = number('pedTimeout'), transaction_block_size = number('pedTransactionBlockSize', false);
    const run_each_row = read('pedRun4EachRow;ValueControl'), split_query = read('pedSplitQuery;ValueControl');
    const silent_activation = read('pedSilentActivation;ValueControl');
    if ([timeout, transaction_block_size].includes(undefined)
      || [run_each_row, split_query, silent_activation].some(flag => typeof flag !== 'boolean')) return null;
    return { ...state, timeout, transaction_block_size, run_each_row, split_query, silent_activation };
  };
}
