export function bindClickHouseConsumer(task, runtime) {
  const ui = runtime(task);
  const p = task.parameters, replacing = p.action === 'replace_consumer_link';
  const session = () => ui.requireSession({ allowNested: true, writable: p.action !== 'read_import_status' });
  const { workflow, model, prefix, app } = session();
  const diagram = model?.FDiagram, graph = diagram?.FmxGraph;
  const root = model?.FView?.el?.dom, canvas = graph?.container;
  const form = prefix + ';ModelForm', drawingPrefix = prefix + ';Graph;', wizardTid = prefix + ';WizrdMCF';
  const input = 'Input_Connection-0', output = 'Output_Connection-0';
  const provider = 'bg-vendor-icon-clickhousedbconnection';
  const exact = (tid, el) => ui.one(ui.exact(tid, el));
  const tid = el => el?.getAttribute('data-tid');
  const shape = cell => cell && graph.view.getState(cell)?.shape?.node;
  const ports = node => (node?.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const byId = id => ui.one(diagram.FNodes.FCollection.filter(node => node.FGuid === id));
  const portName = port => tid(shape(port?.FCell))?.split(';').at(-1);
  const endpoint = (id, name) => ui.one(ports(byId(id)).filter(port => portName(port) === name));
  const kindOf = node => ({
    'bg-vendor-icon-dbimport': 'import',
    'bg-vendor-icon-dbexport': 'export',
  })[node?.FIconCls];
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const enabled = el => ui.visible(el) && !el.disabled && ui.native(el)?.disabled !== true &&
    !el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]');
  const selector = el => enabled(el) && (el.id ? '[id=' + JSON.stringify(el.id) + ']' :
    tid(el) && exact(tid(el)) === el && '[data-tid=' + JSON.stringify(tid(el)) + ']');
  ui.need(graph && root && canvas === exact(form + ';cmpDiagram') && !graph.isMouseDown &&
    !ui.classifyOverlays().hasBlockingOverlay, 'Prepared canvas unavailable');

  const target = byId(p.target_node_id), kind = kindOf(target);
  let drag, setupArmed = false, closeArmed = false;

  async function referenceAddress(node) {
    const data = await node.GetData?.() ?? node.data;
    const type = globalThis.bg?.IBGReferenceNodeComponent;
    const component = await data?.Component;
    const binding = component && type && await globalThis.safeCast?.(component, type);
    const engine = await binding?.Engine;
    const source = engine && 'ReferencedNode' in engine
      ? await engine.ReferencedNode
      : await (data?.SourceNode ?? node.data?.SourceNode ?? node.SourceNode);
    return await source?.ConnectionPath;
  }

  function reference(id) {
    const node = byId(id), port = endpoint(id, output);
    const drawing = shape(port?.FCell);
    const portTid = tid(drawing);
    if (!drawing || !canvas.contains(drawing) || node?.FIconCls !== provider || !portTid?.startsWith(drawingPrefix) ||
        !exact(portTid.slice(0, -output.length) + 'ReferenceInfo', canvas)) return null;
    const icons = [drawing, ...ui.all('image', drawing)].map(el => el.getAttribute('href') ?? el.getAttribute('xlink:href'));
    if (icons.some(icon => /(?:^|\/)output_model_error\.svg(?:[?#]|$)/.test(icon ?? ''))) return 'orphan';
    if (icons.some(icon => /(?:^|\/)output_connection_(?:in)?active\.svg(?:[?#]|$)/.test(icon ?? ''))) return 'configured';
    return null;
  }

  function snapshot() {
    const nodes = diagram.FNodes?.FCollection, links = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nodes) && Array.isArray(links), 'Graph unavailable');
    ui.need(new Set(nodes.map(node => node.FGuid)).size === nodes.length &&
      new Set(links.map(edge => edge.FGuid)).size === links.length, 'Ambiguous graph');
    const targetPort = endpoint(p.target_node_id, input);
    const dataPort = endpoint(p.target_node_id, 'Input_Data-1');
    const edges = links.map(edge => {
      const from = edge.FSourcePort, to = edge.FTargetPort, cell = edge.FCell;
      ui.need(nodes.includes(from?.parent) && nodes.includes(to?.parent) && cell?.source === from?.FCell &&
        cell?.target === to?.FCell && typeof edge.FGuid === 'string' &&
        typeof from?.FCell?.id === 'string' && typeof to?.FCell?.id === 'string', 'Graph endpoints unavailable');
      const connection = to === targetPort;
      if (connection) {
        const a = tid(shape(from.FCell)), b = tid(shape(to.FCell));
        const renderEnd = name => name.slice(drawingPrefix.length).replace(/;([^;]+)$/, '|$1');
        ui.need(a?.startsWith(drawingPrefix) && b?.startsWith(drawingPrefix) &&
          tid(shape(cell)) === drawingPrefix + renderEnd(a) + '|' + renderEnd(b), 'Graph drawing differs from endpoints');
      }
      return { id: edge.FGuid, source: from.parent.FGuid, target: to.parent.FGuid,
        fromPort: from.FCell.id, toPort: to.FCell.id, connection };
    }).sort((a, b) => a.id.localeCompare(b.id));
    const incoming = edges.filter(edge => edge.connection);
    const source = replacing ? p.old_reference_node_id : p.reference_node_id;
    const empty = replacing && source === undefined;
    const sourceState = empty ? null : reference(source);
    const orphaned = empty || sourceState === 'orphan';
    const sourceMatches = empty ? incoming.length === 0 : incoming.length === 1 && incoming[0].source === source &&
      endpoint(source, output)?.FCell.id === incoming[0].fromPort;
    const valid = Boolean(kind && targetPort?.FCell?.id && byId(p.target_node_id) === target && !target.FRunning &&
      (!replacing || target.FLocked !== true) &&
      sourceMatches &&
      (replacing ? orphaned && reference(p.reference_node_id) === 'configured' :
        (orphaned && p.expected_address === undefined || sourceState === 'configured')));
    return { valid, orphaned, kind, edges, targetInputId: targetPort?.FCell?.id,
      dataLinked: Boolean(dataPort && links.some(edge => edge.FTargetPort === dataPort)),
      nodes: nodes.map(node => ({ id: node.FGuid, kind: node.FIconCls })).sort((a, b) => a.id.localeCompare(b.id)) };
  }

  const sameGraph = (a, b) => equal(a.nodes, b.nodes) && equal(a.edges, b.edges);
  const consume = (step, orphaned) => {
    const name = tid(step);
    const field = ui.native(exact(name + ';edtConnection', step));
    const button = exact(name + ';btnConnect', step);
    const address = field?.getValue?.() ?? field?.inputEl?.dom?.value;
    if (typeof address !== 'string' || !address || field.readOnly !== true || !ui.native(button)) return null;
    if (orphaned ? address !== 'Нет подключения' || enabled(button) :
      ['Нет подключения', 'Ошибка'].includes(address) || !enabled(button) ||
      (p.expected_address !== undefined && address !== p.expected_address)) return null;
    return { connection_state: orphaned ? 'missing' : 'configured', connect_enabled: enabled(button),
      address_verified: !orphaned && p.expected_address !== undefined };
  };

  const sameCanvas = current => current.active === workflow && current.model === model &&
    model.FDiagram === diagram && diagram.FmxGraph === graph && exact(form + ';cmpDiagram') === canvas;
  const canvasClear = overlay => !overlay.hasBlockingOverlay && !model.FCreateDraggedNodeStarted && !exact(wizardTid);

  return async (command, value) => {
    const current = session();
    if (current.active === workflow) {
      if (!sameCanvas(current)) return null;
      const overlay = ui.classifyOverlays();
      if (command === 'ownMenu' || command === 'control' && value === 'setup') {
        const menu = model.FNodeContextMenu?.el?.dom;
        const cells = graph.getSelectionCells?.();
        if (!setupArmed || overlay.menus.length !== 1 || overlay.menus[0] !== menu ||
            overlay.dialogs.length || overlay.blockingMasks.length || cells?.length !== 1 ||
            cells[0] !== target?.FCell) return null;
        return command === 'ownMenu' ? true : selector(ui.one(ui.all('[data-tid]', menu).filter(el => tid(el).endsWith(';mniSetupNode'))));
      }
      if (!canvasClear(overlay)) return null;
      if (command === 'linkPoints' || command === 'dropReady') {
        const node = byId(p.reference_node_id);
        if (!replacing || !node || reference(p.reference_node_id) !== 'configured') return null;
        const address = await referenceAddress(node);
        if (!sameCanvas(session()) || !canvasClear(ui.classifyOverlays()) ||
            byId(p.reference_node_id) !== node || typeof address !== 'string' || !address) return null;
        if (address !== p.expected_address) throw Error('CLICKHOUSE_CONSUMER_LINK_MISMATCH');
      }
      if (command === 'dropReady') {
        const handler = graph.connectionHandler;
        if (!drag || !graph.isMouseDown || !handler?.first || handler.previous?.cell !== drag.from) return null;
        const observed = snapshot();
        if (!observed.valid || !sameGraph(observed, drag.before) ||
            endpoint(p.target_node_id, input)?.FCell !== drag.to ||
            endpoint(p.reference_node_id, output)?.FCell !== drag.from) return null;
        const drawing = shape(drag.to);
        if (!ui.visible(drawing)) return null;
        const { x, y, width, height } = drawing.getBoundingClientRect();
        const cx = x + width / 2, cy = y + height / 2;
        if (width <= 0 || height <= 0 || cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight) return null;
        const compatibility = diagram.FValidatedConnectionsCache?.FCache?.[drag.from.id]?.[drag.to.id];
        if (compatibility === false) throw Error('ClickHouse link is incompatible');
        return { x: cx, y: cy, ready: handler.marker?.validState?.cell === drag.to && handler.error == null };
      }
      if (graph.isMouseDown || graph.connectionHandler?.first) return null;
      if (command === 'canvas') return true;
      if (command === 'snapshot') return snapshot();
      if (command === 'sameGraph') return sameGraph(snapshot(), value);
      if (command === 'replaced') {
        const after = snapshot(), before = value;
        const old = before.edges.find(edge => edge.connection), incoming = after.edges.filter(edge => edge.connection);
        const [edge] = incoming;
        if (incoming.length !== 1 || edge.target !== p.target_node_id || edge.source !== p.reference_node_id ||
            edge.toPort !== before.targetInputId || edge.fromPort !== endpoint(p.reference_node_id, output)?.FCell.id ||
            (old && reference(p.old_reference_node_id) !== 'orphan') || reference(p.reference_node_id) !== 'configured' ||
            !equal(before.nodes, after.nodes) ||
            !equal(before.edges.filter(item => item !== old), after.edges.filter(item => item !== edge))) return null;
        return after;
      }
      if (command === 'linkPoints') {
        const observed = snapshot();
        if (!observed.valid || !sameGraph(observed, value)) return null;
        const from = endpoint(p.reference_node_id, output)?.FCell, to = endpoint(p.target_node_id, input)?.FCell;
        const points = { from: ui.hitPoint(shape(from)), to: ui.hitPoint(shape(to)) };
        if (!points.from || !points.to) return null;
        drag = { from, to, before: value };
        return points;
      }
      if (command === 'setupPoint' && kind && byId(p.target_node_id) === target && !target.FRunning) {
        const drawing = shape(target.FCell);
        if (!drawing || !canvas.contains(drawing)) return null;
        const images = ui.all('image', drawing);
        const rect = drawing.matches('rect') ? drawing : ui.one(ui.all('rect', drawing));
        const bounds = rect?.getBoundingClientRect();
        const fallback = bounds && bounds.width > 12 && bounds.height > 12 &&
          { x: bounds.x + 6, y: bounds.y + bounds.height - 6 };
        const point = (images.length === 1 && ui.hitPoint(images[0])) ||
          (fallback && rect.contains(document.elementFromPoint(fallback.x, fallback.y)) && fallback);
        if (point) setupArmed = true;
        closeArmed = false;
        return point;
      }
      return null;
    }

    if (setupArmed && current.active?.FGuid === p.target_node_id && current.active.ParentNode === workflow) return null;
    const owner = current.active?.ParentNode;
    ui.need(setupArmed && current.active instanceof app.WizardTreeNode && owner?.ParentNode === workflow &&
      owner.FGuid === p.target_node_id && owner.FModelNode, 'Unowned database wizard');
    const wizard = exact(wizardTid);
    if (!wizard || current.model === model) return null;
    ui.need(current.model?.FView?.el?.dom === wizard && owner.FModelNode === current.model.FModelNode, 'Unowned database wizard');
    const tune = exact(wizardTid + ';TuneDataSourceInputPortWizard', wizard);
    const step = exact(wizardTid + (kind === 'import' ? ';DBImportWizard' : ';DBExportParamsWizard'), wizard);
    if (command === 'control' && value === 'confirmClose') {
      return closeArmed && selector(ui.findCloseConfirmDialog({ prep: current.prep, ownedWizard: wizard })?.yesButton);
    }
    const overlay = ui.classifyOverlays({ ownedWizard: wizard });
    const tuneMaskOnly = tune && !overlay.dialogs.length && !overlay.menus.length && overlay.blockingMasks.every(mask =>
      tune.contains(mask) && mask.matches('.x-mask:not(.x-mask-msg)') && !ui.text(mask));
    if (overlay.hasBlockingOverlay && !tuneMaskOnly) return null;
    if (command === 'wizard') return (kind === 'export' ? tune : step) && { kind };
    if (command === 'consumer') return step && consume(step, value.orphaned);
    const field = name => step && exact(tid(step) + ';' + name, step);
    if (command === 'exportOptions' && kind === 'export' && step) {
      const modes = Array.from({ length: 6 }, (_, index) =>
        field('rbgExportType;radiofield' + (index ? '-' + index : '')));
      const selected = modes.map(el => ui.native(el)?.getValue?.());
      const mode = selected.indexOf(true);
      const batch = field('pedMaxParamSets;ValueControl'), commit = field('pedRecordCountForCommit;ValueControl');
      const choose = field('pedTableName;ValueControl'), create = field('btnCreateTable');
      const batch_size = ui.native(batch)?.getValue?.(), commit_interval = ui.native(commit)?.getValue?.();
      if (!choose || !create || !selected.every(item => typeof item === 'boolean') ||
          selected.filter(Boolean).length !== 1 || !Number.isInteger(batch_size) || !Number.isInteger(commit_interval)) return null;
      return { modes_enabled: modes.map(enabled), mode, batch_size, commit_interval,
        batch_editable: enabled(batch), commit_editable: enabled(commit),
        choose_table_enabled: enabled(choose), create_table_enabled: enabled(create) };
    }
    if (kind === 'import') {
      const columns = exact(wizardTid + ';ColumnsMappingEngineOutputPortWizard', wizard);
      const description = exact(wizardTid + ';DoneWizard', wizard);
      if (command === 'importColumns' || command === 'importDescription') {
        return Boolean(command === 'importColumns' ? columns : description);
      }
      const editorRoot = field('cmpQueryCM');
      const editor = editorRoot && ui.one(ui.all('.CodeMirror', editorRoot));
      const cm = editor?.CodeMirror;
      const silentName = 'pedSilentActivation;ValueControl';
      const sql = field('rbSQL'), table = field('rbTable'), silent = field(silentName), preview = field('btnPreview');
      if (command === 'queryMatches') {
        const sql = cm?.getValue?.();
        return typeof sql === 'string' && sql.replace(/\r\n/g, '\n') === p.sql?.replace(/\r\n/g, '\n');
      }
      if (command === 'sqlFocus') return cm?.hasFocus?.() === true;
      if (command === 'importOptions' && step) {
        const sqlSelected = ui.native(sql)?.getValue?.(), tableSelected = ui.native(table)?.getValue?.();
        const ignore_errors = ui.native(silent)?.getValue?.();
        if (typeof sqlSelected !== 'boolean' || tableSelected !== !sqlSelected ||
            typeof ignore_errors !== 'boolean' || (sqlSelected && !preview)) return null;
        return { mode: sqlSelected ? 'sql' : 'table', mode_enabled: { sql: enabled(sql), table: enabled(table) },
          preview_enabled: enabled(preview), ignore_errors, ignore_errors_editable: enabled(silent) };
      }
      if (step && (command === 'tableOptions' || command === 'filtersMatch' ||
          command === 'control' && ['tableMode', 'tablesFilter', 'fieldsFilter'].includes(value))) {
        if (command === 'control' && value === 'tableMode' && p.table_filters) return selector(field('rbTable;DisplayEl'));
        const objects = field('cntDBObjects'), picker = field('pedTableName;ValueControl');
        const cmp = ui.native(picker), store = cmp?.getStore?.();
        const filters = ['txtTablesFilterField', 'txtFieldsFilterField'].map(name => ui.native(field(name)));
        const inputs = filters.map(cmp => cmp?.inputEl?.dom);
        if (ui.native(table)?.getValue?.() !== true || !objects || !store || store.isLoading?.() ||
            inputs.some(input => !input || !step.contains(input))) return null;
        if (command === 'filtersMatch') {
          return inputs[0].value === p.table_filters?.tables && inputs[1].value === p.table_filters?.fields;
        }
        if (command === 'control') {
          const index = value === 'tablesFilter' ? 0 : 1;
          return p.table_filters && !inputs[index].readOnly && enabled(filters[index].el.dom) && selector(inputs[index]);
        }
        const table_count = store.getCount?.();
        if (!Number.isInteger(table_count)) return null;
        const object_count = ui.all('[data-tid]', objects).filter(el => tid(el).endsWith(';TreeText')).length;
        const no_connection = ui.text(field('lblNoDBConnection')) === 'Нет подключения к базе данных';
        return { table_selected: Boolean(cmp.getValue?.()), table_enabled: enabled(picker), table_count, object_count,
          no_connection, tables_filter_enabled: enabled(filters[0].el.dom) && enabled(inputs[0]) && !inputs[0].readOnly,
          fields_filter_enabled: enabled(filters[1].el.dom) && enabled(inputs[1]) && !inputs[1].readOnly };
      }
      if (command === 'control' && p.action === 'configure_import') {
        if (value === 'sqlMode') return selector(field('rbSQL;DisplayEl'));
        if (value === 'ignoreErrors') return selector(field(silentName + ';DisplayEl'));
        if (value === 'sqlEditor') return cm && selector(editor);
        if (value === 'btnNext' && (step || columns)) return selector(exact(wizardTid + ';btnNext', wizard));
        if (value === 'btnDone' && description) return selector(exact(wizardTid + ';btnDone', wizard));
      }
    }
    if (command !== 'control') return null;
    if (value === 'btnClose') {
      const button = selector(exact(wizardTid + ';btnClose', wizard));
      if (button) closeArmed = true;
      return button;
    }
    if (value === 'btnNext' && kind === 'export' && tune) return selector(exact(wizardTid + ';btnNext', wizard));
    return null;
  };
}
