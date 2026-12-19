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
  const confirm = page.locator('.x-window:visible [data-tid$=";tlb;yes"]:visible');
  const ok = page.locator('.x-window:visible [data-tid$=";tlb;ok"]:visible');
  const error = visibleTid('msgbox;cnt').or(visibleTid(root+';btnError'));
  const next = visibleTid(root+';btnNext');
  const tableMode = visibleTid(importRoot+'rbTable;DisplayEl');
  const tree = importRoot+'pnlDBObjects;headercontainer;text_0>';
  const tables = tree+'Таблицы';
  const sample = visibleTid(tables+'>sample;TreeText');
  const order = visibleTid(tables+'>order;TreeText');
  const closeError = async()=>{
    if (await ok.count()) await ok.click({timeout});
  };

  try {
    await graphNode.click({button:'right',timeout});
    await page.locator('.x-menu:visible .x-menu-item-text').filter({hasText:/^Настроить$/u}).click({timeout});
    await tableMode.or(confirm).first().waitFor({state:'visible',timeout});
    if (await confirm.count()) await confirm.click({timeout});
    await tableMode.click({timeout});
    if (!await sample.count()) await visibleTid(tables+';TreeExpander').click({timeout});
    await sample.waitFor({state:'visible',timeout});
    await order.waitFor({state:'visible',timeout});
    const treeItems = await page.locator('[data-tid^='+JSON.stringify(tree)+'][data-tid$=";TreeText"]:visible')
      .allTextContents();
    const names = treeItems.map(text=>text.trim());
    assert.ok(names.includes('sample') && names.includes('order') && !names.includes('sqlite_master'),'system-hidden');

    await order.dblclick({timeout});
    const fields = visibleTid(importRoot+'grdTableFields').locator('[data-recordid]:visible');
    await error.or(fields).first().waitFor({state:'visible',timeout});
    if (!await error.count()) await next.click({timeout});
    await error.first().waitFor({state:'visible',timeout});
    await closeError();

    await visibleTid(importRoot+'rbSQL;DisplayEl').click({timeout});
    const editor = visibleTid(importRoot+'cmpQueryCM').locator('.CodeMirror:visible');
    await editor.click({timeout});
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText("SELECT 'Яблоко' iLIKE 'я%'");
    await error.first().waitFor({state:'hidden',timeout});
    await next.click({timeout});
    await error.first().waitFor({state:'visible',timeout});
    await closeError();
  } finally {
    await closeError();
    if (await wizard.count()) {
      await visibleTid(root+';btnClose').click({timeout});
      const closed = page.locator('body').filter({hasNot:wizard});
      await closed.or(confirm).first().waitFor({state:'visible',timeout});
      if (await confirm.count()) await confirm.click({timeout});
    }
    await wizard.waitFor({state:'hidden',timeout});
    await page.locator('.x-window:visible,.x-mask-msg:visible').first().waitFor({state:'hidden',timeout});
    await graphNode.waitFor({state:'visible',timeout});
  }
}

async function consumerCases({page,state,run,runtime}, database) {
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
  const disconnect = id=>run([step('off-'+id,'disconnect',{label:database},{active:false})]);
  const cells = result=>result.output.output.ports[0].sample.map(row=>row.map(cell=>cell.value??cell.display_text));
  const inventory = await runtime.runStudioOp(findStudioOp(tool),{
    operation_id:'check-file-filter',document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,
    action:'read',label:database,inspect_file_picker:true,
  });
  assert.equal(inventory.status,'SUCCEEDED');
  const files = inventory.output.file_picker.visible_files.map(file=>file.name);
  assert.ok(files.includes('sample.sqlite') && files.includes('invalid.sqlite') && !files.includes('sample.csv'));
  const checked = ['check-file-filter'];
  for (const [index,{id,cache_size,synchronous,journal,temp,expected,sql}] of sqlitePragmaCases().slice(0,6).entries()) {
    const unicode = index === 0;
    const like = index === 0 || index === 2 ? 'unicode' : index === 1 ? 'sensitive' : 'ascii';
    const settings = {single_session:true,cache_size,synchronous,journal,temp,
      unicode_case:unicode,unicode_nocase:index<2,like,system_tables:unicode,quote_names:index!==1};
    await run([step('pragma-'+id,'update',{label:database,settings},{settings})]);
    const pragma = await runImport(id,{sql});
    assert.equal(pragma.status,'SUCCEEDED',id);
    verifyPragma(pragma.output.output,expected);
    const comparisons = await runImport(id+'-compare',{sql:`SELECT
      ('A' COLLATE BINARY = 'a'), ('A' COLLATE RTRIM = 'A '),
      ('Я' COLLATE UNICODE = 'я'), ('Я' COLLATE LOCALIZED = 'я'), ('Я' COLLATE NOCASE = 'я'),
      lower('ЯZ'), upper('яz'), ('Я' LIKE 'я'), ('A' LIKE 'a'), iLIKE('я', 'Я')`});
    assert.equal(comparisons.status,'SUCCEEDED',id);
    assert.deepEqual(cells(comparisons)[0].map(String),
      ['0','1','0','0',index<2?'1':'0',unicode?'яz':'Яz',unicode?'ЯZ':'яZ',
        like==='unicode'?'1':'0',like==='sensitive'?'0':'1','1']);
    if (index === 0) {
      const sample = await runImport('sample',{sql:'SELECT count(*),sum(id),sum(amount) FROM sample'});
      assert.equal(sample.status,'SUCCEEDED');
      assert.deepEqual(cells(sample)[0].map(String),['8','15','80']);
      const system = await runImport('system',{table:'sqlite_master'});
      assert.equal(system.status,'SUCCEEDED');
    }
    if (index === 1) {
      await checkImportRefusals(page,state,consumer.node);
      checked.push('system-hidden','without-quotes','ilike-operator');
    }
    if (index === 2) {
      const quoted = await runImport('quoted',{table:'order'});
      assert.equal(quoted.status,'SUCCEEDED');
      assert.deepEqual(cells(quoted)[0].map(String),['17']);
    }
    checked.push(id,...await disconnect(id));
  }
  return checked;
}

async function matrix(context) {
  const {page,state} = context, parent = process.env.STUDIO_QA_DIRECTORY;
  assert.ok(parent?.startsWith('/') && !parent.includes('..'));
  const dir = parent+'/sqlite-ops-'+randomUUID();
  const paths = {database:dir+'/sample.sqlite',invalid:dir+'/invalid.sqlite',missing:dir+'/missing.sqlite',created:dir+'/created.sqlite'};
  const csv = dir+'/sample.csv', local = join(process.env.ATTEMPT_DIR,'sqlite-ops-'+randomUUID()+'.sqlite');
  const db = new DatabaseSync(local);
  try {
    db.exec(`CREATE TABLE sample(id INTEGER, amount INTEGER);
      INSERT INTO sample VALUES (1,10),(1,10),(2,10),(2,10),(2,10),(2,10),(2,10),(3,10);
      CREATE TABLE "order"("select" INTEGER); INSERT INTO "order" VALUES (17)`);
  } finally { db.close(); }
  const bytes = await readFile(local).finally(()=>unlink(local));
  const fs = await page.evaluateHandle(()=>bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session.get_FileStorage());
  const owned = await fs.evaluate(async(storage,path)=>!await storage.DirectoryExists(path) && await storage.CreateDirectory(path),dir);
  try {
    assert.equal(owned,true,'QA directory unavailable');
    for (const [path,content] of [[paths.database,[...bytes]],[paths.invalid,[97,44,98,10]],[csv,[97,44,98,10]]]) {
      await fs.evaluate(async(storage,{path,content})=>{
        const file = await storage.CreateFile(path);
        try { await file.WriteBuffer(Uint8Array.from(content)); }
        finally { await ReleaseObject(file,true); }
      },{path,content});
    }
    const runtime = await createMatrixRuntime(context);
    const matrixContext = {page,state,runtime,run:cases=>runMatrix(runtime,state,cases)};
    const result = (await analystCases(matrixContext,paths)).concat(await consumerCases(matrixContext,paths.database));
    assert.equal(await fs.evaluate((storage,path)=>storage.FileExists(path),paths.created),true);
    return result;
  } finally {
    try {
      if (owned) await fs.evaluate(async(storage,{dir,paths})=>{
        for (const path of paths) if (await storage.FileExists(path)) await storage.DeleteFile(path);
        await storage.RemoveDirectory(dir);
        if (await storage.DirectoryExists(dir) !== false) throw Error('SQLite matrix directory cleanup failed');
      },{dir,paths:[...Object.values(paths),csv,paths.database+'-wal',paths.database+'-shm',paths.database+'-journal']});
    } finally { await fs.dispose(); }
  }
}

if (import.meta.main) runLive(matrix).then(report=>console.log(JSON.stringify(report))).catch(error=>{
  console.error('SQLite operations matrix failed',error.name);
  process.exitCode = 1;
});
