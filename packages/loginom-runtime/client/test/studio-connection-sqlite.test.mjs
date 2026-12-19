import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('dedicated SQLite tool exposes only analyst actions and rejects invalid settings', () => {
  const fixture = createStudioFixture();
  const op = findStudioOp('dock_connection_sqlite');
  assert.ok(op, 'The SQLite wizard has no dedicated Dock tool');
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,
    ['check_provider', 'create', 'read', 'update', 'cancel', 'test', 'connect', 'disconnect']);
  const context = fixture.workspaceContext;
  const request = {operation_id:'update', document_id:'doc-1', workflow_id:'wf-1', action:'update', label:'SQLite'};
  for (const timeout of [-1, 2073601])
    assert.throws(() => op.prepare({...request, settings:{timeout}}, context), /timeout.*0.*2073600/i);
  assert.throws(() => op.prepare({...request, settings:{cache_size:2147483648}}, context), /cache_size/i);
  assert.throws(() => op.prepare({...request, settings:{login_prompt:false}}, context), /SQLITE_SAVED_PASSWORD_UNSUPPORTED/);
});

function connectionsFixture(readOnly, {packagePath, onRecord, savedSqlite, missingDatabase, connectError,
  collection = false, storeLoading = false, storeLoaded = true, storeRemoteFilter = false, storeUpdating = 0,
  incompleteCollection = false, filePicker = false, timeoutValidation = false, timeoutRequiresSingleSession = false} = {}) {
  const fixture = createStudioFixture({readOnly, packagePath});
  const {workflow,pkg,controller,document,globals,makeStore,workspaceContext} = fixture;
  const addElement = (...args) => {
    const element = fixture.addElement(...args), matches = element.matches.bind(element);
    element.matches = selector => {
      if (selector.startsWith('#')) return element.id === selector.slice(1);
      const operators = [...selector.matchAll(/\[data-tid([*^$])="([^"]*)"\]/g)];
      if (!operators.length) return matches(selector);
      const value = element.getAttribute('data-tid') ?? '';
      return operators.every(([,op,expected])=>op === '^' ? value.startsWith(expected)
        : op === '$' ? value.endsWith(expected) : value.includes(expected));
    };
    return element;
  };
  document.querySelector = selector=>document.querySelectorAll(selector)[0] ?? null;
  const ids = workspaceContext.studioWorkspace.metadata.workflowRef;
  ids.navigation_path = [{label:'Package'},{label:'Module'},{label:'Scenario'}];
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path = ids.navigation_path;
  const connections = {}, module = {ParentNode:pkg,FConnectionsNode:connections,FWorkflowNode:workflow};
  connections.ParentNode = module;
  workflow.ParentNode = module;
  const scenarioView = controller.FController;
  const canvas = addElement(document.body,'div',{tid:ids.prefix+';ModelForm;cmpDiagram'});
  scenarioView.FDiagram = {FmxGraph:{container:canvas}};
  const moduleRoot = addElement(document.body,'div'), listRoot = addElement(document.body,'div');
  class ListViewForm {}
  const moduleView = Object.assign(new ListViewForm(),{FView:{el:{dom:moduleRoot}}});
  class ConnectionsViewWizard {}
  const gestures = [];
  const records = [{
    data:{Title:'Active SQLite',IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:1,
      ConnectionPath:'Demo',Data:{Guid:'10000000-0000-4000-8000-000000000001'}},
  }];
  const makeViewStore = () => makeStore(records,{loading:storeLoading,loaded:storeLoaded,remoteFilter:storeRemoteFilter});
  const store = makeViewStore();
  store.updating = storeUpdating;
  const insertBlank = () => {
    const row = {data:{Title:'SQLite',IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:0,
      ConnectionPath:'',Data:{Guid:'10000000-0000-4000-8000-000000000002'}}};
    records.push(row);
    Object.assign(store,makeViewStore());
  };
  const listView = Object.assign(new ConnectionsViewWizard(),{FView:{el:{dom:listRoot}},Store:store});
  const source = {getRange:()=>records, getCount:()=>records.length+Number(incompleteCollection)};
  globals.bg.ext = {GetStoreSource:viewStore=>collection ? source : viewStore};
  const action = (parent,tid,text,onClick,ext) => {
    const element = addElement(parent,'div',{tid,text,ext});
    element.onClick = onClick;
    return element;
  };
  const nav = (node,view) => {
    controller.Node.data.node = node;
    controller.FController = view;
  };
  const bindMessageBox = (dialog,verb,button) => {
    assert.equal(dialog.getAttribute('data-tid'),null);
    button.setAttribute('data-tid','msgbox-2;tlb;'+verb);
    return Object.assign(fixture.components.get(dialog.id),{
      cfg:{title:'Loginom 7.4.2'},msg:{el:{dom:dialog.children[0]}},
      msgButtons:{[verb]:fixture.components.get(button.id)},
    });
  };
  const showNativeError = message => {
    const dialog = fixture.showErrorDialog(message);
    dialog.textContent = message;
    dialog.querySelector = selector=>dialog.querySelectorAll(selector)[0] ?? null;
    const ok = action(dialog,null,'OK',()=>dialog.remove(),{disabled:false});
    addElement(dialog,'button',{tid:'msgbox;btnDetais'});
    const box = bindMessageBox(dialog,'ok',ok);
    globals.bg.ext.errormessage = {ErrorMsg:{FInstance:{FMessageBox:box}}};
  };
  if (savedSqlite) {
    const record = {
      data:{Title:savedSqlite.DatabasePath,IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:0,
        ConnectionPath:savedSqlite.DatabasePath,Data:{Guid:'10000000-0000-4000-8000-000000000003'}},
    };
    records.push(record);
    Object.assign(store,makeViewStore());
    const row = action(listRoot,'SQLite;row',record.data.Title,()=>{ selected = [record]; },{});
    let selected = [], saved = {SingleConnectionMode:false,ClearPoolOnDeactivate:false,...savedSqlite};
    listView.ListView = {getNode:()=>row,getRecord:()=>record};
    globals.bg.ext.GetSelectedGridRecords = ()=>selected;
    const wizardNode = {ParentNode:{ParentNode:connections,FConnectionNode:record.data.Data,Guid:record.data.Data.Guid}};
    const configure = action(listRoot,'Example;tbrActions;btnConfigConnection','Настроить',()=>{
      const base = ids.prefix+';WizardModelConnectionForm';
      const draft = {...saved};
      const wizard = addElement(document.body,'div',{tid:base});
      const form = addElement(wizard,'div',{tid:base+';SQLiteUniDACDBConnectionWizard'});
      Object.assign(form,{scrollHeight:100,clientHeight:100});
      addElement(form,'div',{tid:base+';SQLiteUniDACDBConnectionWizard;pedDatabasePath',attrs:{'data-qtip':'File path'}});
      const field = (name,ext)=>addElement(wizard,'div',{tid:base+';'+name,ext});
      const editor = name=>name.startsWith('fld') || name.startsWith('cbx') ? name : 'ped'+name+';ValueControl';
      const useValue = name=>({getValue:()=>draft[name],disabled:false});
      const choices = {
        cbxConnectionTitleMode:['Автоматическая метка','Пользовательская метка'],
        PragmaSynchronous:['По умолчанию','Отключена','Нормальный','Полная','Экстра'],
        PragmaJournalMode:['По умолчанию','Удаление файла','Очистка содержимого','Обнуление заголовка','Хранение в памяти','Упреждающая запись'],
        PragmaTempStore:['По умолчанию','Файловая система','Оперативная память'],
        LikeMode:['Без учёта регистра ASCII символов','С учётом регистра','Без учёта регистра Unicode'],
      };
      for (const [name,labels] of Object.entries(choices)) {
        const values = labels.map(label=>({get:()=>label}));
        const options = makeStore(values);
        field(editor(name),{getStore:()=>options,getSelection:()=>values[0],getRawValue:()=>labels[0]});
      }
      field('fldLabel',{getValue:()=>draft.DatabasePath});
      field('fldDescription',{getValue:()=>''});
      field(editor('PragmaCacheSize'),{getValue:()=>0});
      const timeout = useValue('BusyTimeout'), clearPool = useValue('ClearPoolOnDeactivate');
      timeout.disabled = timeoutRequiresSingleSession && !draft.SingleConnectionMode;
      clearPool.disabled = draft.SingleConnectionMode;
      const input = (name,control,parse)=>{
        const host = field(editor(name),control);
        const node = addElement(host,'input',{tid:base+';'+editor(name)+';input'});
        node.value = String(draft[name]);
        node.commit = ()=>{
          if (timeoutValidation && name === 'BusyTimeout') {
            const dialog = fixture.showErrorDialog('Значение не может быть больше 2073600');
            const ok = action(dialog,null,'OK',()=>dialog.remove(),{disabled:false});
            globals.Ext.Msg = bindMessageBox(dialog,'ok',ok);
            return;
          }
          draft[name] = parse(node.value);
        };
        fixture.components.get(host.id).inputEl = {dom:node};
        return fixture.components.get(host.id);
      };
      const timeoutControl = input('BusyTimeout',timeout,Number);
      input('DatabasePath',useValue('DatabasePath'),String);
      if (filePicker) action(wizard,base+';pedDatabasePath;ValueControl;trg_picker','Выбрать файл',()=>{
        const manager = globals.Ext.WindowManager;
        const dialog = addElement(document.body,'div',{tid:'OpenDialogForm',className:'x-window',ext:{
          $className:'bg.filedialog.view.OpenDialogForm',modal:true,zIndexManager:manager,
        }});
        manager.front = fixture.components.get(dialog.id);
        const fileName = addElement(dialog,'input',{tid:'OpenDialogForm;edtFileName;input'});
        addElement(dialog,'div',{tid:'OpenDialogForm;edtFileName',ext:{inputEl:{dom:fileName}}});
        addElement(dialog,'div',{tid:'OpenDialogForm;cbxFileType',ext:{
          getValue:()=>'*.sqlite',getRawValue:()=>'Базы данных SQLite',
        }});
        addElement(dialog,'div',{tid:'OpenDialogForm;cbbPathKind',ext:{getRawValue:()=>'Абсолютный'}});
        let loadChecks = 0;
        const gridStore = {
          isLoading() {
            loadChecks++;
            if (loadChecks === 1) return true;
            if (loadChecks === 2) for (const [name,data] of [
              ['..',{Type:2}],['sample.sqlite',{type:0}],['nested.sqlite',{type:1}],
              ['folder.sqlite',{Type:1}],['invalid.sqlite',{Type:0}],
            ]) {
              const row = addElement(grid,'div',{attrs:{'data-recordid':name}});
              row.record = {data};
              addElement(row,'div',{tid:'OpenDialogForm;colName_'+name,text:name});
            }
            return false;
          },
        };
        const grid = addElement(dialog,'div',{tid:'OpenDialogForm;pnlFileStorage',ext:{
          getStore:()=>gridStore,
          getView:()=>({getRecord:row=>row.record}),
        }});
        action(dialog,'OpenDialogForm;btnCancel','Отмена',()=>{
          manager.front = null;
          dialog.remove();
        },{disabled:false});
      });
      const checkbox = (name,control,toggle)=>{
        const host = field(editor(name),control);
        const node = action(host,base+';'+editor(name)+';checkbox',name,toggle);
        const component = fixture.components.get(host.id);
        component.displayEl = {dom:node};
        return component;
      };
      const poolControl = checkbox('ClearPoolOnDeactivate',clearPool,()=>{
        draft.ClearPoolOnDeactivate = !draft.ClearPoolOnDeactivate;
      });
      checkbox('SingleConnectionMode',useValue('SingleConnectionMode'),()=>{
        draft.SingleConnectionMode = !draft.SingleConnectionMode;
        timeoutControl.disabled = !draft.SingleConnectionMode;
        poolControl.disabled = draft.SingleConnectionMode;
      });
      for (const name of ['InMemoryDB','WithoutClient','CreateDBIfNotExists','NoCaseAsUnicode','LowUpUnicode',
        'SystemTables','QuotedObjectNames','UseEncryption','LoginPrompt']) {
        field(editor(name),{ getValue:()=>draft[name] ?? false });
      }
      const leave = ()=>{
        wizard.remove();
        nav(connections,listView);
      };
      action(wizard,base+';btnClose','Закрыть',()=>{
        if (Object.keys(draft).every(key=>draft[key] === saved[key])) return leave();
        const confirmation = fixture.showCloseConfirm(wizard);
        globals.Ext.Msg = bindMessageBox(confirmation.dialog,'yes',confirmation.yesButton);
        confirmation.yesButton.onClick = ()=>{
          confirmation.mask.remove();
          confirmation.dialog.remove();
          leave();
        };
      });
      if (connectError) action(wizard,base+';btnExecute','Подключиться',
        ()=>showNativeError(connectError),{disabled:false});
      const done = action(wizard,base+';btnDone','Готово',()=>{
        assert.equal(done.textContent,'Готово');
        if (missingDatabase && draft.DatabasePath === missingDatabase && !draft.CreateDBIfNotExists) {
          done.textContent = 'Всё равно продолжить';
          const warning = `Файл «${missingDatabase}» не найден`;
          const details = action(wizard,base+';btnError','Подробнее...',()=>showNativeError(warning));
          details.setAttribute('data-qtip',warning);
          return;
        }
        saved = draft;
        record.data.Title = draft.DatabasePath;
        record.data.ConnectionPath = draft.DatabasePath;
        leave();
      },{disabled:false});
      nav(wizardNode,{FModelNode:record.data.Data});
    },{disabled:false});
    listView.FCustomItems = {btnConfigConnection:fixture.components.get(configure.id)};
  }
  action(document.body,ids.prefix+';cnrNaviMode;b.s_module','Module',()=>nav(module,moduleView),{_node:{data:{node:module}}});
  action(moduleRoot,'Example;ListView;headercontainer;title_Connections','Подключения',()=>nav(connections,listView));
  action(moduleRoot,'Example;ListView;headercontainer;title_Scenario','Scenario',()=>nav(workflow,scenarioView));
  const branch = ids.prefix+';ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
  action(listRoot,branch+';TreeExpander','',()=>{
    action(listRoot,branch+'>PostgreSQL;TreeText','PostgreSQL',()=>assert.fail('Wrong SQLite provider'));
    action(listRoot,branch+'>SQLite;TreeText','SQLite',insertBlank);
  });
  const handles = new WeakMap();
  const unwrap = input=>Array.isArray(input) ? input.map(unwrap) : handles.get(input) ?? input;
  const wrap = value => {
    const handle = {
      evaluate:(fn,input)=>fn(value,unwrap(input)),
      evaluateHandle:async(fn,input)=>wrap(await fn(value,unwrap(input))),
      dispose:async()=>{},
    };
    handles.set(handle,value);
    return handle;
  };
  globals.CSS = {escape:value=>value};
  const page = {
    ...fixture.page,
    evaluate:async expr=>structuredClone(await runInNewContext(expr,globals)),
    waitForTimeout:ms=>new Promise(resolve=>setTimeout(resolve,ms)),
    evaluateHandle:async expr=>wrap(runInNewContext(expr,globals)),
    locator(selector) {
      const get = ()=>{
        const node = selector.startsWith('#') ? fixture.components.get(selector.slice(1))?.el.dom
          : document.querySelectorAll(selector)[0];
        assert.ok(node?.isConnected,selector);
        return node;
      };
      const click = ({trial} = {}) => {
        const node = get();
        assert.ok(node?.onClick, selector);
        if (!trial) { gestures.push(node.textContent || 'Expand'); node.onClick(); }
      };
      return {
        click,dblclick:click,
        fill(value) { get().value = value; },
        press(key) { assert.equal(key,'Tab'); get().commit(); },
      };
    },
  };
  const runtime = createActionRuntime({
    ...workspaceContext,pinned:{actions:new Map(),selectors:new Map()},
    execute:code=>runInNewContext(code)(page),onRecord,
  });
  return {runtime,gestures,controller,workflow};
}

test('provider inspection expands the database tree and restores a read-only scenario', async () => {
  const fixture = connectionsFixture(true), op = findStudioOp('dock_connection_sqlite');
  const scope = {document_id:'doc-1',workflow_id:'wf-1'};
  const result = await fixture.runtime.runStudioOp(op,{...scope,operation_id:'providers',action:'check_provider'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output,{...scope,action:'check_provider',sqlite_available:true,
    database_providers:['PostgreSQL','SQLite'],package_saved:false});
  assert.equal(fixture.controller.Node.data.node,fixture.workflow);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Expand','Module','Scenario']);
  await assert.rejects(fixture.runtime.runStudioOp(op,{...scope,operation_id:'create',action:'create'}),/writable/);
});

test('provider inspection keeps the saved package path out of every journal record', async () => {
  const packagePath = '/<user>/secret-dir/sample.lgp';
  const records = [];
  const fixture = connectionsFixture(true, {packagePath, onRecord: record => records.push(record)});
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'), {
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'saved-providers',action:'check_provider',
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.ok(records.some(record => record.phase === 'studio_op_admitted'));
  assert.ok(records.some(record => record.phase === 'studio_op_completed'));
  for (const record of records) {
    assert.ok(!JSON.stringify(record).includes(packagePath), `Package path leaked in ${record.phase}`);
  }
});

test('read refuses an active SQLite card without selecting or disconnecting it', async () => {
  const fixture = connectionsFixture(false), op = findStudioOp('dock_connection_sqlite');
  const result = await fixture.runtime.runStudioOp(op,{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'active-read',action:'read',label:'Active SQLite',
  });
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
  assert.equal(result.error.code,'SQLITE_WIZARD_ACTIVE_CARD');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Module','Scenario']);
});

test('update reports a missing database warning, closes its details, and discards the edit', async () => {
  const missingDatabase = '/fixture/private/missing.db';
  const originalDatabase = '/fixture/existing.db';
  const fixture = connectionsFixture(false, {
    savedSqlite:{DatabasePath:originalDatabase,BusyTimeout:27},
    missingDatabase,
  });
  const op = findStudioOp('dock_connection_sqlite');
  const scope = {document_id:'doc-1',workflow_id:'wf-1',label:originalDatabase};
  const result = await fixture.runtime.runStudioOp(op, {
    ...scope,operation_id:'missing-database',action:'update',
    settings:{database:missingDatabase,create_if_missing:false},
  });
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
  assert.equal(result.error.code,'SQLITE_WIZARD_WARNING',JSON.stringify({error:result.error,gestures:fixture.gestures}));
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(result.output.diagnostic,{message:'Файл не найден',has_technical_details:true});
  assert.ok(!JSON.stringify(result).includes(missingDatabase));
  assert.ok(fixture.gestures.includes('OK'));
  assert.ok(fixture.gestures.includes('Да'));
  assert.equal(fixture.controller.Node.data.node,fixture.workflow);
  assert.equal(fixture.gestures.filter(gesture=>gesture === 'Настроить').length,2);
});

test('connect closes its native error and the wizard with a redacted diagnostic', async t => {
  const database = '/fixture/private/sample.sqlite';
  for (const [connectError,message] of [
    [`Файл «${database}» не найден`,'Database file is unavailable'],
    [`${database}: file is not a database`,'file is not a database'],
  ]) {
    await t.test(message,async () => {
      const fixture = connectionsFixture(false,{
        savedSqlite:{DatabasePath:database,BusyTimeout:27},connectError,
      });
      const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
        document_id:'doc-1',workflow_id:'wf-1',operation_id:'connect-error',action:'connect',label:database,
      });
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify({error:result.error,gestures:fixture.gestures}));
      assert.equal(result.error.code,'SQLITE_WIZARD_VALIDATION');
      assert.equal(result.cleanup_complete,true);
      assert.deepEqual(result.output.diagnostic,{message,has_technical_details:true});
      assert.ok(!JSON.stringify(result).includes(database));
      assert.deepEqual(fixture.gestures.slice(-5),['Подключиться','OK','Закрыть','Module','Scenario']);
      assert.equal(fixture.controller.Node.data.node,fixture.workflow);
    });
  }
});

test('update acknowledges native timeout validation on an untagged Ext.Msg with a numbered OK button', async () => {
  const fixture = connectionsFixture(false, {
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},timeoutValidation:true,
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'timeout-validation',action:'update',
    label:'Demo',settings:{timeout:2073600},
  });
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
  assert.equal(result.error.code,'SQLITE_WIZARD_VALIDATION');
  assert.equal(result.cleanup_complete,true);
  assert.ok(fixture.gestures.includes('OK'));
  assert.ok(!fixture.gestures.includes('Готово'));
  assert.equal(fixture.controller.Node.data.node,fixture.workflow);
});

test('update applies timeout and clear pool across both single-session transitions', async () => {
  const fixture = connectionsFixture(false, {
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,SingleConnectionMode:true,BusyTimeout:27},
  });
  const op = findStudioOp('dock_connection_sqlite');
  const scope = {document_id:'doc-1',workflow_id:'wf-1',label:'Demo',action:'update'};
  for (const [operation_id,settings] of [
    ['single-session-off',{single_session:false,timeout:42,clear_pool:true}],
    ['single-session-on',{single_session:true,clear_pool:false,timeout:15}],
  ]) {
    const result = await fixture.runtime.runStudioOp(op, {...scope,operation_id,settings});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    for (const [key,value] of Object.entries(settings)) assert.equal(result.output.settings[key],value,key);
  }
});

test('update can enable clear pool and single session before setting a disabled timeout', async () => {
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},timeoutRequiresSingleSession:true,
  });
  const settings = {single_session:true,clear_pool:true,timeout:15};
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'enable-single-with-timeout',
    action:'update',label:'Demo',settings,
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.cleanup_complete,true);
  assert.partialDeepStrictEqual(result.output.settings,settings);
});

test('blank create adds one inactive card and repeats only the receipt on the same operation ID', async () => {
  const fixture = connectionsFixture(false), op = findStudioOp('dock_connection_sqlite');
  const request = {document_id:'doc-1',workflow_id:'wf-1',operation_id:'new',action:'create'};
  const result = await fixture.runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output,{
    document_id:'doc-1',workflow_id:'wf-1',action:'create',connection_id:'10000000-0000-4000-8000-000000000002',
    status:'untested',active:false,provider:'sqlite',label:'SQLite',package_saved:false,wizard_opened:false,
  });
  assert.deepEqual(await fixture.runtime.runStudioOp(op,request),result);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Expand','SQLite','Module','Scenario']);
});

test('create, read and update accept a complete Ext collection from a local store with isLoaded false', async () => {
  const fixture = connectionsFixture(false, {
    collection:true, storeLoaded:false, savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},
  });
  const op = findStudioOp('dock_connection_sqlite');
  const scope = {document_id:'doc-1',workflow_id:'wf-1'};
  const created = await fixture.runtime.runStudioOp(op,{...scope,operation_id:'create',action:'create'});
  assert.equal(created.status,'SUCCEEDED',JSON.stringify(created.error));
  assert.equal(created.output.label,'SQLite');
  const read = await fixture.runtime.runStudioOp(op,{...scope,operation_id:'read',action:'read',label:'Demo'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read.error));
  assert.equal(read.output.settings.timeout,27);
  const updated = await fixture.runtime.runStudioOp(op,{
    ...scope,operation_id:'update',action:'update',label:'Demo',settings:{clear_pool:true},
  });
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated.error));
  assert.equal(updated.output.settings.clear_pool,true);
});

for (const [description, options] of [
  ['the backing store is loading',{storeLoading:true}],
  ['the backing store uses remote filtering',{storeRemoteFilter:true}],
  ['the local store is rebuilding its rows',{storeUpdating:1}],
  ['the collection count differs from its range',{incompleteCollection:true}],
]) {
  test(`create refuses an incomplete snapshot at rows when ${description}`, async () => {
    const fixture = connectionsFixture(false,{collection:true,...options});
    const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
      document_id:'doc-1',workflow_id:'wf-1',operation_id:'create',action:'create',
    });
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.error.code,'SQLITE_WIZARD_UNCONFIRMED');
    assert.match(result.error.message,/\bat rows\b/u);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(fixture.gestures,['Module','Подключения','Module','Scenario']);
  });
}

test('read waits for FileStorage and excludes directories with either type field', async () => {
  const database = '/fixture/sample.sqlite';
  const fixture = connectionsFixture(false, {
    savedSqlite:{DatabasePath:database,BusyTimeout:27}, filePicker:true,
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'picker-read',action:'read',
    label:database,inspect_file_picker:true,
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output.file_picker.visible_files,[
    {name:'invalid.sqlite',type:'sqlite'}, {name:'sample.sqlite',type:'sqlite'},
  ]);
  assert.ok(fixture.gestures.includes('Отмена'));
  assert.equal(fixture.controller.Node.data.node,fixture.workflow);
});

test('dock_connection_card applies clear pool before enabling single-session mode', async () => {
  const fixture = connectionsFixture(false, {
    collection:true, savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},
  });
  const settings = {clear_pool:true,single_session:true};
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_card'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'pool-before-single',
    action:'update_sqlite',label:'Demo',settings,
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,settings);
  assert.deepEqual(fixture.gestures.filter(gesture=>['ClearPoolOnDeactivate','SingleConnectionMode'].includes(gesture)),
    ['ClearPoolOnDeactivate','SingleConnectionMode']);
});
