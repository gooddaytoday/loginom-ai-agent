import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createActionRuntime} from '../../lib/executor.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {pinActionCatalog,BUNDLED_CATALOG_RELEASES} from '../../lib/action-catalog.mjs';
import {readPreparedNodeContext} from '../../lib/node-context.mjs';
import {createCandidateNodeSupport} from '../../lib/node-support.mjs';
import {runLive,runMatrix} from './studio-live.mjs';
import {sqlitePragmaCases,verifyPragma} from './studio-live-sqlite.mjs';

const tool = 'dock_connection_sqlite', label = 'SQLite QA';
const step = (id,action,args = {},expected = {})=>({id,tool,args:{action,...args},expected:{package_saved:false,...expected}});
const refused = (id,action,args,code,expected = {})=>({...step(id,action,args),status:'NOT_APPLIED',code,expected});
const update = (id,settings)=>step(id,'update',{label,settings},{settings});
const fields = ('InMemoryDB DatabasePath Login Password LoginPrompt UseEncryption CreateDBIfNotExists '+
  'PragmaCacheSize PragmaSynchronous PragmaJournalMode PragmaTempStore NoCaseAsUnicode LowUpUnicode '+
  'LikeMode SystemTables QuotedObjectNames WithoutClient ClearPoolOnDeactivate SingleConnectionMode BusyTimeout').split(' ');
const filter_value = '*.db; *.sdb; *.sqlite; *.db3; *.s3db; *.sqlite3; *.sl3';

async function analystCases({run,runtime,state}, paths) {
  const {database,invalid,missing,created} = paths;
  const memory = {mode:'memory',database:'QA',label_mode:'custom',title:label};
  const file = {mode:'file',database,create_if_missing:false};
  const valid = await run([
    step('provider','check_provider',{},{
      sqlite_available:true,database_providers:['BigQuery','ClickHouse','Firebird','MS SQL','MySQL','ODBC','Oracle','PostgreSQL','SQLite'],
    }),
    step('blank','create',{},{active:false,status:'untested',wizard_opened:false}),
    step('drag','create',{gesture:'drag'},{active:false,status:'untested',wizard_opened:true}),
    step('configured','create',{settings:memory},{active:false,label,settings:memory,file_creation_possible:false,journal_change_possible:false}),
    step('read','read',{label},{settings:memory,wizard_state:{
      visible_fields:fields.map(name=>'ped'+name),hidden_fields:['pedCharacterSet','pedConnectionTimeout','pedLockTimeout'],
      spinners:{cache_size:true,timeout:true},variable_editors_available:0},
    }),
  ]);
  for (const [id,settings,message] of [
    ['negative-timeout',{timeout:-1},/timeout/iu], ['oversize-timeout',{timeout:2073601},/timeout/iu],
    ['cache-overflow',{cache_size:2147483648},/cache_size/iu], ['blank-title',{label_mode:'custom',title:''},/title/iu],
    ['saved-password',{encrypted:true,login_prompt:false},/SQLITE_SAVED_PASSWORD_UNSUPPORTED/],
  ]) {
    await assert.rejects(run([step(id,'update',{label,settings})]),message,id);
    valid.push(id);
  }
  valid.push(...await run([
    update('timeout-zero',{timeout:0}), update('timeout-max',{timeout:2073600}), update('cache-zero',{cache_size:0}),
    update('pool',{clear_pool:true,timeout:27}),
    step('single','update',{label,settings:{single_session:true}},{settings:{single_session:true,clear_pool:true,timeout:27}}),
    step('pooled','update',{label,settings:{single_session:false}},{settings:{single_session:false,clear_pool:true,timeout:27}}),
    update('pool-reset',{clear_pool:false}),
    update('pool-joint',{single_session:true,clear_pool:true,timeout:31}),
    refused('empty-warning','update',{label,settings:{mode:'file',database:''}},'SQLITE_WIZARD_WARNING',
      {diagnostic:{message:'Не указана строка подключения',has_technical_details:true}}),
    step('empty-accepted','update',{label,settings:{mode:'file',database:''},accept_empty:true},{settings:{mode:'file',database:''}}),
    step('cancel-picker','cancel',{label,file_picker:'cancel',settings:{label_mode:'auto'}},{settings:{...memory,mode:'file',database:''}}),
    step('picker-open','update',{label,file_picker:'open',settings:file},{settings:file}),
    step('picker-read','read',{label,inspect_file_picker:true},{file_picker:{
      filter_value,filter_label:'Базы данных SQLite ('+filter_value+')',path_kind:'Абсолютный',
      visible_files:[{name:'invalid.sqlite',type:'sqlite'},{name:'sample.sqlite',type:'sqlite'}],
    },wizard_state:{database_hint:'Используются относительные пути базового пакета',has_picker:true}}),
    step('bad-file','test',{label,settings:{database:invalid}},{test_passed:false,diagnostic:{message:'file is not a database'},settings:file}),
    step('missing','test',{label,settings:{database:missing,create_if_missing:false}},
      {test_passed:false,file_creation_possible:false,diagnostic:{message:'Database file is unavailable'},settings:file}),
    step('explicit-file-creation','test',{label,settings:{database:created,create_if_missing:true}},
      {test_passed:true,file_creation_possible:true,settings:file}),
    step('prompt-flags','update',{label,settings:{encrypted:true}},{settings:{encrypted:true,login_prompt:true}}),
    refused('prompt','test',{label,settings:{mode:'memory',database:'Prompt QA'}},'SQLITE_PASSWORD_PROMPT_REQUIRED'),
    update('clear-encryption',{encrypted:false,login_prompt:false}),
    step('connect','connect',{label},{active:true}),
    refused('active-read','read',{label},'SQLITE_WIZARD_ACTIVE_CARD'),
    step('disconnect','disconnect',{label},{active:false}), step('disconnect-again','disconnect',{label},{active:false}),
  ]));
  const refreshed = await runtime.runStudioOp(findStudioOp(tool),{
    operation_id:'refresh',document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,
    action:'update',label,refresh_title:true,
  });
  assert.equal(refreshed.status,'SUCCEEDED','refresh');
  assert.partialDeepStrictEqual(refreshed.output,{package_saved:false,settings:{title:'SQLite'}},'refresh');
  valid.push('refresh',...await run([
    step('restore-label','update',{connection_id:refreshed.output.connection_id,
      settings:{label_mode:'custom',title:label}},{settings:{title:label}}),
    step('automatic','update',{label,settings:{label_mode:'auto'}},{settings:{label_mode:'auto',title:database}}),
  ]));
  return valid;
}

async function createMatrixRuntime({page,state,execute}) {
  const release = JSON.parse(await readFile(new URL('../../../../product/loginom-release.json',import.meta.url),'utf8'));
  const pinned = await pinActionCatalog(null,{manifestUri:release.actionManifestUri,manifestSha256:release.actionManifestSha256,
    allowCandidate:true,releases:BUNDLED_CATALOG_RELEASES});
  const targetOrigin = new URL(page.url()).origin, targetBuild = pinned.compatibility.loginom_build;
  const metadata = {sessionId:'live',workspaceReady:true,workflowRef:state.workflow_ref,
    workspacePreparation:{operation_id:'prepare',state}};
  return createActionRuntime({pinned,allowCandidate:true,targetOrigin,targetBuild,execute,
    studioWorkspace:{metadata,loginomUrl:page.url()}, ...createCandidateNodeSupport({targetOrigin,targetBuild}),
    getPreparationReceipt:id=>id === 'prepare' ? state : null,
    getNodeContractPins:()=>({...pinned.pins,skillRevision:'live',loginomProfile:pinned.compatibility}),
    onRecord:async record=>record});
}

async function checkImportRefusals(page, state, node) {
  const {document_id,workflow_ref} = state;
  const shape = await readPreparedNodeContext(page,{document_id,workflow_ref,node});
  assert.ok(shape.verified && shape.surface === 'graph','negative cases require the configured import node');

  const timeout = 15000;
  const visibleTid = tid=>page.locator('[data-tid='+JSON.stringify(tid)+']:visible');
  const root = workflow_ref.prefix+';WizrdMCF';
  const importRoot = root+';DBImportWizard;';
  const graphNode = visibleTid(shape.tid);
  const wizard = visibleTid(root);
  const windows = page.locator('.x-window:visible');
  const messageBoxes = windows.and(page.locator('.x-message-box'));
  const tableModeTid = importRoot+'rbTable;DisplayEl';
  const waitForConfirmation = ({readyTid,readyVisible,expectedText})=>page.waitForFunction(
    ({readyTid,readyVisible,expectedText})=>{
      const visible = el=>Boolean(el?.checkVisibility({checkVisibilityCSS:true}));
      const dialogs = [...document.querySelectorAll('[role="dialog"],.x-message-box,.x-window')].filter(visible);
      if (!dialogs.length) {
        const ready = document.querySelector('[data-tid='+JSON.stringify(readyTid)+']');
        return visible(ready) === readyVisible;
      }
      if (dialogs.length !== 1) return null;
      const [dialog] = dialogs;
      const box = Ext.getCmp(dialog.id);
      const normalize = text=>typeof text === 'string' ? text.replace(/\s+/gu,' ').trim() : '';
      if (box?.el?.dom !== dialog || normalize(dialog.innerText) !== expectedText) return null;

      const buttons = [...dialog.querySelectorAll('[data-tid$=";tlb;yes"]')].filter(visible);
      if (buttons.length !== 1) return null;
      const [button] = buttons;
      const control = Ext.getCmp(button.id);
      if (control?.el?.dom !== button || control.disabled === true || button.disabled ||
        button.closest('.x-btn-disabled,.x-item-disabled,[aria-disabled="true"]') ||
        button.getAttribute('aria-disabled') === 'true' || normalize(button.textContent) !== 'Да') return null;
      return button;
    },{readyTid,readyVisible,expectedText},{timeout});
  const next = visibleTid(root+';btnNext');
  const tableMode = visibleTid(tableModeTid);
  const fields = visibleTid(importRoot+'grdTableFields').locator('[data-recordid]:visible');
  const tree = importRoot+'pnlDBObjects;headercontainer;text_0>';
  const tables = tree+'Таблицы';
  const sample = visibleTid(tables+'>sample;TreeText');
  const order = visibleTid(tables+'>order;TreeText');
  const pin = ()=>page.evaluateHandle(()=>{
    const controller = bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
    const instance = bg.ext.errormessage?.ErrorMsg?.FInstance;
    return {controller,exception:controller.FException,cfg:instance?.FMessageBox?.cfg,info:instance?.FErrorMessageInfo};
  });
  const outcome = (before, token, {allowFields = false, detailsOnly = false} = {})=>page.waitForFunction(
    ({before,root,importRoot,token,allowFields,detailsOnly})=>{
      const visible = el=>el?.checkVisibility({checkVisibilityCSS:true});
      const tid = value=>document.querySelector('[data-tid='+JSON.stringify(value)+']');
      const controller = bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
      const wizard = tid(root);
      if (controller !== before.controller || !visible(wizard) || !wizard.contains(tid(importRoot+'rbTable;DisplayEl'))) return null;
      const dialogs = [...document.querySelectorAll('.x-window')].filter(visible);
      if (dialogs.length) {
        const [dialog] = dialogs, instance = bg.ext.errormessage?.ErrorMsg?.FInstance, box = instance?.FMessageBox;
        const messages = instance?.FMessages?.el?.dom, ok = box?.msgButtons?.ok, button = ok?.el?.dom;
        const detail = messages?.textContent ?? '';
        if (dialogs.length !== 1 || box?.el?.dom !== dialog || Ext.getCmp(dialog.id) !== box ||
          box.cfg?.title !== 'Loginom 7.4.2' || box.cfg === before.cfg ||
          !instance.FErrorMessageInfo || instance.FErrorMessageInfo === before.info ||
          !visible(messages) || !dialog.contains(messages) || !/syntax error|ошибка синтаксиса/iu.test(detail) ||
          !detail.toLowerCase().includes(token) || !dialog.contains(button) || !visible(button) ||
          ok.disabled !== false || !/^msgbox(?:-\d+)?;tlb;ok$/u.test(button.getAttribute('data-tid')) ||
          button.textContent.trim() !== 'OK') return null;
        return {kind:'dialog',button};
      }
      const warning = tid(root+';btnError');
      if (!detailsOnly && controller.FException && controller.FException !== before.exception &&
        visible(warning) && wizard.contains(warning)) return {kind:'warning',button:warning};
      const table = tid(importRoot+'grdTableFields');
      if (allowFields && visible(table) && table.querySelector('[data-recordid]')) return {kind:'fields'};
      return null;
    },{before,root,importRoot,token,allowFields,detailsOnly},{timeout});
  const acknowledge = async (result,before,token)=>{
    const kind = await result.evaluate(value=>value.kind);
    const button = (await result.getProperty('button')).asElement();
    try { await button.click({timeout}); }
    finally { await button.dispose(); }
    if (kind === 'warning') {
      const details = await outcome(before,token,{detailsOnly:true});
      try { await acknowledge(details,before,token); }
      finally { await details.dispose(); }
    }
    await messageBoxes.waitFor({state:'hidden',timeout});
  };

  let ownsWizard = false;
  try {
    assert.equal(await windows.count(),0,'open import settings from the prepared graph');
    await graphNode.click({timeout});
    await visibleTid(shape.tid+';Setting').click({timeout});
    const deactivation = await waitForConfirmation({
      readyTid:tableModeTid,readyVisible:true,
      expectedText:'Loginom 7.4.2 Настройка узла приведет к его деактивации. '+
        'Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет',
    });
    try {
      const yes = deactivation.asElement();
      if (yes) {
        const pending = await readPreparedNodeContext(page,{document_id,workflow_ref,node});
        assert.ok(pending.verified && pending.pending_wizard_node,'deactivation must belong to the selected import node');
        await yes.click({timeout});
      }
    } finally { await deactivation.dispose(); }
    await tableMode.waitFor({state:'visible',timeout});
    const opened = await readPreparedNodeContext(page,{document_id,workflow_ref,node});
    assert.ok(opened.verified && opened.surface === 'wizard' && opened.tid === root,'wrong import wizard');
    ownsWizard = true;
    await tableMode.click({timeout});
    if (!await sample.count()) await visibleTid(tables+';TreeExpander').click({timeout});
    await sample.waitFor({state:'visible',timeout});
    await order.waitFor({state:'visible',timeout});
    const treeItems = await page.locator('[data-tid^='+JSON.stringify(tree)+'][data-tid$=";TreeText"]:visible')
      .allTextContents();
    const names = treeItems.map(text=>text.trim());
    assert.ok(names.includes('sample') && names.includes('order') && !names.includes('sqlite_master'),'system-hidden');

    const beforeTable = await pin();
    try {
      await order.dblclick({timeout});
      const first = await outcome(beforeTable,'order',{allowFields:true});
      try {
        if (await first.evaluate(value=>value.kind) === 'fields') {
          await fields.first().waitFor({state:'visible',timeout});
          await next.click({timeout});
          const result = await outcome(beforeTable,'order');
          try { await acknowledge(result,beforeTable,'order'); }
          finally { await result.dispose(); }
        } else {
          await acknowledge(first,beforeTable,'order');
        }
      } finally { await first.dispose(); }
    } finally { await beforeTable.dispose(); }

    await visibleTid(importRoot+'rbSQL;DisplayEl').click({timeout});
    const editor = visibleTid(importRoot+'cmpQueryCM').locator('.CodeMirror:visible');
    await editor.click({timeout});
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText("SELECT 'Яблоко' iLIKE 'я%'");
    const beforeQuery = await pin();
    try {
      await visibleTid(importRoot+'btnPreview').click({timeout});
      const result = await outcome(beforeQuery,'я%');
      try { await acknowledge(result,beforeQuery,'я%'); }
      finally { await result.dispose(); }
    } finally { await beforeQuery.dispose(); }
  } finally {
    if (ownsWizard && await wizard.count() && !await windows.count()) {
      await visibleTid(root+';btnClose').click({timeout});
      const discard = await waitForConfirmation({
        readyTid:root,readyVisible:false,
        expectedText:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет',
      });
      try { await discard.asElement()?.click({timeout}); }
      finally { await discard.dispose(); }
    }
    await wizard.waitFor({state:'hidden',timeout});
    await page.locator('.x-window:visible,.x-mask-msg:visible').first().waitFor({state:'hidden',timeout});
    await graphNode.waitFor({state:'visible',timeout});
  }
}

async function consumerCases({page,state,run,runtime}, database, {start,end,checkFilter}) {
  const consumer = {};
  const runImport = async(id, predicate)=>{
    const result = await runtime.runNodeApply({document_id:state.document_id,workflow_ref:state.workflow_ref,
      operation_id:'import-'+id,contract_revision:'1.0.0',inputs:[],mappings:[],mode:predicate.table?'table':'sql',
      target:consumer.node?{kind:'existing',type:'imports.database',ref:consumer.node}:{kind:'new',type:'imports.database'},
      parameters:{database:{database_path:database,...predicate}},finish:'execute',
      read:{ports:[0],sample_rows:8,require_exact_numbers:false},budgets:{configure_ms:90000,execute_ms:30000,total_ms:120000}});
    if (result.status === 'SUCCEEDED') consumer.node = result.output.node;
    return result;
  };
  const assertImportSucceeded = (result,id)=>{
    const code = result.error?.code;
    const message = typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? id+' '+code : id;
    if (result.status !== 'SUCCEEDED') console.error('SQLite import failed',message);
    assert.equal(result.status,'SUCCEEDED',message);
  };
  const disconnect = id=>run([step('off-'+id,'disconnect',{label:database},{active:false})]);
  const cells = result=>result.output.output.ports[0].sample.map(row=>row.map(cell=>cell.value??cell.display_text));
  const checked = [];
  if (checkFilter) {
    const inventory = await runtime.runStudioOp(findStudioOp(tool),{
      operation_id:'check-file-filter',document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,
      action:'read',label:database,inspect_file_picker:true,
    });
    assert.equal(inventory.status,'SUCCEEDED');
    const files = inventory.output.file_picker.visible_files.map(file=>file.name);
    assert.ok(files.includes('sample.sqlite') && files.includes('invalid.sqlite') && !files.includes('sample.csv'));
    checked.push('check-file-filter');
  }
  for (const [index,{id,cache_size,synchronous,journal,temp,expected,sql}] of sqlitePragmaCases().slice(0,6).entries()) {
    if (index < start || index >= end) continue;
    const unicode = index === 0;
    const like = index === 0 || index === 2 ? 'unicode' : index === 1 ? 'sensitive' : 'ascii';
    const settings = {single_session:true,cache_size,synchronous,journal,temp,
      unicode_case:unicode,unicode_nocase:index<2,like,system_tables:unicode,quote_names:index!==1};
    await run([step('pragma-'+id,'update',{label:database,settings},{settings})]);
    const pragma = await runImport(id,{sql});
    assertImportSucceeded(pragma,id);
    verifyPragma(pragma.output.output,expected);
    const comparisons = await runImport(id+'-compare',{sql:`SELECT
      ('A' COLLATE BINARY = 'a'), ('A' COLLATE RTRIM = 'A '),
      ('Я' COLLATE UNICODE = 'я'), ('Я' COLLATE LOCALIZED = 'я'), ('Я' COLLATE NOCASE = 'я'),
      lower('ЯZ'), upper('яz'), ('Я' LIKE 'я'), ('A' LIKE 'a'), iLIKE('я', 'Я')`});
    assertImportSucceeded(comparisons,id+'-compare');
    assert.deepEqual(cells(comparisons)[0].map(String),
      ['0','1','0','0',index<2?'1':'0',unicode?'яz':'Яz',unicode?'ЯZ':'яZ',
        like==='unicode'?'1':'0',like==='sensitive'?'0':'1','1']);
    if (index === 0) {
      const sample = await runImport('sample',{sql:'SELECT count(*),sum(id),sum(amount) FROM sample'});
      assertImportSucceeded(sample,'sample');
      assert.deepEqual(cells(sample)[0].map(String),['8','15','80']);
      const system = await runImport('system',{table:'sqlite_master'});
      assertImportSucceeded(system,'system');
    }
    if (index === 1) {
      await checkImportRefusals(page,state,consumer.node);
      checked.push('system-hidden','without-quotes','ilike-operator');
    }
    if (index === 2) {
      const quoted = await runImport('quoted',{table:'order'});
      assertImportSucceeded(quoted,'quoted');
      assert.deepEqual(cells(quoted)[0].map(String),['17']);
    }
    checked.push(id,...await disconnect(id));
  }
  return checked;
}

async function withFixtures(context, runCases, {analystFiles = false} = {}) {
  const {page,state} = context, parent = process.env.STUDIO_QA_DIRECTORY;
  assert.ok(parent?.startsWith('/') && !parent.includes('..'));
  const dir = parent+'/sqlite-ops-'+randomUUID();
  const paths = {database:dir+'/sample.sqlite'};
  if (analystFiles) Object.assign(paths,{
    invalid:dir+'/invalid.sqlite',missing:dir+'/missing.sqlite',created:dir+'/created.sqlite',csv:dir+'/sample.csv',
  });
  const local = join(process.env.ATTEMPT_DIR,'sqlite-ops-'+randomUUID()+'.sqlite');
  const db = new DatabaseSync(local);
  try {
    db.exec(`CREATE TABLE sample(id INTEGER, amount INTEGER);
      INSERT INTO sample VALUES (1,10),(1,10),(2,10),(2,10),(2,10),(2,10),(2,10),(3,10);
      CREATE TABLE "order"("select" INTEGER); INSERT INTO "order" VALUES (17)`);
  } finally { db.close(); }
  const bytes = await readFile(local).finally(()=>unlink(local));
  const files = [[paths.database,[...bytes]]];
  if (analystFiles) files.push([paths.invalid,[97,44,98,10]],[paths.csv,[97,44,98,10]]);
  const fs = await page.evaluateHandle(()=>bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session.get_FileStorage());
  let owned = false;
  try {
    owned = await fs.evaluate(async(storage,path)=>!await storage.DirectoryExists(path) && await storage.CreateDirectory(path),dir);
    assert.equal(owned,true,'QA directory unavailable');
    for (const [path,content] of files) {
      await fs.evaluate(async(storage,{path,content})=>{
        const file = await storage.CreateFile(path);
        try { await file.WriteBuffer(Uint8Array.from(content)); }
        finally { await ReleaseObject(file,true); }
      },{path,content});
    }
    const runtime = await createMatrixRuntime(context);
    const matrixContext = {page,state,runtime,run:cases=>runMatrix(runtime,state,cases)};
    return await runCases(matrixContext,paths,fs);
  } finally {
    try {
      if (owned) await fs.evaluate(async(storage,{dir,paths})=>{
        for (const path of paths) if (await storage.FileExists(path)) await storage.DeleteFile(path);
        await storage.RemoveDirectory(dir);
        if (await storage.DirectoryExists(dir) !== false) throw Error('SQLite matrix directory cleanup failed');
      },{dir,paths:[...Object.values(paths),paths.database+'-wal',paths.database+'-shm',paths.database+'-journal']});
    } finally { await fs.dispose(); }
  }
}

// Keep each session below Studio's ten-entry process history limit.
function primaryMatrix(context) {
  return withFixtures(context,async (matrixContext,paths,fs)=>{
    const analyst = await analystCases(matrixContext,paths);
    const consumer = await consumerCases(matrixContext,paths.database,{start:0,end:3,checkFilter:true});
    assert.equal(await fs.evaluate((storage,path)=>storage.FileExists(path),paths.created),true);
    return analyst.concat(consumer);
  },{analystFiles:true});
}

function tailMatrix(context) {
  return withFixtures(context,async (matrixContext,{database})=>{
    const {run} = matrixContext;
    const settings = {mode:'file',database,create_if_missing:false,label_mode:'auto'};
    try {
      const created = await run([step('tail-create','create',{settings},{
        active:false,settings:{...settings,title:database},
      })]);
      return created.concat(await consumerCases(matrixContext,database,{start:3,end:6,checkFilter:false}));
    } finally {
      await run([step('tail-cleanup','disconnect',{label:database},{active:false})]).catch(()=>{});
    }
  });
}

if (import.meta.main) {
  try {
    const primary = await runLive(primaryMatrix);
    const tail = await runLive(tailMatrix);
    assert.equal(primary.save,0);
    assert.equal(primary.save_as,0);
    assert.equal(tail.save,0);
    assert.equal(tail.save_as,0);
    console.log(JSON.stringify({
      passed:primary.passed.concat(tail.passed),save:primary.save+tail.save,save_as:primary.save_as+tail.save_as,
    }));
  } catch (error) {
    console.error('SQLite operations matrix failed',error.name);
    process.exitCode = 1;
  }
}
