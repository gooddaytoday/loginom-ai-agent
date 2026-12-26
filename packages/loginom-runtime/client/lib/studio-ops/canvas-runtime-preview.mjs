import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';
import {canvasBool, canvasText, canvasEnum, canvasInt, canvasRuntimeOp} from './canvas-runtime-browser.mjs';

const modes = ['inspect', 'open', 'select_tab', 'set_view_mode', 'set_layout', 'select_canvas_target'];
const position = canvasEnum('window', 'maximized', 'docked_bottom');
const nullable = schema => ({oneOf: [schema, {const: null}]});
const limit = canvasInt(0, 1000000);
const rowsLimit = canvasInt(0, Number.MAX_SAFE_INTEGER);

export const canvasRuntimePreviewOp = canvasRuntimeOp('preview', modes, {
  node_id: nullable(STUDIO_ID_SCHEMA), port_index: limit, port_kind: canvasEnum('table', 'variables', 'tree'),
  tab_index: limit, tab_title: canvasText, view_mode: canvasEnum('table', 'form'),
  layout: canvasEnum('dock_bottom', 'maximize', 'restore', 'close_button', 'escape'), focus_inside: canvasBool,
}, preview, {
  description: 'Inspect or operate Quick Preview for a node or port, select its tab, switch table/form views, and manage positioning and focus.',
  writable: () => false,
  validate(p) {
    const extra = {
      inspect: [], open: ['node_id', 'port_index', 'port_kind'], select_tab: ['tab_index', 'tab_title'],
      set_view_mode: ['view_mode'], set_layout: ['layout', 'focus_inside'], select_canvas_target: ['node_id'],
    }[p.mode];
    if (!extra || Object.keys(p).some(key => !['operation_id', 'document_id', 'workflow_id', 'mode', ...extra].includes(key))
      || (p.mode === 'open' && !p.node_id)
      || (p.mode === 'select_tab' && (p.tab_index === undefined) === (p.tab_title === undefined))
      || (p.mode === 'set_view_mode' && !p.view_mode)
      || (p.mode === 'set_layout' && (!p.layout || (p.layout === 'escape') !== (typeof p.focus_inside === 'boolean')))
      || (p.mode === 'select_canvas_target' && p.node_id === undefined)) throw Error('Supply only the preview parameters required by the mode');
  },
  output: {
    visible: canvasBool, position, position_code: canvasEnum(0, 1, 2), stored_enabled: canvasBool, stored_position: canvasEnum(0, 1, 2),
    active_node_id: nullable(STUDIO_ID_SCHEMA), status_message: canvasText, tabs: {type: 'array', items: studioObjectSchema({index: limit, title: canvasText, active: canvasBool})},
    active_tab_id: canvasText, active_port_id: STUDIO_ID_SCHEMA,
    window_controls: studioObjectSchema({has_dock_bottom: canvasBool, has_dock_right: {const: false}, maximized: canvasBool, can_close: canvasBool}), view_mode: nullable(canvasEnum('table', 'form')),
    column_count: nullable(limit), total_rows: nullable(rowsLimit), selected_row_index: nullable(rowsLimit),
    form_fields: {type: 'array', items: studioObjectSchema({name: {type: 'string'}, value: {type: 'string'}})}, focused_inside: canvasBool,
  },
  helpers: [previewStorage],
});

function previewStorage(app, storage) {
  const reader = app.previewStorage;
  const enabled = reader?.GetPreviewEnabled?.() ?? storage?.getItem('PreviewEnabled');
  const stored = reader?.GetStoredPreviewPosition?.() ?? Number.parseInt(storage?.getItem('PreviewPosition_v2'), 10);
  return {
    stored_enabled: enabled === true || enabled === 'true' || enabled === '1' || enabled === 1,
    stored_position: [0, 1, 2].includes(stored) ? stored : 0,
  };
}

async function preview(ui, p, api, readStorage) {
  const manager = () => ui.model.FPreviewManager;
  const nativeForm = () => manager()?.FPreviewForm;
  const root = () => nativeForm()?.FView?.el?.dom;
  const nativeWindow = () => manager()?.FPreviewWindow?.FView;
  const window = () => nativeWindow()?.el?.dom;
  const idleOpts = () => ui.visible(window()) ? {modal: window()} : undefined;
  const closeButton = (pos = manager()?.FPreviewPosition) => pos === 2
    ? ui.tid('PreviewForm;p.h;btnClose', root()) : ui.tid('PreviewWindow;p.h;close', window());
  const labels = ['window', 'maximized', 'docked_bottom'];
  const maxTool = restoring => {
    const name = restoring ? 'restore' : 'maximize';
    return ui.tid('p.h;' + name, window()) ?? ui.one(ui.all('.x-tool-' + name, window()), name);
  };
  const tabEntries = () => ui.all('[data-tid]', root()).filter(el => /(?:^|;)PreviewForm;p\.h;t\.br;tb(?:-\d+)?$/
    .test(el.getAttribute('data-tid'))).map((el, index) => {
    const tab = ui.native(el);
    return {
      el, index, title: api.diagnostic(tab?.getText?.() ?? ui.text(el)).slice(0, 400),
      active: tab?.active === true || el.classList.contains('x-tab-active') || el.getAttribute('aria-selected') === 'true',
    };
  });

  const dataset = scope => ui.cmp('DataSetForm', scope) ?? ui.cmp('FastPreviewForm', scope);
  const dataGrid = (scope = root()) => dataset(scope)?.Controller?.Items?.grdDataTable
    ?? ui.cmp('grdDataTable', scope);
  const formGrid = (scope = root()) => ui.cmp('grdDataForm', scope);
  const isMounted = () => {
    const form = root(), pane = window();
    if (!ui.visible(form)) return false;
    const pos = manager().FPreviewPosition;
    return pos === 2 ? !ui.visible(pane) && ui.form.contains(form) : ui.visible(pane) && pane.contains(form);
  };
  const reading = (scope = root()) => {
    const visible = ui.visible(root()) && manager()?.FPreviewVisible === true;
    const persisted = readStorage(ui.app, bg.UserStorage);
    const pos = manager()?.FPreviewPosition ?? persisted.stored_position;
    ui.need(labels[pos], 'Preview position unavailable');
    if (visible && !isMounted()) return null;
    const data = visible ? dataset(scope)?.Controller : null;
    const grid = visible ? dataGrid(scope) : null;
    const dataStore = grid?.getStore?.();
    const form = visible ? formGrid(scope) : null;
    const formStore = form?.getStore?.();
    if ([dataStore, formStore].some(store => store && (store.isLoading?.() || store.updating > 0))) return null;
    const record = grid?.getSelection?.()[0];
    const index = record ? dataStore?.indexOf(record) : data?.FRecordIndex;
    const fields = formStore?.getRange?.() ?? [];
    const columns = data?.FColumnInfosStore?.getCount?.()
      ?? grid?.getColumns?.().filter(column => !column.isXType?.('rownumberer')).length;
    const message = visible && ui.all('.x-component,.x-form-display-field,.bg-preview-message', scope)
      .map(ui.text).filter(value => /^(?:Узел не активирован|Порт не активирован|Выберите активный узел|У этого узла нет выходных портов|Для порта не существует Быстрого просмотра)(?:\b|[.! ]|$)/iu.test(value) && value.length < 300)[0];
    return {
      visible, position: labels[pos], position_code: pos, ...persisted,
      window_controls: {
        has_dock_bottom: visible && pos !== 2 && ui.usable(ui.tid('PreviewWindow;p.h;btnDown', window())),
        has_dock_right: false,
        maximized: visible && pos === 1,
        can_close: visible && ui.usable(closeButton(pos)),
      },
      active_node_id: visible ? nativeForm()?.FCurrentPreviewNode?.FGuid ?? null : null,
      status_message: api.diagnostic(message || '').slice(0, 400),
      tabs: visible ? tabEntries().map(({el, ...entry}) => entry) : [],
      view_mode: form ? 'form' : visible && ui.visible(grid?.el?.dom) ? 'table' : null,
      column_count: Number.isInteger(columns) ? columns : null,
      total_rows: dataStore?.getTotalCount?.() ?? data?.FDataTable?.FTotalRowCount ?? null,
      selected_row_index: Number.isInteger(index) && index >= 0 ? index : null,
      form_fields: fields.map(row => ({
        name: api.diagnostic(row.data.Name ?? row.data.DisplayName ?? row.data.Property ?? ''),
        value: api.diagnostic(row.data.DisplayValue ?? row.data.Value ?? ''),
      })),
      focused_inside: Boolean(visible && root().contains(document.activeElement)),
    };
  };
  const state = () => ui.poll(() => ui.idle(idleOpts()) ? reading() : null);
  const keyboard = (el, key, keyCode, options) => {
    ui.need(ui.idle(options) && el && typeof el.focus === 'function', 'Preview focus unavailable');
    ui.mutate(() => el.focus());
    ui.need(el === document.activeElement || el.contains(document.activeElement), 'Preview focus mismatch');
    ui.mutate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true,
    })));
  };
  const before = await state();
  if (p.mode === 'inspect') return before;
  if (p.mode === 'open') {
    const node = ui.node(p.node_id);
    const kind = {table: 1, variables: 3}[p.port_kind];
    let port;
    if (p.port_index !== undefined || p.port_kind !== undefined) {
      port = ui.one((node.FPorts ?? []).flatMap(group => group.FCollection)
        .filter(socket => socket.FType === 1 && (p.port_index ?? 0) === socket.FPortIndex
          && (!p.port_kind || (kind === undefined ? ![1, 2, 3, 9, 10].includes(socket.FSubType) : socket.FSubType === kind))),
      'preview port');
      if (!port) return api.refuse('PREVIEW_PORT_UNAVAILABLE');
    }
    if (!before.visible || port && nativeForm()?.FCurrentPreviewPort !== port) {
      const menu = await ui.nodeMenu(node, port, idleOpts());
      const item = ui.tid('mn;mniShowDataPreview', menu);
      if (ui.usable(item)) ui.click(item, {...idleOpts(), menu});
      else {
        await ui.closeMenu(menu, idleOpts());
        ui.select(node, idleOpts());
        keyboard(ui.graph.container, 'F3', 114, idleOpts());
      }
    } else ui.select(node, idleOpts());
    return ui.poll(async () => {
      if (!ui.idle(idleOpts())) return null;
      const active = await node.data.Status === 4;
      const after = reading();
      return after?.visible && ui.idle(idleOpts()) && (active
        ? after.active_node_id === p.node_id && (!port || nativeForm()?.FCurrentPreviewPort === port)
        : Boolean(after.status_message) && (after.active_node_id === null || after.active_node_id === p.node_id))
        ? after : null;
    });
  }
  if (!before.visible) return api.refuse('PREVIEW_NOT_OPEN');
  if (p.mode === 'select_tab') {
    const selected = ui.one(tabEntries().filter(tab => p.tab_index !== undefined ? tab.index === p.tab_index
      : tab.title === p.tab_title), 'preview tab');
    if (!selected) return api.refuse('PREVIEW_TAB_UNAVAILABLE');
    const button = ui.native(selected.el);
    if (!selected.active) ui.click(selected.el, idleOpts());
    return ui.poll(() => {
      if (!ui.idle(idleOpts())) return null;
      const previewForm = nativeForm();
      const activeTab = previewForm?.FView?.getActiveTab?.();
      const scope = activeTab?.el?.dom;
      const selectedCard = button?.getCard?.() ?? button?.card;
      if (!activeTab || !button || (selectedCard ? activeTab !== selectedCard : activeTab.tab !== button)
        || !ui.visible(scope) || !root()?.contains(scope)) return null;

      const tabId = activeTab.getId?.() ?? activeTab.id;
      const buttonId = button.getId?.() ?? button.id;
      const ports = previewForm.FTabIdToPort;
      const port = ports?.[tabId] ?? ports?.[buttonId];
      if (ports) {
        if (!port || previewForm.FCurrentPreviewPort !== port) return null;
      }

      const data = dataset(scope);
      if (data) {
        const grid = dataGrid(scope);
        if (!grid?.el?.dom || !scope.contains(grid.el.dom) || !grid.getStore?.()) return null;
      } else {
        const grid = ui.cmp('VariablesForm;grdValuePreview', scope) ?? ui.cmp('DataTreeForm;trpTreePreview', scope);
        const store = grid?.getStore?.();
        if (!store || store.isLoading?.() || store.updating > 0) return null;
      }
      const result = reading(scope);
      if (!result?.tabs[selected.index]?.active) return null;
      return tabId && port?.FGuid ? {...result, active_tab_id: tabId, active_port_id: port.FGuid} : result;
    });
  }
  if (p.mode === 'set_view_mode') {
    if (before.view_mode === p.view_mode) return before;
    const button = ui.tid('DataSetForm;' + (p.view_mode === 'table' ? 'btnTable' : 'btnForm'), root());
    if (!ui.usable(button)) return api.refuse('PREVIEW_VIEW_MODE_UNAVAILABLE');
    ui.click(button, idleOpts());
    return ui.poll(() => {
      const result = ui.idle(idleOpts()) && reading();
      return result?.view_mode === p.view_mode && (before.selected_row_index == null
        || result.selected_row_index === before.selected_row_index) ? result : null;
    });
  }
  if (p.mode === 'select_canvas_target') {
    const target = p.node_id === null ? null : ui.node(p.node_id);
    ui.select(target, idleOpts());
    return ui.poll(async () => {
      const active = target && await target.data.Status === 4;
      const result = ui.idle(idleOpts()) && reading();
      if (!result?.visible) return null;
      if (!target) return result.active_node_id === null && Boolean(result.status_message) ? result : null;
      return active ? result.active_node_id === p.node_id && result
        : (result.active_node_id === null || result.active_node_id === p.node_id) && Boolean(result.status_message) && result;
    });
  }

  let desired = before.position_code;
  let visible = true;
  const focusInside = () => {
    const grid = formGrid() ?? dataGrid();
    const previewFocus = grid?.getFocusEl?.()?.dom ?? root();
    ui.need(root().contains(previewFocus), 'Preview focus belongs to another window');
    return previewFocus;
  };
  let button;
  if (p.layout === 'dock_bottom') {
    desired = 2;
    if (before.position_code !== desired) button = ui.tid('PreviewWindow;p.h;btnDown', window());
  } else if (p.layout === 'maximize' || p.layout === 'restore') {
    desired = p.layout === 'maximize' ? 1 : 0;
    if (before.position_code !== desired) {
      button = before.position_code === 2
        ? ui.tid('PreviewForm;p.h;' + (desired === 1 ? 'btnMaximize' : 'btnRestore'), root())
        : maxTool(p.layout === 'restore');
    }
  } else if (p.layout === 'close_button') {
    visible = false;
    button = closeButton();
  } else {
    visible = before.position_code === 2 && !p.focus_inside;
    const focus = p.focus_inside ? focusInside() : ui.graph.container;
    keyboard(focus, 'Escape', 27, idleOpts());
  }
  if (p.layout !== 'escape' && (!visible || desired !== before.position_code)) {
    if (!ui.usable(button)) return api.refuse('PREVIEW_LAYOUT_COMMAND_UNAVAILABLE');
    ui.click(button, idleOpts());
  }
  return ui.poll(() => {
    if (visible ? !ui.idle(idleOpts()) : ui.visible(window()) || !ui.idle()) return null;
    const result = reading();
    return result?.visible === visible && result.stored_enabled === visible && result.stored_position === desired
      && (!visible || result.position_code === desired) ? result : null;
  });
}
