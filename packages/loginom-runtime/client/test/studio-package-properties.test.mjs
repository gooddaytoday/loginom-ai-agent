import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import {
  isValidPackageName,
  isValidPackageVersion,
} from '../lib/studio-ops/package-properties.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const toolName = 'dock_package_properties';
const studioLocalePrompt = [
  'Применение новой локали',
  'После смены локали сравнение строк может работать по-другому.',
  'Вы действительно хотите изменить локаль?',
  'Изменить',
  'Отмена',
].join('\n');

function breadcrumbs(f, pkgLabel = 'Draft_1') {
  const names = ['Server', 'Packages', pkgLabel, 'Scenario', 'Сценарий'];
  const nodes = names.map((label, i) => {
    const tid = `${f.prefix};cnrNaviMode;b.s_${names.slice(0, i + 1).join('>')}`;
    const el = f.addElement(f.document.body, 'div', { tid, text: label });
    return { el, tid, label };
  });
  const metadata = f.workspaceContext.studioWorkspace.metadata;
  const workflowRef = {
    workflow_id: 'wf-1',
    prefix: f.prefix,
    tab_tid: f.tab.getAttribute('data-tid'),
    navigation_path: nodes.map(({ tid, label }) => ({ tid, label })),
  };
  metadata.workflowRef = workflowRef;
  metadata.workspacePreparation.state.workflow_ref = workflowRef;
  const update = (nextPkgLabel) => {
    const updatedNames = ['Server', 'Packages', nextPkgLabel, 'Scenario', 'Сценарий'];
    nodes.forEach((entry, i) => {
      const tid = `${f.prefix};cnrNaviMode;b.s_${updatedNames.slice(0, i + 1).join('>')}`;
      entry.el.setAttribute('data-tid', tid);
      entry.el.textContent = updatedNames[i];
      entry.tid = tid;
      entry.label = updatedNames[i];
    });
  };
  return { nodes, update };
}

function createPackagePropertiesFixture({
  readOnly = false,
  initial = {},
  nameDisabled = false,
  applyDisabled = readOnly,
  checkboxDisabled = {},
  invalidOnBlur = {},
  confirmLocale = false,
  confirmPromptText = 'Изменение локали пакета может изменить интерпретацию данных. Продолжить?',
  studioLocaleDialog = false,
  onLocalePrompt = null,
  alwaysConfirmPrompt = false,
  confirmDelayMaskMs = 0,
  applyError = null,
  deactivateInputReadOnly = true,
  localeInputReadOnly = true,
  deactivationModesOverride = null,
  deactivationSelectValue = undefined,
  breadcrumbMode = 'full',
  onModalOpen = null,
  packagePath = null,
  packageRef = null,
  transportLoss = null,
  publish = true,
} = {}) {
  const f = createStudioFixture({ readOnly, packagePath });
  const scope = runInNewContext('globalThis', { ...f.globals, setTimeout, Date });
  f.page.evaluate = async (expr) => structuredClone(await scope.eval(expr));
  const prefix = f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const model = f.controller.FController;
  const canvas = f.addElement(f.document.body, 'div', { tid: `${prefix};ModelForm;cmpDiagram` });
  model.FDiagram = { FmxGraph: { container: canvas } };
  const packagesNode = {};
  f.pkg.ParentNode = packagesNode;
  const state = {
    name: 'Draft_1',
    version: '1.0.0',
    locale: 'ru_RU',
    deactivate_upstream_on_completion: 0,
    binary_cmp_uniq_values: false,
    use_base_package_file_storage: true,
    markdown_enabled: true,
    ...initial,
  };
  f.pkg.DisplayName = state.name;
  const crumbs = breadcrumbs({ ...f, prefix }, state.name);
  if (packageRef) {
    f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.package_ref = {
      ...packageRef,
    };
  }

  const packagesRoot = f.addElement(f.document.body, 'div', { tid: `${prefix};PackagesListForm` });
  packagesRoot.style.display = 'none';
  const views = new Map([
    [f.workflow, model],
    [packagesNode, { FView: { el: { dom: packagesRoot } } }],
  ]);
  const nav = [];
  f.controller.FMapStore = { GetNodeByRef: (node) => (views.has(node) ? { data: { node } } : null) };
  f.controller.DoShowNode = async (record) => {
    const current = f.controller.FController.FView.el.dom;
    if (current !== f.document.body) current.style.display = 'none';
    canvas.style.display = 'none';
    const node = record.data.node;
    nav.push(node);
    f.controller.Node = record;
    f.controller.FController = views.get(node);
    f.controller.FController.FView.el.dom.style.display = '';
    if (f.controller.FController === model) canvas.style.display = '';
  };

  const makeButton = (root, tid, fn, text = '', disabled = false) => {
    const el = f.addElement(root, 'button', {
      tid,
      text,
      className: disabled ? 'x-btn-disabled' : '',
      ext: { disabled, isDisabled: () => disabled },
    });
    el.disabled = disabled;
    el.click = fn;
    return el;
  };

  const records = [{ data: { Name: state.name, PackageNode: f.pkg } }];
  let selected = [];
  const rowNodes = new Map();
  const grid = f.addElement(packagesRoot, 'div', {
    tid: `${prefix};PackagesListForm;grdPackagesList`,
    ext: {
      getStore: () => f.makeStore(records, { loaded: true, loadCount: 1 }),
      getSelectionModel: () => ({ getSelection: () => selected }),
      getNode: (record) => rowNodes.get(record),
    },
  });
  let rowEl;
  const renderRow = () => {
    rowEl?.remove();
    rowNodes.clear();
    records[0] = { data: { Name: state.name, PackageNode: f.pkg } };
    rowEl = f.addElement(grid, 'div');
    rowNodes.set(records[0], rowEl);
    makeButton(rowEl, `colName_${state.name}`, () => {
      selected = [records[0]];
    }, state.name);
  };
  renderRow();

  const locales = [
    { Name: '', DisplayText: 'Не задана (Russian (Russia))', text: 'Не задана (Russian (Russia))', Value: '' },
    { Name: 'root', DisplayText: 'Инвариантная', text: 'Инвариантная', Value: 'root' },
    { Name: 'ru_RU', DisplayText: 'Russian (Russia)', text: 'Russian (Russia)', Value: 'ru_RU' },
    { Name: 'en_US', DisplayText: 'English (United States)', text: 'English (United States)', Value: 'en_US' },
  ];
  const deactivationModes = deactivationModesOverride ?? [
    { Value: 0, text: 'Как задано на сервере' },
    { Value: 1, text: 'Включено' },
    { Value: 2, text: 'Выключено' },
  ];

  const events = {
    opens: 0,
    applies: 0,
    cancels: 0,
    checkboxClicks: [],
    msgboxActions: [],
    closedDialogs: [],
    blurred: [],
  };
  const flags = {
    readOnly,
    applyDisabled,
    nameDisabled,
    checkboxDisabled: { ...checkboxDisabled },
    confirmLocale,
    confirmPromptText,
    alwaysConfirmPrompt,
    confirmDelayMaskMs,
    applyError,
    deactivationSelectValue,
    breadcrumbMode,
  };

  const hiddenMsgbox = studioLocaleDialog
    ? f.addElement(f.document.body, 'div', {
        tid: 'msgbox',
        className: 'x-window x-message-box x-hidden-offsets',
      })
    : null;
  if (hiddenMsgbox) {
    hiddenMsgbox.style.display = 'none';
    hiddenMsgbox.rect.x = -10000;
    f.addElement(hiddenMsgbox, 'div', { tid: 'msgbox;cnt;cnt;cmp', text: 'Предыдущее сообщение' });
  }

  makeButton(packagesRoot, 'btnEdit', () => {
    events.opens++;
    const draft = { ...state };
    const modal = f.addElement(f.document.body, 'div', {
      tid: 'PackageForm',
      className: 'x-window',
      ext: { modal: true },
    });

    const addTextField = (tid, fieldKey, disabledFlag) => {
      const inputDom = f.addElement(modal, 'input', { tid: `${tid};InputEl` });
      inputDom.readOnly = disabledFlag;
      let valid = true;
      const cmp = {
        readOnly: disabledFlag,
        disabled: disabledFlag,
        isDisabled: () => disabledFlag,
        inputEl: { dom: inputDom },
        getValue: () => draft[fieldKey],
        setValue: (v) => {
          draft[fieldKey] = v;
        },
        validate: () => {
          valid = !(invalidOnBlur[fieldKey]?.(draft[fieldKey]));
          if (!valid) {
            fieldEl.classList.add('x-form-invalid-field');
            inputDom.classList.add('x-form-invalid-field');
          } else {
            fieldEl.classList.remove('x-form-invalid-field');
            inputDom.classList.remove('x-form-invalid-field');
          }
          return valid;
        },
        fireEvent: (name) => {
          if (name === 'blur') {
            events.blurred.push(fieldKey);
            cmp.validate();
          }
        },
        isValid: () => valid,
      };
      const fieldEl = f.addElement(modal, 'div', {
        tid,
        ext: cmp,
      });
      cmp.el = { dom: fieldEl };
      fieldEl.appendChild(inputDom);
    };

    const addComboField = (tid, fieldKey, rowsData, { valueField, displayField, inputReadOnly }) => {
      const disabledFlag = flags.readOnly;
      const inputDom = f.addElement(modal, 'input', { tid: `${tid};InputEl` });
      inputDom.readOnly = inputReadOnly;
      const cmp = {
        readOnly: disabledFlag,
        disabled: disabledFlag,
        isDisabled: () => disabledFlag,
        inputEl: { dom: inputDom },
        valueField,
        displayField,
        getStore: () => f.makeStore(rowsData.map((data) => ({ data, get: (k) => data[k] })), { loaded: true, loadCount: 1 }),
        getValue: () => draft[fieldKey],
        getRawValue: () => {
          const hit = rowsData.find((item) => item[valueField] === draft[fieldKey]);
          return hit ? hit[displayField] : '';
        },
        select: (record) => {
          if (fieldKey === 'deactivate_upstream_on_completion' && flags.deactivationSelectValue !== undefined) {
            draft[fieldKey] = flags.deactivationSelectValue;
            return;
          }
          draft[fieldKey] = record.data[valueField];
        },
        fireEvent: (event, self, record) => {
          assert.equal(event, 'select');
          if (fieldKey === 'deactivate_upstream_on_completion' && flags.deactivationSelectValue !== undefined) {
            return;
          }
          assert.equal(self.getValue(), record.data[valueField]);
        },
        setValue: (v) => {
          draft[fieldKey] = v;
        },
      };
      const fieldEl = f.addElement(modal, 'div', { tid, ext: cmp });
      cmp.el = { dom: fieldEl };
      fieldEl.appendChild(inputDom);
    };

    const addCheckbox = (tid, fieldKey) => {
      const defaultDisabled = fieldKey === 'markdown_enabled' ? false : flags.readOnly;
      const disabledFlag = Object.hasOwn(flags.checkboxDisabled, fieldKey)
        ? flags.checkboxDisabled[fieldKey]
        : defaultDisabled;
      const cmp = {
        readOnly: disabledFlag,
        disabled: disabledFlag,
        isDisabled: () => disabledFlag,
        getValue: () => draft[fieldKey],
        setValue: (v) => {
          draft[fieldKey] = Boolean(v);
        },
      };
      const fieldEl = f.addElement(modal, 'div', { tid, ext: cmp });
      cmp.el = { dom: fieldEl };
      const toggle = () => {
        events.checkboxClicks.push(fieldKey);
        draft[fieldKey] = !draft[fieldKey];
      };
      const displayEl = f.addElement(fieldEl, 'span', { tid: `${tid};DisplayEl` });
      displayEl.click = toggle;
      const inputEl = f.addElement(fieldEl, 'input', { tid: `${tid};InputEl` });
      inputEl.disabled = disabledFlag;
      inputEl.click = toggle;
      cmp.inputEl = { dom: inputEl };
    };

    addTextField('edtName', 'name', flags.nameDisabled || flags.readOnly);
    addTextField('edtVersion', 'version', flags.readOnly);
    addComboField('cbxLocale', 'locale', locales, {
      valueField: 'Name',
      displayField: 'DisplayText',
      inputReadOnly: localeInputReadOnly,
    });
    addComboField('cbxDeactivateUpstreamOnCompletion', 'deactivate_upstream_on_completion', deactivationModes, {
      valueField: 'Value',
      displayField: 'text',
      inputReadOnly: deactivateInputReadOnly,
    });
    addCheckbox('chbBinaryCmpUniqValues', 'binary_cmp_uniq_values');
    addCheckbox('chbUseBasePackageFileStorage', 'use_base_package_file_storage');
    addCheckbox('chbMarkdownEnabled', 'markdown_enabled');

    const commit = () => {
      const prevName = state.name;
      Object.assign(state, draft);
      f.pkg.DisplayName = state.name;
      if (state.name !== prevName) {
        if (flags.breadcrumbMode === 'truncated' || flags.breadcrumbMode === 'delayed') {
          const shortNames = ['Server', 'Packages', state.name];
          crumbs.nodes.slice(0, 3).forEach((entry, i) => {
            const tid = `${prefix};cnrNaviMode;b.s_${shortNames.slice(0, i + 1).join('>')}`;
            entry.el.setAttribute('data-tid', tid);
            entry.el.textContent = shortNames[i];
            entry.tid = tid;
            entry.label = shortNames[i];
          });
          crumbs.nodes.slice(3).forEach((entry) => {
            entry.el.setAttribute('data-tid', `${prefix};hidden_${entry.label}`);
          });
          if (flags.breadcrumbMode === 'delayed') {
            setTimeout(() => crumbs.update(state.name), 60);
          }
        } else if (flags.breadcrumbMode === 'mismatch-parent') {
          const badNames = ['Server', 'OtherRoot', state.name, 'Scenario', 'Сценарий'];
          crumbs.nodes.forEach((entry, i) => {
            const tid = `${prefix};cnrNaviMode;b.s_${badNames.slice(0, i + 1).join('>')}`;
            entry.el.setAttribute('data-tid', tid);
            entry.el.textContent = badNames[i];
            entry.tid = tid;
            entry.label = badNames[i];
          });
        } else if (flags.breadcrumbMode === 'mismatch-tail') {
          const badNames = ['Server', 'Packages', state.name, 'OtherModule', 'Сценарий'];
          crumbs.nodes.forEach((entry, i) => {
            const tid = `${prefix};cnrNaviMode;b.s_${badNames.slice(0, i + 1).join('>')}`;
            entry.el.setAttribute('data-tid', tid);
            entry.el.textContent = badNames[i];
            entry.tid = tid;
            entry.label = badNames[i];
          });
        } else {
          crumbs.update(state.name);
        }
      }
      modal.remove();
      packagesRoot.className = 'bg-mask-message';
      setTimeout(() => {
        renderRow();
        selected = [];
        packagesRoot.className = '';
      }, 60);
    };

    if (onModalOpen) onModalOpen(modal, events.opens, f);

    makeButton(modal, 'btnCancel', () => {
      events.cancels++;
      events.closedDialogs.push('PackageForm');
      modal.remove();
    }, 'Отмена', false);

    makeButton(modal, 'btnApply', () => {
      events.applies++;
      if (flags.applyError) {
        const msg = f.addElement(f.document.body, 'div', {
          tid: 'msgbox',
          className: 'x-window x-message-box',
          attrs: { role: 'dialog', 'aria-modal': 'true' },
          ext: { $className: 'Ext.window.MessageBox', modal: true },
        });
        f.addElement(msg, 'div', { tid: 'msgbox;cnt;cnt;cmp', text: flags.applyError });
        makeButton(msg, 'msgbox;tlb;ok', () => {
          events.msgboxActions.push('ok-error');
          msg.remove();
        }, 'OK', false);
        return;
      }
      if (flags.alwaysConfirmPrompt || (flags.confirmLocale && draft.locale !== state.locale)) {
        if (hiddenMsgbox) hiddenMsgbox.style.display = '';
        const dimmer = studioLocaleDialog
          ? f.addElement(modal, 'div', { className: 'bg-mask-message' })
          : null;
        const msg = f.addElement(f.document.body, 'div', {
          tid: studioLocaleDialog ? null : 'msgbox',
          text: studioLocaleDialog ? studioLocalePrompt : '',
          className: 'x-window x-message-box',
          attrs: { role: 'dialog', 'aria-modal': 'true' },
          ext: { $className: 'Ext.window.MessageBox', modal: true },
        });
        if (!studioLocaleDialog) {
          f.addElement(msg, 'div', { tid: 'msgbox;cnt;cnt;cmp', text: flags.confirmPromptText });
        }
        const closePrompt = () => {
          events.closedDialogs.push('msgbox');
          if (studioLocaleDialog) msg.classList.add('x-hidden-offsets');
          else msg.remove();
          dimmer?.remove();
        };
        const okBtn = makeButton(msg, 'msgbox;tlb;ok', () => {
          events.msgboxActions.push('confirm-locale');
          closePrompt();
          commit();
        }, studioLocaleDialog ? 'Изменить' : 'OK', flags.confirmDelayMaskMs > 0);
        const cancelBtn = makeButton(msg, 'msgbox;tlb;cancel', () => {
          events.msgboxActions.push('cancel-locale');
          closePrompt();
        }, 'Отмена', flags.confirmDelayMaskMs > 0);
        if (flags.confirmDelayMaskMs > 0) {
          const mask = f.addElement(f.document.body, 'div', {
            className: 'x-mask-msg',
            text: 'Подождите...',
          });
          setTimeout(() => {
            mask.remove();
            for (const btn of [okBtn, cancelBtn]) {
              btn.disabled = false;
              btn.classList.remove('x-btn-disabled');
              const cmp = f.components.get(btn.id);
              if (cmp) {
                cmp.disabled = false;
                cmp.isDisabled = () => false;
              }
            }
          }, flags.confirmDelayMaskMs);
        }
        onLocalePrompt?.(modal);
        return;
      }
      commit();
    }, 'Применить', flags.applyDisabled);
  });

  let lostOnce = false;
  const execute = async (code) => {
    const result = await runInNewContext(code, { Date, Set, Map, JSON, Promise, setTimeout })(f.page);
    if (transportLoss === 'after_mutate' && !lostOnce && !code.includes('"verifyOnly":true')) {
      lostOnce = true;
      throw Error('transport disconnected');
    }
    if (transportLoss === 'before_mutate' && !lostOnce && !code.includes('"verifyOnly":true')) {
      lostOnce = true;
      throw Error('transport disconnected');
    }
    return result;
  };
  const published = [];
  if (publish) {
    Object.assign(f.workspaceContext.studioWorkspace, {
      remember: (entry) => published.push(entry),
      save: async () => {},
    });
  }
  const runtime = createActionRuntime({
    pinned: { actions: new Map(), selectors: new Map() },
    execute,
    ...f.workspaceContext,
  });
  const op = findStudioOp(toolName);
  const run = (fields, operationId = `pkg-props-${events.opens}-${events.applies}-${Math.random().toString(36).slice(2, 6)}`) => {
    assert.ok(op, 'dock_package_properties must be registered');
    return runtime.runStudioOp(op, {
      operation_id: operationId,
      document_id: 'doc-1',
      workflow_id: 'wf-1',
      ...fields,
    });
  };
  return { ...f, prefix, nav, state, events, flags, crumbs, published, runtime, op, run, packagesNode };
}

test('registration, MCP budgets, and admission guards', async () => {
  const op = findStudioOp(toolName);
  assert.ok(op, 'dock_package_properties should be registered in STUDIO_OPS');
  assert.equal(op.action.action_key, 'studio.package.properties');
  assert.equal(op.enabled({ userProfile: true }), true);
  assert.equal(op.enabled({ userProfile: false }), false);
  assert.notEqual(op.mutates_package, false);
  assert.equal(op.connectionGuard, 'in-receipt');
  assert.equal(typeof op.verifyCode, 'function');
  assert.ok(op.tool.description.length <= 500);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema)) <= 20_000);
  assert.ok(Buffer.byteLength(JSON.stringify(op.action.output_schema)) <= 20_000);

  const ro = createStudioFixture({ readOnly: true });
  const base = { operation_id: 'op-1', document_id: 'doc-1', workflow_id: 'wf-1' };
  assert.equal(op.prepare({ ...base, action: 'read' }, ro.workspaceContext).browserTask.writable, false);

  const rw = createStudioFixture({ readOnly: false });
  assert.throws(() => op.prepare({ ...base, action: 'set' }, rw.workspaceContext), /PACKAGE_PROPERTIES_REQUIRED/);
  assert.throws(
    () => op.prepare({ ...base, action: 'set', markdown_enabled: false, confirm_locale_change: true }, rw.workspaceContext),
    /PACKAGE_PROPERTIES_LOCALE_REQUIRED/,
  );

  const f = createPackagePropertiesFixture();
  for (const fields of [{ markdown_enabled: false }, { apply: false }, { confirm_locale_change: false }]) {
    await assert.rejects(f.run({ action: 'read', ...fields }), /PACKAGE_PROPERTIES_READ_FIELDS/);
  }
  assert.equal(f.nav.length, 0);
});

test('set on a prepared read-only package returns a typed refusal before accessing the Studio page', async () => {
  const ro = createPackagePropertiesFixture({ readOnly: true });
  let pageEvaluations = 0;
  ro.page.evaluate = async () => {
    pageEvaluations++;
    throw Error('Read-only refusal must not evaluate the Studio page');
  };
  for (const [field, value] of [
    ['markdown_enabled', false],
    ['name', 'bad name'],
    ['version', '1.2'],
  ]) {
    const request = {
      operation_id: `read-only-${field}`,
      document_id: 'doc-1',
      workflow_id: 'wf-1',
      action: 'set',
      [field]: value,
    };
    const result = await ro.runtime.runStudioOp(ro.op, request);
    assert.equal(result.status, 'NOT_APPLIED', field);
    assert.equal(result.error.code, 'PACKAGE_PROPERTIES_READ_ONLY', field);
    assert.equal(result.effect_possible, false, field);
    assert.equal(result.cleanup_complete, true, field);
    assert.equal(ro.op.prepare(request, ro.workspaceContext).browserTask.refusal, 'PACKAGE_PROPERTIES_READ_ONLY');
  }
  assert.equal(pageEvaluations, 0);
  assert.equal(ro.nav.length, 0);
});

test('set requires a matching prepared scenario and a known package access mode', () => {
  const ro = createPackagePropertiesFixture({ readOnly: true });
  const request = {
    operation_id: 'read-only-guard',
    document_id: 'doc-1',
    workflow_id: 'wf-1',
    action: 'set',
    markdown_enabled: false,
  };
  for (const override of [{ document_id: 'doc-other' }, { workflow_id: 'wf-other' }]) {
    assert.throws(
      () => ro.op.prepare({ ...request, ...override }, ro.workspaceContext),
      /matching (writable )?prepared Studio scenario/,
    );
  }
  const state = ro.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  delete state.package_ref;
  assert.throws(() => ro.op.prepare(request, ro.workspaceContext), /matching writable prepared Studio scenario/);
});

test('PKGM-107,110,111,112 pure name and SemVer validators and preflight refusals', async () => {
  for (const good of ['Draft_3', 'Пакет_1', '123', 'A_b_9']) {
    assert.equal(isValidPackageName(good), true, `expected valid name: ${good}`);
  }
  for (const bad of ['', '   ', 'Draft 3', 'Draft-3']) {
    assert.equal(isValidPackageName(bad), false, `expected invalid name: ${JSON.stringify(bad)}`);
  }
  for (const good of ['1.0.0', '2.1.0', '1.0.0-beta.1', '1.0.0+build.123', '1.0.0-rc.1+build.42']) {
    assert.equal(isValidPackageVersion(good), true, `expected valid version: ${good}`);
  }
  for (const bad of ['', '1.2', '01.2.3', '1.2.3-', '1.2.3+', '^1.0.0', '1.2.3.4', '-1.2.3', '1.2.3-01']) {
    assert.equal(isValidPackageVersion(bad), false, `expected invalid version: ${JSON.stringify(bad)}`);
  }

  const f = createPackagePropertiesFixture();
  for (const badName of ['bad name', 'a-b', '']) {
    const res = await f.run({ action: 'set', name: badName });
    assert.equal(res.status, 'NOT_APPLIED', JSON.stringify(res));
    assert.equal(res.error.code, 'PACKAGE_PROPERTIES_INVALID_NAME');
    assert.equal(res.effect_possible, false);
    assert.equal(res.cleanup_complete, true);
  }
  for (const badVer of ['1.2', '01.2.3', '^1.0.0', '1.2.3.4', '-1.2.3', '']) {
    const res = await f.run({ action: 'set', version: badVer });
    assert.equal(res.status, 'NOT_APPLIED', JSON.stringify(res));
    assert.equal(res.error.code, 'PACKAGE_PROPERTIES_INVALID_VERSION');
    assert.equal(res.effect_possible, false);
    assert.equal(res.cleanup_complete, true);
  }
  assert.equal(f.nav.length, 0);
});

test('PKGM-106 draft cancel validates controls and restores original values', async () => {
  const f = createPackagePropertiesFixture();
  const res = await f.run({
    action: 'set',
    name: 'Draft_3',
    version: '2.1.0',
    markdown_enabled: false,
    apply: false,
  });
  assert.equal(res.status, 'SUCCEEDED', JSON.stringify(res));
  assert.equal(res.output.applied, false);
  assert.equal(res.output.cancelled, true);
  assert.equal(res.output.draft_validated, true);
  assert.equal(res.output.package_saved, false);
  assert.equal(res.effect_possible, false);
  assert.equal(res.output.properties.name, 'Draft_1');
  assert.equal(res.output.properties.version, '1.0.0');
  assert.equal(res.output.properties.markdown_enabled, true);
  assert.equal(f.state.name, 'Draft_1');
  assert.equal(f.state.version, '1.0.0');
  assert.equal(f.state.markdown_enabled, true);
  assert.equal(f.events.opens, 2);
  assert.equal(f.events.cancels, 2);
  assert.deepEqual(f.nav, [f.packagesNode, f.workflow]);
});

test('PKGM-106 draft apply updates name, version, markdown, breadcrumbs and supports replay', async () => {
  const f = createPackagePropertiesFixture();
  const res = await f.run(
    { action: 'set', name: 'Draft_3', version: '2.1.0', markdown_enabled: false },
    'rename-draft-1',
  );
  assert.equal(res.status, 'SUCCEEDED', JSON.stringify(res));
  assert.equal(res.output.applied, true);
  assert.equal(res.output.cancelled, false);
  assert.equal(res.output.package_saved, false);
  assert.equal(res.effect_possible, true);
  assert.equal(res.output.properties.name, 'Draft_3');
  assert.equal(res.output.properties.version, '2.1.0');
  assert.equal(res.output.properties.markdown_enabled, false);
  assert.equal(res.output.workflow_ref.navigation_path[2].label, 'Draft_3');
  assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef.navigation_path[2].label, 'Draft_3');
  assert.equal(
    f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path[2].label,
    'Draft_3',
  );
  assert.equal(f.published.length, 1);
  assert.equal(f.events.opens, 2);

  const replay = await f.run(
    { action: 'set', name: 'Draft_3', version: '2.1.0', markdown_enabled: false },
    'rename-draft-1',
  );
  assert.equal(replay.status, 'SUCCEEDED');
  assert.equal(f.events.opens, 2);
});

test('PKGM-107 saved package refuses disabled edtName and ExtJS blur validation errors', async () => {
  const saved = createPackagePropertiesFixture({ nameDisabled: true });
  const roRes = await saved.run({ action: 'set', name: 'NewName' });
  assert.equal(roRes.status, 'NOT_APPLIED', JSON.stringify(roRes));
  assert.equal(roRes.error.code, 'PACKAGE_PROPERTIES_FIELD_READONLY');
  assert.equal(roRes.effect_possible, false);
  assert.equal(roRes.cleanup_complete, true);
  assert.deepEqual(saved.nav, [saved.packagesNode, saved.workflow]);

  const invalidName = createPackagePropertiesFixture({
    invalidOnBlur: { name: (v) => v === 'RejectedName' },
  });
  const errName = await invalidName.run({ action: 'set', name: 'RejectedName' });
  assert.equal(errName.status, 'NOT_APPLIED', JSON.stringify(errName));
  assert.equal(errName.error.code, 'PACKAGE_PROPERTIES_FIELD_INVALID');
  assert.equal(errName.effect_possible, false);
  assert.equal(errName.cleanup_complete, true);

  const invalidVer = createPackagePropertiesFixture({
    invalidOnBlur: { version: (v) => v === '9.9.9' },
  });
  const errVer = await invalidVer.run({ action: 'set', version: '9.9.9' });
  assert.equal(errVer.status, 'NOT_APPLIED', JSON.stringify(errVer));
  assert.equal(errVer.error.code, 'PACKAGE_PROPERTIES_FIELD_INVALID');
  assert.equal(errVer.effect_possible, false);
  assert.equal(errVer.cleanup_complete, true);
});

test('PKGM-110,111 sets standard, prerelease, and build-metadata SemVer versions', async () => {
  const f = createPackagePropertiesFixture();
  for (const version of ['2.1.0', '1.0.0-beta.1', '1.0.0+build.123']) {
    const beforeOpens = f.events.opens;
    const res = await f.run({ action: 'set', version });
    assert.equal(res.status, 'SUCCEEDED', JSON.stringify(res));
    assert.equal(res.output.applied, true);
    assert.equal(res.effect_possible, true);
    assert.equal(res.output.properties.version, version);
    assert.equal(f.events.opens - beforeOpens, 2);
  }
});

test('PKGM-116 locale change confirmation supports cancel, confirm, empty, and root locales', async () => {
  const f = createPackagePropertiesFixture({
    initial: { locale: 'en_US' },
    confirmLocale: true,
  });
  const cancelled = await f.run({
    action: 'set',
    locale: 'ru_RU',
    confirm_locale_change: false,
  });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.equal(cancelled.output.applied, false);
  assert.equal(cancelled.output.cancelled, true);
  assert.equal(cancelled.output.confirmation_prompted, true);
  assert.ok(cancelled.output.confirmation_text.length > 0);
  assert.equal(cancelled.effect_possible, false);
  assert.equal(cancelled.output.properties.locale, 'en_US');
  assert.equal(f.state.locale, 'en_US');
  assert.deepEqual(f.events.msgboxActions, ['cancel-locale']);

  const confirmed = await f.run({
    action: 'set',
    locale: 'ru_RU',
    confirm_locale_change: true,
  });
  assert.equal(confirmed.status, 'SUCCEEDED', JSON.stringify(confirmed));
  assert.equal(confirmed.output.applied, true);
  assert.equal(confirmed.output.cancelled, false);
  assert.equal(confirmed.output.confirmation_prompted, true);
  assert.ok(confirmed.output.confirmation_text.length > 0);
  assert.equal(confirmed.effect_possible, true);
  assert.equal(confirmed.output.properties.locale, 'ru_RU');
  assert.equal(f.state.locale, 'ru_RU');

  const noConfirm = createPackagePropertiesFixture({ initial: { locale: 'ru_RU' } });
  const emptyLoc = await noConfirm.run({ action: 'set', locale: '' });
  assert.equal(emptyLoc.status, 'SUCCEEDED', JSON.stringify(emptyLoc));
  assert.equal(emptyLoc.output.properties.locale, '');
  const rootLoc = await noConfirm.run({ action: 'set', locale: 'root' });
  assert.equal(rootLoc.status, 'SUCCEEDED', JSON.stringify(rootLoc));
  assert.equal(rootLoc.output.properties.locale, 'root');
});

for (const confirm of [false, true]) {
  test(`PKGM-116 Studio 7.4.2 locale dialog without root data-tid (confirm=${confirm})`, async () => {
    const f = createPackagePropertiesFixture({
      initial: { locale: 'en_US' },
      packagePath: '/test/LocaleTest.lgp',
      nameDisabled: true,
      confirmLocale: true,
      studioLocaleDialog: true,
    });
    const result = await f.run({ action: 'set', locale: 'ru_RU', confirm_locale_change: confirm });
    const expectedLocale = confirm ? 'ru_RU' : 'en_US';
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.applied, confirm);
    assert.equal(result.output.cancelled, !confirm);
    assert.equal(result.output.confirmation_prompted, true);
    assert.equal(result.output.confirmation_text, studioLocalePrompt.replaceAll('\n', ' '));
    assert.equal(result.effect_possible, confirm);
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.output.package_saved, false);
    assert.equal(result.output.properties.locale, expectedLocale);
    assert.equal(f.state.locale, expectedLocale);
    assert.deepEqual(f.events.msgboxActions, [confirm ? 'confirm-locale' : 'cancel-locale']);
  });
}

test('PKGM-116 Studio 7.4.2 recovery cancels the locale dialog before closing PackageForm', async () => {
  const f = createPackagePropertiesFixture({
    initial: { locale: 'en_US' },
    packagePath: '/test/LocaleTest.lgp',
    nameDisabled: true,
    confirmLocale: true,
    studioLocaleDialog: true,
    onLocalePrompt(modal) {
      // The topmost popup can precede PackageForm in DOM order.
      modal.parentElement.appendChild(modal);
      throw Error('Apply failed after opening the locale dialog');
    },
  });
  const result = await f.run({ action: 'set', locale: 'ru_RU', confirm_locale_change: true });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true, JSON.stringify(result));
  assert.deepEqual(f.events.msgboxActions, ['cancel-locale']);
  assert.deepEqual(f.events.closedDialogs, ['msgbox', 'PackageForm']);
  assert.equal(f.state.locale, 'en_US');
  assert.equal(f.nav.at(-1), f.workflow);
});

test('PKGM-124 sets cbxDeactivateUpstreamOnCompletion modes 1, 2, 0 despite readOnly inputEl', async () => {
  const f = createPackagePropertiesFixture({ deactivateInputReadOnly: true });
  for (const mode of [1, 2, 0]) {
    const res = await f.run({ action: 'set', deactivate_upstream_on_completion: mode });
    assert.equal(res.status, 'SUCCEEDED', JSON.stringify(res));
    assert.equal(res.output.disabled.deactivate_upstream_on_completion, false);
    assert.equal(res.output.properties.deactivate_upstream_on_completion, mode);
    assert.equal(f.state.deactivate_upstream_on_completion, mode);
  }
});

test('PKGM-128,129,132,136 toggles checkboxes via DisplayEl and guards read-only E216/E8002 state', async () => {
  const f = createPackagePropertiesFixture();
  for (const [field, seq] of [
    ['binary_cmp_uniq_values', [true, false]],
    ['use_base_package_file_storage', [false, true]],
    ['markdown_enabled', [false, true]],
  ]) {
    for (const value of seq) {
      const res = await f.run({ action: 'set', [field]: value });
      assert.equal(res.status, 'SUCCEEDED', JSON.stringify(res));
      assert.equal(res.output.properties[field], value);
      assert.equal(f.state[field], value);
    }
  }
  assert.ok(f.events.checkboxClicks.length >= 6);

  // E216/E8002 read-only read reports markdown checkbox enabled while apply and binary_cmp are disabled.
  const ro = createPackagePropertiesFixture({ readOnly: true });
  const readRes = await ro.run({ action: 'read' });
  assert.equal(readRes.status, 'SUCCEEDED', JSON.stringify(readRes));
  assert.equal(readRes.output.read_only, true);
  assert.equal(readRes.output.apply_disabled, true);
  assert.equal(readRes.output.disabled.binary_cmp_uniq_values, true);
  assert.equal(readRes.output.disabled.markdown_enabled, false);
  assert.equal(readRes.effect_possible, false);

  // Read-only flip between admission and browser execution refuses before touching chbMarkdownEnabled.
  const flipped = createPackagePropertiesFixture({ readOnly: false });
  flipped.pkg.ReadOnly = true;
  flipped.flags.readOnly = true;
  flipped.flags.applyDisabled = true;
  const flipRes = await flipped.run({ action: 'set', markdown_enabled: false });
  assert.equal(flipRes.status, 'NOT_APPLIED', JSON.stringify(flipRes));
  assert.equal(flipRes.error.code, 'PACKAGE_PROPERTIES_READ_ONLY');
  assert.equal(flipRes.effect_possible, false);
  assert.equal(flipRes.cleanup_complete, true);
  assert.equal(flipped.events.checkboxClicks.length, 0);
  assert.equal(flipped.state.markdown_enabled, true);
});

test('error msgbox, transport loss verifyCode, and validateReceipt tamper checks', async () => {
  const errFixture = createPackagePropertiesFixture({ applyError: 'Недопустимые свойства пакета' });
  const errRes = await errFixture.run({ action: 'set', version: '2.0.0' });
  assert.equal(errRes.status, 'NOT_APPLIED', JSON.stringify(errRes));
  assert.equal(errRes.error.code, 'PACKAGE_PROPERTIES_APPLY_REJECTED');
  assert.equal(errRes.effect_possible, false);
  assert.equal(errRes.cleanup_complete, true);
  assert.deepEqual(errFixture.events.msgboxActions, ['ok-error']);
  assert.equal(errFixture.state.version, '1.0.0');

  // Verify receipt recovery after transport loss (after mutation succeeded in browser).
  const op = findStudioOp(toolName);
  const fAfter = createPackagePropertiesFixture({ transportLoss: 'after_mutate' });
  const ambig = await fAfter.run({ action: 'set', version: '2.2.0' }, 'lost-after-1');
  assert.equal(ambig.status, 'AMBIGUOUS', JSON.stringify(ambig));
  const task = {
    ...op.prepare(
      { operation_id: 'lost-after-1', document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '2.2.0' },
      fAfter.workspaceContext,
    ).browserTask,
    operationId: 'lost-after-1',
    deadline: Date.now() + 10_000,
  };
  const recovered = await runInNewContext(op.verifyCode(task), {
    Date,
    Set,
    Map,
    JSON,
    Promise,
    setTimeout,
  })(fAfter.page);
  assert.equal(recovered.status, 'SUCCEEDED', JSON.stringify(recovered));
  assert.equal(recovered.output.properties.version, '2.2.0');

  // Verify pre-mutation recovery settles NOT_APPLIED and restores the scenario canvas.
  const fBefore = createPackagePropertiesFixture();
  const beforeTask = {
    ...op.prepare(
      { operation_id: 'lost-before-1', document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '2.3.0' },
      fBefore.workspaceContext,
    ).browserTask,
    operationId: 'lost-before-1',
    deadline: Date.now() + 10_000,
  };
  const prepEntry = {
    context: {
      prep: fBefore.prep,
      app: fBefore.globals.bg.app,
      prepare: fBefore.prepReceipt,
      owner: fBefore.prepReceipt.stepSession,
      main: fBefore.main,
      conn: fBefore.prepReceipt.stepSession.connection,
      pkg: fBefore.pkg,
      card: fBefore.card,
      tab: fBefore.tab,
      controller: fBefore.controller,
      prefix: fBefore.prefix,
      workflow: fBefore.workflow,
    },
    routes: new Set([fBefore.workflow, fBefore.packagesNode]),
    returnTo: fBefore.workflow,
    dialogs: new Set(),
    expectedDialogs: new Set(),
    effect: false,
  };
  fBefore.prep.packagePropertiesReceipts = new Map([['lost-before-1', prepEntry]]);
  const beforeRecovered = await runInNewContext(op.verifyCode(beforeTask), {
    Date,
    Set,
    Map,
    JSON,
    Promise,
    setTimeout,
  })(fBefore.page);
  assert.equal(beforeRecovered.status, 'NOT_APPLIED', JSON.stringify(beforeRecovered));
  assert.equal(beforeRecovered.error.code, 'PACKAGE_PROPERTIES_NOT_APPLIED');
  assert.equal(beforeRecovered.effect_possible, false);
  assert.equal(beforeRecovered.cleanup_complete, true);

  // validateReceipt rejects tampered output.
  const validReceipt = {
    status: 'SUCCEEDED',
    phase: 'verified',
    cleanup_complete: true,
    effect_possible: true,
    output: {
      document_id: 'doc-1',
      workflow_id: 'wf-1',
      action: 'set',
      applied: true,
      cancelled: false,
      confirmation_prompted: false,
      confirmation_text: null,
      read_only: false,
      apply_disabled: false,
      package_saved: false,
      properties: {
        name: 'Draft_1',
        version: '2.2.0',
        locale: 'ru_RU',
        locale_display: 'Russian (Russia)',
        deactivate_upstream_on_completion: 0,
        binary_cmp_uniq_values: false,
        use_base_package_file_storage: true,
        markdown_enabled: true,
      },
      disabled: {
        name: false,
        version: false,
        locale: false,
        deactivate_upstream_on_completion: false,
        binary_cmp_uniq_values: false,
        use_base_package_file_storage: false,
        markdown_enabled: false,
      },
    },
  };
  const ctx = {
    parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '2.2.0' },
    checkpoint: { workflowRef: fAfter.workspaceContext.studioWorkspace.metadata.workflowRef },
  };
  assert.doesNotThrow(() => op.validateReceipt(ctx, validReceipt));
  assert.throws(() => op.validateReceipt(ctx, {
    ...validReceipt,
    output: { ...validReceipt.output, package_saved: true },
  }));
  assert.throws(() => op.validateReceipt(ctx, {
    ...validReceipt,
    effect_possible: false,
  }));
  assert.throws(() => op.validateReceipt(ctx, {
    ...validReceipt,
    output: {
      ...validReceipt.output,
      properties: { ...validReceipt.output.properties, version: '1.0.0' },
    },
  }));
});

test('LAB-8447 blocker 1: fails closed on unexpected two-button msgbox and waits for ready confirmation dialog', async () => {
  // 1a: unexpected two-button msgbox when locale is NOT being changed.
  const withoutLocale = createPackagePropertiesFixture({ alwaysConfirmPrompt: true });
  const resNoLocale = await withoutLocale.run({ action: 'set', version: '2.5.0' });
  assert.equal(resNoLocale.status, 'NOT_APPLIED', JSON.stringify(resNoLocale));
  assert.equal(resNoLocale.error.code, 'PACKAGE_PROPERTIES_UNEXPECTED_CONFIRMATION');
  assert.equal(resNoLocale.effect_possible, false);
  assert.equal(resNoLocale.cleanup_complete, true);
  assert.deepEqual(withoutLocale.events.msgboxActions, ['cancel-locale']);
  assert.equal(withoutLocale.state.version, '1.0.0');

  // 1b: empty or unrecognized confirmation text even when locale is present.
  for (const confirmPromptText of ['', '   ', 'Удалить кэш?']) {
    const f = createPackagePropertiesFixture({
      initial: { locale: 'en_US' },
      confirmLocale: true,
      confirmPromptText,
    });
    const res = await f.run({ action: 'set', locale: 'ru_RU', confirm_locale_change: true });
    assert.equal(res.status, 'NOT_APPLIED', JSON.stringify(res));
    assert.equal(res.error.code, 'PACKAGE_PROPERTIES_UNEXPECTED_CONFIRMATION');
    assert.equal(res.effect_possible, false);
    assert.equal(res.cleanup_complete, true);
    assert.deepEqual(f.events.msgboxActions, ['cancel-locale']);
    assert.equal(f.state.locale, 'en_US');
  }

  // 1c: waits for x-mask-msg and button readiness on valid locale confirmation prompt.
  const masked = createPackagePropertiesFixture({
    initial: { locale: 'en_US' },
    confirmLocale: true,
    confirmDelayMaskMs: 70,
  });
  const resMasked = await masked.run({ action: 'set', locale: 'ru_RU', confirm_locale_change: true });
  assert.equal(resMasked.status, 'SUCCEEDED', JSON.stringify(resMasked));
  assert.equal(resMasked.output.applied, true);
  assert.equal(resMasked.output.confirmation_prompted, true);
  assert.equal(resMasked.effect_possible, true);
  assert.equal(masked.state.locale, 'ru_RU');
});

test('LAB-8447 blocker 2: strict cbxDeactivateUpstreamOnCompletion rejects null, empty, whitespace, and boolean', async () => {
  for (const raw of [null, '', '   ', false]) {
    const f = createPackagePropertiesFixture({ initial: { deactivate_upstream_on_completion: raw } });
    const res = await f.run({ action: 'read' });
    assert.equal(res.status, 'NOT_APPLIED', `expected rejection for ${JSON.stringify(raw)}: ${JSON.stringify(res)}`);
    assert.equal(res.error.code, 'PACKAGE_PROPERTIES_VALUE_UNSUPPORTED');
    assert.equal(res.effect_possible, false);
    assert.equal(res.cleanup_complete, true);
  }

  // Store row with Value: null must not match code 0.
  const nullRow = createPackagePropertiesFixture({
    initial: { deactivate_upstream_on_completion: 1 },
    deactivationModesOverride: [
      { Value: null, text: 'Не задано' },
      { Value: 1, text: 'Включено' },
      { Value: 2, text: 'Выключено' },
    ],
  });
  const resNullRow = await nullRow.run({ action: 'set', deactivate_upstream_on_completion: 0 });
  assert.equal(resNullRow.status, 'NOT_APPLIED', JSON.stringify(resNullRow));
  assert.equal(resNullRow.error.code, 'PACKAGE_PROPERTIES_CHOICE_UNAVAILABLE');
  assert.equal(nullRow.state.deactivate_upstream_on_completion, 1);

  // Readback returning empty string after select(0) must not coerce to 0.
  const emptyReadback = createPackagePropertiesFixture({
    initial: { deactivate_upstream_on_completion: 1 },
    deactivationSelectValue: '',
  });
  const resEmpty = await emptyReadback.run({ action: 'set', deactivate_upstream_on_completion: 0 });
  assert.equal(resEmpty.status, 'NOT_APPLIED', JSON.stringify(resEmpty));
  assert.equal(resEmpty.error.code, 'PACKAGE_PROPERTIES_CHOICE_UNVERIFIED');
  assert.equal(emptyReadback.state.deactivate_upstream_on_completion, 1);
});

test('LAB-8447 blocker 3: verifyCode without checkpoint preserves effect_possible from task.writable', async () => {
  const op = findStudioOp(toolName);
  for (const [action, extra, expectedEffect] of [
    ['set', { version: '2.4.0' }, true],
    ['read', {}, false],
  ]) {
    const f = createPackagePropertiesFixture();
    const task = {
      ...op.prepare(
        { operation_id: `missing-cp-${action}`, document_id: 'doc-1', workflow_id: 'wf-1', action, ...extra },
        f.workspaceContext,
      ).browserTask,
      operationId: `missing-cp-${action}`,
      deadline: Date.now() + 10_000,
    };
    const res = await runInNewContext(op.verifyCode(task), {
      Date,
      Set,
      Map,
      JSON,
      Promise,
      setTimeout,
    })(f.page);
    assert.equal(res.status, 'AMBIGUOUS', JSON.stringify(res));
    assert.equal(res.error.code, 'PACKAGE_PROPERTIES_CHECKPOINT_UNAVAILABLE');
    assert.equal(res.cleanup_complete, false);
    assert.equal(res.effect_possible, expectedEffect);
  }
});

test('LAB-8447 blocker 4: draft rename verifies full breadcrumb depth and unchanged segments', async () => {
  // Delayed full breadcrumb update: ignores transient 3-segment path, succeeds with 5 segments.
  const delayed = createPackagePropertiesFixture({
    breadcrumbMode: 'delayed',
    packageRef: { path: null, name: 'Draft_1', persisted: false, read_only: false },
  });
  const ok = await delayed.run({ action: 'set', name: 'Draft_3' });
  assert.equal(ok.status, 'SUCCEEDED', JSON.stringify(ok));
  assert.equal(ok.output.workflow_ref.navigation_path.length, 5);
  assert.equal(ok.output.workflow_ref.navigation_path[2].label, 'Draft_3');
  assert.equal(
    delayed.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.package_ref.name,
    'Draft_3',
  );

  // Truncated 3-segment or mismatched parent/tail paths must fail with PACKAGE_PROPERTIES_BREADCRUMBS_UNVERIFIED.
  for (const breadcrumbMode of ['truncated', 'mismatch-parent', 'mismatch-tail']) {
    const f = createPackagePropertiesFixture({ breadcrumbMode });
    const res = await f.run({ action: 'set', name: 'Draft_3' });
    assert.equal(res.status, 'AMBIGUOUS', `${breadcrumbMode}: ${JSON.stringify(res)}`);
    assert.equal(res.error.code, 'PACKAGE_PROPERTIES_BREADCRUMBS_UNVERIFIED');
    assert.equal(res.effect_possible, true);
  }
});

test('LAB-8447 hardening: toggleCheckbox respects ready(modal) and validateReceipt enforces strict invariants', async () => {
  // Blocking mask on PackageForm right before toggleCheckbox prevents raw checkbox click.
  let markdownReads = 0;
  const masked = createPackagePropertiesFixture({
    onModalOpen: (modal, openCount, f) => {
      if (openCount !== 1) return;
      const cmp = f.components.get(
        modal.querySelectorAll('[data-tid="chbMarkdownEnabled"]')[0].id,
      );
      const origGetValue = cmp.getValue;
      cmp.getValue = () => {
        markdownReads++;
        if (markdownReads === 2) {
          const maskEl = f.addElement(f.document.body, 'div', { className: 'x-mask-msg', text: 'Busy' });
          setTimeout(() => maskEl.remove(), 120);
        }
        return origGetValue();
      };
    },
  });
  const maskRes = await masked.run({ action: 'set', markdown_enabled: false });
  assert.equal(maskRes.status, 'NOT_APPLIED', JSON.stringify(maskRes));
  assert.equal(maskRes.error.code, 'PACKAGE_PROPERTIES_CONTROL_UNAVAILABLE');
  assert.equal(maskRes.effect_possible, false);
  assert.equal(masked.events.checkboxClicks.length, 0);
  assert.equal(masked.state.markdown_enabled, true);

  // Strict validateReceipt checks.
  const op = findStudioOp(toolName);
  const f = createPackagePropertiesFixture();
  const sourceRef = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  const baseOutput = {
    document_id: 'doc-1',
    workflow_id: 'wf-1',
    action: 'set',
    applied: true,
    cancelled: false,
    confirmation_prompted: false,
    confirmation_text: null,
    read_only: false,
    apply_disabled: false,
    package_saved: false,
    properties: {
      name: 'Draft_1',
      version: '1.0.0',
      locale: 'ru_RU',
      locale_display: 'Russian (Russia)',
      deactivate_upstream_on_completion: 0,
      binary_cmp_uniq_values: false,
      use_base_package_file_storage: true,
      markdown_enabled: true,
    },
    disabled: {
      name: false,
      version: false,
      locale: false,
      deactivate_upstream_on_completion: false,
      binary_cmp_uniq_values: false,
      use_base_package_file_storage: false,
      markdown_enabled: false,
    },
  };
  const makeReceipt = (outputOverrides, effectPossible) => ({
    status: 'SUCCEEDED',
    phase: 'verified',
    cleanup_complete: true,
    effect_possible: effectPossible,
    output: { ...baseOutput, ...outputOverrides },
  });
  const checkpoint = { workflowRef: sourceRef };

  // set with applied: false, cancelled: false
  assert.throws(() => op.validateReceipt(
    { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '1.0.0' }, checkpoint },
    makeReceipt({ applied: false, cancelled: false }, false),
  ));
  // apply: false with cancelled: false
  assert.throws(() => op.validateReceipt(
    { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '1.0.0', apply: false }, checkpoint },
    makeReceipt({ applied: false, cancelled: false }, false),
  ));
  // default apply & confirm with applied: false, cancelled: true
  assert.throws(() => op.validateReceipt(
    { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '1.0.0' }, checkpoint },
    makeReceipt({ applied: false, cancelled: true }, false),
  ));
  const localeChange = { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', locale: 'ru_RU' };
  assert.throws(() => op.validateReceipt(
    { parameters: { ...localeChange, confirm_locale_change: false }, checkpoint },
    makeReceipt({ applied: false, cancelled: true }, false),
  ), /apply request cannot report cancelled changes/);
  assert.throws(() => op.validateReceipt(
    { parameters: { ...localeChange, confirm_locale_change: true }, checkpoint },
    makeReceipt({
      confirmation_prompted: true,
      confirmation_text: 'Change locale?',
      applied: false,
      cancelled: true,
    }, false),
  ), /apply request cannot report cancelled changes/);
  // confirm_locale_change: false with confirmation_prompted: true and applied: true
  assert.throws(() => op.validateReceipt(
    { parameters: { ...localeChange, confirm_locale_change: false }, checkpoint },
    makeReceipt({ confirmation_prompted: true, confirmation_text: 'Change locale?', applied: true, cancelled: false }, true),
  ));
  // confirmation_prompted: true with empty/whitespace text or missing locale param
  for (const text of ['', '   ', null]) {
    assert.throws(() => op.validateReceipt(
      { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', locale: 'ru_RU' }, checkpoint },
      makeReceipt({ confirmation_prompted: true, confirmation_text: text }, true),
    ));
  }
  assert.throws(() => op.validateReceipt(
    { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '1.0.0' }, checkpoint },
    makeReceipt({ confirmation_prompted: true, confirmation_text: 'Change locale?' }, true),
  ));
  // confirmation_prompted: false with non-null confirmation_text
  assert.throws(() => op.validateReceipt(
    { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', version: '1.0.0' }, checkpoint },
    makeReceipt({ confirmation_prompted: false, confirmation_text: 'Unexpected' }, true),
  ));
  // workflow_ref navigation_path checks: truncated, wrong [2] label, changed [3] label
  for (const navigation_path of [
    sourceRef.navigation_path.slice(0, 3),
    sourceRef.navigation_path.map((c, i) => (i === 2 ? { ...c, label: 'WrongName' } : c)),
    sourceRef.navigation_path.map((c, i) => (i === 3 ? { ...c, label: 'ChangedModule' } : c)),
  ]) {
    assert.throws(() => op.validateReceipt(
      { parameters: { document_id: 'doc-1', workflow_id: 'wf-1', action: 'set', name: 'Draft_1' }, checkpoint },
      makeReceipt({ workflow_ref: { ...sourceRef, navigation_path } }, true),
    ));
  }
});
