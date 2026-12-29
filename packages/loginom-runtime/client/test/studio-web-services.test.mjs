import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const op = findStudioOp('dock_web_services');

async function run(fixture, command, options = {}, verifyOnly = false) {
  assert.ok(op, 'dock_web_services must be registered');
  const prepared = op.prepare({
    operation_id: 'web-services', document_id: 'doc-1', workflow_id: 'wf-1', command, ...options,
  }, fixture.workspaceContext);
  const task = {...prepared.browserTask, operationId: 'web-services', deadline: Date.now() + 5000};
  const page = {async evaluate(expression) {
    return structuredClone(await runInNewContext(expression, fixture.globals));
  }};
  const code = verifyOnly ? op.verifyCode(task) : 'async page => ' + op.browserCode(task);
  const outcome = structuredClone(await runInNewContext(code)(page));
  validateActionParameters(op.action.output_schema, outcome.output, 'output');
  op.validateReceipt(prepared, outcome);
  return outcome;
}

test('Viewer gets a read receipt when the Web Services entry is hidden', async () => {
  const fixture = createStudioFixture({readOnly: true});
  const result = await run(fixture, 'list');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.web_services_available, false);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(await run(fixture, 'list', {}, true), result);
});

const file = '/test-user/tmp-ws-run-пакет.lgp';
const tid = 'MF;TF-2;PublishedPackagesListForm';
const keys = ['btnAdd', 'btnRefresh', 'btnEdit', 'btnUpdatePublication', 'btnFinish'];
const namespace = 'http://schemas.loginom.ru/integration';
const data = {FileName: file, Name: 'tmp_ws_run_пакет', Namespace: 'urn:studio/tmp_ws_run_пакет',
  leaf: false, FileAge: new Date('2026-01-01'), Version: '1.0.0', PublishMcpServer: false,
  AutoRefresh: true, IsFileAccess: true, iconCls: 'bg-icon-correspondence', Comment: ''};

function registryFixture(initial = [data], packagePath = file) {
  const f = createStudioFixture({packagePath});
  f.globals.setTimeout = setTimeout;
  let active = f.card;
  let selected = [];
  let top = 60;
  const events = [];
  const makeRoot = (entry, withMethods = true) => ({
    data: {...entry}, expanded: false,
    childNodes: withMethods ? [{data: {leaf: true, GlobalNodeID: 'node-1', Name: 'Method', FileName: 'метка', Label: ''}}] : [],
    isExpanded() { return this.expanded; },
    expand() { this.expanded = true; },
    collapse() { this.expanded = false; },
  });
  const roots = initial.map(entry => makeRoot(entry));
  function button(parent, id, callback, options = {}) {
    const element = f.addElement(parent, 'button', {tid: id, text: options.text, ext: options.ext});
    element.rect = {x: 25, y: top, width: 100, height: 18};
    top += 20;
    element.click = callback;
    return element;
  }
  const main = f.document.body;
  const root = f.addElement(main, 'div', {tid});
  root.style.display = 'none';
  const reg = {Controller: {FController: {FView: {el: {dom: root}}}}};
  const workspace = {
    getActiveTab: () => active, items: {items: [f.card]},
    setActiveTab(tab) { active = tab; root.style.display = tab === reg ? '' : 'none'; },
    remove(tab) { this.items.items = this.items.items.filter(item => item !== tab); },
  };
  reg.Controller.Close = () => workspace.remove(reg);
  f.main.Items.Workspace = workspace;
  button(main, 'MF;cntMain;tlbMainToolbar;btnWebService', () => {
    if (!workspace.items.items.includes(reg)) workspace.items.items.push(reg);
    workspace.setActiveTab(reg);
  });
  const commands = Object.fromEntries(keys.map(key => [key, button(root, tid + ';' + key,
    () => events.push(key), {ext: {disabled: false}})]));
  const rows = new Map();
  const addRow = (record, idx) => {
    const row = f.addElement(root, 'div', {className: 'x-grid-item'});
    button(row, `colLabel_Root>${idx}`, () => { selected = [record]; });
    rows.set(record, row);
    return row;
  };
  roots.forEach(addRow);
  const selection = {getSelection: () => selected, select: record => { selected = [record]; }};
  const store = {isLoading: () => false, getRoot: () => ({childNodes: roots}), getCount: () => roots.length};
  f.addElement(root, 'div', {tid: tid + ';trpPublishedPackagesList;tree', ext: {
    getStore: () => store, getSelectionModel: () => selection, getNode: rec => rows.get(rec),
  }});
  return {...f, root, roots, rows, store, workspace, reg, commands, events, button, selection, makeRoot, addRow};
}

test('reads tree roots and leaves, expands/collapses and returns to the original workflow', async () => {
  const f = registryFixture();
  const listed = await run(f, 'list');
  assert.equal(listed.status, 'SUCCEEDED', JSON.stringify(listed));
  assert.equal(listed.output.publications[0].file_name, file);
  assert.equal(listed.output.publications[0].children[0].label, 'метка');
  assert.equal(listed.output.publications[0].expanded, false);
  const expanded = await run(f, 'expand', {file_name: file});
  assert.equal(expanded.output.publication.expanded, true, JSON.stringify(expanded));
  const collapsed = await run(f, 'collapse', {file_name: file});
  assert.equal(collapsed.output.publication.expanded, false, JSON.stringify(collapsed));
  const refreshed = await run(f, 'refresh');
  assert.equal(refreshed.output.publication_count, 1, JSON.stringify(refreshed));
  assert.deepEqual(f.events, ['btnRefresh']);
  assert.equal(f.workspace.getActiveTab(), f.card);
});

test('refresh returns the publication updated by an asynchronous reply without a loading mask', async () => {
  const f = registryFixture();
  let reply;
  f.commands.btnRefresh.click = () => {
    reply = setTimeout(() => { f.roots[0].data.Comment = 'Refreshed comment'; }, 300);
  };
  try {
    const result = await run(f, 'refresh');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.publications[0].comment, 'Refreshed comment');
  } finally {
    clearTimeout(reply);
  }
});

test('publication receipts limit each selection entry to 4096 characters', async () => {
  const {output} = await run(registryFixture(), 'list');
  const schema = op.action.output_schema;
  assert.doesNotThrow(() => validateActionParameters(schema, {...output, selection: ['x'.repeat(4096)]}, 'output'));
  assert.throws(() => validateActionParameters(schema, {...output, selection: ['x'.repeat(4097)]}, 'output'),
    /Invalid output\.selection\[0\]: string is too long/);
});

test('empty publication roots report their actual expansion state without invoking ExtJS', async t => {
  for (const [command, expanded] of [['expand', false], ['collapse', true]]) {
    await t.test(command, async () => {
      const f = registryFixture();
      const [root] = f.roots;
      root.childNodes = [];
      root.expanded = expanded;
      root.getId = () => undefined;
      root[command] = () => root.getId().id;
      const result = await run(f, command, {file_name: file});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.publication.expanded, expanded);
      assert.equal(result.output.publication.child_count, 0);
      assert.deepEqual(result.output.publication.children, []);
      assert.equal(f.workspace.getActiveTab(), f.card);
    });
  }
});

test('Designer without AllowPublish can expand a publication by literal or hyphenated namespace', async () => {
  const stored = namespace + '/tmp_ws_run_пакет';
  for (const requested of [stored, namespace + '/tmp-ws-run-пакет']) {
    const f = registryFixture([{...data, Namespace: stored}]);
    for (const key of ['btnAdd', 'btnEdit', 'btnUpdatePublication', 'btnFinish']) {
      f.commands[key].style.display = 'none';
    }

    const result = await run(f, 'expand', {file_name: file, namespace: requested});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.publication.expanded, true);
    assert.equal(result.output.publication.namespace, stored);
    assert.deepEqual(f.events, []);
    assert.equal(f.workspace.getActiveTab(), f.card);
  }
});

function message(f, value, actions, id = 'msgbox-2') {
  const box = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box'});
  f.addElement(box, 'div', {tid: id + ';cnt;cnt;cmp', text: value});
  for (const [name, onClick] of Object.entries(actions)) {
    f.button(box, id + ';tlb;' + name, () => { box.remove(); onClick(); });
  }
  return box;
}

function finishFixture(extra = [], prompt, target = data) {
  const f = registryFixture([target, ...extra]);
  enableFinish(f, prompt);
  return f;
}

function enableFinish(f, prompt) {
  f.commands.btnFinish.click = () => {
    const [target] = f.selection.getSelection();
    return message(f, prompt ?? `Завершить публикацию пакета «${target.data.Name}»?`, {
      yes: () => { f.events.push('yes'); f.roots.splice(f.roots.indexOf(target), 1); },
      no: () => f.events.push('no'),
    });
  };
}

test('finish accepts the original stem of any hyphenated package name', async () => {
  for (const [stem, name] of [['отчёт-день', 'отчёт_день'], ['sales-report', 'sales_report']]) {
    const file_name = `/Temp/${stem}.lgp`;
    const f = finishFixture([], undefined, {...data, FileName: file_name, Name: name});
    const result = await run(f, 'finish', {file_name, name: stem, confirm: true});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(f.events, ['yes']);
  }
});

test('finish uses exact file, normalized name and literal custom namespace, and keeps the neighbouring publication', async () => {
  const f = finishFixture([{...data, FileName: '/Temp/neighbour.lgp', Name: 'neighbour'}]);
  const result = await run(f, 'finish', {file_name: file, name: 'tmp-ws-run-пакет',
    namespace: data.Namespace, confirm: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.removed, true);
  assert.equal(result.output.remaining_match_count, 0);
  assert.deepEqual(result.output.publications.map(row => row.name), ['neighbour']);
  assert.deepEqual(f.events, ['yes']);
});

test('both negative finish requests preserve the registry, last finish reports WS-89', async () => {
  const f = finishFixture();
  for (const [command, options] of [['cancel_finish', {}], ['finish', {confirm: false}]]) {
    const result = await run(f, command, {file_name: file, ...options});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.cancelled, true);
    assert.equal(result.output.remaining_match_count, 1);
    assert.equal(result.effect_possible, false);
  }
  const result = await run(f, 'finish', {file_name: file, confirm: true});
  assert.equal(result.output.empty, true, JSON.stringify(result));
  assert.equal(result.output.buttons.btnFinish.disabled, false);
  assert.match(result.output.warning, /target is still required/);
  const retry = await run(f, 'finish', {file_name: file, confirm: true});
  assert.equal(retry.error.code, 'PUBLICATION_TARGET_NOT_UNIQUE');
  assert.deepEqual(f.events, ['no', 'no', 'yes']);
});

test('finish stops for a foreign confirmation, inaccessible source, mismatched name or ambiguous path', async () => {
  const f = finishFixture([], 'Сохранить изменения?');
  const unknown = await run(f, 'finish', {file_name: file, confirm: true});
  assert.equal(unknown.status, 'AMBIGUOUS');
  assert.equal(unknown.cleanup_complete, false);
  assert.deepEqual(f.events, []);
  for (const [roots, extra, error] of [
    [[{...data, IsFileAccess: false}], {}, 'PUBLICATION_FILE_NO_ACCESS'],
    [[data], {name: 'different'}, 'PUBLICATION_IDENTITY_MISMATCH'],
    [[data, data], {}, 'PUBLICATION_TARGET_NOT_UNIQUE'],
  ]) {
    const fixture = registryFixture(roots);
    const result = await run(fixture, 'finish', {file_name: file, confirm: true, ...extra});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, error);
    assert.deepEqual(fixture.events, []);
  }
});

test('update rereads the selected publication without saving the package', async () => {
  const f = registryFixture();
  f.commands.btnUpdatePublication.click = () => {
    f.events.push('update');
    f.roots[0].data.Comment = 'from the saved package';
  };
  const result = await run(f, 'update_publication', {file_name: file});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.publication.comment, 'from the saved package');
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(f.events, ['update']);
});

for (const delay of [0, 300]) {
  test(`update acknowledges the empty-methods warning after ${delay} ms without a mask and returns zero children`, async () => {
    const f = registryFixture();
    f.commands.btnUpdatePublication.click = () => {
      f.events.push('update');
      setTimeout(() => {
        message(f, 'Пакет не содержит ни одного опубликованного узла', {
          ok: () => { f.events.push('ok'); f.roots[0].childNodes = []; },
        }, 'msgbox');
      }, delay);
    };

    const result = await run(f, 'update_publication', {file_name: file});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.output.package_saved, false);
    assert.equal(result.output.publication.child_count, 0);
    assert.deepEqual(result.output.publication.children, []);
    assert.deepEqual(f.events, ['update', 'ok']);
    assert.equal(f.document.body.querySelectorAll('.x-message-box').length, 0);
    assert.equal(f.workspace.getActiveTab(), f.card);
  });
}

function formFixture({editing = false, packagePath = file, warning = false, refusal, duplicatePath = false,
  published = data, namespaceMode = 'package', otherPublications = [], parentMask = false, maskReleaseMs = 0,
  overlay, title, previewVersion = data.Version, mark = row => row.PublishMcpServer ? '●' : ''} = {}) {
  const f = registryFixture(editing || duplicatePath ? [published, ...otherPublications] : otherPublications, packagePath);
  f.modeChanges = [];
  f.commands.btnRefresh.click = () => {
    f.events.push('btnRefresh');
    f.roots.forEach((record, index) => {
      const row = f.rows.get(record) ?? f.addRow(record, index);
      const cellTid = tid + ';colMcp_Root>' + index;
      const cell = row.querySelectorAll('[data-tid]').find(el => el.getAttribute('data-tid') === cellTid) ??
        f.addElement(row, 'td', {tid: cellTid});
      cell.textContent = mark(record.data);
    });
  };
  const modesByFile = new Map([[published.FileName, namespaceMode]]);
  const actions = (root, adding, fileFromList, close) => {
    const prefix = root.getAttribute('data-tid') + ';';
    const record = adding ? null : f.selection.getSelection()[0];
    let bound = adding ? fileFromList ?? null : record.data.FileName;
    const packageName = () => bound?.split('/').at(-1).slice(0, -4).replaceAll('-', '_');
    let mode = adding ? 'package' : modesByFile.get(bound) ?? 'package';
    let preview = adding ? (bound ? namespace + '/' + packageName() : '') : record.data.Namespace;
    let mcp = record?.data.PublishMcpServer ?? false;
    f.addElement(root, 'div', {tid: prefix + 'p.h;p.t',
      text: title ?? (adding ? 'Добавление веб-сервиса' : 'Редактирование веб-сервиса')});
    const candidate = {get: key => ({FileName: bound, Version: data.Version, id: bound})[key]};
    f.addElement(root, 'div', {tid: prefix + 'cbxPackage', ext: {
      disabled: !adding, valueField: 'id', getSelection: () => bound && candidate,
      getValue: () => bound, getRawValue: () => bound, collapse: () => root.querySelectorAll('.x-boundlist')[0]?.remove(),
    }});
    const bind = path => {
      bound = path;
      mode = 'package';
      preview = namespace + '/' + packageName();
    };
    f.button(root, prefix + 'cbxPackage;trg_picker', () => {
      const boundList = f.addElement(root, 'div', {tid: prefix + 'cbxPackage;boundlist', className: 'x-boundlist',
        ext: {getRecord: () => ({get: key => key === 'FileName' ? file : null})}});
      f.button(boundList, 'test-option', () => { bind(file); boundList.remove(); }).className = 'x-boundlist-item';
      f.events.push('picker');
    });
    f.button(root, prefix + 'cbxPackage;trg_trgOpen', () => {
      const picker = f.addElement(f.document.body, 'div', {tid: 'DialogForm', className: 'x-window'});
      let picked;
      const field = f.button(picker, 'DialogForm;edtFileName', () => {}, {ext: {
        setValue: value => { picked = value; }, getValue: () => picked, getRawValue: () => picked,
      }});
      f.button(picker, 'DialogForm;btnOpen', () => { bind(picked); picker.remove(); f.events.push('file-open'); });
      f.button(picker, 'DialogForm;btnCancel', () => picker.remove());
      assert.ok(field);
      f.events.push('trg_trgOpen');
    });
    for (const [id, name, address] of [
      ['rdoUseDisNamespace', 'common', () => namespace],
      ['rdoGenerateForPackage', 'package', () => namespace + '/' + packageName()],
      ['rdoGenerateForPackageVersion', 'package_version', () => namespace + '/' + packageName() + '/' + previewVersion],
      ['rdoCustom', 'custom', () => preview],
    ]) {
      f.addElement(root, 'div', {tid: prefix + id, ext: {getValue: () => mode === name}});
      f.button(root, prefix + id + ';DisplayEl', () => {
        f.modeChanges.push(name);
        mode = name;
        preview = address();
      });
    }
    f.button(root, prefix + 'edtNamespace', () => {}, {ext: {
      getValue: () => preview, setValue: value => { preview = value; },
    }});
    f.addElement(root, 'div', {tid: prefix + 'chbRefreshOnSave', ext: {getValue: () => true, disabled: true}});
    f.addElement(root, 'div', {tid: prefix + 'chbPublishMcpServer', ext: {getValue: () => mcp}});
    f.button(root, prefix + 'chbPublishMcpServer;DisplayEl', () => { mcp = !mcp; });
    f.button(root, prefix + 'btnClose', () => { f.events.push('close'); close(); });
    f.button(root, prefix + 'btnPublish', () => {
      f.events.push('publish');
      const error = refusal ?? (!bound ? 'Не указан путь к файлу пакета' :
        !preview ? 'Пространство имен не может быть пустым' : null);
      if (error) {
        message(f, error, {ok: () => f.events.push('ok')});
        return;
      }
      const fields = {...(record?.data ?? data), Name: packageName(), FileName: bound,
        Namespace: preview, PublishMcpServer: mcp};
      modesByFile.set(bound, mode);
      if (adding) f.roots.push(f.makeRoot(fields, !warning));
      else Object.assign(record.data, fields);
      close();
      if (warning) message(f, 'Пакет не содержит ни одного опубликованного узла', {ok: () => f.events.push('ok')});
    });
  };
  const makeForm = (adding, opener = f.root, fileFromList) => {
    if (parentMask) opener.classList.add('bg-mask-message');
    const backdrop = parentMask ? f.addElement(f.document.body, 'div', {className: 'x-mask x-border-box'}) : null;
    const form = f.addElement(f.document.body, 'div', {
      tid: opener.getAttribute('data-tid') + ';PublishedPackagesAddForm', className: 'x-window x-layer x-window-default',
    });
    actions(form, adding, fileFromList, () => {
      form.remove();
      backdrop?.remove();
      const releaseMask = () => opener.classList.remove('bg-mask-message');
      if (maskReleaseMs) setTimeout(releaseMask, maskReleaseMs);
      else releaseMask();
    });
    if (overlay === 'foreign dialog') f.addElement(f.document.body, 'div', {className: 'x-window'});
    if (overlay === 'loading mask') f.addElement(form, 'div', {className: 'x-mask x-mask-msg'});
    if (overlay === 'masked form') form.classList.add('bg-mask-message');
  };
  f.commands.btnAdd.click = () => makeForm(true);
  f.commands.btnEdit.click = () => makeForm(false);
  f.openFromPackages = root => makeForm(true, root, packagePath);
  return f;
}

test('finish accepts a generated namespace alias for any hyphenated package', async () => {
  for (const [command, options, stem, name, suffix, namespaceMode, event] of [
    ['cancel_finish', {}, 'отчёт-день', 'отчёт_день', '', 'package', 'no'],
    ['finish', {confirm: true}, 'sales-report', 'sales_report', '/1.0.0', 'package_version', 'yes'],
  ]) {
    const file_name = `/Temp/${stem}.lgp`;
    const published = {...data, FileName: file_name, Name: name, Namespace: `${namespace}/${name}${suffix}`};
    const f = formFixture({editing: true, published, namespaceMode});
    enableFinish(f);
    const result = await run(f, command, {file_name, name: stem, namespace: `${namespace}/${stem}${suffix}`, ...options});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(f.events, ['close', event]);
  }
});

test('publication actions select the accessible target before checking its generated namespace', async t => {
  const published = {...data, Namespace: namespace + '/tmp_ws_run_пакет'};
  const inaccessible = {...data, FileName: '/Temp/neighbour.lgp', Name: 'neighbour', IsFileAccess: false};
  for (const [command, options, event] of [
    ['finish', {confirm: true}, 'yes'],
    ['cancel_finish', {}, 'no'],
    ['update_publication', {}, 'update'],
  ]) {
    await t.test(command, async () => {
      const f = formFixture({editing: true, published, otherPublications: [inaccessible]});
      const [target, neighbour] = f.roots;
      f.selection.select(neighbour);
      f.components.get(f.commands.btnEdit.id).isDisabled = () =>
        f.selection.getSelection()[0]?.data.IsFileAccess !== true;
      enableFinish(f);
      f.commands.btnUpdatePublication.click = () => {
        const [selected] = f.selection.getSelection();
        selected.data.Comment = 'updated';
        f.events.push('update');
      };

      const result = await run(f, command, {file_name: file, namespace: namespace + '/tmp-ws-run-пакет', ...options});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.output.package_saved, false);
      assert.deepEqual(f.events, ['close', event]);
      assert.deepEqual(f.roots, command === 'finish' ? [neighbour] : [target, neighbour]);
      assert.equal(neighbour.data.Comment, '');
      if (command === 'update_publication') assert.equal(result.output.publication.comment, 'updated');
    });
  }
});

test('finish and cancel_finish reject a nonliteral custom namespace, even with a generated-looking address', async () => {
  for (const [command, options] of [['cancel_finish', {}], ['finish', {confirm: true}]]) {
    for (const [base, canEdit, events] of [['urn:demo', true, []], [namespace, true, ['close']], [namespace, false, []]]) {
      const published = {...data, Namespace: `${base}/tmp_ws_run_пакет`};
      const f = formFixture({editing: true, published, namespaceMode: 'custom'});
      if (!canEdit) f.commands.btnEdit.style.display = 'none';
      enableFinish(f);
      const result = await run(f, command, {file_name: file, namespace: `${base}/tmp-ws-run-пакет`, ...options});
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'PUBLICATION_IDENTITY_MISMATCH');
      assert.equal(result.effect_possible, false);
      assert.deepEqual(f.events, events);
      assert.equal(f.roots.length, 1);
    }
  }
});

test('finish rechecks the literal custom namespace after opening the confirmation', async () => {
  const manual = 'urn:demo/tmp-ws-run-пакет';
  const f = finishFixture([], undefined, {...data, Namespace: manual});
  const openConfirmation = f.commands.btnFinish.click;
  f.commands.btnFinish.click = () => {
    openConfirmation();
    f.roots[0].data.Namespace = 'urn:demo/tmp_ws_run_пакет';
  };
  const result = await run(f, 'finish', {file_name: file, namespace: manual, confirm: true});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'PUBLICATION_IDENTITY_MISMATCH');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.events, ['no']);
  assert.equal(f.roots.length, 1);
});

test('add binds an open package, saves registry settings and acknowledges a no-method warning', async () => {
  const f = formFixture({warning: true});
  const result = await run(f, 'add', {file_name: file, publish_mcp_server: true, namespace_mode: 'package_version'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.warning, 'PUBLICATION_NO_METHODS');
  const row = result.output.publication;
  assert.equal(row.file_name, file);
  assert.equal(row.name, 'tmp_ws_run_пакет');
  assert.equal(row.version, '1.0.0');
  assert.equal(row.namespace, namespace + '/tmp_ws_run_пакет/1.0.0');
  assert.equal(result.output.form.namespace, row.namespace);
  assert.equal(row.publish_mcp_server, true);
  assert.equal(row.auto_refresh, true);
  assert.equal(row.child_count, 0);
  assert.equal(result.output.form.auto_refresh_disabled, true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(f.events, ['picker', 'publish', 'ok', 'btnRefresh', 'close']);
});

test('WS-73 and WS-97 verify the exact refreshed MCP cell and reopened form after applying', async () => {
  const neighbour = {...data, FileName: '/Temp/neighbour.lgp', Name: 'neighbour', PublishMcpServer: true};
  const scenarios = [[['add', true]], [['add', undefined], ['edit', true], ['edit', false]]];
  for (const steps of scenarios) {
    const f = formFixture({otherPublications: [neighbour]});
    for (const [command, requested] of steps) {
      f.events.length = 0;
      const options = requested === undefined ? {} : {publish_mcp_server: requested};
      const result = await run(f, command, {file_name: file, ...options});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.publication.publish_mcp_server, requested ?? false);
      assert.equal(result.output.publication.file_name, file);
      assert.equal(result.output.publication_count, 2);
      assert.equal(result.output.package_saved, false);
      assert.deepEqual(f.roots[0].data, neighbour);
      if (requested !== undefined) {
        assert.equal(result.output.mcp_cell, requested ? '●' : '');
        assert.equal(result.output.reopened_form.publish_mcp_server, requested);
        assert.equal(result.output.reopened_form.file_name, file);
        assert.equal(result.output.reopened_form.file_locked, true);
        assert.deepEqual(f.events.slice(-3), ['publish', 'btnRefresh', 'close']);
      }
    }
    assert.deepEqual(f.modeChanges, []);
  }
});

test('WS-73 does not use a neighbouring MCP mark to verify the target', async () => {
  const neighbour = {...data, FileName: '/Temp/neighbour.lgp', Name: 'neighbour', PublishMcpServer: true};
  const f = formFixture({otherPublications: [neighbour], mark: row => row.FileName === file ? '' : '●'});
  const result = await run(f, 'add', {file_name: file, publish_mcp_server: true});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.deepEqual(f.events, ['picker', 'publish', 'btnRefresh']);
});

test('WS-97 does not report success when the reopened edit form disagrees with the model and cell', async () => {
  const f = formFixture({editing: true});
  const open = f.commands.btnEdit.click;
  f.commands.btnEdit.click = () => {
    open();
    if (!f.events.includes('btnRefresh')) return;
    const checkbox = f.document.querySelectorAll('[data-tid]').find(el =>
      el.getAttribute('data-tid').endsWith('PublishedPackagesAddForm;chbPublishMcpServer'));
    f.components.get(checkbox.id).getValue = () => false;
  };
  const result = await run(f, 'edit', {file_name: file, publish_mcp_server: true});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'PUBLICATION_MCP_REOPEN_MISMATCH');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, ['publish', 'btnRefresh', 'close']);
});

test('WS-75 rejects a version preview that differs from the selected package before submission', async () => {
  const f = formFixture({previewVersion: '0.9.0'});
  const result = await run(f, 'add', {file_name: file, namespace_mode: 'package_version'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.events, ['picker', 'close']);
  assert.equal(f.roots.length, 0);
});

test('add selects a closed .lgp using the file picker and preserves the common namespace', async () => {
  const f = formFixture({packagePath: '/Temp/controller.lgp'});
  const result = await run(f, 'add', {file_name: file, package_source: 'file', namespace_mode: 'common'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.publication.namespace, 'http://schemas.loginom.ru/integration');
  assert.deepEqual(f.events, ['trg_trgOpen', 'file-open', 'publish']);
});

test('WS-77 shares a namespace across two files then edits each registration by its exact path', async () => {
  const secondFile = '/Temp/second.lgp';
  const f = formFixture();
  for (const [file_name, package_source] of [[file, 'open'], [secondFile, 'file']]) {
    const result = await run(f, 'add', {file_name, package_source, namespace_mode: 'common'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.publication.namespace, namespace);
  }
  for (const [file_name, custom_namespace] of [[secondFile, 'urn:studio:second'], [file, 'urn:studio:first']]) {
    const result = await run(f, 'edit', {file_name, namespace, namespace_mode: 'custom', custom_namespace});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.publication.file_name, file_name);
    assert.equal(result.output.publication.namespace, custom_namespace);
    assert.equal(result.output.publication_count, 2);
    assert.equal(result.output.package_saved, false);
  }
  assert.deepEqual(f.roots.map(row => [row.data.FileName, row.data.Namespace]), [
    [file, 'urn:studio:first'], [secondFile, 'urn:studio:second'],
  ]);
});

test('WS-77 does not report success when the registry also changes a neighbouring publication', async () => {
  const neighbour = {...data, FileName: '/Temp/neighbour.lgp', Name: 'neighbour', Namespace: namespace};
  const f = formFixture({editing: true, otherPublications: [neighbour]});
  const open = f.commands.btnEdit.click;
  f.commands.btnEdit.click = () => {
    open();
    const submit = f.document.querySelectorAll('[data-tid]').find(el =>
      el.getAttribute('data-tid').endsWith('PublishedPackagesAddForm;btnPublish'));
    const apply = submit.click;
    submit.click = () => {
      apply();
      f.roots[1].data.Namespace = 'urn:studio:unexpected';
    };
  };
  const result = await run(f, 'edit', {file_name: file, namespace_mode: 'custom', custom_namespace: 'urn:studio:target'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
});

test('WS-79 compares all modes in one add form before entering a new manual namespace', async () => {
  const generated = namespace + '/tmp_ws_run_пакет';
  for (const apply of [false, true]) {
    const f = formFixture();
    const result = await run(f, 'add', {file_name: file, compare_namespace_modes: true,
      namespace_mode: 'custom', custom_namespace: 'urn:studio:replacement', apply});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.namespace_previews, [
      {namespace_mode: 'custom', namespace: generated},
      {namespace_mode: 'common', namespace},
      {namespace_mode: 'package', namespace: generated},
      {namespace_mode: 'package_version', namespace: generated + '/1.0.0'},
      {namespace_mode: 'custom', namespace: generated + '/1.0.0'},
    ]);
    assert.equal(result.output.form.namespace, 'urn:studio:replacement');
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(f.modeChanges, ['custom', 'common', 'package', 'package_version', 'custom']);
    assert.deepEqual(f.events, ['picker', apply ? 'publish' : 'close']);
    if (apply) assert.equal(result.output.publication.namespace, result.output.form.namespace);
    else {
      assert.equal(result.output.cancelled, true);
      assert.equal(result.output.publication_count, 0);
    }
  }
});

test('edit checks the locked package and preserves literal custom namespace text', async () => {
  const f = formFixture({editing: true});
  const result = await run(f, 'edit', {file_name: file, namespace_mode: 'custom',
    custom_namespace: 'not a uri', publish_mcp_server: true});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.form.file_locked, true);
  assert.equal(result.output.publication.namespace, 'not a uri');
  assert.equal(result.output.publication.publish_mcp_server, true);
  assert.deepEqual(f.events, ['publish', 'btnRefresh', 'close']);
});

test('WS-80 and WS-99 round-trip literal namespaces in add, edit and the reopened form', async () => {
  for (const custom_namespace of ['  ', 'a b', '../relative', '1scheme://host', 'https://пример.рф/путь', 'not a uri']) {
    for (const command of ['add', 'edit']) {
      const f = formFixture({editing: command === 'edit'});
      const result = await run(f, command, {file_name: file, namespace_mode: 'custom', custom_namespace});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.form.namespace, custom_namespace);
      assert.equal(result.output.publication.namespace, custom_namespace);
      const reopened = await run(f, 'edit', {file_name: file, apply: false});
      assert.equal(reopened.status, 'SUCCEEDED', JSON.stringify(reopened));
      assert.equal(reopened.output.form.namespace_mode, 'custom');
      assert.equal(reopened.output.form.namespace, custom_namespace);
      assert.equal(reopened.output.package_saved, false);
    }
  }
});

test('WS-80 and WS-99 report the native empty-namespace refusal and preserve the registry', async () => {
  for (const command of ['add', 'edit']) {
    const f = formFixture({editing: command === 'edit'});
    const before = f.roots.map(row => ({...row.data}));
    const options = {file_name: file, namespace_mode: 'custom', custom_namespace: ''};
    const cancelled = await run(f, command, {...options, apply: false});
    assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
    assert.equal(cancelled.output.cancelled, true);
    assert.deepEqual(f.roots.map(row => row.data), before);
    f.events.length = 0;
    const rejected = await run(f, command, options);
    assert.equal(rejected.status, 'NOT_APPLIED', JSON.stringify(rejected));
    assert.equal(rejected.error.code, 'PUBLICATION_EMPTY_NAMESPACE');
    assert.equal(rejected.error.message, 'Пространство имен не может быть пустым');
    assert.equal(rejected.effect_possible, false);
    assert.equal(rejected.output.package_saved, false);
    assert.deepEqual(f.roots.map(row => row.data), before);
    assert.deepEqual(f.events, command === 'add' ? ['picker', 'publish', 'ok', 'close'] : ['publish', 'ok', 'close']);
  }
});

test('apply:false and cancel_form leave the add/edit registry state intact', async () => {
  for (const [command, options] of [['add', {apply: false}], ['edit', {apply: false}],
    ['cancel_form', {form: 'add'}], ['cancel_form', {form: 'edit'}]]) {
    const editing = command === 'edit' || options.form === 'edit';
    const f = formFixture({editing});
    const result = await run(f, command, {file_name: file, ...options, publish_mcp_server: true});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.cancelled, true);
    assert.equal(result.effect_possible, false);
    assert.equal(f.roots.length, Number(editing));
    assert.deepEqual(f.events, editing ? ['close'] : ['picker', 'close']);
  }
});

test('a masked registry behind its own publication form permits add, edit and cancellation', async t => {
  for (const [command, options, events] of [
    ['add', {package_source: 'file'}, ['trg_trgOpen', 'file-open', 'publish']],
    ['edit', {}, ['publish']],
    ['cancel_form', {form: 'add'}, ['picker', 'close']],
    ['cancel_form', {form: 'edit'}, ['close']],
  ]) {
    await t.test(`${command} ${options.form ?? ''}`.trim(), async () => {
      const editing = command === 'edit' || options.form === 'edit';
      const f = formFixture({editing, parentMask: true});
      const result = await run(f, command, {file_name: file, ...options});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.cleanup_complete, true);
      assert.deepEqual(f.document.querySelectorAll('.x-window'), []);
      assert.deepEqual(f.events, events);
      assert.equal(f.workspace.getActiveTab(), f.card);
    });
  }
});

test('cleanup closes the owned form over a masked registry after a pre-submit refusal', async () => {
  const f = formFixture({parentMask: true, title: 'Неожиданная форма'});
  const result = await run(f, 'add', {file_name: file});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.message, 'Unexpected publication form title');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.document.querySelectorAll('.x-window,.x-mask,.bg-mask-message'), []);
  assert.deepEqual(f.events, ['close']);
});

for (const package_source of ['open', 'packages_list']) {
  for (const overlay of ['foreign dialog', 'loading mask', 'masked form']) {
    test(`a ${overlay} still blocks publication form interaction and cleanup (${package_source})`, async () => {
      const f = formFixture({parentMask: true, overlay});
      const events = [];
      if (package_source === 'packages_list') {
        enablePackagesList(f, 'btnPublish', f.openFromPackages);
        events.push('open Navigator', 'Пакеты', 'btnPublish');
      }
      const result = await run(f, 'add', {file_name: file, package_source,
        namespace_mode: 'custom', custom_namespace: 'urn:test'});
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.cleanup_complete, false);
      assert.equal(result.effect_possible, false);
      assert.deepEqual(f.events, events);
    });
  }
}

test('empty namespace, draft and duplicate publication are settled refusals', async () => {
  for (const [fixture, options, code, events] of [
    [formFixture(), {file_name: file, namespace_mode: 'custom', custom_namespace: ''},
      'PUBLICATION_EMPTY_NAMESPACE', ['picker', 'publish', 'ok', 'close']],
    [formFixture({packagePath: null, parentMask: true}), {}, 'PUBLICATION_DRAFT', ['publish', 'ok', 'close']],
    [formFixture({refusal: 'Пакет с именем tmp_ws_run_пакет уже опубликован'}), {file_name: file},
      'PUBLICATION_DUPLICATE', ['picker', 'publish', 'ok', 'close']],
    [formFixture({duplicatePath: true}), {file_name: file}, 'PUBLICATION_DUPLICATE', []],
  ]) {
    const result = await run(fixture, 'add', options);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, code);
    assert.equal(result.effect_possible, false);
    assert.deepEqual(fixture.events, events);
    assert.equal(fixture.workspace.getActiveTab(), fixture.card);
  }
});

function enablePackagesList(f, action, onClick, {keepNavigator = false} = {}) {
  const main = f.document.body;
  f.pkg.ParentNode = {};
  const packagesTid = 'MF;TF-3;PackagesListForm';
  const root = f.addElement(main, 'div', {tid: packagesTid});
  const packages = {Controller: {FController: {FView: {el: {dom: root}}}}};
  packages.Controller.Close = () => f.workspace.remove(packages);
  const packageRecord = {data: {Path: f.pkg.PackageFileName ?? '', PackageNode: f.pkg,
    Published: action === 'btnShowInPublished'}};
  const row = f.addElement(root, 'div');
  let selection = [];
  f.addElement(root, 'div', {tid: packagesTid + ';grdPackagesList', ext: {
    getStore: () => f.makeStore([packageRecord]),
    getSelectionModel: () => ({select: record => { selection = [record]; }, getSelection: () => selection}),
    getView: () => ({getNode: () => row}),
  }});
  const button = f.button(root, packagesTid + ';' + action, () => {
    assert.equal(f.workspace.getActiveTab(), packages);
    assert.deepEqual(selection, [packageRecord]);
    f.events.push(action);
    onClick(root);
  });
  const setActiveTab = f.workspace.setActiveTab;
  f.workspace.setActiveTab = tab => {
    setActiveTab(tab);
    root.style.display = tab === packages ? '' : 'none';
  };
  root.style.display = 'none';
  let navigator;
  let backdrop;
  const closeNavigator = () => { navigator.remove(); backdrop.remove(); navigator = null; };
  f.button(main, 'MF;cntMain;tlbMainToolbar;btnNavigator', () => {
    if (navigator) {
      f.events.push('close Navigator');
      closeNavigator();
      return;
    }
    f.events.push('open Navigator');
    backdrop = f.addElement(main, 'div', {className: 'x-mask x-border-box'});
    navigator = f.addElement(main, 'div', {tid: 'MF;MapTreeForm', className: 'x-window'});
    f.button(navigator, 'MF;MapTreeForm;colNavigation_Сервер>Пакеты;TreeText', () => {
      f.events.push('Пакеты');
      f.workspace.items.items.push(packages);
      f.workspace.setActiveTab(packages);
      if (!keepNavigator) closeNavigator();
    }, {text: 'Пакеты'});
  });
  return {row, button, packages};
}

for (const packagePath of [file, null]) {
  test(`add from a masked Packages workspace restores the workflow after ${packagePath ? 'publication' : 'draft refusal'}`, async () => {
    const f = formFixture({packagePath, parentMask: true});
    enablePackagesList(f, 'btnPublish', f.openFromPackages, {keepNavigator: true});
    const result = await run(f, 'add', {package_source: 'packages_list', ...(packagePath ? {file_name: file} : {})});
    assert.equal(result.status, packagePath ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result));
    if (packagePath) assert.equal(result.output.publication.file_name, file);
    else assert.equal(result.error.code, 'PUBLICATION_DRAFT');
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(f.document.querySelectorAll('.x-window,.x-mask,.bg-mask-message'), []);
    assert.deepEqual(f.events, ['open Navigator', 'Пакеты', 'close Navigator', 'btnPublish', 'publish',
      ...(packagePath ? [] : ['ok', 'close'])]);
    assert.deepEqual(f.workspace.items.items, [f.card]);
    assert.equal(f.workspace.getActiveTab(), f.card);
    assert.equal(f.controller.Node.data.node, f.workflow);
  });
}

test('cancel_form waits for the Packages mask to clear before reopening the registry', async () => {
  const f = formFixture({parentMask: true, maskReleaseMs: 80});
  enablePackagesList(f, 'btnPublish', f.openFromPackages);
  const result = await run(f, 'cancel_form', {package_source: 'packages_list', form: 'add', file_name: file});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.cancelled, true);
  assert.equal(result.output.empty, true);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, ['open Navigator', 'Пакеты', 'btnPublish', 'close']);
  assert.deepEqual(f.workspace.items.items, [f.card]);
  assert.equal(f.workspace.getActiveTab(), f.card);
});

test('cancel_form closes owned tabs in reverse order and reports cleanup failures', async t => {
  for (const failure of [null, 'close exception', 'error dialog']) {
    await t.test(failure ?? 'clean close', async () => {
      const f = formFixture();
      const {packages} = enablePackagesList(f, 'btnPublish', f.openFromPackages);
      const {workspace, card, reg} = f;
      const tabs = workspace.items;
      const names = new Map([[card, 'ModelForm'], [reg, 'PublishedPackagesListForm'], [packages, 'PackagesListForm']]);
      const closed = [];
      const reactivated = [];
      const remove = workspace.remove.bind(workspace);
      const setActiveTab = workspace.setActiveTab.bind(workspace);
      workspace.setActiveTab = tab => {
        if (closed.length) reactivated.push(names.get(tab));
        setActiveTab(tab);
      };
      workspace.remove = tab => {
        const index = tabs.items.indexOf(tab);
        closed.push(['workspace.remove', names.get(tab)]);
        remove(tab);
        workspace.setActiveTab(tabs.items[index] ?? card);
      };
      packages.Controller.Close = () => {
        assert.deepEqual(tabs.items.map(tab => names.get(tab)), ['ModelForm', 'PublishedPackagesListForm', 'PackagesListForm']);
        closed.push(['Controller.Close', 'PackagesListForm']);
        if (failure === 'close exception') throw Error('Studio tab close failed');
        setTimeout(() => remove(packages), 10);
      };
      reg.Controller.Close = () => {
        assert.deepEqual(tabs.items.map(tab => names.get(tab)), ['ModelForm', 'PublishedPackagesListForm']);
        closed.push(['Controller.Close', 'PublishedPackagesListForm']);
        setTimeout(() => {
          remove(reg);
          if (failure === 'error dialog') message(f, 'Studio tab close failed', {ok: () => {}});
        }, 10);
      };

      const result = await run(f, 'cancel_form', {package_source: 'packages_list', form: 'add', file_name: file});
      assert.equal(result.status, failure ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.cleanup_complete, !failure);
      if (failure) assert.equal(result.error.code, 'WEB_SERVICES_CLEANUP_UNCONFIRMED');
      else assert.equal(result.output.cancelled, true);
      assert.deepEqual(closed, [['Controller.Close', 'PackagesListForm'],
        ...(failure === 'close exception' ? [] : [['Controller.Close', 'PublishedPackagesListForm']])]);
      assert.deepEqual(reactivated, []);
      assert.deepEqual(tabs.items, failure === 'close exception' ? [card, reg, packages] : [card]);
      assert.equal(workspace.getActiveTab(), card);
    });
  }
});

function navigationFixture({showInMenuAfterMs} = {}) {
  const f = registryFixture();
  const [record] = f.roots;
  const [method] = record.childNodes;
  const methodRow = f.addElement(f.root, 'div', {className: 'x-grid-item x-grid-tree-node-leaf'});
  const label = f.button(methodRow, 'colLabel_Root>0>0', () => {});
  f.rows.set(method, methodRow);
  f.globals.MouseEvent = class { constructor(type) { this.type = type; } };
  const editorCard = {
    Controller: {
      Node: {data: {node: f.workflow}},
      FController: {FView: {el: {dom: f.addElement(f.document.body, 'div', {tid: 'ModelForm'})}}},
    },
  };
  const filesRoot = f.addElement(f.document.body, 'div', {tid: 'FileStorageForm'});
  const filesCard = {Controller: {FController: {FView: {el: {dom: filesRoot}}}}};
  editorCard.Controller.Close = () => f.workspace.remove(editorCard);
  filesCard.close = () => f.workspace.remove(filesCard);
  const fileRow = f.addElement(filesRoot, 'div');
  f.addElement(filesRoot, 'div', {tid: 'FileStorageForm;pnlFileStorage;tbl', ext: {
    getStore: () => ({isLoading: () => false}), getNode: () => fileRow,
    getSelectionModel: () => ({getSelection: () => [{data: {FilePath: file}}]}),
  }});
  const actions = (el, items, revealAfterMs) => {
    el.dispatchEvent = event => {
      assert.equal(event.type, 'contextmenu');
      f.events.push(el.getAttribute('data-tid'));
      const menu = f.addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu',
        ext: {$className: 'Ext.menu.Menu', hide: () => menu.remove()}});
      for (const [name, onClick] of Object.entries(items)) {
        const item = f.button(menu, 'mn;' + name, () => { menu.remove(); onClick(); }, {ext: {disabled: false}});
        if (revealAfterMs !== undefined) {
          const rect = item.rect;
          item.rect = {x: 0, y: 0, width: 0, height: 0};
          if (revealAfterMs !== null) setTimeout(() => { item.rect = rect; }, revealAfterMs);
        }
      }
    };
  };
  const to = card => {
    if (!f.workspace.items.items.includes(card)) f.workspace.items.items.push(card);
    f.workspace.setActiveTab(card);
  };
  actions(f.rows.get(record).children[0], {
    btnEdit: () => assert.fail('diagnostic should only read the menu'),
    btnUpdatePublication: () => assert.fail('diagnostic should only read the menu'),
    btnFinish: () => assert.fail('diagnostic should only read the menu'),
    pmiOpenPackage: () => to(editorCard), pmiRevealInExplorer: () => to(filesCard),
  });
  actions(label, {
    pmiOpenNode: () => {
      assert.equal(record.isExpanded(), true);
      editorCard.Controller.Node.data.node = {
        ParentNode: f.workflow, FModelNode: {GlobalNodeID: 'node-1'},
      };
      to(editorCard);
    },
  });
  const showPublication = () => {
    to(f.reg);
    f.selection.select(record);
  };
  const {row, button} = enablePackagesList(f, 'btnShowInPublished', showPublication);
  if (showInMenuAfterMs !== undefined) {
    button.rect = {x: 0, y: 0, width: 0, height: 0};
    row.rect = {x: 324, y: 128, width: 200, height: 25};
    row.setAttribute('data-tid', 'packages-row');
    actions(row, {btnShowInPublished: showPublication}, showInMenuAfterMs);
  }
  return f;
}

test('reads owned row menu availability without invoking its commands', async () => {
  const f = navigationFixture();
  const result = await run(f, 'list', {file_name: file});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(Object.keys(result.output.menu), ['btnEdit', 'btnUpdatePublication', 'btnFinish']);
  assert.deepEqual(result.output.menu.btnFinish, {visible: true, disabled: false});
  assert.equal(f.workspace.getActiveTab(), f.card);
});

test('each navigation command proves its exact destination and restores the workflow', async () => {
  for (const navigation of ['show_in_published', 'open_package', 'reveal_in_explorer', 'open_node']) {
    const f = navigationFixture();
    const options = navigation === 'open_node' ? {global_node_id: 'node-1'} : {};
    const result = await run(f, 'navigate', {file_name: file, navigation, ...options});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.destination, {kind: navigation, file_name: file, ...options});
    assert.equal(result.output.package_saved, false);
    assert.equal(f.workspace.getActiveTab(), f.card);
    assert.equal(f.controller.Node.data.node, f.workflow);
    if (navigation === 'open_node') assert.deepEqual(f.events, ['colLabel_Root>0>0']);
    if (navigation === 'show_in_published') {
      assert.deepEqual(f.events, ['open Navigator', 'Пакеты', 'btnShowInPublished']);
      assert.deepEqual(f.workspace.items.items, [f.card]);
    }
    if (navigation === 'reveal_in_explorer') assert.deepEqual(f.workspace.items.items, [f.card]);
  }
});

test('show_in_published waits for a usable publication control', async t => {
  const options = {file_name: file, navigation: 'show_in_published'};
  for (const [label, delay] of [['both controls hidden', null], ['menu item appears later', 160]]) {
    await t.test(label, async () => {
      const f = navigationFixture({showInMenuAfterMs: delay});
      const result = await run(f, 'navigate', options);
      assert.equal(result.status, delay === null ? 'NOT_APPLIED' : 'SUCCEEDED', JSON.stringify(result));
      if (delay === null) {
        assert.equal(result.error.code, 'PUBLICATION_CONTROL_UNAVAILABLE');
        assert.equal(result.effect_possible, false);
      } else {
        assert.deepEqual(result.output.destination, {kind: 'show_in_published', file_name: file});
      }
      assert.equal(result.cleanup_complete, true);
      assert.deepEqual(f.events, ['open Navigator', 'Пакеты', 'packages-row']);
      assert.deepEqual(f.workspace.items.items, [f.card]);
      assert.equal(f.workspace.getActiveTab(), f.card);
    });
  }
});

test('open_node waits for expansion and scrolls the method path cell into reach', async () => {
  const f = navigationFixture();
  const [record] = f.roots;
  const [method] = record.childNodes;
  const label = f.rows.get(method).children[0];
  const [tree] = f.root.querySelectorAll(`[data-tid="${tid};trpPublishedPackagesList;tree"]`);
  tree.rect = {x: 324, y: 128, width: 700, height: 200};
  label.rect = {x: 523, y: 360, width: 198, height: 23};
  record.expand = () => setTimeout(() => { record.expanded = true; }, 80);
  let painted = false;
  label.scrollIntoView = options => {
    assert.equal(record.isExpanded(), true);
    assert.equal(options.block, 'nearest');
    f.events.push('scroll method path');
    label.rect.y = 300;
    setTimeout(() => { painted = true; }, 80);
  };
  const hit = f.document.elementFromPoint.bind(f.document);
  f.document.elementFromPoint = (x, y) => {
    const {x: left, y: top, width, height} = label.rect;
    if (!painted && x === left + width / 2 && y === top + height / 2) return tree;
    return hit(x, y);
  };
  const result = await run(f, 'navigate', {file_name: file, navigation: 'open_node', global_node_id: 'node-1'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.destination, {kind: 'open_node', file_name: file, global_node_id: 'node-1'});
  assert.deepEqual(f.events, ['scroll method path', 'colLabel_Root>0>0']);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.workspace.getActiveTab(), f.card);
});

test('rejects implicit finish confirmation and does not navigate to an inaccessible file', async () => {
  const f = registryFixture([{...data, IsFileAccess: false}]);
  await assert.rejects(run(f, 'finish', {file_name: file}), /explicit confirm/);
  const result = await run(f, 'navigate', {file_name: file, navigation: 'open_package'});
  assert.equal(result.error.code, 'PUBLICATION_FILE_NO_ACCESS');
  assert.deepEqual(f.events, []);
});
