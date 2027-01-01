import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';
import { assertXmlHistoryAdmission, xmlHistoryCases, xmlHistoryFixture } from './support/imports-xml-history.mjs';
import { smokeXsd } from './support/studio-live-xsd.mjs';

const request = { operation_id: 'xsd', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_xsd');

test('Dock admits an empty XSD wizard and blocks external paths before opening Studio', () => {
  const { workspaceContext } = createStudioFixture();
  assert.ok(op(), 'dock_connection_xsd is registered');
  assert.equal(op().action.action_key, 'connection.xsd');
  assert.deepEqual(op().prepare({ ...request, action: 'create', settings: { files: [] } }, workspaceContext)
    .browserTask.parameters.settings.files, []);
  const files = Array.from({ length: 201 }, (_, index) => 'schema-' + index + '.xsd');
  assert.deepEqual(op().prepare({ ...request, action: 'create', settings: { files } }, workspaceContext)
    .browserTask.parameters.settings.files, files);
  for (const path of ['https://schema.invalid/a.xsd', '\\\\server\\share\\a.xsd', '//server/share/a.xsd']) {
    assert.throws(() => op().prepare({ ...request, action: 'create', file_ops: [{ op: 'add', path }] },
      workspaceContext), /XSD_EXTERNAL_PATH_BLOCKED/);
  }
});

const id = n => 'd0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const defaultTitle = 'Набор XSD-схем';
const xsdAction = (action, args) => ({ ...request, action, ...args });
const removeIconClass = 'x-action-col-icon x-action-col-0 bg-icon-delete bg-hidable-gridicon';

function xsdFixture({ cards = [], saved = false, foreign, scenarioNodes = [], subItems = [],
  mismatchAfterDone = false, skipDeactivatePrompt = false, hidePicker = false,
  delayedPath = 0, deferredToolbar = false,
  addLock = 0, pickerOpenDelay = 0, pickerCloseDelay = 0, wizardOverlay,
  removeFault, offscreenFiles = false, offscreenCardId, firstCardScroll, detachFirstCardTrial = false,
  loseDoneReply = false, updating,
  pickerDirectory = '/fixture', pickerController = { FFilePath: pickerDirectory },
  wrongSubmittedPath, duplicateAfterHide = false,
  activationDelay = 0, activationLock = false, wrongPressed = false, foreignError = false, deactivateMasks = 0,
  failConnectClick = false,
  wrongDeleteText = false, nativeSelectionOrder = false, resetMask = false, rollbackDrift = false,
  lifecycleResult, pickerInitialName, xmlHistory = false } = {}) {
  const f = createStudioFixture({ packagePath: saved ? '/fixture/package.lgp' : null,
    sessionId: 'live', sourceOperation: 'prepare',
    ...(xmlHistory ? {tabTid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1'} : {}) });
  const { globals, document, components, controller, pkg, workflow, workspaceContext } = f;
  const { workflow_ref: ref } = workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const listTid = prefix + ';ConnectionsViewWizard', wizardTid = prefix + ';WizardModelConnectionForm';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} };
  const connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  const model = controller.FController;
  model.FDiagram = { FNodes: { FCollection: scenarioNodes } };
  workflow.FSubNodes = { FItems: subItems };
  const body = document.body, gestures = [], controls = new Map();
  const query = document.querySelectorAll.bind(document);
  document.querySelectorAll = selector => {
    const [anchor, descendant] = selector.split(' ');
    if (!anchor.startsWith('#')) return query(selector);
    const row = query('[id]').find(node => node.id === anchor.slice(1));
    return descendant ? row?.querySelectorAll(descendant) ?? [] : row ? [row] : [];
  };
  globals.innerWidth = 1280;
  globals.innerHeight = 800;
  const computedStyle = globals.getComputedStyle;
  globals.getComputedStyle = node => ({ ...computedStyle(node), opacity: node.style.opacity ?? '1' });
  const el = (parent, tid, text = '', extra = {}) => f.addElement(parent, 'div', { tid, text, ...extra });
  const cmp = element => components.get(element.id);
  const control = (parent, tid, text, click, ext = {}) => {
    const node = el(parent, tid, text, { ext });
    controls.set(node, click);
    return node;
  };
  const section = name => el(body, name);
  const moduleRoot = section('module'), listRoot = section(listTid);
  const outerMask = deactivateMasks > 2 ? section('foreign-list-wrapper') : null;
  outerMask?.appendChild(listRoot);
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } } });
  let clock = Date.now(), index = 0, selected = [], working, wizard, activeRow, fileGrid, fileRecords = [];
  let fileIndex = -1, picker, activePicker, activeError, menu, dialog, updateFiles, updateRows;
  const lockKey = Symbol('LockQueue');
  const hoverActions = new Map(), deferred = [];
  const defer = (fn, delay = 160) => {
    deferred.push({ at: clock + delay, fn });
    deferred.sort((a, b) => a.at - b.at);
  };
  globals.Date = { now: () => clock };
  globals.CSS = { escape: value => value };
  globals.Ext.Msg = {};
  globals.Ext.WindowManager = { getActive: () => activeError ?? activePicker };
  globals.bg.IBGReferenceNodeComponent = {};
  globals.safeCast = component => component.reference ?? null;
  const errorBox = {}, errorInstance = { FMessageBox: errorBox };
  globals.bg.ext = {
    GetStoreSource: store => store.source ?? store,
    GetSelectedGridRecords: grid => grid === fileGrid ? fileRecords.slice(fileIndex, fileIndex + 1)
      : nativeSelectionOrder ? records.filter(row => selected.includes(row)) : selected,
    errormessage: { ErrorMsg: { FInstance: errorInstance } },
  };
  const state = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  };
  const showList = () => { state(connections, view); updateRows(); };
  const toModule = () => state(module, { FView: { el: { dom: moduleRoot } } });
  control(body, prefix + ';cnrNaviMode;b.s_fixture', 'Module', toModule, { _node: { data: { node: module } } });
  control(moduleRoot, 'Module;ListView;headercontainer;title_Connections', 'Подключения', showList);
  control(moduleRoot, 'Module;ListView;headercontainer;title_Scenario', 'Scenario', () => state(workflow, model));

  const msg = (title, text, buttons, { error = false, name = 'msgbox-42', rootTid = true } = {}) => {
    const box = error ? errorBox : globals.Ext.Msg;
    dialog = el(body, rootTid ? name : null, '', { className: 'x-window x-message-box', ext: { modal: true } });
    box.el = { dom: dialog };
    box.cfg = { title };
    box.msg = { el: { dom: el(dialog, name + ';cnt;cnt', error ? '' : text) } };
    if (error) {
      activeError = box;
      box.promptContainer = errorInstance.FMessages = { el: { dom: el(dialog, null, text) } };
    }
    for (const [action, caption, fn] of buttons) {
      control(dialog, name + ';tlb;' + action, caption, () => { dialog.remove(); activeError = null; fn?.(); });
    }
  };
  const ok = [['ok', 'OK']];
  const field = (root, name, value, { choices, disabled = false, change } = {}) => {
    const tid = root.getAttribute('data-tid') + ';' + name;
    let current = value, choiceList;
    const element = el(root, tid, '', { ext: { disabled, getValue: () => current } });
    const native = cmp(element);
    const set = next => { current = next; change?.(next); };
    if (choices) {
      native.getPicker = () => ({ el: { dom: choiceList } });
      control(element, tid + ';trg_picker', '', () => {
        native.isExpanded = true;
        choiceList = el(root, null);
        for (const [caption, option] of choices) {
          const item = f.addElement(choiceList, 'li', { tid: tid + ';option_' + option,
            text: caption, className: 'x-boundlist-item' });
          controls.set(item, () => {
            set(option);
            native.isExpanded = false;
            choiceList.remove();
          });
        }
      });
    } else {
      const input = f.addElement(element, 'input', { ext: {} });
      native.inputEl = { dom: input };
      controls.set(input, set);
    }
    return { get: () => current, set };
  };

  const records = [];
  const storeFor = (read, scope) => {
    const store = { getRange: () => read(), getCount: () => read().length };
    if (!updating?.startsWith(scope)) return store;
    const source = { getRange: store.getRange, getCount: store.getCount };
    store.source = source;
    const busy = updating.endsWith('source') ? source : store;
    busy.updating = 1;
    store.getRange = source.getRange = () => busy.updating ? [] : read();
    store.getCount = source.getCount = () => store.getRange().length;
    defer(() => { busy.updating = 0; }, 480);
    return store;
  };
  const child = data => {
    const n = ++index, { files = [], title = defaultTitle, auto = true, status = 0, icon = 'bg-vendor-icon-xsdfilesconnection' } = data;
    const node = { Guid: id(n) }, connection = { ParentNode: connections, FConnectionNode: node };
    node.ParentNode = connection;
    const record = { data: { Data: node, IconCls: icon, Title: title, GeneratedTitle: auto,
      ConnectionStatus: status, ConnectionPath: files[0] ?? '', Deletable: true },
    settings: { title, auto, comment: '', files: [...files] } };
    records.push(record);
    return record;
  };
  cards.forEach(child);
  const deferredButtons = [];
  let rowNodes = [];
  updateRows = () => {
    rowNodes.forEach(node => node.remove());
    rowNodes = records.map(record => control(listRoot, null, record.data.Title, opts => {
      if (opts?.button === 'right') {
        menu = el(body, foreign === 'menu' ? 'foreign-mn-6' : 'mn-6', '', { className: 'x-menu' });
        const generate = () => {
          for (const row of selected) {
            row.data.GeneratedTitle = row.settings.auto = true;
            row.data.Title = row.settings.title = defaultTitle;
          }
        };
        const multi = control(menu, menu.getAttribute('data-tid') + ';mniAutogenerateSelectedTitles',
          'Сгенерировать автоматические метки', () => { generate(); menu.remove(); });
        multi.style.display = selected.length === 1 ? 'none' : '';
        control(menu, menu.getAttribute('data-tid') + ';btnToggleGenerateTitleMode', 'Автоматическая метка',
          () => {
            if (!resetMask) return generate();
            menu.remove();
            const mask = el(body, null, '', { className: 'x-mask' });
            view[lockKey] = { IsEmpty: false };
            defer(() => mask.remove(), 160);
            defer(() => { generate(); view[lockKey].IsEmpty = true; }, 480);
          }, { checked: selected[0].data.GeneratedTitle, disabled: selected.length !== 1 });
      } else {
        if (opts?.modifiers?.includes('Control')) selected.push(record);
        else selected = [record];
        connectButton.pressed = wrongPressed ? !selected.every(row => row.data.ConnectionStatus === 1)
          : selected.every(row => row.data.ConnectionStatus === 1);
        if (deferredToolbar) {
          for (const button of deferredButtons) button.disabled = true;
          defer(() => { for (const button of deferredButtons) button.disabled = false; });
        }
      }
    }));
  };
  view.Store = storeFor(() => records, 'list');
  let offscreenCard = records.find(record => record.data.Data.Guid === offscreenCardId);
  let recycledRow;
  const cardScrolls = [], cardTrials = [];
  view.ListView = {
    getNode: record => record === offscreenCard ? recycledRow ?? null : rowNodes[records.indexOf(record)],
    getRecord: node => records[rowNodes.indexOf(node)],
    ensureVisible: (record, { callback } = {}) => {
      cardScrolls.push({ id: record.data.Data.Guid, at: clock });
      const requestNumber = cardScrolls.length;
      defer(() => { recycledRow = rowNodes[0]; }, 80);
      defer(() => {
        // A newer scroll request can supersede the deferred layout.
        if (requestNumber !== cardScrolls.length) return;
        if (firstCardScroll === 'no-callback' && requestNumber === 1) return;
        if (firstCardScroll === 'hidden' && requestNumber === 1) {
          recycledRow = rowNodes[records.indexOf(record)];
          recycledRow.style.display = 'none';
          callback?.(false);
          return;
        }
        updateRows();
        offscreenCard = undefined;
        callback?.(true, record, rowNodes[records.indexOf(record)]);
      }, 240);
      return null;
    },
  };
  control(listRoot, listTid + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Хранилища_данных>Набор_XSD-схем;TreeText',
    defaultTitle, () => { child({}); updateRows(); });
  const listButton = (name, fn) => control(listRoot, listTid + ';tbrActions;' + name, '', fn);
  const listResult = (test, wizardLaunch = false) => {
    if (foreignError) {
      msg('Ошибка', 'Посторонняя ошибка', ok, { error: true });
      return;
    }
    const errors = [];
    for (const row of wizardLaunch ? [activeRow] : selected) {
      if (lifecycleResult === 'partial' && !row.settings.files.length) continue;
      if (lifecycleResult === 'success-with-error') {
        row.data.ConnectionStatus = 3;
        continue;
      }
      if (test && row.data.ConnectionStatus === 1) continue;
      row.generation = (row.generation ?? 0) + 1;
      if (row.settings.files.some(file => file.endsWith('missing.xsd') || file.includes('missing-directory/'))) {
        row.data.ConnectionStatus = 3;
        errors.push('Файл missing.xsd не найден');
      } else if (row.settings.files.some(file => file.endsWith('broken.xsd'))) {
        row.data.ConnectionStatus = 3;
        errors.push('Ошибка схемы "/fixture/private folder/broken.xsd", строка 10, позиция 3, libxml2 3050: nestedFolder/missingChild.xsd, код 404, XSD-001');
      } else row.data.ConnectionStatus = test || row.data.ConnectionStatus === 1 ? 2 : 1;
    }
    if (lifecycleResult === 'partial') return;
    if (errors.length || test) msg(errors.length ? 'Ошибка' : 'Тестирование соединения',
      errors.length ? errors.join('\n') : 'Тестирование соединения прошло успешно', ok, { error: Boolean(errors.length) });
  };
  deferredButtons.push(cmp(listButton('btnConfigConnection', () => {
    const row = selected[0];
    const open = () => { if (row.data.ConnectionStatus === 1) row.data.ConnectionStatus = 2; openWizard(row); };
    if (row.data.ConnectionStatus !== 1 || skipDeactivatePrompt) return open();
    const tab = f.card.tab.el.dom;
    const masked = deactivateMasks ? [listRoot, tab, outerMask].filter(Boolean) : [];
    masked.forEach(node => node.classList.add('bg-mask-message'));
    msg('Loginom 7.4.2', 'Настройка узла приведет к его деактивации.',
      [['yes', 'Да', () => { masked.forEach(node => node.classList.remove('bg-mask-message')); open(); }], ['cancel', 'Нет']]);
  })));
  deferredButtons.push(cmp(listButton('btnTestConnection', () => listResult(true))));
  const connectButton = cmp(listButton('btnConnect', () => listResult(false)));
  listButton('btnDeleteConnection', () => msg('Удаление подключения',
    'Действительно удалить подключение ' + (wrongDeleteText ? [...selected].reverse()
      : nativeSelectionOrder ? records.filter(row => selected.includes(row)) : selected)
      .map(row => row.data.Title).join(', ') + '?',
    [['yes', 'Удалить', () => { for (const row of selected) records.splice(records.indexOf(row), 1); selected = []; updateRows(); }],
      ['no', 'Нет']], { name: foreign === 'delete' ? 'foreign-msgbox-9' : 'msgbox-9' }));

  function openWizard(row) {
    activeRow = row;
    working = structuredClone(row.settings);
    fileIndex = -1;
    wizard = el(body, wizardTid, '', { ext: {} });
    state({ ParentNode: row.data.Data.ParentNode }, { FModelNode: row.data.Data, FView: { el: { dom: wizard } } });
    const auto = field(wizard, 'cbxConnectionTitleMode', working.auto, { choices: [
      ['Автоматическая метка', true], ['Пользовательская метка', false],
    ], change: value => { working.auto = value; } });
    const title = field(wizard, 'fldLabel', working.title || defaultTitle, { change: value => {
      working.title = value;
      if (auto.get()) auto.set(false);
    } });
    field(wizard, 'fldDescription', working.comment, { change: value => { working.comment = value; } });
    control(wizard, wizardTid + ';fldLabel;trg_trgReturnDefaultConnectionTitle', '', () => title.set(defaultTitle));
    const gridHost = el(wizard, wizardTid + ';grdXsdFiles', '', { ext: {} });
    fileGrid = cmp(gridHost);
    const panel = { ownerCt: cmp(wizard), [lockKey]: { IsEmpty: true } };
    fileGrid.ownerCt = panel;
    const fileTable = el(gridHost, wizardTid + ';grdXsdFiles;tbl');
    const header = el(gridHost, wizardTid + ';grdXsdFiles;colFileName', '', {
      className: saved ? 'bg-gridheader-icon bg-usebasefilestorage-before' : '',
    });
    const remove = control(header, wizardTid + ';grdXsdFiles;colRemoveFile', '', () =>
      msg('Удаление', 'Вы действительно хотите удалить все?', [
        ['yes', 'Удалить', () => { working.files = []; updateFiles(); }], ['no', 'Нет'],
      ], { rootTid: false }));
    let widgets = [], cells = [];
    let rendered = offscreenFiles ? 11 : Infinity;
    updateFiles = () => {
      widgets.forEach(node => { hoverActions.delete(node); node.remove(); });
      fileRecords = working.files.map(FileName => ({ data: { FileName } }));
      cells = [];
      widgets = fileRecords.map((record, i) => {
        const node = f.addElement(fileTable, 'table', { ext: { id: 'tableview-fixture-record-' + i },
          text: record.data.FileName });
        controls.set(node, () => { fileIndex = i; });
        const cell = f.addElement(node, 'td', { attrs: { id: 'ext-element-' + i },
          tid: wizardTid + ';colRemoveFile_' + record.data.FileName });
        cells.push(cell);
        const host = removeFault === 'wrong-cell' ? f.addElement(node, 'td') : cell;
        const icon = f.addElement(host, 'img', { className: removeIconClass });
        controls.set(icon, () => {
          assert.equal(icon.style.opacity, '1');
          working.files.splice(i, 1);
          fileIndex = -1;
          updateFiles();
        });
        if (removeFault === 'duplicate-icon') f.addElement(cell, 'img', { className: removeIconClass });
        icon.style.opacity = '0';
        hoverActions.set(node, () => {
          defer(() => { icon.style.opacity = '1'; }, 300);
          if (removeFault === 'replace-row') updateFiles();
        });
        if (i >= 11 && offscreenFiles) {
          cell.rect.x = 1300;
          cell.getBoundingClientRect = () => ({ ...cell.rect, right: cell.rect.x + cell.rect.width });
          cell.scrollIntoView = () => { cell.rect.x = 20; };
          node.rect.y = 900;
          node.scrollIntoView = () => { node.rect.y = 20; };
        }
        return node;
      });
    };
    const fileStore = storeFor(() => fileRecords, 'file');
    Object.assign(fileGrid, {
      getStore: () => saved || updating ? fileStore : f.makeStore(fileRecords),
      getView: () => fileGrid, getNode: record => {
        const i = fileRecords.indexOf(record);
        return i < rendered ? widgets[i] : null;
      },
      ensureVisible: record => { rendered = Math.max(rendered, fileRecords.indexOf(record) + 1); },
      getRecord: node => fileRecords[widgets.indexOf(node)],
      getCell: (record, column) => column === cmp(remove) ? cells[fileRecords.indexOf(record)] : null,
    });
    updateFiles();
    const wizardButton = (name, fn) => control(wizard, wizardTid + ';' + name, '', () => {
      if (panel[lockKey].IsEmpty && !activePicker) fn();
    });
    wizardButton('btnAdd', () => {
      if (pickerOpenDelay) defer(() => openPicker(false), pickerOpenDelay);
      else openPicker(false);
    });
    wizardButton('btnEdit', () => openPicker(true));
    for (const [name, delta] of [['btnUp', -1], ['btnDown', 1]]) wizardButton(name, () => {
      const next = fileIndex + delta;
      [working.files[fileIndex], working.files[next]] = [working.files[next], working.files[fileIndex]];
      fileIndex = next;
      updateFiles();
    });
    const leave = () => { wizard.remove(); wizard = null; showList(); };
    const overlay = wizardOverlay && el(body, 'foreign-overlay', '', { className: wizardOverlay });
    wizardButton('btnClose', () => {
      assert.ok(!overlay?.isConnected, 'Close clicked while the wizard was covered');
      msg('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', [['yes', 'Да', () => {
        if (rollbackDrift) row.settings.comment = 'Unexpected committed change';
        leave();
      }], ['no', 'Нет']]);
    });
    wizardButton('btnDone', () => {
      if (mismatchAfterDone) working.comment = '';
      if (!working.auto) working.title = title.get();
      row.settings = working;
      row.data.Title = working.title;
      row.data.GeneratedTitle = working.auto;
      row.data.ConnectionPath = working.files[0] ?? '';
      leave();
    });
    wizardButton('btnExecute', () => {
      row.data.ConnectionPath = working.files[0] ?? '';
      row.settings = working;
      leave();
      if (activationLock) {
        view[lockKey] = { IsEmpty: true };
        defer(() => { view[lockKey].IsEmpty = false; }, 320);
        defer(() => { view[lockKey].IsEmpty = true; }, 640);
      }
      if (row.data.ConnectionPath.includes('missing-directory/')) row.data.ConnectionStatus = 0;
      else if (activationDelay) defer(() => listResult(false, true), activationDelay);
      else listResult(false, true);
    });
    if (overlay) {
      defer(() => overlay.remove(), 4600);
      panel[lockKey].IsEmpty = false;
      defer(() => { panel[lockKey].IsEmpty = true; }, 5000);
    }
  }

  function openPicker(edit) {
    if (!picker?.isConnected) {
      picker = el(body, 'OpenDialogForm', '', { className: 'x-window',
        ext: { modal: true, $className: 'bg.filedialog.view.OpenDialogForm' } });
    } else {
      for (const child of [...picker.children]) child.remove();
    }
    picker.style.display = '';
    let open = true;
    cmp(picker).isVisible = () => open;
    cmp(picker).Controller = pickerController;
    activePicker = cmp(picker);
    wizard.classList.add('bg-mask-message');
    const mask = el(body, null, '', { className: 'x-mask' });
    const updateAdjusted = () => {
      const next = adjusted();
      if (delayedPath) defer(() => { displayedPath = next; }, delayedPath);
      else displayedPath = next;
    };
    const originalPath = edit ? working.files[fileIndex] : '';
    const initialPath = edit ? pickerInitialName ?? originalPath : '';
    const name = field(picker, 'edtFileName', initialPath, { change: updateAdjusted });
    const mode = field(picker, 'cbbPathKind', saved && !initialPath.startsWith('/') ? 1 : 0, { disabled: !saved,
      choices: [['Абсолютный', 0], ['Относительный', 1]], change: updateAdjusted });
    field(picker, 'cbxFileType', 'MASK_XSD_FILES', {
      choices: [['Схемы (*.xsd)', 'MASK_XSD_FILES'], ['Все файлы (*.*)', 'MASK_ALL_FILES']],
    });
    const adjusted = () => {
      const path = name.get().replace(/^\.\//, '');
      const absolute = !path || path.startsWith('/') ? path : pickerDirectory + '/' + path;
      return mode.get() === 1 ? absolute.replace(/^\/fixture\//, '') : absolute;
    };
    let displayedPath = edit && pickerInitialName !== undefined ? originalPath : adjusted();
    el(picker, 'OpenDialogForm;edtAdjustedFileName', '', { ext: { disabled: true, getValue: () => displayedPath } });
    const close = () => {
      open = false;
      if (hidePicker === 'css') picker.style.display = 'none';
      else if (!hidePicker) picker.remove();
      if (pickerCloseDelay) defer(() => { activePicker = null; }, pickerCloseDelay);
      else activePicker = null;
      mask.remove();
      wizard.classList.remove('bg-mask-message');
    };
    control(picker, 'OpenDialogForm;btnCancel', 'Отмена', close);
    control(picker, 'OpenDialogForm;btnOpen', 'Открыть', () => {
      const path = wrongSubmittedPath ?? adjusted();
      if (working.files.some((file, i) => file === path && (!edit || i !== fileIndex))) {
        if (duplicateAfterHide) close();
        msg('Loginom 7.4.2', 'Файл с именем "' + path +
          '" не может быть добавлен, вероятно он уже есть в списке', ok, { error: true });
        return;
      }
      if (edit) working.files[fileIndex] = path;
      else working.files.push(path);
      close();
      updateFiles();
      if (!edit && addLock) {
        const queue = fileGrid.ownerCt[lockKey];
        queue.IsEmpty = false;
        defer(() => { queue.IsEmpty = true; }, addLock);
      }
    });
  }

  state(workflow, model);
  f.page.evaluateHandle = async code => {
    const dispatch = runInNewContext(code, globals);
    return { evaluate: async (fn, value) => structuredClone(await fn(dispatch, value)), async dispose() {} };
  };
  f.page.waitForTimeout = async ms => {
    clock += ms;
    while (deferred.length && deferred[0].at <= clock) deferred.shift().fn();
  };
  f.page.locator = selector => {
    const find = () => document.querySelectorAll(selector)[0];
    const click = async opts => {
      clock++;
      const node = find();
      assert.ok(node?.checkVisibility() && node.rect.x < globals.innerWidth && node.rect.y < globals.innerHeight, selector);
      if (node.tagName === 'IMG' && node.style.opacity !== '1') throw Error('Remove icon was not revealed');
      if (opts?.trial) {
        const record = view.ListView.getRecord(node);
        if (detachFirstCardTrial && record?.data.Data.Guid === offscreenCardId) {
          cardTrials.push({ selector, timeout: opts.timeout });
          if (cardTrials.length === 1) {
            node.remove();
            offscreenCard = record;
            await f.page.waitForTimeout(opts.timeout);
            throw Object.assign(Error('element was detached from the DOM'), { name: 'TimeoutError' });
          }
        }
        return;
      }
      const tid = node.getAttribute('data-tid');
      gestures.push(node.tagName === 'IMG' ? 'remove-icon' : tid ?? node.textContent);
      if (failConnectClick && tid?.endsWith(';btnConnect')) {
        throw Object.assign(Error('element was detached from the DOM'), { name: 'TimeoutError' });
      }
      controls.get(node)?.(opts);
      if (loseDoneReply && tid?.endsWith(';btnDone')) throw Error('Lost Done reply');
    };
    return { click, dblclick: click, hover: async () => {
      const node = find();
      assert.ok(node?.checkVisibility(), selector);
      hoverActions.get(node)?.();
    }, fill: async input => controls.get(find())(input), press: async key => {
      if (key === 'Escape' && menu?.contains(find())) menu.remove();
    } };
  };
  const xml = xmlHistory ? xmlHistoryFixture(f, records) : null;
  const journal = [];
  const runtime = createActionRuntime({ ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    onRecord: event => {journal.push(event); return event;}, ...xml?.options,
    execute: async code => {
      const result = await runInNewContext(code, { Date: globals.Date })(f.page);
      if (xml?.loseLinkReply && result.action_key === 'connection.xsd.scenario') throw Error('Lost link reply');
      return result;
    } });
  let sequence = 0;
  const runReceipt = (action, args) => {
    clock = Math.max(clock, Date.now());
    return runtime.runStudioOp(op(), xsdAction(action, { ...args, operation_id: 'xsd-' + ++sequence }));
  };
  const run = async (action, args, code) => {
    const result = await runReceipt(action, args);
    assert.equal(result.error?.code, code, JSON.stringify({result, gestures}));
    assert.equal(result.status, code ? 'NOT_APPLIED' : 'SUCCEEDED');
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.output.package_saved, false);
    return result.output;
  };
  const runSmoke = callback => callback({
    page: { url: () => workspaceContext.studioWorkspace.loginomUrl },
    state: workspaceContext.studioWorkspace.metadata.workspacePreparation.state,
    execute: code => runInNewContext(code, { Date: globals.Date })(f.page),
  });
  return { run, runReceipt, runSmoke, journal, records, gestures, cardScrolls, cardTrials, workspaceContext, runtime, xml,
    wizardOpen: () => Boolean(wizard) };
}

for (const [name, scenario] of xmlHistoryCases) {
  test('XML XSD history ' + name, async () => {
    await assertXmlHistoryAdmission(xsdFixture({cards: [{files: ['/fixture/schema.xsd']}], xmlHistory: true}), scenario);
  });
}

test('create, read and cancel confirm persisted settings and restore the scenario', async () => {
  const { run, records, gestures } = xsdFixture();
  const title = 'Я'.repeat(321);
  const created = await run('create', { settings: { title, comment: 'initial', files: ['a.xsd', 'b.xsd'] } });
  assert.equal(created.active, false);
  assert.equal(created.settings.title, title);
  assert.deepEqual(created.settings.files, ['/fixture/a.xsd', '/fixture/b.xsd']);
  const read = await run('read', { label: title });
  assert.deepEqual(read.settings, created.settings);
  assert.equal(read.enabled.finish, true);
  assert.equal(read.enabled.clear_all, true);
  const cancelled = await run('cancel', { connection_id: created.connection_id, verify_stay_open: true,
    settings: { title: '', files: [] }, allow_empty_title: true });
  assert.deepEqual(cancelled.settings, created.settings);
  assert.equal(gestures.filter(tid => tid === 'msgbox-42;tlb;no').length, 1);
  assert.equal(records.length, 1);
});

for (const [firstCardScroll, description, expectedScrolls] of [
  [undefined, 'waits through a DOM replacement', 1],
  ['hidden', 'retries after the callback leaves the row hidden', 2],
  ['no-callback', 'retries when the scroll leaves the row hidden without a callback', 2],
]) {
  test('read by GUID ' + description + ' for a buffered XSD row', async () => {
    const targetId = id(2);
    const { runReceipt, gestures, cardScrolls } = xsdFixture({ offscreenCardId: targetId, firstCardScroll, cards: [
      { title: 'Visible XSD', auto: false, files: ['visible.xsd'] },
      { title: 'Target XSD', auto: false, files: ['target.xsd'] },
    ] });
    const receipt = await runReceipt('read', { connection_id: targetId });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
    assert.equal(cardScrolls.length, expectedScrolls, 'one scroll request per attempt');
    assert.ok(cardScrolls.every(scroll => scroll.id === targetId));
    if (firstCardScroll === 'no-callback') assert.ok(cardScrolls[1].at - cardScrolls[0].at >= 1000);
    assert.equal(receipt.cleanup_complete, true);
    const result = receipt.output;
    assert.equal(result.connection_id, targetId);
    assert.equal(result.settings.title, 'Target XSD');
    assert.deepEqual(result.settings.files, ['target.xsd']);
    assert.equal(result.package_saved, false);
    assert.ok(gestures.includes('Target XSD'));
    assert.ok(!gestures.includes('Visible XSD'));
  });
}

test('read by GUID resolves a fresh buffered row after the first trial click detaches', async () => {
  const targetId = id(2);
  const { runReceipt, gestures, cardTrials } = xsdFixture({ offscreenCardId: targetId, detachFirstCardTrial: true,
    cards: [{ title: 'Visible XSD', auto: false }, { title: 'Target XSD', auto: false, files: ['target.xsd'] }] });
  const receipt = await runReceipt('read', { connection_id: targetId });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt.error));
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(receipt.output.package_saved, false);
  assert.equal(receipt.output.connection_id, targetId);
  assert.deepEqual(receipt.output.settings.files, ['target.xsd']);
  assert.equal(cardTrials.length, 2);
  assert.notEqual(cardTrials[0].selector, cardTrials[1].selector);
  assert.ok(cardTrials.every(({ timeout }) => timeout > 0 && timeout <= 450));
  assert.deepEqual(gestures.filter(tid => tid === 'Target XSD' || tid === 'Visible XSD'), ['Target XSD']);
});

test('disconnect reports an ambiguous outcome after one failed real click', async () => {
  const { runReceipt, gestures } = xsdFixture({ cards: [{ status: 1 }], failConnectClick: true });
  const receipt = await runReceipt('disconnect', { connection_id: id(1) });
  assert.equal(receipt.status, 'AMBIGUOUS');
  assert.equal(receipt.error?.code, 'XSD_UNCONFIRMED');
  assert.equal(receipt.effect_possible, true);
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(receipt.output.package_saved, false);
  assert.equal(gestures.filter(tid => tid.endsWith(';btnConnect')).length, 1);
});

test('empty custom title is confirmed against the list and reopened wizard', async () => {
  const { run } = xsdFixture({ cards: [{}] });
  const result = await run('update', { connection_id: id(1), settings: { title: '' }, allow_empty_title: true });
  assert.equal(result.label, '');
  assert.equal(result.settings.title, defaultTitle);
  assert.equal(result.settings.label_mode, 'custom');
});

test('empty title requires explicit opt-in before opening Studio', () => {
  const { workspaceContext } = xsdFixture();
  for (const flags of [{}, { allow_empty_title: false }]) {
    assert.throws(() => op().prepare(xsdAction('create', { settings: { title: '' }, ...flags }),
      workspaceContext), /allow_empty_title/);
  }
});

test('unverified Done stays ambiguous after restoring the scenario', async () => {
  const { runReceipt, records, gestures } = xsdFixture({ cards: [{}], mismatchAfterDone: true });
  const result = await runReceipt('update', { connection_id: id(1), settings: { title: 'Applied', comment: 'Expected' } });
  assert.ok(gestures.some(tid => tid.endsWith(';btnDone')));
  assert.equal(records[0].data.Title, 'Applied');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, true);
  assert.equal(result.error?.code, 'XSD_UNCONFIRMED');
  assert.equal(result.status, 'AMBIGUOUS');
});

test('updates use the file picker, row icons and toolbar ordering with a persisted reread', async () => {
  const { run, gestures } = xsdFixture({ saved: true, cards: [{ files: ['a.xsd', 'b.xsd', 'c.xsd'] }] });
  const result = await run('update', { connection_id: id(1), settings: { title: 'Edited', comment: 'Комментарий' },
    file_ops: [
      { op: 'move_up', index: 1 }, { op: 'move_down', index: 1 }, { op: 'remove', index: 1 },
      { op: 'edit', index: 1, path: '/fixture/relative.xsd', path_mode: 'relative' },
      { op: 'add', path: '/fixture/other.txt', path_mode: 'absolute', file_filter: 'all' },
      { op: 'add', path: 'cancelled.xsd', cancel: true },
    ] });
  assert.deepEqual(result.settings, { title: 'Edited', label_mode: 'custom', comment: 'Комментарий',
    files: ['b.xsd', 'relative.xsd', '/fixture/other.txt'], use_base_file_storage_icon: true });
  assert.ok(gestures.some(tid => tid.endsWith(';btnUp')));
  assert.ok(gestures.some(tid => tid.endsWith(';btnDown')));
  const replaced = await run('update', { connection_id: id(1), refresh_title: true,
    settings: { comment: '', files: ['/fixture/other.txt', '%PackageFilePath%/schema.xsd'] } });
  assert.deepEqual(replaced.settings, { title: defaultTitle, label_mode: 'custom', comment: '',
    files: ['/fixture/other.txt', '%PackageFilePath%/schema.xsd'], use_base_file_storage_icon: true });
});

test('a retained file picker can be reopened for create, add and cancel', async () => {
  for (const hidePicker of ['css', 'native']) {
    const { run, wizardOpen } = xsdFixture({ hidePicker });
    const created = await run('create', { settings: { files: ['first.xsd', 'second.xsd'] } });
    assert.deepEqual(created.settings.files, ['/fixture/first.xsd', '/fixture/second.xsd']);
    const target = { connection_id: created.connection_id };
    const added = await run('update', { ...target, file_ops: [{ op: 'add', path: 'third.xsd' }] });
    assert.deepEqual(added.settings.files, ['/fixture/first.xsd', '/fixture/second.xsd', '/fixture/third.xsd']);
    const cancelled = await run('cancel', { ...target, verify_stay_open: true,
      file_ops: [{ op: 'add', path: 'trial.xsd' }] });
    assert.equal(cancelled.cancelled, true);
    assert.deepEqual(cancelled.settings.files, added.settings.files);
    assert.equal(wizardOpen(), false);
  }
});

test('adding two schemas waits for the wizard queue and the closing picker', async () => {
  const { run, gestures } = xsdFixture({ saved: true, hidePicker: 'native', addLock: 480, pickerCloseDelay: 320 });
  const result = await run('create', { settings: { files: ['first.xsd', 'second.xsd'] } });
  assert.deepEqual(result.settings.files, ['first.xsd', 'second.xsd']);
  assert.equal(gestures.filter(tid => tid.endsWith(';btnAdd')).length, 2);
  assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnOpen').length, 2);
});

test('an asynchronously opening picker receives one Add click', async () => {
  const { run, gestures } = xsdFixture({ saved: true, hidePicker: 'css', pickerOpenDelay: 240, pickerCloseDelay: 320 });
  const result = await run('create', { settings: { files: ['first.xsd'] } });
  assert.deepEqual(result.settings.files, ['first.xsd']);
  assert.equal(gestures.filter(tid => tid.endsWith(';btnAdd')).length, 1);
  assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnOpen').length, 1);
});

for (const action of ['create', 'update']) {
  for (const addLock of [5000, 60000]) {
    const releases = addLock === 5000;
    test(`a busy queue ${releases ? 'releases during cleanup of' : 'blocks cleanup of'} ${action}`, async () => {
      const { runReceipt, records, gestures, wizardOpen } = xsdFixture({ saved: true, addLock,
        cards: [{ files: ['original.xsd'] }] });
      const result = await runReceipt(action, {
        ...(action === 'update' ? { connection_id: id(1) } : {}),
        settings: { comment: 'Trial change' },
        file_ops: [{ op: 'add', path: 'first.xsd' }, { op: 'add', path: 'second.xsd' }],
      });
      assert.equal(result.status, releases ? 'NOT_APPLIED' : 'AMBIGUOUS', JSON.stringify({
        status: result.status, cleanup_complete: result.cleanup_complete, wizardOpen: wizardOpen(), cards: records.length,
      }));
      assert.equal(result.error?.code, 'XSD_UNCONFIRMED');
      assert.equal(result.cleanup_complete, releases);
      assert.equal(result.output.package_saved, false);
      assert.equal(wizardOpen(), !releases, action);
      assert.deepEqual(records[0].settings.files, ['original.xsd'], action);
      assert.equal(records.length, !releases && action === 'create' ? 2 : 1);
      assert.equal(gestures.some(tid => tid.endsWith(';btnClose')), releases);
      assert.equal(gestures.filter(tid => tid.endsWith(';btnAdd')).length, 1, action);
      assert.ok(!gestures.some(tid => tid.endsWith(';btnDone')), action);
    });
  }
}

test('a foreign dialog, mask or menu blocks Add and Close while covering the wizard', async () => {
  for (const wizardOverlay of ['x-window', 'x-mask', 'x-menu']) {
    const { run, records, gestures, wizardOpen } = xsdFixture({ wizardOverlay, cards: [{ files: ['original.xsd'] }] });
    await run('update', { connection_id: id(1), file_ops: [{ op: 'add', path: 'blocked.xsd' }] }, 'XSD_UNCONFIRMED');
    assert.equal(gestures.filter(tid => tid.endsWith(';btnAdd')).length, 0, wizardOverlay);
    assert.equal(wizardOpen(), false, wizardOverlay);
    assert.deepEqual(records[0].settings.files, ['original.xsd'], wizardOverlay);
  }
});

test('editing a path submits once for repeated input even with deferred preview', async () => {
  const { run, gestures } = xsdFixture({ delayedPath: 500, saved: true, cards: [{ files: ['first.xsd'] }] });
  const replace = path => run('update', { connection_id: id(1),
    file_ops: [{ op: 'edit', index: 0, path, file_filter: 'all' }] });
  assert.deepEqual((await replace('second.xsd')).settings.files, ['second.xsd']);
  assert.deepEqual((await replace('second.xsd')).settings.files, ['second.xsd']);
  assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnOpen').length, 1);
  const converted = await run('update', { connection_id: id(1), file_ops: [
    { op: 'edit', index: 0, path: '/fixture/third.xsd', path_mode: 'absolute' },
    { op: 'add', path: '/fixture/fourth.xsd', path_mode: 'relative' },
  ] });
  assert.deepEqual(converted.settings.files, ['/fixture/third.xsd', 'fourth.xsd']);
});

for (const [saved, path_mode, directory, variable, allowed] of [
  [false, undefined, '/fixture', 'PackageFilePath', false],
  [true, 'absolute', '/fixture', 'PackageFilePath', false],
  [true, 'relative', '/fixture', 'PackageFilePath', true],
  [true, 'relative', '/fixture/sub', 'PackageFilePath', false],
  [true, 'absolute', '/fixture', 'Var', false],
  [true, 'relative', '/fixture/sub', 'Var', false],
]) {
  test(`expression %${variable}% from ${directory} in ${saved ? path_mode : 'draft'}`, async () => {
    const { run, records, gestures } = xsdFixture({ saved, pickerDirectory: directory });
    const path = '%' + variable + '%/schema.xsd';
    const result = await run('create', { settings: { files: [{ path, ...(path_mode ? { path_mode } : {}) }] } },
      allowed ? undefined : 'XSD_EXPRESSION_UNAVAILABLE');
    if (allowed) {
      assert.deepEqual(result.settings.files, [path]);
      assert.deepEqual((await run('read', { connection_id: result.connection_id })).settings.files, [path]);
    } else {
      assert.equal(records.length, 0);
      assert.ok(!gestures.some(tid => /;(btnOpen|btnDone)$/.test(tid)));
    }
  });
}

for (const [field, pickerController] of [
  ['FFilePath', { FFilePath: '/fixture' }],
  ['FilePath', { get FilePath() { return '/fixture'; } }],
]) {
  test(`XSD-166 and sameFile in mode=1 use the picker Controller.${field}`, async () => {
    const { run, gestures } = xsdFixture({ saved: true, pickerController, pickerInitialName: 'a.xsd',
      cards: [{ files: ['a.xsd'] }] });
    const updated = await run('update', { connection_id: id(1), file_ops: [
      { op: 'edit', index: 0, path: './a.xsd', path_mode: 'relative' },
      { op: 'add', path: '%PackageFilePath%/schema.xsd', path_mode: 'relative' },
    ] });
    assert.deepEqual(updated.settings.files, ['a.xsd', '%PackageFilePath%/schema.xsd']);
    assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnOpen').length, 2);
  });
}

test('explicit picker cancel leaves an unavailable draft expression unapplied', async () => {
  const { run, gestures } = xsdFixture({ cards: [{ files: ['/fixture/a.xsd'] }] });
  const result = await run('update', { connection_id: id(1), file_ops: [
    { op: 'add', path: '%PackageFilePath%/schema.xsd', path_mode: 'relative', cancel: true },
  ] });
  assert.deepEqual(result.settings.files, ['/fixture/a.xsd']);
  assert.ok(gestures.includes('OpenDialogForm;btnCancel'));
  assert.ok(!gestures.includes('OpenDialogForm;btnOpen'));
});

for (const delayedPath of [0, 500]) {
  for (const input of ['file_ops', 'settings.files']) {
    const updatePath = file => input === 'file_ops'
      ? { file_ops: [{ op: 'edit', index: 0, ...file }] }
      : { settings: { files: [file] } };
    const preview = delayedPath ? 'deferred' : 'immediate';

    test(`${input} converts the same schema to an absolute path with ${preview} preview`, async () => {
      const { run } = xsdFixture({ saved: true, delayedPath, cards: [{ files: ['first.xsd'] }] });
      const updated = await run('update', { connection_id: id(1),
        ...updatePath({ path: '/fixture/first.xsd', path_mode: 'absolute' }) });
      assert.deepEqual(updated.settings.files, ['/fixture/first.xsd']);
    });

    test(`${input} accepts the same relative schema with ${preview} preview`, async () => {
      const { run, gestures } = xsdFixture({ saved: true, delayedPath, cards: [{ files: ['a.xsd'] }] });
      const updated = await run('update', { connection_id: id(1),
        ...updatePath({ path: '/fixture/a.xsd', path_mode: 'relative' }) });
      assert.deepEqual(updated.settings.files, ['a.xsd']);
      assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnOpen').length, 1);
    });

    test(`${input} moves a relative schema without renaming it with ${preview} preview`, async () => {
      const { run } = xsdFixture({ saved: true, delayedPath, cards: [{ files: ['a.xsd'] }] });
      const updated = await run('update', { connection_id: id(1),
        ...updatePath({ path: '/fixture/subdir/a.xsd', path_mode: 'relative' }) });
      assert.deepEqual(updated.settings.files, ['subdir/a.xsd']);
    });
  }
}

test('removing files reveals the ID-less icon and scrolls the long list first', async () => {
  const files = Array.from({ length: 14 }, (_, i) => 'schema-' + i + '.xsd');
  const { run, gestures } = xsdFixture({ cards: [{ files }], offscreenFiles: true });
  const updated = await run('update', { connection_id: id(1),
    file_ops: [{ op: 'remove', index: 2 }, { op: 'remove', index: 11 }] });
  assert.deepEqual(updated.settings.files, files.filter((_, i) => i !== 2 && i !== 12));
  assert.equal(gestures.filter(tid => tid === 'remove-icon').length, 2);
});

for (const op of ['edit', 'move_up']) {
  test(op + ' materializes file row 12 before selecting it', async () => {
    const files = Array.from({ length: 14 }, (_, i) => '/fixture/schema-' + i + '.xsd');
    const { run } = xsdFixture({ cards: [{ files }], offscreenFiles: true });
    const path = '/fixture/replacement.xsd';
    const fileOp = op === 'edit' ? { op, index: 12, path } : { op, index: 12 };
    const updated = await run('update', { connection_id: id(1), file_ops: [fileOp] });
    const expected = [...files];
    if (op === 'edit') expected[12] = path;
    if (op === 'move_up') [expected[11], expected[12]] = [expected[12], expected[11]];
    assert.deepEqual(updated.settings.files, expected);
  });
}

for (const removeFault of ['duplicate-icon', 'wrong-cell', 'replace-row']) {
  test('remove refuses ' + removeFault + ' before clicking', async () => {
    const files = ['first.xsd', 'second.xsd'];
    const { run, records, gestures } = xsdFixture({ cards: [{ files }], removeFault });
    await run('update', { connection_id: id(1), file_ops: [{ op: 'remove', index: 1 }] }, 'XSD_UNCONFIRMED');
    assert.deepEqual(records[0].settings.files, files);
    assert.ok(!gestures.includes('remove-icon'));
  });
}

for (const updating of ['list-store', 'list-source', 'file-store', 'file-source']) {
  test('read waits for updating ' + updating, async () => {
    const { run } = xsdFixture({ cards: [{ files: ['a.xsd'] }], saved: true, updating });
    assert.deepEqual((await run('read', { connection_id: id(1) })).settings.files, ['a.xsd']);
  });
}

test('XSD-164 resolves paths from the picker subdirectory and checks the full submitted path', async () => {
  const fixture = { cards: [{ files: ['/fixture/sub/a.xsd'] }], saved: true, delayedPath: 500,
    pickerDirectory: '/fixture/sub' };
  const { run } = xsdFixture(fixture);
  const replace = (run, path, path_mode, code) => run('update', { connection_id: id(1),
    file_ops: [{ op: 'edit', index: 0, path, path_mode }] }, code);
  assert.deepEqual((await replace(run, 'a.xsd', 'relative')).settings.files, ['sub/a.xsd']);
  assert.deepEqual((await replace(run, 'a.xsd', 'absolute')).settings.files, ['/fixture/sub/a.xsd']);
  const wrong = xsdFixture({ ...fixture, wrongSubmittedPath: 'sub/sub/a.xsd' });
  await replace(wrong.run, '/fixture/sub/a.xsd', 'relative', 'XSD_UNCONFIRMED');
  assert.deepEqual(wrong.records[0].settings.files, ['/fixture/sub/a.xsd']);
});

test('XSD-47 submits an equivalent absolute path even when the preview stays unchanged', async () => {
  const files = ['/fixture/sub/a.xsd'];
  const { run, gestures } = xsdFixture({ cards: [{ files }], saved: true, pickerDirectory: '/fixture/sub' });
  const updated = await run('update', { connection_id: id(1),
    file_ops: [{ op: 'edit', index: 0, path: 'a.xsd', path_mode: 'absolute' }] });
  assert.deepEqual(updated.settings.files, files);
  assert.ok(gestures.includes('OpenDialogForm;btnOpen'));
});

for (const [directory, current, expected, delayedPath] of [
  ['/fixture', 'a.xsd', 'a.xsd', 0],
  ['/fixture/sub', 'sub/a.xsd', 'sub/a.xsd', 0],
  ['/fixture', 'sub/a.xsd', 'a.xsd', 1200],
]) {
  test(`XSD-47 relative picker from ${directory} resolves the preview ${current} to ${expected}`, async () => {
    const { run, gestures } = xsdFixture({ saved: true, pickerDirectory: directory, delayedPath,
      pickerInitialName: current, cards: [{ files: [current] }] });
    const result = await run('update', { connection_id: id(1),
      file_ops: [{ op: 'edit', index: 0, path: './a.xsd', path_mode: 'relative' }] });
    assert.deepEqual(result.settings.files, [expected]);
    assert.ok(gestures.includes('OpenDialogForm;btnOpen'));
  });
}

test('XSD-47 waits when a basename resolves to a different directory', async () => {
  const { run } = xsdFixture({ cards: [{ files: ['/fixture/sub/a.xsd'] }], saved: true, delayedPath: 500 });
  const updated = await run('update', { connection_id: id(1),
    file_ops: [{ op: 'edit', index: 0, path: 'a.xsd', path_mode: 'absolute' }] });
  assert.deepEqual(updated.settings.files, ['/fixture/a.xsd']);
});

test('saved-package XSD smoke reads the original paths and exercises both XSD-164 modes', async () => {
  const { runSmoke } = xsdFixture({ saved: true });
  const passed = await smokeXsd('/fixture/sub/a.xsd', '/fixture/b.xsd', { run: runSmoke });
  assert.ok(passed.includes('read-original'));
  assert.ok(passed.includes('xsd-164-relative'));
  assert.ok(passed.includes('xsd-164-absolute'));
  assert.ok(passed.includes('xsd-166-reopen'));
  assert.ok(passed.includes('reset-mixed-labels'));
  assert.ok(passed.includes('partial-connect'));
});

test('draft XSD smoke verifies XSD-161 and preserves files on expression refusal', async () => {
  const { runSmoke } = xsdFixture();
  const passed = await smokeXsd('/fixture/first.xsd', '/fixture/second.xsd', { run: runSmoke });
  assert.ok(passed.includes('xsd-161-relative-disabled'));
  assert.ok(passed.includes('draft-original-files-after-refusal'));
});

test('duplicate uses the raw ErrorMsg text after the picker hides', async () => {
  const { run, gestures } = xsdFixture({ saved: true, cards: [{ files: ['a.xsd'] }],
    hidePicker: 'css', duplicateAfterHide: true });
  await run('update', { connection_id: id(1), file_ops: [{ op: 'add', path: 'a.xsd' }] }, 'XSD_DUPLICATE_PATH');
  assert.ok(gestures.includes('msgbox-42;tlb;ok'));
  assert.ok(!gestures.includes('OpenDialogForm;btnCancel'));
});

test('comment-only update preserves an existing empty custom title', async () => {
  const { run, records } = xsdFixture({ cards: [{ title: '', auto: false }] });
  const updated = await run('update', { connection_id: id(1), settings: { comment: 'Edited' } });
  assert.equal(updated.label, '');
  assert.equal(updated.settings.title, '');
  assert.equal(updated.settings.label_mode, 'custom');
  assert.equal(records[0].settings.comment, 'Edited');
});

test('create with a lost Done reply leaves the applied card in place', async () => {
  const { runReceipt, records, gestures } = xsdFixture({ loseDoneReply: true });
  const result = await runReceipt('create', {});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(records.length, 1);
  assert.ok(!gestures.some(tid => tid.endsWith(';btnDeleteConnection')));
});

test('duplicate add or edit rolls back earlier trial edits and closes both dialogs', async () => {
  const { run, gestures, wizardOpen } = xsdFixture({
    saved: true, cards: [{ files: ['a.xsd', 'b.xsd'] }], hidePicker: 'css',
  });
  for (const duplicate of [{ op: 'add', path: 'a.xsd' }, { op: 'edit', index: 0, path: 'a.xsd' }]) {
    await run('update', { connection_id: id(1), settings: { title: 'trial' },
      file_ops: [{ op: 'move_down', index: 0 }, duplicate] },
    'XSD_DUPLICATE_PATH');
    assert.equal(wizardOpen(), false);
    assert.deepEqual((await run('read', { connection_id: id(1) })).settings.files, ['a.xsd', 'b.xsd']);
  }
  assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnCancel').length, 2);
});

test('mismatched duplicate path is never reused as the requested file', async () => {
  const { runReceipt, gestures, records } = xsdFixture({ saved: true, wrongSubmittedPath: 'c.xsd',
    cards: [{ files: ['a.xsd', 'b.xsd', 'c.xsd'] }] });
  const result = await runReceipt('update', { connection_id: id(1), settings: { files: [{ path: '/fixture/b.xsd' }] } });
  assert.notEqual(result.status, 'SUCCEEDED');
  assert.ok(!gestures.some(tid => tid.endsWith(';btnDone')));
  assert.deepEqual(records[0].settings.files, ['a.xsd', 'b.xsd', 'c.xsd']);
});

test('an unsuccessful pre-Done edit is ambiguous when rollback leaves changed settings', async () => {
  const { runReceipt, gestures } = xsdFixture({ rollbackDrift: true, cards: [{ files: ['/fixture/a.xsd'] }] });
  const result = await runReceipt('update', { connection_id: id(1),
    settings: { comment: 'Trial' }, file_ops: [{ op: 'add', path: '%PackageFilePath%/schema.xsd' }] });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.cleanup_complete, false);
  assert.ok(!gestures.some(tid => tid.endsWith(';btnDone')));
});

test('ordered settings reuse a file identified by the duplicate dialog with deferred preview', async () => {
  const { run, gestures } = xsdFixture({ saved: true, delayedPath: 500, cards: [{ files: ['a.xsd', 'b.xsd'] }] });
  const updated = await run('update', { connection_id: id(1), settings: {
    files: [{ path: '/fixture/b.xsd', path_mode: 'relative' }, 'a.xsd'],
  } });
  assert.deepEqual(updated.settings.files, ['b.xsd', 'a.xsd']);
  assert.equal(gestures.filter(tid => tid === 'OpenDialogForm;btnOpen').length, 1);
  assert.ok(gestures.includes('msgbox-42;tlb;ok'));
});

test('ordered settings reuse the duplicate with the exact spaces in its path', async () => {
  const { run } = xsdFixture({ saved: true, cards: [{ files: ['a.xsd', 'sub dir/b.xsd', 'sub  dir/b.xsd'] }] });
  const updated = await run('update', { connection_id: id(1), settings: {
    files: [{ path: '/fixture/sub  dir/b.xsd', path_mode: 'relative' }, 'a.xsd'],
  } });
  assert.deepEqual(updated.settings.files, ['sub  dir/b.xsd', 'a.xsd']);
});

test('clear all supports No and Yes with rows and also confirms an empty list', async () => {
  const { run, gestures } = xsdFixture({ cards: [{ files: ['a.xsd'] }] });
  const update = confirm => run('update', { connection_id: id(1), file_ops: [{ op: 'clear_all', confirm }] });
  assert.deepEqual((await update(false)).settings.files, ['a.xsd']);
  assert.deepEqual((await update(true)).settings.files, []);
  assert.deepEqual((await update(true)).settings.files, []);
  assert.equal(gestures.filter(tid => tid.endsWith(';colRemoveFile')).length, 3);
});

test('configure and test wait for deferred toolbar updates after selecting a card', async () => {
  const { run } = xsdFixture({ deferredToolbar: true });
  const created = await run('create', {});
  const target = { connection_id: created.connection_id };
  const updated = await run('update', { ...target, file_ops: [{ op: 'clear_all' }] });
  assert.deepEqual(updated.settings.files, []);
  assert.equal((await run('test', target)).test_passed, true);
});

test('from-wizard connect and permitted active configuration use the owned Yes', async () => {
  const { run, gestures, records } = xsdFixture({ cards: [{}], activationDelay: 480, deactivateMasks: 2 });
  assert.equal((await run('connect', { connection_id: id(1), from_wizard: true })).active, true);
  await run('test', { connection_id: id(1) }, 'XSD_TEST_UNAVAILABLE');
  await run('read', { connection_id: id(1) }, 'XSD_ACTIVE_DEACTIVATE_REQUIRED');
  assert.equal(records[0].data.ConnectionStatus, 1);
  assert.equal((await run('read', { connection_id: id(1), allow_deactivate: true })).status, 'off');
  assert.ok(gestures.some(tid => tid.endsWith(';btnExecute')));
  assert.ok(gestures.includes('msgbox-42;tlb;yes'));
});

test('active configuration refuses a third mask from outside the list and tab', async () => {
  const { runReceipt, gestures, records } = xsdFixture({ cards: [{ status: 1 }], deactivateMasks: 3 });
  const result = await runReceipt('read', { connection_id: id(1), allow_deactivate: true });
  assert.notEqual(result.status, 'SUCCEEDED');
  assert.ok(!gestures.some(tid => tid.endsWith(';tlb;yes')));
  assert.equal(records[0].data.ConnectionStatus, 1);
});

for (const action of ['connect', 'disconnect']) {
  test(action + ' refuses an inconsistent pressed state before clicking', async () => {
    const { run, gestures } = xsdFixture({ cards: [{ status: action === 'connect' ? 0 : 1 }], wrongPressed: true });
    await run(action, { connection_id: id(1) }, 'XSD_UNCONFIRMED');
    assert.ok(!gestures.some(tid => tid.endsWith(';btnConnect')));
  });
}

test('test cannot accept an ErrorMsg without a result on its target', async () => {
  const { runReceipt, gestures } = xsdFixture({ cards: [{}], foreignError: true });
  assert.notEqual((await runReceipt('test', { connection_id: id(1) })).status, 'SUCCEEDED');
  assert.ok(!gestures.some(tid => tid.endsWith(';tlb;ok')));
});

test('XSD-72 from-wizard connect can finish with the card still untested and no dialog', async () => {
  const { run, records, gestures } = xsdFixture({ cards: [{ files: ['missing-directory/schema.xsd'] }] });
  const target = { connection_id: id(1), from_wizard: true };
  const result = await run('connect', target);
  assert.equal(result.status, 'untested');
  assert.equal(result.active, false);
  assert.equal(result.diagnostic, undefined);
  assert.deepEqual(result.cards.map(({ status, active }) => ({ status, active })), [{ status: 'untested', active: false }]);
  assert.equal(records[0].data.ConnectionPath, 'missing-directory/schema.xsd');
  assert.ok(gestures.some(tid => tid.endsWith(';btnExecute')));
  assert.ok(!gestures.some(tid => tid.endsWith(';tlb;ok')));
});

test('from-wizard connect restarts the quiet window after a list lock', async () => {
  const { run } = xsdFixture({ cards: [{}], activationDelay: 1000, activationLock: true });
  const result = await run('connect', { connection_id: id(1), from_wizard: true });
  assert.equal(result.status, 'on');
});

test('from-wizard connect reads and dismisses an error dialog', async () => {
  const { run, gestures } = xsdFixture({ cards: [{ files: ['broken.xsd'] }], activationDelay: 480 });
  const result = await run('connect', { connection_id: id(1), from_wizard: true });
  assert.equal(result.status, 'error');
  assert.equal(result.active, false);
  assert.match(result.diagnostic, /строка 10, позиция 3/);
  assert.ok(gestures.includes('msgbox-42;tlb;ok'));
});

test('active configuration requires consent before the click even with the Studio prompt disabled', async () => {
  const { run, runReceipt, gestures, records } = xsdFixture({ cards: [{ status: 1 }], skipDeactivatePrompt: true });
  const target = { connection_id: id(1) };
  const refused = await runReceipt('update', { ...target, settings: { title: 'Edited' } });
  assert.ok(!gestures.some(tid => tid.endsWith(';btnConfigConnection')));
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error?.code, 'XSD_ACTIVE_DEACTIVATE_REQUIRED');
  assert.equal(refused.cleanup_complete, true);
  assert.equal(refused.effect_possible, false);
  assert.equal(records[0].data.ConnectionStatus, 1);
  assert.equal((await run('update', { ...target, allow_deactivate: true, settings: { title: 'Edited' } })).status, 'off');
});

test('batch lifecycle keeps target order, partial errors and non-selected cards', async () => {
  const { run, records } = xsdFixture({ cards: [
    { title: 'one', auto: false }, { title: 'two', files: ['broken.xsd'], auto: false },
    { title: 'neighbor', icon: 'bg-vendor-icon-other' },
  ] });
  const ids = { connection_ids: [id(2), id(1)] };
  const failed = await run('test', ids);
  assert.equal(failed.test_passed, false);
  assert.match(failed.diagnostic, /строка 10, позиция 3, libxml2 3050/);
  assert.doesNotMatch(failed.diagnostic, /fixture|private folder/);
  assert.deepEqual(failed.cards.map(card => card.status), ['error', 'off']);
  assert.equal((await run('test', { connection_id: id(1) })).test_passed, true);
  assert.deepEqual((await run('connect', ids)).cards.map(card => card.status), ['error', 'on']);
  assert.deepEqual((await run('disconnect', ids)).cards.map(card => card.status), ['error', 'off']);
  assert.equal((await run('delete', { ...ids, cancel: true })).deleted, false);
  assert.equal(records.length, 3);
  assert.equal((await run('delete', { ...ids, confirm_delete: true })).deleted, true);
  assert.deepEqual(records.map(record => record.data.Title), ['neighbor']);
});

test('batch reset uses the menu item to generate both labels', async () => {
  const { run } = xsdFixture({ cards: [{ title: 'one', auto: false }, { title: 'two', auto: false }] });
  const result = await run('reset_labels', { connection_ids: [id(2), id(1)] });
  assert.deepEqual(result.cards.map(({ label, generated_title }) => [label, generated_title]),
    [[defaultTitle, true], [defaultTitle, true]]);
});

for (const mixed of [false, true]) {
  test('reset labels closes the singleton CheckItem menu' + (mixed ? ' after filtering the auto card' : ''), async () => {
    const { run, gestures } = xsdFixture({ cards: [{ title: 'manual', auto: false }, {}] });
    const result = await run('reset_labels', { connection_ids: mixed ? [id(2), id(1)] : [id(1)] });
    assert.ok(result.cards.every(card => card.generated_title));
    assert.ok(gestures.includes('mn-6;btnToggleGenerateTitleMode'));
    assert.ok(!gestures.includes('mn-6;mniAutogenerateSelectedTitles'));
  });
}

test('reset waits through a closed menu, list mask and a queued label update', async () => {
  const { run } = xsdFixture({ resetMask: true, cards: [{ title: 'manual', auto: false }, {}] });
  const result = await run('reset_labels', { connection_ids: [id(2), id(1)] });
  assert.ok(result.cards.every(row => row.generated_title && row.label === defaultTitle));
});

test('from-wizard connect waits for activation after one second without a visible lock', async () => {
  const { run } = xsdFixture({ activationDelay: 1000, cards: [{}] });
  assert.equal((await run('connect', { connection_id: id(1), from_wizard: true })).status, 'on');
});

for (const action of ['test', 'connect']) {
  test(action + ' will not dismiss an unrelated ErrorMsg based on an old error status', async () => {
    const { runReceipt, gestures } = xsdFixture({ foreignError: true, cards: [{ status: 3 }] });
    assert.notEqual((await runReceipt(action, { connection_id: id(1) })).status, 'SUCCEEDED');
    assert.ok(!gestures.some(tid => tid.endsWith(';tlb;ok')));
  });
}

test('test cannot report passed for an error card even with a success dialog', async () => {
  const { run } = xsdFixture({ lifecycleResult: 'success-with-error', cards: [{}] });
  assert.equal((await run('test', { connection_id: id(1) })).test_passed, false);
});

test('partial group connect without diagnostics cannot report success', async () => {
  const { runReceipt } = xsdFixture({ lifecycleResult: 'partial', cards: [{ files: ['broken.xsd'] }, {}] });
  assert.notEqual((await runReceipt('connect', { connection_ids: [id(1), id(2)] })).status, 'SUCCEEDED');
});

test('XSD diagnostics redact the whole nested path and the journal strips the saved package path', async () => {
  const { run, journal } = xsdFixture({ saved: true, cards: [{ files: ['broken.xsd'] }] });
  const result = await run('test', { connection_id: id(1) });
  assert.match(result.diagnostic, /строка 10, позиция 3, libxml2 3050: \[путь\], код 404, XSD-001/);
  assert.doesNotMatch(result.diagnostic, /nestedFolder|missingChild/);
  assert.ok(journal.some(event => event.phase === 'studio_op_admitted'));
  assert.doesNotMatch(JSON.stringify(journal), /packagePath|package\.lgp/);
});

test('testing a missing file reads the ErrorMsg body and dismisses the dialog', async () => {
  const { run, gestures, wizardOpen } = xsdFixture({ cards: [{ files: ['missing.xsd'] }] });
  const result = await run('test', { connection_id: id(1) });
  assert.equal(result.test_passed, false);
  assert.match(result.diagnostic, /не найден/);
  assert.ok(gestures.includes('msgbox-42;tlb;ok'));
  assert.equal(wizardOpen(), false);
});

test('batch delete matches the chosen set in both native selection orders', async () => {
  for (const connection_ids of [[id(1), id(2)], [id(2), id(1)]]) {
    const { run, records } = xsdFixture({ nativeSelectionOrder: true, cards: [{ title: 'first' }, { title: 'second' }] });
    const output = await run('delete', { connection_ids, confirm_delete: true });
    assert.equal(output.deleted, true);
    assert.deepEqual(output.cards.map(row => row.connection_id), connection_ids);
    assert.equal(records.length, 0);
  }
});

test('confirmed batch delete refuses direct, component and inheritance references before opening confirmation', async () => {
  const nodes = [
    { data: {}, GetInheritanceInputPort: async () => ({ InputLink: Promise.resolve({
      SourcePort: { Parent: { ParentNode: { Guid: Promise.resolve(id(2)) } } },
    }) }) },
    { data: { SourceNode: { FConnectionNode: { Guid: id(2) } } } },
    { GetData: async () => ({ Component: { reference: { Engine: { ReferencedNode: { Guid: id(2) } } } } }) },
  ];
  for (const node of nodes) {
    const { run, records, gestures } = xsdFixture({ cards: [{}, {}], scenarioNodes: [node] });
    const target = { connection_ids: [id(1), id(2)] };
    await run('delete', { ...target, confirm_delete: true }, 'CONNECTION_HAS_CONSUMERS');
    assert.ok(!gestures.some(tid => tid.endsWith(';btnDeleteConnection')));
    assert.equal((await run('delete', { ...target, cancel: true })).deleted, false);
    assert.equal(records.length, 2);
  }
});

test('delete resolves asynchronous nulls before checking fallback reference and inheritance sources', async () => {
  const parent = { ParentNode: { Guid: Promise.resolve(id(2)) } };
  const port = { GetData: async () => null, data: { InputLink: Promise.resolve({ SourcePort: { Parent: parent } }) } };
  for (const node of [
    { GetData: async () => ({ SourceNode: Promise.resolve(null) }), data: { SourceNode: parent.ParentNode } },
    { GetInheritanceInputPort: async () => null, data: { GetInheritanceInputPort: async () => port } },
    { GetInheritanceInputPort: async () => null, data: {}, GetReferenceInputPort: async () => port },
  ]) {
    const { run, gestures } = xsdFixture({ cards: [{}, {}], scenarioNodes: [node] });
    await run('delete', { connection_id: id(2), confirm_delete: true }, 'CONNECTION_HAS_CONSUMERS');
    assert.ok(!gestures.some(tid => /;(btnDeleteConnection|yes)$/.test(tid)));
  }
});

test('confirmed delete refuses scenarios whose consumers cannot be verified', async () => {
  for (const scenario of [
    { subItems: [{ UnitTreeNode: { WorkflowNode: {} } }] },
    { scenarioNodes: [{ data: { SourceNode: {} } }] },
    { scenarioNodes: [{ data: {}, GetReferenceInputPort: async () => ({ data: { InputLink: {} } }) }] },
    { scenarioNodes: Array.from({ length: 201 }, () => ({ data: {} })) },
  ]) {
    const { run, records, gestures } = xsdFixture({ cards: [{}, {}], ...scenario });
    await run('delete', { connection_ids: [id(2), id(1)], confirm_delete: true }, 'CONNECTION_CONSUMERS_UNVERIFIABLE');
    assert.ok(!gestures.some(tid => tid.endsWith(';btnDeleteConnection')));
    assert.equal(records.length, 2);
  }
});

test('delete refuses a confirmation whose labels are in a different order', async () => {
  const { runReceipt, records, gestures } = xsdFixture({ cards: [{ title: 'first' }, { title: 'second' }],
    wrongDeleteText: true });
  assert.notEqual((await runReceipt('delete', { connection_ids: [id(2), id(1)], confirm_delete: true })).status,
    'SUCCEEDED');
  assert.equal(records.length, 2);
  assert.ok(!gestures.some(tid => tid.endsWith(';tlb;yes')));
});

test('lookups, mode-specific inputs and logging fail closed', async () => {
  const { run, workspaceContext } = xsdFixture({ cards: [{}, {}] });
  await run('read', { label: defaultTitle }, 'CONNECTION_LABEL_AMBIGUOUS');
  await run('read', { connection_id: id(7) }, 'CONNECTION_NOT_FOUND');
  assert.throws(() => op().prepare(xsdAction('test', { connection_id: id(1), settings: {} }), workspaceContext));
  assert.throws(() => op().prepare(xsdAction('connect', { connection_ids: [id(1), '{' + id(1).toUpperCase() + '}'] }), workspaceContext));
  assert.deepEqual(op().redactForLog({ output: { diagnostic: 'private', label: 'private', cards: [{ label: 'private',
    status: 'off' }], settings: { title: 'private', comment: 'private', files: ['private'], label_mode: 'custom' } } }),
  { output: { cards: [{ status: 'off' }], settings: { label_mode: 'custom' } } });
});

test('similar dialog and menu identifiers cannot dispatch a destructive command', async () => {
  for (const foreign of ['menu', 'delete']) {
    const { run, records } = xsdFixture({ cards: [{ title: 'keep', auto: false }], foreign });
    await assert.rejects(run(foreign === 'menu' ? 'reset_labels' : 'delete',
      foreign === 'menu' ? { connection_ids: [id(1)] } : { connection_id: id(1), confirm_delete: true }), /XSD_UNCONFIRMED/);
    assert.deepEqual(records.map(record => record.data.Title), ['keep']);
  }
});

test('existing cards are checked for a network path beyond the first schema before test or activation', async () => {
  const { run, gestures } = xsdFixture({ cards: [{ files: ['safe.xsd', '//server/share/unsafe.xsd'] }] });
  await run('test', { connection_id: id(1) }, 'XSD_EXTERNAL_PATH_BLOCKED');
  await run('connect', { connection_id: id(1) }, 'XSD_EXTERNAL_PATH_BLOCKED');
  assert.ok(!gestures.some(tid => /;btn(?:TestConnection|Connect|Execute)$/.test(tid)));
});

test('create refuses at capacity and removes only its provisional card on a duplicate', async () => {
  const full = xsdFixture({ cards: Array.from({ length: 200 }, () => ({})) });
  await full.run('create', {}, 'CONNECTION_CAPACITY');
  assert.equal(full.records.length, 200);
  const draft = xsdFixture({ cards: [{}] });
  await draft.run('create', { settings: { files: ['a.xsd', 'a.xsd'] } }, 'XSD_DUPLICATE_PATH');
  assert.deepEqual(draft.records.map(record => record.data.Data.Guid), [id(1)]);
});
