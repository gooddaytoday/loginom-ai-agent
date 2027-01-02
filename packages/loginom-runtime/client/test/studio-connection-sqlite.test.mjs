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
  incompleteCollection = false, filePicker = false, timeoutValidation = false, timeoutRequiresSingleSession = false,
  saveDisabledPool = false, detailsFailure = false, staleDetails = false, connectWarning = false,
  connectList = false, connectChangesSettings = false, failSecondSave = false, queueScope,
  databaseHint = 'File path', rowDatabase, dragOpensExisting = false, createFromBlank = false,
  failDispose = false, failUnknownAfterMutation = false} = {}) {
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
  const savedSteps = [];
  const lock = {IsEmpty:!queueScope};
  const pageView = queueScope === 'page' ? {[Symbol('LockQueues')]:{[Symbol('WizardQueue')]:lock}} : {};
  const records = [{
    data:{Title:'Active SQLite',IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:1,
      ConnectionPath:'Demo',Data:{Guid:'10000000-0000-4000-8000-000000000001'}},
  }];
  const makeViewStore = () => makeStore(records,{loading:storeLoading,loaded:storeLoaded,remoteFilter:storeRemoteFilter});
  const store = makeViewStore();
  store.updating = storeUpdating;
  let insertConfiguredBlank;
  const insertBlank = () => {
    if (insertConfiguredBlank) return insertConfiguredBlank();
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
  const showNativeError = (message,heading = '',stale = false) => {
    const priorInfo = globals.bg.ext.errormessage?.ErrorMsg.FInstance.FErrorMessageInfo;
    const dialog = fixture.showErrorDialog(heading);
    dialog.children[0].style.display = heading ? 'block' : 'none';
    const messages = addElement(dialog,'div',{text:message});
    dialog.querySelector = selector=>dialog.querySelectorAll(selector)[0] ?? null;
    const ok = action(dialog,null,'OK',()=>dialog.remove(),{disabled:false});
    addElement(dialog,'button',{tid:'msgbox;btnDetais'});
    const box = bindMessageBox(dialog,'ok',ok);
    globals.bg.ext.errormessage = {ErrorMsg:{FInstance:{
      FMessageBox:box,FMessages:{el:{dom:messages}},FErrorMessageInfo:stale ? priorInfo : {},
    }}};
  };
  let configureExisting;
  if (savedSqlite) {
    const record = {
      data:{Title:savedSqlite.DatabasePath || 'SQLite',IconCls:'bg-vendor-icon-sqliteunidacdbconnection',ConnectionStatus:0,
        ConnectionPath:rowDatabase ?? savedSqlite.DatabasePath,Data:{Guid:'10000000-0000-4000-8000-000000000003'}},
    };
    const insert = ()=>{
      records.push(record);
      Object.assign(store,makeViewStore());
    };
    if (createFromBlank) insertConfiguredBlank = insert;
    else insert();
    const row = action(listRoot,'SQLite;row',record.data.Title,()=>{ selected = [record]; },{});
    let selected = [], saved = {SingleConnectionMode:false,ClearPoolOnDeactivate:false,...savedSqlite};
    listView.ListView = {getNode:()=>row,getRecord:()=>record};
    globals.bg.ext.GetSelectedGridRecords = ()=>selected;
    const wizardNode = {ParentNode:{ParentNode:connections,FConnectionNode:record.data.Data,Guid:record.data.Data.Guid}};
    const configure = action(listRoot,'Example;tbrActions;btnConfigConnection','Настроить',()=>{
      const base = ids.prefix+';WizardModelConnectionForm';
      const draft = {...saved};
      const wizard = addElement(document.body,'div',{tid:base,ext:queueScope === 'wizard' ? {
        [Symbol('LockQueue')]:lock,
      } : {}});
      const form = addElement(wizard,'div',{tid:base+';SQLiteUniDACDBConnectionWizard'});
      Object.assign(form,{scrollHeight:100,clientHeight:100});
      addElement(form,'div',{tid:base+';SQLiteUniDACDBConnectionWizard;pedDatabasePath',attrs:{'data-qtip':databaseHint}});
      const field = (name,ext)=>addElement(wizard,'div',{tid:base+';'+name,ext});
      const editor = name=>name.startsWith('fld') || name.startsWith('cbx') ? name : 'ped'+name+';ValueControl';
      const useValue = name=>({getValue:()=>{
        assert.ok(lock.IsEmpty,'SQLite wizard read before its queue was released');
        return draft[name];
      },disabled:false});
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
      field('fldLabel',{getValue:()=>draft.DatabasePath || 'SQLite'});
      field('fldDescription',{getValue:()=>draft.Comment ?? ''});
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
      const warn = () => {
        done.textContent = 'Всё равно продолжить';
        const warning = draft.DatabasePath ? `Файл «${draft.DatabasePath}» не найден` : 'Не указана строка подключения';
        if (staleDetails) globals.bg.ext.errormessage = {ErrorMsg:{FInstance:{FErrorMessageInfo:{}}}};
        const details = action(wizard,base+';btnError','Подробнее...',()=>showNativeError(warning,'',staleDetails));
        details.setAttribute('data-qtip',warning);
      };
      if (connectError || connectWarning) action(wizard,base+';btnExecute','Подключиться',()=>{
        if (connectWarning) return warn();
        if (connectChangesSettings) saved.BusyTimeout++;
        if (connectList) {
          selected = [];
          leave();
        }
        showNativeError(connectError,connectList ? '' : 'Переход запрещен');
      },{disabled:false});
      const done = action(wizard,base+';btnDone','Готово',()=>{
        const acceptingEmpty = done.textContent === 'Всё равно продолжить';
        if (failSecondSave && draft.SingleConnectionMode) {
          showNativeError('Значение не может быть больше 2073600');
          return;
        }
        if (!acceptingEmpty && missingDatabase !== undefined &&
          (draft.DatabasePath === '' || draft.DatabasePath === missingDatabase && !draft.CreateDBIfNotExists)) {
          warn();
          return;
        }
        saved = {...draft, ClearPoolOnDeactivate:poolControl.disabled && !saveDisabledPool
          ? saved.ClearPoolOnDeactivate : draft.ClearPoolOnDeactivate};
        savedSteps.push(saved);
        record.data.Title = draft.DatabasePath || 'SQLite';
        record.data.ConnectionPath = draft.DatabasePath;
        leave();
      },{disabled:false});
      nav(wizardNode,{FModelNode:record.data.Data,GetActivePage:()=>({View:pageView})});
    },{disabled:false});
    configureExisting = configure.onClick;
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
  let failDetailsRead = detailsFailure;
  addElement(listRoot,'div',{tid:'Connections;cntTile;ListView'});
  const handles = new WeakMap();
  const unwrap = input=>Array.isArray(input) ? input.map(unwrap) : handles.get(input) ?? input;
  const wrap = (value, isRoot = false) => {
    const handle = {
      evaluate(fn,input) {
        if (failDetailsRead && input?.[0] === 'detailsOK') {
          failDetailsRead = false;
          throw Error('Details observation interrupted');
        }
        return fn(value,unwrap(input));
      },
      evaluateHandle:async(fn,input)=>wrap(await fn(value,unwrap(input))),
      dispose:async()=>{ if (isRoot && failDispose) throw Error('Injected dispose failure'); },
    };
    handles.set(handle,value);
    return handle;
  };
  globals.CSS = {escape:value=>value};
  const page = {
    ...fixture.page,
    evaluate:async expr=>structuredClone(await runInNewContext(expr,globals)),
    waitForTimeout:ms=>{
      lock.IsEmpty = true;
      return new Promise(resolve=>setTimeout(resolve,ms));
    },
    mouse:{move:async()=>{},down:async()=>{},up:async()=>{
      assert.ok(dragOpensExisting);
      configureExisting();
    }},
    evaluateHandle:async expr=>wrap(runInNewContext(expr,globals), true),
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
        scrollIntoViewIfNeeded:async()=>{},
        boundingBox:async()=>get().getBoundingClientRect(),
        fill(value) { get().value = value; },
        press(key) { assert.equal(key,'Tab'); get().commit(); },
      };
    },
  };
  let executeCalls = 0;
  const runtime = createActionRuntime({
    ...workspaceContext,pinned:{actions:new Map(),selectors:new Map()},
    execute:async code=>{
      executeCalls++;
      const result = await runInNewContext(code)(page);
      if (failUnknownAfterMutation && !code.includes('"receipt_read":true')) {
        const ledger = page[Symbol.for('loginom-dock.operation-receipts.v1')];
        for (const entry of ledger.values()) entry.state = 'unknown';
        throw Error('Unhandled browser exception after mutation');
      }
      return result;
    },
    onRecord,
  });
  return {runtime,gestures,controller,workflow,savedSteps,executeCalls:()=>executeCalls};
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

for (const [missingDatabase,message] of [
  ['/fixture/private/missing.db','Файл не найден'], ['','Не указана строка подключения'],
]) test(`update reports the SQLite warning "${message}", closes details and discards the edit`, async () => {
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
  assert.deepEqual(result.output.diagnostic,{message,has_technical_details:true});
  if (missingDatabase) assert.ok(!JSON.stringify(result).includes(missingDatabase));
  assert.ok(fixture.gestures.includes('OK'));
  assert.ok(fixture.gestures.includes('Да'));
  assert.equal(fixture.controller.Node.data.node,fixture.workflow);
  assert.equal(fixture.gestures.filter(gesture=>gesture === 'Настроить').length,2);
});

for (const staleDetails of [true,false]) {
  test(staleDetails ? 'does not dismiss stale SQLite error details' : 'finally dismisses owned details after an observation error', async () => {
    const fixture = connectionsFixture(false,{
      savedSqlite:{DatabasePath:'/fixture/sample.sqlite',BusyTimeout:27},
      missingDatabase:'',staleDetails,detailsFailure:!staleDetails,
    });
    const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
      document_id:'doc-1',workflow_id:'wf-1',operation_id:'details-error',
      action:'update',label:'/fixture/sample.sqlite',settings:{database:''},
    });
    assert.equal(result.status,'AMBIGUOUS');
    assert.equal(result.cleanup_complete,!staleDetails);
    assert.deepEqual(fixture.gestures.filter(gesture=>['OK','Закрыть'].includes(gesture)),
      staleDetails ? [] : ['OK','Закрыть']);
  });
}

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
      assert.deepEqual(fixture.gestures.slice(-8),
        ['Подключиться','OK','Закрыть',database,'Настроить','Закрыть','Module','Scenario']);
      assert.equal(fixture.controller.Node.data.node,fixture.workflow);
    });
  }
});

for (const [name, options, status] of [
  ['a wizard warning',{connectWarning:true},'NOT_APPLIED'],
  ['an activation error over the list',{connectList:true},'NOT_APPLIED'],
  ['an unknown error',{connectError:'Ошибка соединения'},'AMBIGUOUS'],
  ['settings changed after a known error',{connectChangesSettings:true},'AMBIGUOUS'],
]) {
  test(`connect handles ${name} with a verified refusal or an ambiguous outcome`, async () => {
    const database = '/fixture/private/missing.sqlite';
    const fixture = connectionsFixture(false,{
      savedSqlite:{DatabasePath:database,BusyTimeout:27},missingDatabase:database,
      connectError:`Файл «${database}» не найден`,...options,
    });
    const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
      document_id:'doc-1',workflow_id:'wf-1',operation_id:'connect-missing',action:'connect',label:database,
    });
    assert.equal(result.status,status,JSON.stringify({error:result.error,gestures:fixture.gestures}));
    assert.equal(result.cleanup_complete,true);
    assert.equal(fixture.gestures.filter(gesture=>gesture === 'OK').length,1);
    assert.ok(!fixture.gestures.includes('Всё равно продолжить'));
    if (status === 'NOT_APPLIED') {
      assert.equal(result.error.code,'SQLITE_WIZARD_VALIDATION');
      assert.equal(fixture.gestures.filter(gesture=>gesture === 'Настроить').length,2);
    }
  });
}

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
  const settings = {single_session:true,clear_pool:true,timeout:31};
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'enable-single-with-timeout',
    action:'update',label:'Demo',settings,
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.cleanup_complete,true);
  assert.partialDeepStrictEqual(result.output.settings,settings);
  const steps = fixture.gestures.filter(gesture=>['ClearPoolOnDeactivate','SingleConnectionMode','Готово'].includes(gesture));
  assert.deepEqual(steps,['ClearPoolOnDeactivate','Готово','SingleConnectionMode','Готово']);
});

for (const acceptEmpty of [true,false,undefined]) {
  test(`two-step update on a blank SQLite card with accept_empty=${acceptEmpty}`, async () => {
    const fixture = connectionsFixture(false,{
      savedSqlite:{DatabasePath:'',SingleConnectionMode:false,ClearPoolOnDeactivate:false,BusyTimeout:0},
      missingDatabase:'',timeoutRequiresSingleSession:true,
    });
    const settings = {database:'',clear_pool:true,single_session:true,timeout:31};
    const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
      document_id:'doc-1',workflow_id:'wf-1',operation_id:'update-blank-with-pool',
      action:'update',label:'SQLite',settings,
      ...(acceptEmpty === undefined ? {} : {accept_empty:acceptEmpty}),
    });
    if (acceptEmpty) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
      assert.equal(fixture.savedSteps.length,2);
      assert.partialDeepStrictEqual(result.output.settings,settings);
      assert.equal(result.output.package_saved,false);
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
      assert.equal(result.error.code,'SQLITE_WIZARD_WARNING');
      assert.equal(fixture.savedSteps.length,0);
    }
    assert.equal(result.cleanup_complete,true);
  });
}

for (const [operation_id,database,accept_empty] of [
  ['replace-missing-database','/fixture/existing.db',false],
  ['clear-missing-database','',true],
  ['keep-missing-database',undefined,false],
]) test(`two-step update: ${operation_id}`, async () => {
  const missingDatabase = '/fixture/missing.db';
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:missingDatabase,BusyTimeout:27},missingDatabase,timeoutRequiresSingleSession:true,
  });
  const settings = {clear_pool:true,single_session:true,timeout:31,
    ...(database !== undefined && {database})};
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id,
    action:'update',label:missingDatabase,settings,accept_empty,
  });
  if (database === undefined) {
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
    assert.equal(result.error.code,'SQLITE_WIZARD_WARNING');
    assert.deepEqual(result.output.diagnostic,{message:'Файл не найден',has_technical_details:true});
    assert.equal(fixture.savedSteps.length,0);
  } else {
    assert.equal(result.status,'SUCCEEDED',JSON.stringify({
      error:result.error,status:result.status,saves:fixture.savedSteps.length,
    }));
    assert.equal(fixture.savedSteps.length,2);
    assert.partialDeepStrictEqual(fixture.savedSteps[0],{
      DatabasePath:database,SingleConnectionMode:false,ClearPoolOnDeactivate:true,BusyTimeout:27,
    });
    assert.partialDeepStrictEqual(result.output.settings,settings);
    assert.equal(result.output.package_saved,false);
  }
  assert.equal(result.cleanup_complete,true);
  assert.ok(!fixture.gestures.some(gesture=>['Save','Save As'].includes(gesture)));
});

for (const action of ['create','update']) test(`${action} saves the new address on the first pool step`, async () => {
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:'',BusyTimeout:0},missingDatabase:'',createFromBlank:action === 'create',
    timeoutRequiresSingleSession:true,
  });
  const settings = {database:'/fixture/sample.sqlite',single_session:true,clear_pool:true,timeout:31};
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:`${action}-single-with-pool`,action,settings,
    ...(action === 'update' && {label:'SQLite'}),
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.cleanup_complete,true);
  assert.partialDeepStrictEqual(result.output.settings,settings);
  assert.equal(fixture.savedSteps.length,2);
  assert.partialDeepStrictEqual(fixture.savedSteps[0],{
    DatabasePath:settings.database,SingleConnectionMode:false,ClearPoolOnDeactivate:true,BusyTimeout:0,
  });
  assert.equal(result.output.package_saved,false);
  assert.ok(!fixture.gestures.some(gesture=>['Save','Save As'].includes(gesture)));
});

test('update reports the second-step refusal after saving a repaired file path', async () => {
  const missingDatabase = '/fixture/missing.db';
  const database = '/fixture/existing.db';
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:missingDatabase,BusyTimeout:27},missingDatabase,failSecondSave:true,
    timeoutRequiresSingleSession:true,
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'repair-path-partial-save',
    action:'update',label:missingDatabase,settings:{database,single_session:true,clear_pool:true,timeout:31},
  });
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result.error));
  assert.equal(result.error.code,'SQLITE_WIZARD_VALIDATION');
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.savedSteps.length,1);
  assert.partialDeepStrictEqual(fixture.savedSteps[0],{
    DatabasePath:database,SingleConnectionMode:false,ClearPoolOnDeactivate:true,BusyTimeout:27,
  });
});

test('update reports a partial save when the second pool step is refused', async () => {
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},timeoutRequiresSingleSession:true,failSecondSave:true,
  });
  const op = findStudioOp('dock_connection_sqlite');
  const scope = {document_id:'doc-1',workflow_id:'wf-1',label:'Demo'};
  const result = await fixture.runtime.runStudioOp(op,{
    ...scope,operation_id:'pool-partial',action:'update',settings:{single_session:true,clear_pool:true,timeout:31},
  });
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result.error));
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.savedSteps.length,1);
  assert.partialDeepStrictEqual(fixture.savedSteps[0],{SingleConnectionMode:false,ClearPoolOnDeactivate:true,BusyTimeout:27});
});

test('update refuses a change to an already disabled clear-pool editor before editing', async () => {
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,SingleConnectionMode:true,BusyTimeout:27},
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'pool-disabled',
    action:'update',label:'Demo',settings:{clear_pool:true,timeout:31},
  });
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SQLITE_POOL_SETTINGS_CHANGED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(fixture.gestures,['Module','Подключения','Demo','Настроить','Закрыть','Module','Scenario']);
});

test('read by GUID omits stored title and comment and redacts the database hint in journals', async () => {
  const database = '/fixture/private/sample.sqlite', databaseHint = '/fixture/private/package/database';
  const records = [];
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:database,BusyTimeout:27,Comment:'Private comment'},
    databaseHint,onRecord:record=>records.push(record),
  });
  const op = findStudioOp('dock_connection_sqlite');
  const result = await fixture.runtime.runStudioOp(op,{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'private-read',
    action:'read',connection_id:'10000000-0000-4000-8000-000000000003',
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.ok(!Object.hasOwn(result.output.settings,'title'));
  assert.ok(!Object.hasOwn(result.output.settings,'comment'));
  assert.equal(result.output.wizard_state.database_hint,databaseHint);
  const completed = records.find(record=>record.phase === 'studio_op_completed');
  assert.ok(completed);
  for (const value of [database,databaseHint,'Private comment','wizard_state']) {
    assert.ok(!JSON.stringify(records).includes(value),value);
  }
  assert.deepEqual(op.redactForLog({output:{database_hint:databaseHint,'data-qtip':databaseHint}}).output,{});
});

for (const queueScope of ['wizard','page']) {
  test(`SQLite waits for the ${queueScope} lock queue before reading and editing`, async () => {
    const fixture = connectionsFixture(false,{
      savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},queueScope,
    });
    const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
      document_id:'doc-1',workflow_id:'wf-1',operation_id:'locked-wizard',
      action:'update',label:'Demo',settings:{clear_pool:true},
    });
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.settings.clear_pool,true);
  });
}

test('update refuses a wizard whose database differs from its list row', async () => {
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:'Other',InMemoryDB:true,BusyTimeout:27},rowDatabase:'Demo',
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'mismatch',
    action:'update',label:'Other',settings:{clear_pool:true},
  });
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/sqliteSettings/u);
  assert.ok(!fixture.gestures.includes('ClearPoolOnDeactivate'));
  assert.ok(!fixture.gestures.includes('Готово'));
});

test('drag never adopts or closes the wizard of an existing card', async () => {
  const fixture = connectionsFixture(false,{
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},dragOpensExisting:true,
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'),{
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'foreign-drag',action:'create',gesture:'drag',
  });
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.cleanup_complete,false);
  assert.match(result.error.message,/at wizard/u);
  assert.ok(!fixture.gestures.includes('Закрыть'));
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
    collection:true, saveDisabledPool:true, savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},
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

test('SQLite handle dispose failure after returning to scenario preserves verified receipt', async () => {
  const fixture = connectionsFixture(false, {
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},
    failDispose:true,
  });
  const result = await fixture.runtime.runStudioOp(findStudioOp('dock_connection_sqlite'), {
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'dispose-fault',
    action:'update',label:'Demo',settings:{clear_pool:true},
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.settings.clear_pool,true);
});

test('unknown SQLite browser receipt stops OPERATION_STILL_PENDING loops and forbids automatic recovery or replay', async () => {
  const fixture = connectionsFixture(false, {
    savedSqlite:{DatabasePath:'Demo',InMemoryDB:true,BusyTimeout:27},
    failUnknownAfterMutation:true,
  });
  const op = findStudioOp('dock_connection_sqlite');
  const request = {
    document_id:'doc-1',workflow_id:'wf-1',operation_id:'sqlite-unknown',
    action:'update',label:'Demo',settings:{clear_pool:true},
  };
  const initial = await fixture.runtime.runStudioOp(op, request);
  assert.equal(initial.status,'AMBIGUOUS');
  assert.equal(initial.effect_possible,true);
  assert.equal(initial.cleanup_complete,false);
  for (let attempt = 0; attempt < 3; attempt++) {
    const inspected = await fixture.runtime.inspect({operationId:'sqlite-unknown'});
    assert.equal(inspected.output.state,'pending');
    assert.equal(inspected.output.effect_state,'unknown');
    assert.equal(inspected.output.cleanup_confirmed,false);
    assert.equal(inspected.output.outcome.status,'AMBIGUOUS');
    assert.equal(inspected.output.outcome.effect_possible,true);
    assert.equal(inspected.output.outcome.error.code,'BROWSER_OPERATION_UNKNOWN');
    assert.notEqual(inspected.output.outcome.error.code,'OPERATION_STILL_PENDING');
    assert.deepEqual(inspected.output.recovery_options,[]);
    assert.deepEqual(inspected.output.next_steps,[]);
  }
  await assert.rejects(fixture.runtime.recover('sqlite-unknown', {
    strategy:'accept_observed_state',recoveryOperationId:'r1',observationId:'o1',
  }));
  const callsBeforeReplay = fixture.executeCalls();
  const replayed = await fixture.runtime.runStudioOp(op, request);
  assert.equal(replayed.status,'AMBIGUOUS');
  assert.equal(replayed.error.code,'BROWSER_OPERATION_UNKNOWN');
  assert.equal(fixture.executeCalls(),callsBeforeReplay);
  await assert.rejects(
    fixture.runtime.runStudioOp(op, {...request,operation_id:'sqlite-next'}),
    /Resolve the pending Dock operation first/,
  );
});
