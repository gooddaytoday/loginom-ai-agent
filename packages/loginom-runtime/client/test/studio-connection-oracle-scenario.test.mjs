import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const id = suffix => '10000000-0000-4000-8000-' + String(suffix).padStart(12, '0');

function scenarioFixture(kind = 'inherited', {
  missingBase = false, compatibility = true, markerDelay = 240, wizardLoad = 'immediate', liveAuth,
  transitionRace = false, intermediateGuid = null, loadingMask = false, modelFormMask = false,
  closeConfirm = false, modelFormQueueBusy = false, failEarlyCleanup = false,
  rehoverRequired = false, stickyDrag = false, offscreenTarget = false, disableScroll = false,
  stripOutputTidOnDrag = false, parallelConnectionEdge = false,
} = {}) {
  const ui = createStudioFixture();
  const { globals, controller, components, document, workflow, workspaceContext } = ui;
  const baseElementFromPoint = document.elementFromPoint.bind(document);
  document.elementFromPoint = (x, y) => (x >= 0 && x < globals.innerWidth && y >= 0 && y < globals.innerHeight
    ? baseElementFromPoint(x, y) : null);
  const ref = workspaceContext.studioWorkspace.metadata.workflowRef;
  const prefix = ref.prefix;
  const model = controller.FController;
  const handlers = new Map(), clicks = [], fills = [], moves = [], dragEvents = [], scrolledCells = [];
  const cmp = el => components.get(el.id);
  const el = (parent, tid, caption = '', click, className = '') => {
    const node = ui.addElement(parent, 'div', { tid, text: caption, ext: {}, className });
    if (click) handlers.set(node, click);
    return node;
  };
  const formTid = prefix + ';ModelForm';
  const form = el(document.body, formTid);
  model.FView.el.dom = form;
  const canvas = el(form, formTid + ';cmpDiagram');
  canvas.rect = { x: 0, y: 0, width: 1000, height: 800 };
  const toggle = el(form, formTid + ';btnWorkFlow');
  toggle.rect = { x: 500, y: 40, width: 30, height: 20 };
  cmp(toggle).pressed = true;
  const cell = {}, portCells = new Map();
  const node = { FGuid: id(1), FCell: cell, FIconCls: 'bg-vendor-icon-oracleunidacdbconnection' };
  const nodeDrawings = new Map();
  const drawing = el(canvas, formTid + ';Graph;synthetic-inherited');
  drawing.rect = { x: 110, y: 120, width: 70, height: 40 };
  nodeDrawings.set(cell, drawing);
  canvas.scrollLeft = canvas.scrollTop = 0;
  const connection = { FGuid: id(2), FIconCls: node.FIconCls, FCell: {} };
  const graphNodes = kind === 'inherited' ? [node] : [node, connection];
  const port = (owner, name) => {
    const portCell = { id: owner.FGuid + ':' + name };
    const shape = el(canvas, formTid + ';Graph;synthetic-' + owner.FGuid + ';' + name);
    const x = name.startsWith('Output') ? 30 : offscreenTarget && name === 'Input_Connection-0' ? 1500 : 240;
    shape.rect = { x, y: name.includes('_Data') ? 70 : 30, width: 10, height: 10 };
    portCells.set(portCell, shape);
    return { FCell: portCell, parent: owner };
  };
  const output = port(kind === 'inherited' ? node : connection, 'Output_Connection-0');
  const outputShape = portCells.get(output.FCell);
  const savedOutputTid = outputShape.getAttribute('data-tid');
  if (kind === 'inherited') node.FPorts = [{ FCollection: [output] }, { FCollection: [port(node, 'Input_Var-0')] }];
  let importerInput;
  if (kind !== 'inherited') {
    connection.FPorts = [{ FCollection: [output] }];
    importerInput = port(node, 'Input_Connection-0');
    node.FPorts = [{ FCollection: [importerInput] }];
  }
  const siblingConsumer = parallelConnectionEdge ? { FGuid: id(5), FCell: {} } : null;
  let siblingInput;
  if (siblingConsumer) {
    graphNodes.push(siblingConsumer);
    siblingInput = port(siblingConsumer, 'Input_Connection-0');
    portCells.get(siblingInput.FCell).rect = { x: 240, y: 110, width: 10, height: 10 };
    siblingConsumer.FPorts = [{ FCollection: [siblingInput] }];
  }
  const graph = {
    container: canvas, getSelectionCells: () => [cell], getCellAt: () => cell,
    connectionHandler: {
      reset() {
        dragEvents.push('reset');
        this.first = null;
        this.previous = null;
        this.marker = { validState: null };
      },
    },
    scrollCellToVisible: disableScroll ? undefined : targetCell => {
      scrolledCells.push(targetCell);
      const s = portCells.get(targetCell);
      if (s && s.rect.x >= 1000) s.rect.x = 240;
    },
    view: { getState: drawing => ({ shape: { node: portCells.get(drawing) ?? nodeDrawings.get(drawing) } }) },
  };
  const edges = importerInput && ['import', 'sql', 'export'].includes(kind) ? [{
    FGuid: id(3), FSourcePort: output, FTargetPort: importerInput,
    FCell: { source: output.FCell, target: importerInput.FCell },
  }] : [];
  const cache = { [output.FCell.id]: { unrelated: true } };
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: graphNodes }, FLinks: { FCollection: edges },
    FValidatedConnectionsCache: { FCache: cache } };
  const otherEdge = kind === 'unlinked' ? {
    FGuid: id(4), FSourcePort: port(connection, 'Output_Data-0'), FTargetPort: port(node, 'Input_Data-1'),
  } : null;
  if (otherEdge) edges.push(otherEdge);
  const parallelEdge = siblingInput ? {
    FGuid: id(6), FSourcePort: output, FTargetPort: siblingInput,
    FCell: { source: output.FCell, target: siblingInput.FCell },
  } : null;
  if (parallelEdge) edges.push(parallelEdge);
  const setup = el(form, formTid + ';btnSetup', 'Настроить', open);
  setup.rect = { x: 440, y: 40, width: 30, height: 20 };
  const values = {
    DatabasePath: 'SYNTHETIC_TNS', Login: '', LoginPrompt: true, WithoutClient: false, SystemTables: false,
    QuotedObjectNames: true, ClearPoolOnDeactivate: false, SingleConnectionMode: false,
    ConnectionTimeout: 20, BusyTimeout: 0,
  };

  let directBound = false, boundName = '', ignoreErrors = false, advanceWizard, advanceTransition;
  function open() {
    if (missingBase) {
      if (intermediateGuid) controller.Node.data.node = { FGuid: intermediateGuid, ParentNode: workflow };
      const dialog = el(document.body, 'msgbox-1', '', undefined, 'x-message-box');
      const message = el(dialog, 'msgbox-1;cnt;cnt;cmp',
        'При переходе на «synthetic.Настройка» возникла ошибка. У узла «synthetic» не задан компонент');
      const box = Object.assign(cmp(dialog), { cfg: { title: 'Loginom 7.4.2' }, msg: { el: { dom: message } } });
      globals.bg.ext = { errormessage: { ErrorMsg: { FInstance: { FMessageBox: box } } } };
      el(dialog, 'msgbox-1;tlb;ok', 'OK', () => {
        dialog.remove();
        if (intermediateGuid) controller.Node.data.node = workflow;
      });
      return;
    }
    const wTid = prefix + ';WizrdMCF';
    const root = el(document.body, wTid);
    if (modelFormMask) form.classList.add('bg-mask-message');
    else form.style.display = 'none';
    const app = globals.bg.app;
    if (transitionRace) {
      globals.bg.ObjectEqualsCached = (a, b) => a === b || (Boolean(a?.proxyId) && a.proxyId === b?.proxyId);
    }
    const ownerModelNode = transitionRace ? { proxyId: 'oracle-node-1' } : {};
    const wizardModelNode = transitionRace === 'match' ? { proxyId: 'oracle-node-1' }
      : transitionRace === 'conflict' ? { proxyId: 'oracle-node-other' } : ownerModelNode;
    const owner = { FGuid: node.FGuid, ParentNode: workflow, FModelNode: ownerModelNode };
    const wizardNode = Object.assign(new app.WizardTreeNode(), { ParentNode: owner });
    const wizardController = { FModelNode: wizardModelNode, FView: cmp(root) };
    if (intermediateGuid) {
      controller.Node.data.node = { FGuid: intermediateGuid, ParentNode: workflow };
      controller.FController = model;
      advanceTransition = () => {
        controller.Node.data.node = wizardNode;
        if (transitionRace) {
          controller.FController = model;
          advanceTransition = () => {
            controller.FController = wizardController;
            advanceTransition = null;
          };
        } else {
          controller.FController = wizardController;
          advanceTransition = null;
        }
      };
    } else if (transitionRace) {
      controller.Node.data.node = wizardNode;
      controller.FController = model;
      advanceTransition = () => {
        controller.FController = wizardController;
        advanceTransition = null;
      };
    } else {
      controller.Node.data.node = wizardNode;
      controller.FController = wizardController;
    }
    const close = () => {
      advanceWizard = null;
      advanceTransition = null;
      root.remove();
      form.classList.remove('bg-mask-message');
      controller.Node.data.node = workflow;
      controller.FController = model;
      form.style.display = '';
    };
    const requestClose = () => {
      if (!closeConfirm) {
        close();
        return;
      }
      const { mask, dialog, yesButton } = ui.showCloseConfirm(root, { dualMask: true });
      handlers.set(yesButton, () => {
        mask.remove();
        dialog.remove();
        ui.WindowManager.front = null;
        ui.WindowManager.mask = null;
        close();
      });
    };
    el(root, wTid + ';btnClose', 'Закрыть', requestClose);
    if (kind === 'export') {
      const pTid = wTid + ';DBExportParamsWizard';
      const panel = el(root, pTid);
      const control = (name, value) => {
        const element = el(panel, pTid + ';' + name);
        cmp(element).getValue = () => value;
        return element;
      };
      cmp(control('edtConnection', 'SYNTHETIC_TNS')).readOnly = true;
      control('pedRecordCountForCommit;ValueControl', 0);
      const batch = control('pedMaxParamSets;ValueControl', 1000);
      const input = ui.addElement(batch, 'input', { tid: pTid + ';pedMaxParamSets;ValueControl;InputEl' });
      Object.assign(cmp(batch), { inputEl: { dom: input }, minValue: 1, maxValue: 1000000 });
      handlers.set(input, value => { cmp(batch).getValue = () => Number(value); });
      let selectedMode = false, bound = false;
      const radios = Array.from({ length: 6 }, (_, index) => {
        const radio = control('rbgExportType;radiofield' + (index ? '-' + index : ''), false);
        cmp(radio).getValue = () => index === 0 && !selectedMode;
        return cmp(radio);
      });
      const field = pTid + ';pedExportType';
      const toggle = el(panel, field + ';SwitchButton', '', () => { cmp(toggle).pressed = !cmp(toggle).pressed; });
      cmp(toggle).pressed = false;
      const pickerTid = field + ';VariableControl';
      const combo = el(panel, pickerTid);
      const modeRecord = { get: key => key === 'display' ? 'R2_MODE ( 2 )' : 'R2_MODE' };
      let menu;
      Object.assign(cmp(combo), {
        displayField: 'display', getRawValue: () => bound ? modeRecord.get('display') : '',
        getPicker: () => menu ? cmp(menu) : null, getStore: () => ui.makeStore([modeRecord]),
      });
      el(combo, pickerTid + ';trg_picker', '', () => {
        menu = el(root, pickerTid + ';boundlist');
        cmp(combo).isExpanded = true;
        el(menu, pickerTid + ';item-0', modeRecord.get('display'), () => {
          bound = selectedMode = true;
          for (const radio of radios) radio.disabled = true;
          menu.remove();
          menu = null;
          cmp(combo).isExpanded = false;
        }, 'x-boundlist-item');
      });
      return;
    }
    if (kind === 'sql') {
      const pTid = wTid + ';SQLScriptQueryWizard';
      const panel = el(root, pTid);
      const scalar = (name, value) => {
        const control = el(panel, pTid + ';ped' + name + ';ValueControl');
        cmp(control).getValue = () => value;
      };
      const connection = el(panel, pTid + ';edtConnection');
      Object.assign(cmp(connection), { getValue: () => 'SYNTHETIC_TNS', readOnly: true });
      scalar('Timeout', -1);
      scalar('TransactionBlockSize', 0);
      scalar('Run4EachRow', true);
      scalar('SplitQuery', false);
      let draft = ignoreErrors;
      const flag = el(panel, pTid + ';pedSilentActivation;ValueControl');
      cmp(flag).getValue = () => draft;
      el(flag, pTid + ';pedSilentActivation;ValueControl;DisplayEl', '', () => { draft = !draft; });
      el(root, wTid + ';btnDone', 'Готово', () => { ignoreErrors = draft; close(); });
      return;
    }
    if (kind !== 'inherited') {
      const pTid = wTid + ';DBImportWizard';
      const panel = el(root, pTid);
      if (kind === 'missing_import') {
        el(panel, pTid + ';message', 'Нет подключения к базе данных');
        return;
      }
      const input = el(panel, pTid + ';edtConnection');
      const address = liveAuth?.address ?? 'SYNTHETIC_TNS';
      let treeCount = 0, loadedAt = 0;
      Object.assign(cmp(input), { getValue: () => address, readOnly: true });
      el(panel, pTid + ';btnConnect', 'Активировать', () => {
        const prompt = el(document.body, 'DBLoginPromptForm', '', undefined, 'x-window');
        cmp(prompt).$className = 'bg.app.view.DBLoginPromptForm';
        const add = (name, value, readOnly) => {
          const field = el(prompt, 'DBLoginPromptForm;' + name);
          const input = ui.addElement(field, 'input', { tid: 'DBLoginPromptForm;' + name + ';InputEl' });
          input.type = name === 'edtPassword' ? 'password' : 'text';
          input.value = value;
          Object.assign(cmp(field), { getValue: () => input.value, readOnly, inputEl: { dom: input } });
          handlers.set(input, nextValue => { input.value = nextValue; });
          return input;
        };
        add('edtDatabaseTag', 'Oracle', true);
        add('edtDatabasePath', address, true);
        const login = add('edtLogin', liveAuth?.login ?? '', false);
        const password = add('edtPassword', '', false);
        el(prompt, 'DBLoginPromptForm;btnCancel', 'Отмена', () => prompt.remove());
        el(prompt, 'DBLoginPromptForm;btnApply', 'Подключиться', () => {
          assert.ok(liveAuth, 'Unexpected Oracle login');
          assert.equal(login.value, liveAuth.login);
          assert.equal(password.value, liveAuth.password);
          prompt.remove();
          if (liveAuth.reject) {
            const modal = el(document.body, 'msgbox', '', undefined, 'x-message-box');
            const message = liveAuth.details ? 'Ошибка соединения' : 'ORA-01017: ' + liveAuth.password;
            const msg = el(modal, 'msgbox;cnt;cmp', message);
            const box = Object.assign(cmp(modal), { cfg: { title: 'Loginom 7.4.2' }, msg: { el: { dom: msg } } });
            globals.bg.ext = { errormessage: { ErrorMsg: { FInstance: { FMessageBox: box } } } };
            if (liveAuth.details) {
              const detailsTid = liveAuth.detailsTid;
              const panel = el(modal, detailsTid);
              const expand = () => {
                const detail = el(panel, detailsTid + ';pnlDetail');
                el(detail, detailsTid + ';cmpDetailText', liveAuth.details + ': ' + liveAuth.password);
              };
              el(panel, detailsTid + ';btnDetais', 'Технические подробности', expand);
              if (liveAuth.expanded) expand();
            }
            el(modal, 'msgbox;tlb;ok', 'OK', () => modal.remove());
          } else {
            treeCount = 3;
            loadedAt = tick + 320;
          }
        });
      });
      const sql = el(panel, pTid + ';rbSQL');
      cmp(sql).getValue = () => false;
      const tree = el(panel, pTid + ';viewTables');
      cmp(tree).getStore = () => ({
        getCount: () => treeCount,
        isLoading: () => tick < loadedAt,
      });
      const preview = el(panel, pTid + ';btnPreview');
      cmp(preview).disabled = true;
      const timeout = el(panel, pTid + ';pedTimeout;ValueControl');
      const inputTimeout = ui.addElement(timeout, 'input', { tid: pTid + ';pedTimeout;ValueControl;InputEl' });
      let timeoutValue = 0;
      Object.assign(cmp(timeout), { getValue: () => timeoutValue, inputEl: { dom: inputTimeout }, minValue: 0, maxValue: 2073600 });
      handlers.set(inputTimeout, value => { timeoutValue = Math.round(Number(value.replace(',', '.'))); });
      return;
    }
    const loading = wizardLoad === 'staged' || wizardLoad === 'stalled';
    const queue = { IsEmpty: !loading, FLast: loading ? {} : null };
    const modelFormQueue = modelFormQueueBusy ? { IsEmpty: !loading, FLast: loading ? {} : null } : null;
    if (wizardLoad !== 'missing_queue') cmp(root)[Symbol('LockQueue')] = queue;
    if (wizardLoad === 'ambiguous_queue') cmp(root)[Symbol('LockQueue')] = queue;
    if (modelFormQueue) cmp(root)[Symbol('LockQueues')] = { [Symbol('ModelFormQueue')]: modelFormQueue };
    if (loadingMask && loading) root.classList.add('bg-mask-message');
    const draft = { ...values };
    if (loading) Object.assign(draft, { DatabasePath: '', WithoutClient: false, ConnectionTimeout: null, LoginPrompt: false });
    const pTid = wTid + ';OracleUniDACDBConnectionWizard';
    const panel = el(root, pTid);
    const field = (parent, tid, value, options = {}) => {
      const field = el(parent, tid);
      const input = ui.addElement(field, 'input', { tid: tid + ';InputEl' });
      input.value = value;
      input.disabled = options.disabled ?? false;
      input.type = options.password ? 'password' : 'text';
      Object.assign(cmp(field), {
        getValue: options.password ? () => assert.fail('Password read') : () => input.value,
        inputEl: { dom: input },
      });
      handlers.set(input, nextValue => { input.value = nextValue; });
      return input;
    };
    const inputs = {};
    for (const [name, value] of Object.entries(draft)) {
      inputs[name] = field(panel, pTid + ';ped' + name + ';ValueControl', value, { disabled: name === 'LoginPrompt' });
    }
    if (wizardLoad === 'staged') {
      const openedAt = tick;
      advanceWizard = () => {
        const elapsed = tick - openedAt;
        if (elapsed >= 80) inputs.DatabasePath.value = values.DatabasePath;
        if (elapsed >= 160) inputs.WithoutClient.value = values.WithoutClient;
        if (elapsed >= 240) {
          inputs.ConnectionTimeout.value = values.ConnectionTimeout;
          queue.IsEmpty = true;
          if (loadingMask) queue.FLast = null;
        }
        if (elapsed >= 320) {
          inputs.LoginPrompt.value = values.LoginPrompt;
          queue.FLast = null;
          if (modelFormQueue) {
            modelFormQueue.IsEmpty = true;
            modelFormQueue.FLast = null;
          }
          if (loadingMask) root.classList.remove('bg-mask-message');
          advanceWizard = null;
        }
      };
    }
    const directTid = pTid + ';pedWithoutClient';
    const pickerTid = directTid + ';VariableControl';
    let bound = directBound, variable = boundName, expanded;
    const switcher = el(panel, directTid + ';SwitchButton', '', () => {
      bound = !bound;
      cmp(switcher).pressed = bound;
      if (!bound) variable = '';
    });
    cmp(switcher).pressed = bound;
    const combo = el(panel, pickerTid);
    cmp(combo).getRawValue = () => variable ? variable + ' ( true )' : '';
    cmp(combo).getPicker = () => expanded ? cmp(expanded) : null;
    if (failEarlyCleanup) {
      Object.defineProperty(cmp(combo), 'isExpanded', { get() { throw Error('SYNTHETIC_PICKER_CLEANUP_FAILURE'); } });
    }
    const optionRows = [{ data: { name: 'SYNTHETIC_MODE', display: 'SYNTHETIC_MODE ( true )' },
      get(key) { return this.data[key]; } }];
    Object.assign(cmp(combo), { valueField: 'name', displayField: 'display',
      getValue: () => variable, getStore: () => ui.makeStore(optionRows) });
    el(combo, pickerTid + ';trg_picker', '', () => {
      expanded = el(root, pickerTid + ';boundlist');
      cmp(expanded).getStore = cmp(combo).getStore;
      cmp(combo).isExpanded = true;
      el(expanded, pickerTid + ';item-0', 'SYNTHETIC_MODE ( true )', () => {
        variable = 'SYNTHETIC_MODE';
        inputs.WithoutClient.value = true;
        expanded.remove();
        expanded = null;
        cmp(combo).isExpanded = false;
      }, 'x-boundlist-item');
    });
    Object.defineProperty(inputs.ConnectionTimeout, 'disabled', { get: () => !inputs.WithoutClient.value });
    field(panel, pTid + ';pedPassword;ValueControl', '', { password: true, disabled: true });
    field(root, wTid + ';cbxConnectionTitleMode', true);
    field(root, wTid + ';fldLabel', 'Oracle');
    field(root, wTid + ';fldDescription', '');
    el(root, wTid + ';btnDone', 'Готово', () => {
      for (const [name, input] of Object.entries(inputs)) values[name] = input.value;
      directBound = bound;
      boundName = variable;
      close();
    });
  }

  const started = Date.now();
  let tick = started, index = 0, pointer, down, validateAt, markAt;
  const releases = [];
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  globals.innerWidth = 1000;
  globals.innerHeight = 800;
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      advanceTransition?.();
      advanceWizard?.();
      if (validateAt && tick >= validateAt) cache[output.FCell.id][importerInput.FCell.id] = compatibility;
      if (!rehoverRequired && markAt && tick >= markAt && pointer.x === 250) {
        graph.connectionHandler.marker.validState = { cell: importerInput.FCell };
      }
    },
    keyboard: {
      async press(key) {
        dragEvents.push('key:' + key);
      },
    },
    locator(value) {
      const selector = value.replace(/:visible$/, '');
      const query = selector.startsWith('#') ? '[id=' + JSON.stringify(selector.slice(1)) + ']' : selector;
      const locate = () => {
        const node = document.querySelectorAll(query).find(item => item.checkVisibility());
        assert.ok(node, 'A visible Studio control must match ' + selector);
        return node;
      };
      return { click: async options => {
        if (options.trial) return;
        const node = locate();
        clicks.push(node.getAttribute('data-tid'));
        await handlers.get(node)();
      }, fill: async input => {
        const node = locate();
        fills.push(node.getAttribute('data-tid'));
        handlers.get(node)(input);
      }, press: async () => {} };
    },
    mouse: {
      async move(x, y) {
        pointer = { x, y };
        moves.push({ x, y });
        if (stripOutputTidOnDrag && x === 35 && y === 35) delete outputShape.attrs['data-tid'];
        if (down && x === 245 && importerInput) {
          validateAt = tick + 120;
          portCells.get(importerInput.FCell).rect.width = 20;
        }
        if (rehoverRequired) {
          if (down && x === 250 && importerInput && cache[output.FCell.id][importerInput.FCell.id] === true) {
            graph.connectionHandler.marker = { validState: { cell: importerInput.FCell } };
          } else {
            graph.connectionHandler.marker = { validState: null };
          }
        } else {
          if (x === 250) markAt = tick + markerDelay;
          graph.connectionHandler.marker = { validState: null };
        }
      },
      async down() {
        down = pointer;
        if (stripOutputTidOnDrag) delete outputShape.attrs['data-tid'];
        graph.isMouseDown = true;
        graph.connectionHandler.first = pointer;
        graph.connectionHandler.previous = { cell: output.FCell };
      },
      async up() {
        dragEvents.push('up');
        releases.push(pointer);
        if (stripOutputTidOnDrag) outputShape.setAttribute('data-tid', savedOutputTid);
        if (down.x === 35 && pointer.x === 250 && cache[output.FCell.id][importerInput.FCell.id] === true
          && graph.connectionHandler.marker.validState?.cell === importerInput.FCell) {
          const FCell = { source: output.FCell, target: importerInput.FCell };
          const from = portCells.get(output.FCell).getAttribute('data-tid').split(';').at(-2);
          const to = portCells.get(importerInput.FCell).getAttribute('data-tid').split(';').at(-2);
          nodeDrawings.set(FCell, el(canvas, formTid + ';Graph;' + from + '|Output_Connection-0|' + to + '|Input_Connection-0'));
          edges.push({ FGuid: id(3), FSourcePort: output, FTargetPort: importerInput, FCell });
        }
        down = null;
        graph.isMouseDown = false;
        if (!stickyDrag) graph.connectionHandler.first = null;
      },
      async click(_x, _y, options) {
        if (options?.button === 'right') {
          const menu = el(document.body, 'mn', '', undefined, 'x-menu');
          model.FNodeContextMenu = cmp(menu);
          el(menu, 'mn;mniResetConfiguration', 'Восстановить исходную конфигурацию узла', () => {
            values.DatabasePath = 'SYNTHETIC_TNS';
            menu.remove();
          });
          return;
        }
        clicks.push(setup.getAttribute('data-tid'));
        await handlers.get(setup)();
      },
    },
  };
  const runtime = createActionRuntime({ ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page) });
  return { values, clicks, fills, moves, dragEvents, scrolledCells, edges, otherEdge, parallelEdge, outputShape, releases, document, elapsed: () => tick - started, async run(action, args = {}, { expectClean = true, expectClosed = true } = {}) {
    const op = findStudioOp('dock_connection_oracle_scenario');
    assert.ok(op, 'Oracle scenario operation must be registered');
    const result = await runtime.runStudioOp(op, {
      document_id: 'doc-1', workflow_id: 'wf-1', node_id: node.FGuid, action, operation_id: 'oracle-scenario-' + ++index,
      ...args,
    });
    assert.equal(result.cleanup_complete, expectClean, JSON.stringify(result));
    if (expectClosed) {
      assert.equal(controller.Node.data.node, workflow);
      assert.equal(document.querySelectorAll('[data-tid="' + prefix + ';WizrdMCF"]').length, 0);
    }
    assert.ok(!clicks.some(tid => /;(btnSave|btnSaveAs)$/.test(tid)));
    return result;
  } };
}

test('reads an inherited Oracle node by GUID and discards the wizard without revealing its address', async () => {
  const fixture = scenarioFixture();
  const result = await fixture.run('read_inherited', { expect_address: 'SYNTHETIC_TNS' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.address_matched, true);
  assert.equal(result.output.settings.without_client, false);
  assert.equal(result.output.settings.password_editable, false);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_TNS/);
  assert.ok(fixture.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnDone')));
});

test('reads inherited Oracle settings only after the native wizard finishes loading them', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'staged' });
  const address = '127.0.0.1:1/SYNTHETIC_SERVICE';
  Object.assign(fixture.values, { DatabasePath: address, WithoutClient: true, ConnectionTimeout: 27 });
  const result = await fixture.run('read_inherited', { expect_address: address });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual({
    address_matched: result.output.address_matched,
    connection_string_present: result.output.settings.connection_string_present,
    without_client: result.output.settings.without_client,
    connection_timeout: result.output.settings.connection_timeout,
    login_prompt: result.output.settings.login_prompt,
  }, {
    address_matched: true, connection_string_present: true, without_client: true, connection_timeout: 27, login_prompt: true,
  });
  assert.equal(result.output.settings.password_editable, false);
  assert.equal(result.output.settings.editable.login_prompt, false);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_SERVICE/);
  assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnDone')));

  const mismatch = await fixture.run('read_inherited', { expect_address: 'SYNTHETIC_OTHER' });
  assert.equal(mismatch.status, 'SUCCEEDED', JSON.stringify(mismatch));
  assert.equal(mismatch.output.address_matched, false);
  assert.deepEqual(mismatch.output.settings, result.output.settings);
});

test('reads loaded empty OCI settings without an expected address', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'staged' });
  Object.assign(fixture.values, { DatabasePath: '', ConnectionTimeout: null });
  const result = await fixture.run('read_inherited');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(Object.hasOwn(result.output, 'address_matched'), false);
  assert.equal(result.output.settings.connection_string_present, false);
  assert.equal(result.output.settings.without_client, false);
  assert.equal(result.output.settings.connection_timeout, null);
  assert.equal(result.output.settings.login_prompt, true);
});

test('applies a local inherited address override and verifies it by reopening the same node', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'staged' });
  const result = await fixture.run('update_inherited', { address: '127.0.0.1:1:SYNTHETIC_SID' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.address_matched, true);
  assert.equal(result.output.settings.connection_timeout, 20);
  assert.equal(result.output.settings.login_prompt, true);
  assert.equal(result.effect_possible, true);
  assert.equal(fixture.values.DatabasePath, '127.0.0.1:1:SYNTHETIC_SID');
  assert.equal(fixture.clicks.filter(tid => tid.endsWith(';btnSetup')).length, 2);
  assert.equal(fixture.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_SID/);
});

test('closes the inherited wizard without editing if its readiness cannot be proved', async () => {
  for (const wizardLoad of ['stalled', 'missing_queue', 'ambiguous_queue']) {
    const fixture = scenarioFixture('inherited', { wizardLoad });
    const result = await fixture.run('update_inherited', { address: 'SYNTHETIC_OVERRIDE' });
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(fixture.values.DatabasePath, 'SYNTHETIC_TNS');
    assert.deepEqual(fixture.fills, []);
    assert.ok(fixture.clicks.some(tid => tid.endsWith(';btnClose')));
    assert.ok(!fixture.clicks.some(tid => tid.endsWith(';btnDone')));
  }
});

test('inspects an Oracle import consumer only after checking its connection-port edge', async () => {
  const fixture = scenarioFixture('import');
  const result = await fixture.run('inspect_consumer', { consumer_kind: 'import', source_node_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.consumer, {
    connected: true, connection_read_only: true, mode: 'table', timeout: 0,
    tree_count: 0, can_activate: true, can_preview: false,
  });
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_TNS/);
});

test('reports the native missing connection warning before import field selection', async () => {
  const fixture = scenarioFixture('missing_import');
  const result = await fixture.run('inspect_consumer', { consumer_kind: 'import' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.consumer, { connected: false, connection_read_only: true, missing_connection: true });
  assert.ok(!fixture.clicks.some(tid => /;(btnExecute|btnDone|btnConnect|btnPreview)$/.test(tid)));
});

test('applies Ignore Errors at transaction mode zero and reopens the same SQL consumer', async () => {
  const fixture = scenarioFixture('sql');
  const result = await fixture.run('update_consumer', {
    consumer_kind: 'sql', source_node_id: id(2), ignore_errors: true,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.consumer.silent_activation, true);
  assert.equal(result.output.consumer.transaction_block_size, 0);
  assert.equal(fixture.clicks.filter(tid => tid.endsWith(';btnSetup')).length, 2);
  assert.equal(fixture.clicks.filter(tid => tid.endsWith(';btnDone')).length, 1);
  assert.ok(!fixture.clicks.some(tid => /;(btnExecute|btnConnect|btnPreview)$/.test(tid)));
});

test('reads the native rounding and bounds of an import timeout without applying the draft', async () => {
  const fixture = scenarioFixture('import');
  const result = await fixture.run('inspect_consumer', {
    consumer_kind: 'import', source_node_id: id(2), timeout_entry: '1,5',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.consumer.timeout, 2);
  assert.deepEqual(result.output.consumer.timeout_bounds, { min: 0, max: 2073600 });
  assert.ok(!fixture.clicks.some(tid => /;(btnExecute|btnDone|btnPreview)$/.test(tid)));
});

test('reads the edited export batch size and limits without applying or starting export', async () => {
  const fixture = scenarioFixture('export');
  const result = await fixture.run('inspect_consumer', {
    consumer_kind: 'export', source_node_id: id(2), batch_size: 1000000,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.consumer.batch_size, 1000000);
  assert.deepEqual(result.output.consumer.batch_size_bounds, { min: 1, max: 1000000 });
  assert.equal(result.output.consumer.export_mode, 0);
  assert.ok(!fixture.clicks.some(tid => /;(btnExecute|btnDone|btnConnect|btnCreateTable)$/.test(tid)));
});

test('reads an export mode bound to a variable with all six literal choices disabled', async () => {
  const fixture = scenarioFixture('export');
  const result = await fixture.run('inspect_consumer', {
    consumer_kind: 'export', source_node_id: id(2), consumer_variable: 'export_mode', variable_name: 'R2_MODE',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.consumer.variable, { available: true, bound: true, choice_count: 1 });
  assert.equal(result.output.consumer.export_mode, -1);
  assert.equal(result.output.consumer.export_modes_disabled, true);
  assert.ok(!fixture.clicks.some(tid => /;(btnExecute|btnDone|btnConnect|btnCreateTable)$/.test(tid)));
});

test('links the native Oracle output to a consumer and checks the new graph edge', async () => {
  const fixture = scenarioFixture('unlinked');
  const result = await fixture.run('link_consumer', { source_node_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.link_id, id(3));
  assert.equal(result.output.source_node_id, id(2));
  assert.equal(result.effect_possible, true);
  assert.deepEqual(fixture.releases, [{ x: 250, y: 35 }]);
  assert.equal(fixture.edges.length, 2);
  assert.equal(fixture.edges[0], fixture.otherEdge);
  assert.equal(fixture.edges[1].FSourcePort.parent.FGuid, id(2));
  assert.equal(fixture.edges[1].FTargetPort.parent.FGuid, id(1));
});

test('releases a rejected Oracle drag away from the consumer and preserves other edges', async () => {
  const fixture = scenarioFixture('unlinked', { compatibility: false });
  const result = await fixture.run('link_consumer', { source_node_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ORACLE_SCENARIO_LINK_INCOMPATIBLE');
  assert.deepEqual(fixture.releases, [{ x: 35, y: 35 }]);
  assert.deepEqual(fixture.edges, [fixture.otherEdge]);
});

test('releases an expired Oracle drag without a valid target marker even when compatible', async () => {
  const fixture = scenarioFixture('unlinked', { markerDelay: Infinity });
  const result = await fixture.run('link_consumer', { source_node_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.deepEqual(fixture.releases, [{ x: 35, y: 35 }]);
  assert.deepEqual(fixture.edges, [fixture.otherEdge]);
});

test('binds Direct to a variable and verifies the effective mode after reopening, then restores a literal', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'staged' });
  const bound = await fixture.run('bind_direct', { variable_name: 'SYNTHETIC_MODE', expect_direct: true });
  assert.equal(bound.status, 'SUCCEEDED', JSON.stringify(bound));
  assert.equal(bound.output.direct.bound, true);
  assert.equal(bound.output.direct.effective, true);
  assert.equal(fixture.values.WithoutClient, true);
  const literal = await fixture.run('bind_direct', { expect_direct: true });
  assert.equal(literal.status, 'SUCCEEDED', JSON.stringify(literal));
  assert.equal(literal.output.direct.bound, false);
  assert.equal(literal.output.direct.effective, true);
});

test('does not confirm or inspect a Direct binding before the inherited wizard is ready', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'stalled' });
  const literal = await fixture.run('bind_direct', { expect_direct: false });
  assert.equal(literal.status, 'NOT_APPLIED', JSON.stringify(literal));
  assert.equal(literal.effect_possible, false);
  const variables = await fixture.run('inspect_variables', { variable_field: 'without_client' });
  assert.equal(variables.status, 'NOT_APPLIED', JSON.stringify(variables));
  assert.ok(!fixture.clicks.some(tid => /;(SwitchButton|btnDone)$/.test(tid)));
});

test('resets inherited configuration and verifies the expected base address after opening', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'staged' });
  await fixture.run('update_inherited', { address: 'SYNTHETIC_OVERRIDE' });
  const result = await fixture.run('reset_inherited', { expect_address: 'SYNTHETIC_TNS' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.address_matched, true);
  assert.equal(fixture.values.DatabasePath, 'SYNTHETIC_TNS');
  assert.equal(result.effect_possible, true);
});

test('reports an unverified reset as ambiguous when the inherited wizard never finishes loading', async () => {
  const fixture = scenarioFixture('inherited', { wizardLoad: 'stalled' });
  fixture.values.DatabasePath = 'SYNTHETIC_OVERRIDE';
  const result = await fixture.run('reset_inherited', { expect_address: '' });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(fixture.values.DatabasePath, 'SYNTHETIC_TNS');
  assert.equal(fixture.clicks.filter(tid => tid.endsWith(';mniResetConfiguration')).length, 1);
  assert.ok(fixture.clicks.some(tid => tid.endsWith(';btnClose')));
});

test('cancels the synthetic import activation and verifies that the field tree is still empty', async () => {
  const fixture = scenarioFixture('import');
  const result = await fixture.run('inspect_consumer', {
    consumer_kind: 'import', source_node_id: id(2), import_view: 'activate_cancel',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.consumer.prompt_cancelled, true);
  assert.equal(result.output.consumer.tree_count, 0);
  assert.equal(result.output.consumer.can_activate, true);
  assert.ok(fixture.clicks.includes('DBLoginPromptForm;btnCancel'));
  assert.ok(!fixture.clicks.includes('DBLoginPromptForm;btnApply'));
});

test('live Oracle import waits for table loading and dismisses a database refusal', async t => {
  const env = 'LOGINOM_ORACLE_SECRET_IMPORT_FIXTURE';
  const password = 'synthetic-import-prompt';
  process.env[env] = password;
  t.after(() => { delete process.env[env]; });
  const address = 'oracle.example.test:1521/FREEPDB1';
  const login = 'synthetic-import-login';
  for (const [refusal, expanded, detailsTid = 'DetailPanel'] of [
    [null], ['visible'], ['ORA-01017'], ['ORA-12541', false, 'DetailPanel-1'], ['ORA-01017', true, 'DetailPanel-1'],
  ]) {
    const reject = Boolean(refusal);
    const details = refusal === 'visible' ? null : refusal;
    const fixture = scenarioFixture('import', { liveAuth: { address, login, password, reject, details, detailsTid, expanded } });
    const result = await fixture.run('inspect_consumer', {
      consumer_kind: 'import', source_node_id: id(2), import_view: 'activate_live',
      prompt_auth: { action: 'submit', password_ref: { env } },
    });
    assert.equal(result.status, reject ? 'NOT_APPLIED' : 'SUCCEEDED', JSON.stringify(result));
    assert.ok(fixture.clicks.includes('DBLoginPromptForm;btnApply'));
    assert.ok(fixture.clicks.some(tid => tid.endsWith(';btnClose')));
    assert.ok(!fixture.clicks.includes('DBLoginPromptForm;btnCancel'));
    if (reject) {
      assert.equal(result.error.code, 'ORACLE_SCENARIO_IMPORT_ACTIVATION_FAILED');
      assert.deepEqual(fixture.clicks.filter(tid => /;(btnDetais|ok)$/.test(tid)), details && !expanded
        ? [detailsTid + ';btnDetais', 'msgbox;tlb;ok'] : ['msgbox;tlb;ok']);
    } else {
      assert.ok(fixture.elapsed() >= 320);
      assert.equal(result.output.consumer.live_verified, true);
      assert.equal(result.output.consumer.tree_count, 3);
      assert.equal(result.output.package_saved, false);
    }
    for (const privateValue of [env, password, address, login]) {
      assert.ok(!JSON.stringify(result).includes(privateValue));
    }
  }
});

test('rejects credentials embedded in an Oracle import login before opening the wizard', async () => {
  const fixture = scenarioFixture('import');
  await assert.rejects(() => fixture.run('inspect_consumer', {
    consumer_kind: 'import', source_node_id: id(2), import_view: 'activate_live',
    prompt_auth: {
      action: 'submit', login: 'password=fixture', password_ref: { env: 'LOGINOM_ORACLE_SECRET_IMPORT_VALIDATE' },
    },
  }), { message: 'Use an Oracle login without embedded credentials' });
  assert.deepEqual(fixture.clicks, []);
});

test('returns to the canvas after the native error for a missing inherited base', async () => {
  const fixture = scenarioFixture('inherited', { missingBase: true });
  const result = await fixture.run('read_inherited');
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ORACLE_SCENARIO_BASE_MISSING');
  assert.ok(fixture.clicks.includes('msgbox-1;tlb;ok'));
  assert.doesNotMatch(JSON.stringify(result), /synthetic.Настройка/);
});

test('waits through WizardTreeNode transition race and compares FModelNode via ObjectEqualsCached', async () => {
  const matching = scenarioFixture('inherited', { wizardLoad: 'staged', transitionRace: 'match', closeConfirm: true });
  const ok = await matching.run('read_inherited', { expect_address: 'SYNTHETIC_TNS' });
  assert.equal(ok.status, 'SUCCEEDED', JSON.stringify(ok));
  assert.equal(ok.output.address_matched, true);
  for (const phase of ['graph', 'open:setup', 'open:wizard', 'open:ready', 'snapshot', 'close:btnClose', 'close:confirm', 'graph:after']) {
    assert.ok(ok.trace.includes(phase), `Expected trace phase ${phase} in ${JSON.stringify(ok.trace)}`);
  }

  const conflict = scenarioFixture('inherited', { wizardLoad: 'immediate', transitionRace: 'conflict' });
  const rejected = await conflict.run('read_inherited', {}, { expectClean: false, expectClosed: false });
  assert.equal(rejected.status, 'AMBIGUOUS', JSON.stringify(rejected));
  assert.equal(rejected.error.code, 'ORACLE_SCENARIO_UNCONFIRMED');
  assert.equal(rejected.cleanup_complete, false);
  assert.ok(!conflict.clicks.some(tid => /;(btnClose|btnDone)$/.test(tid)));
});

test('normalizes uppercase braced active.FGuid during intermediate node transitions', async () => {
  const braced = '{' + id(1).toUpperCase() + '}';
  const fixture = scenarioFixture('inherited', { intermediateGuid: braced, wizardLoad: 'staged' });
  const result = await fixture.run('read_inherited', { expect_address: 'SYNTHETIC_TNS' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.address_matched, true);

  const missing = scenarioFixture('inherited', { missingBase: true, intermediateGuid: braced });
  const missingResult = await missing.run('read_inherited');
  assert.equal(missingResult.status, 'NOT_APPLIED', JSON.stringify(missingResult));
  assert.equal(missingResult.error.code, 'ORACLE_SCENARIO_BASE_MISSING');
  assert.ok(missing.clicks.includes('msgbox-1;tlb;ok'));
});

test('waits for .bg-mask-message to clear before reading and closes WizrdMCF through confirm when stalled', async () => {
  const staged = scenarioFixture('inherited', {
    wizardLoad: 'staged', loadingMask: true, modelFormQueueBusy: true, closeConfirm: true,
  });
  const loaded = await staged.run('read_inherited', { expect_address: 'SYNTHETIC_TNS' });
  assert.equal(loaded.status, 'SUCCEEDED', JSON.stringify(loaded));
  assert.equal(loaded.output.settings.login_prompt, true);
  assert.ok(staged.elapsed() >= 320, `Expected wait past loading mask, got ${staged.elapsed()}ms`);
  assert.ok(staged.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(staged.clicks.includes('msgbox;tlb;yes'));

  const stalled = scenarioFixture('inherited', {
    wizardLoad: 'stalled', loadingMask: true, modelFormMask: true, closeConfirm: true,
  });
  const failed = await stalled.run('read_inherited', { expect_address: 'SYNTHETIC_TNS' });
  assert.equal(failed.status, 'NOT_APPLIED', JSON.stringify(failed));
  assert.equal(failed.cleanup_complete, true);
  assert.ok(stalled.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(stalled.clicks.includes('msgbox;tlb;yes'));
  for (const phase of ['cleanup:wizard', 'close:btnClose', 'close:confirm']) {
    assert.ok(failed.trace.includes(phase), `Expected trace phase ${phase} in ${JSON.stringify(failed.trace)}`);
  }
});

test('isolates early finally failures so WizrdMCF still closes back to the workflow', async () => {
  const fixture = scenarioFixture('inherited', {
    wizardLoad: 'stalled', failEarlyCleanup: true, closeConfirm: true,
  });
  const result = await fixture.run('read_inherited', { expect_address: 'SYNTHETIC_TNS' }, { expectClean: false });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.ok(fixture.clicks.some(tid => tid.endsWith(';btnClose')));
  assert.ok(fixture.clicks.includes('msgbox;tlb;yes'));
  assert.ok(result.trace.includes('cleanup:wizard'));
});

test('records static phase trace without leaking private Oracle values', async () => {
  const address = 'oracle.example.test:1521/PRIVATE_SVC';
  const fixture = scenarioFixture('inherited', { wizardLoad: 'staged' });
  fixture.values.DatabasePath = address;
  const ok = await fixture.run('read_inherited', { expect_address: address });
  assert.equal(ok.status, 'SUCCEEDED', JSON.stringify(ok));
  assert.ok(Array.isArray(ok.trace) && ok.trace.length > 0);
  assert.ok(ok.trace.every(entry => typeof entry === 'string' && /^[a-z]+(?::[a-zA-Z]+)?$/.test(entry)));
  assert.ok(!JSON.stringify(ok.trace).includes('PRIVATE_SVC'));
  assert.ok(!JSON.stringify(ok.trace).includes('oracle.example.test'));

  const stalled = scenarioFixture('inherited', { wizardLoad: 'stalled', closeConfirm: true });
  stalled.values.DatabasePath = address;
  const fail = await stalled.run('read_inherited', { expect_address: address });
  assert.equal(fail.status, 'NOT_APPLIED', JSON.stringify(fail));
  assert.ok(Array.isArray(fail.trace) && fail.trace.length > 0);
  assert.ok(!JSON.stringify(fail.trace).includes('PRIVATE_SVC'));
  assert.ok(!JSON.stringify(fail.trace).includes('oracle.example.test'));
});

test('rehover triggers valid target marker after async compatibility cache fill', async () => {
  const fixture = scenarioFixture('unlinked', { rehoverRequired: true });
  const result = await fixture.run('link_consumer', { source_node_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.link_id, id(3));
  assert.equal(fixture.edges.length, 2);
  const shiftIndex = fixture.moves.findIndex(m => m.x === 251 && m.y === 35);
  assert.ok(shiftIndex >= 0, `Expected rehover micro-shift in ${JSON.stringify(fixture.moves)}`);
  assert.deepEqual(fixture.moves[shiftIndex + 1], { x: 250, y: 35 });
});

test('resets a failed sticky drag with Escape and cancelDrag before mouse.up', async () => {
  const fixture = scenarioFixture('unlinked', { markerDelay: Infinity, stickyDrag: true });
  const result = await fixture.run('link_consumer', { source_node_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(result.error.code, 'ORACLE_SCENARIO_UNAVAILABLE');
  assert.equal(result.error.message, 'ORACLE_SCENARIO_UNAVAILABLE (link:drop)');
  const escapeIdx = fixture.dragEvents.indexOf('key:Escape');
  const resetIdx = fixture.dragEvents.indexOf('reset');
  const upIdx = fixture.dragEvents.indexOf('up');
  assert.ok(escapeIdx >= 0 && resetIdx >= 0 && upIdx >= 0, `Expected Escape, reset, up in ${JSON.stringify(fixture.dragEvents)}`);
  assert.ok(escapeIdx < upIdx && resetIdx < upIdx, `Expected Escape and reset before up in ${JSON.stringify(fixture.dragEvents)}`);
  assert.deepEqual(fixture.releases, [{ x: 35, y: 35 }]);
  assert.deepEqual(fixture.edges, [fixture.otherEdge]);
});

test('scrolls offscreen ports into view and reports static phase tags in error.message without leaking private data', async () => {
  const scrolled = scenarioFixture('unlinked', { offscreenTarget: true });
  const ok = await scrolled.run('link_consumer', { source_node_id: id(2) });
  assert.equal(ok.status, 'SUCCEEDED', JSON.stringify(ok));
  assert.equal(ok.cleanup_complete, true);
  assert.equal(ok.output.link_id, id(3));
  assert.ok(scrolled.scrolledCells.length > 0);

  const noScroll = scenarioFixture('unlinked', { offscreenTarget: true, disableScroll: true });
  const pointsFail = await noScroll.run('link_consumer', { source_node_id: id(2) });
  assert.equal(pointsFail.status, 'NOT_APPLIED', JSON.stringify(pointsFail));
  assert.equal(pointsFail.error.message, 'ORACLE_SCENARIO_UNAVAILABLE (link:points)');

  const incompatible = scenarioFixture('unlinked', { compatibility: false });
  const incompatFail = await incompatible.run('link_consumer', { source_node_id: id(2) });
  assert.equal(incompatFail.status, 'NOT_APPLIED', JSON.stringify(incompatFail));
  assert.equal(incompatFail.error.code, 'ORACLE_SCENARIO_LINK_INCOMPATIBLE');
  assert.equal(incompatFail.error.message, 'ORACLE_SCENARIO_LINK_INCOMPATIBLE (link:drop)');

  const stalled = scenarioFixture('inherited', { wizardLoad: 'stalled', closeConfirm: true });
  stalled.values.DatabasePath = 'oracle.example.test:1521/PRIVATE_PHASE_SVC';
  const stalledFail = await stalled.run('read_inherited', { expect_address: 'oracle.example.test:1521/PRIVATE_PHASE_SVC' });
  assert.equal(stalledFail.status, 'NOT_APPLIED', JSON.stringify(stalledFail));
  assert.equal(stalledFail.error.message, 'ORACLE_SCENARIO_UNAVAILABLE (open:wizard)');
  assert.ok(!JSON.stringify(stalledFail).includes('PRIVATE_PHASE_SVC'));
  assert.ok(!JSON.stringify(stalledFail).includes('oracle.example.test'));
});

test('verifies link_consumer ports natively when Studio strips Output_Connection-0 data-tid during drag', async () => {
  const fixture = scenarioFixture('unlinked', { stripOutputTidOnDrag: true, parallelConnectionEdge: true });
  const result = await fixture.run('link_consumer', { source_node_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.link_id, id(3));
  assert.equal(result.output.source_node_id, id(2));
  assert.equal(fixture.edges.length, 3);
  assert.equal(fixture.edges[0], fixture.otherEdge);
  assert.equal(fixture.edges[1], fixture.parallelEdge);
  assert.equal(fixture.edges[2].FSourcePort.parent.FGuid, id(2));
  assert.equal(fixture.edges[2].FTargetPort.parent.FGuid, id(1));
  assert.ok(fixture.outputShape.getAttribute('data-tid')?.endsWith(';Output_Connection-0'));

  const rejected = scenarioFixture('unlinked', {
    stripOutputTidOnDrag: true, parallelConnectionEdge: true, compatibility: false,
  });
  const fail = await rejected.run('link_consumer', { source_node_id: id(2) });
  assert.equal(fail.status, 'NOT_APPLIED', JSON.stringify(fail));
  assert.equal(fail.cleanup_complete, true);
  assert.equal(fail.effect_possible, false);
  assert.equal(fail.error.code, 'ORACLE_SCENARIO_LINK_INCOMPATIBLE');
  assert.equal(fail.error.message, 'ORACLE_SCENARIO_LINK_INCOMPATIBLE (link:drop)');
  assert.deepEqual(rejected.edges, [rejected.otherEdge, rejected.parallelEdge]);
  assert.ok(rejected.outputShape.getAttribute('data-tid')?.endsWith(';Output_Connection-0'));
});
