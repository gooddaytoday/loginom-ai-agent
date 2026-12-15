import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {runLive} from './studio-live.mjs';

// Node 24 on an isolated Studio 7.4.2 account. STUDIO_CONFIG points to a private
// login file, STUDIO_QA_DIRECTORY is an existing personal Studio directory.
// bash scripts/studio-capabilities/run-cli-attempt.sh "$LOCKS" 900 -- node packages/loginom-runtime/client/test/support/studio-live-sqlite.mjs
export function sqliteCases(database) {
  const tool='dock_connection_card', label='SQLitePilot';
  const step=(id,action,settings,expected)=>({id,tool,args:{action,label,settings},expected});
  const patch=(id,settings)=>step(id,'update_sqlite',settings,{settings});
  const encrypted={encrypted:true,login_prompt:true};
  const passwordRequired=(id,settings)=>({...step(id,'test_sqlite',settings,{}),
    status:'NOT_APPLIED',code:'SQLITE_PASSWORD_PROMPT_REQUIRED'});
  const activate=(id,active)=>({id,tool,args:{label,action:'set_active',active},expected:{active}});
  const test=(id,settings)=>step(id,'test_sqlite',settings,{test_passed:true,tested_settings:settings});
  return [
    {id:'create',tool,args:{action:'create',label,mode:'memory',database:'Pilot'},expected:{active:false}},
    patch('custom',{label_mode:'custom',title:label}),
    {id:'read',tool,args:{action:'read_sqlite',label},expected:{
      enabled:{login_prompt:false,login:false,password:false,without_client:false,clear_pool:true,timeout:true,test:true,finish:true,connect:true},
      settings:{encrypted:false,login_prompt:false,mode:'memory',database:'Pilot',cache_size:0,without_client:false,
      journal:'default',synchronous:'default',temp:'default',like:'unicode',timeout:0,create_if_missing:false,
      system_tables:false,quote_names:true,unicode_case:true,unicode_nocase:true,single_session:false,clear_pool:false}}},
    patch('encrypt-memory',encrypted),
    {id:'read-encrypted',tool,args:{label,action:'read_sqlite'},expected:{
      enabled:{login:false,password:false,login_prompt:true},settings:{...encrypted,mode:'memory',database:'Pilot'}}},
    step('encrypted-blank','test_sqlite',{database:''},{test_passed:false,tested_settings:{...encrypted,database:''},
      settings:{...encrypted,database:'Pilot'}}),
    passwordRequired('prompt-memory',{database:'PromptMemory'}),
    passwordRequired('prompt-new-file',{mode:'file',database,create_if_missing:true}),
    {id:'read-after-prompt',tool,args:{label,action:'read_sqlite'},
      expected:{settings:{...encrypted,mode:'memory',database:'Pilot',create_if_missing:false}}},
    step('encrypted-cancel','cancel_sqlite',{mode:'file',database,encrypted:false},
      {settings:{...encrypted,mode:'memory',database:'Pilot'}}),
    {id:'connect-encrypted',tool,args:{label,action:'connect_sqlite'},expected:{active:true,settings:encrypted}},
    activate('disconnect-encrypted',false),
    activate('activate-encrypted',true),
    activate('deactivate-encrypted',false),
    patch('decrypt-memory',{encrypted:false,login_prompt:false}),
    ...['file','memory'].flatMap(mode=>[
      step('blank-test-'+mode,'test_sqlite',{mode,database:''},{test_passed:false,settings:{database:'Pilot'}}),
      {id:'blank-'+mode,tool,args:{label,action:'update_sqlite',settings:{mode,database:''},accept_empty:true},
        expected:{settings:{database:'',mode}}},
      patch('restore-'+mode,{mode:'memory',database:'Pilot'}),
    ]),
    patch('session',{single_session:true,timeout:31,comment:'First\nSecond',cache_size:-32,temp:'file',journal:'wal'}),
    step('discard','cancel_sqlite',{cache_size:32,temp:'memory',timeout:1,journal:'persist'},
      {settings:{cache_size:-32,temp:'file',timeout:31,journal:'wal'}}),
    test('memory',{database:'Ab-й',journal:'memory',synchronous:'normal'}),
    {...step('warning','update_sqlite',{mode:'file',database},{}),status:'NOT_APPLIED',code:'SQLITE_WIZARD_WARNING'},
    step('missing','test_sqlite',{mode:'file',database,create_if_missing:false},{test_passed:false,file_creation_possible:false}),
    test('memory-between-files',{mode:'memory',database:'Pilot'}),
    step('missing-again','test_sqlite',{mode:'file',database,create_if_missing:false},{test_passed:false}),
    step('nested','test_sqlite',{mode:'file',database:database+'/nested.db',create_if_missing:true},{test_passed:false}),
    step('create-file','test_sqlite',{mode:'file',database,create_if_missing:true,journal:'wal'},
      {test_passed:true,file_creation_possible:true,journal_change_possible:true,settings:{mode:'memory'}}),
    test('file-after-discard',{mode:'file',database,create_if_missing:false}),
    patch('encrypt-file',{mode:'file',database,...encrypted}),
    patch('encrypted-file-to-memory',{mode:'memory',database:'Pilot',...encrypted}),
    patch('clear-encryption',{encrypted:false,login_prompt:false}),
    {id:'cancel-picker',tool,args:{label,action:'cancel_sqlite',file_picker:'cancel',settings:{mode:'file'}},
      expected:{settings:{mode:'memory',database:'Pilot'}}},
    step('picker-auto','update_sqlite',{label_mode:'auto'},{settings:{title:'Pilot',label_mode:'auto'}}),
    {id:'open-picker',tool,args:{label:'Pilot',action:'update_sqlite',file_picker:'open',settings:{mode:'file',database}},
      expected:{settings:{mode:'file',database,title:database,label_mode:'auto'}}},
    {id:'picker-custom',tool,args:{label:database,action:'update_sqlite',settings:{label_mode:'custom',title:label}},
      expected:{settings:{title:label,label_mode:'custom'}}},
    patch('range-file',{mode:'file',database,synchronous:'off',journal:'delete',temp:'memory',cache_size:1,
      unicode_nocase:false,unicode_case:false,like:'ascii',system_tables:true,quote_names:false}),
    patch('range-truncate',{journal:'truncate',synchronous:'normal',temp:'file',cache_size:-2000,like:'sensitive'}),
    patch('range-persist',{journal:'persist',synchronous:'full',temp:'default',cache_size:0,like:'unicode'}),
    patch('range-memory',{journal:'memory',synchronous:'extra',cache_size:2147483647}),
    patch('range-wal',{journal:'wal',cache_size:-2147483648}),
    patch('range-default',{mode:'memory',database:'Ab_1.db',journal:'default',synchronous:'default',
      cache_size:32,timeout:2073600,single_session:true,system_tables:false,quote_names:true,unicode_nocase:true,unicode_case:true}),
    patch('pool',{single_session:false,clear_pool:true}),
    patch('pool-wait',{timeout:42}),
    patch('session-again',{single_session:true}),
    step('decimal','update_sqlite',{timeout:1.5,cache_size:1.5},{settings:{timeout:2,cache_size:2}}),
    step('clear','update_sqlite',{timeout:'',cache_size:''},{settings:{timeout:0,cache_size:0}}),
    patch('wait-zero',{timeout:0}),
    ...['a','Ab123','Ab_1.db','Ab/c','Ab-h','Abтест','Ab-й','Ab id','Ab тест','bad id!',':memory:','00123','x'.repeat(512)]
      .map((value,i)=>test('id-'+i,{database:value})),
    {id:'spaces',tool,args:{action:'update_sqlite',label,accept_empty:true,settings:{mode:'memory',database:'   '}},
      expected:{settings:{database:'   '}}},
    {id:'spaces-test',tool,args:{action:'test_sqlite',label},expected:{test_passed:false,settings:{database:'   '}}},
    patch('id-512',{database:'x'.repeat(512)}),
    patch('id-restore',{database:'Ab_1.db'}),
    {id:'refresh',tool,args:{action:'update_sqlite',label,refresh_title:true,settings:{label_mode:'custom'}},
      expected:{settings:{title:'SQLite',label_mode:'custom'}}},
    {id:'title',tool,args:{action:'update_sqlite',label:'SQLite',settings:{title:'Second title'}},
      expected:{settings:{title:'Second title'}}},
    {id:'auto',tool,args:{action:'update_sqlite',label:'Second title',settings:{label_mode:'auto'}},
      expected:{settings:{title:'Ab_1.db',label_mode:'auto'}}},
    {id:'connect',tool,args:{action:'connect_sqlite',label:'Ab_1.db'},expected:{active:true}},
    {id:'disconnect',tool,args:{action:'set_active',active:false,label:'Ab_1.db'},expected:{active:false}},
  ];
}

export function verifyPragma(output,expected) {
  assert.equal(output.verified,true);
  assert.equal(output.ports.length,1);
  const [port]=output.ports;
  assert.ok(port.fresh && port.sample_complete && port.row_count===1 && port.sample.length===1);
  assert.deepEqual(port.sample[0].map(cell=>cell.is_null?null:cell.value??cell.display_text),
    ['3.46.1','UTF-8',...expected,'1','normal','1']);
}

export function sqlitePragmaCases() {
  return [
    ['f1',-32,'default','delete','file','2','delete','1'],
    ['f2',1,'off','delete','memory','0','delete','2'],
    // Studio uses SQLite's default cache size for zero even after F2 (SQLITE-536).
    ['f4',0,'full','persist','file','2','persist','1',-2000],
    ['f3',-2000,'normal','truncate','file','1','truncate','1'],
    ['f3-memory',-2000,'normal','truncate','memory','1','truncate','2'],
    ['f3-default',-2000,'normal','truncate','default','1','truncate','0'],
    ['f5',32,'extra','memory','default','3','memory','0'],
    ['f6',32,'extra','wal','default','3','wal','0'],
    ['wal-kept',32,'extra','default','default','3','wal','0'],
    ['reset',32,'extra','delete','default','3','delete','0'],
    // Zero uses the same cache default with the default PRAGMA settings (SQLITE-252).
    ['after-reset',0,'default','default','default','2','delete','0',-2000],
    ['discarded-wal',0,'default','default','default','2','wal','0',-2000],
  ].map(([id,cache_size,synchronous,journal,temp,sync,mode,location,expectedCacheSize=cache_size])=>({
    id,cache_size,synchronous,journal,temp,expected:[sync,mode,location],sql:pragmaSql(expectedCacheSize),
  }));
}

// An equality check avoids comparing formatted numbers, including thousands separators.
function pragmaSql(cache_size) {
  return `SELECT sqlite_version() AS version, (SELECT encoding FROM pragma_encoding) AS encoding,
    (SELECT synchronous FROM pragma_synchronous) AS sync_setting, (SELECT journal_mode FROM pragma_journal_mode) AS journaling,
    (SELECT temp_store FROM pragma_temp_store) AS temp_location, (SELECT cache_size FROM pragma_cache_size) = ${cache_size} AS cache_ok,
    (SELECT locking_mode FROM pragma_locking_mode) AS locking, (SELECT foreign_keys FROM pragma_foreign_keys) AS foreign_keys`;
}

// Q from the component map. Use the existing database reader as an independent probe.
async function querySettings({page,execute,state,run},database) {
  const {readFile}=await import('node:fs/promises');
  const {createActionRuntime}=await import('../../lib/executor.mjs');
  const {pinActionCatalog,BUNDLED_CATALOG_RELEASES}=await import('../../lib/action-catalog.mjs');
  const {createCandidateNodeSupport}=await import('../../lib/node-support.mjs');
  const release=JSON.parse(await readFile(new URL('../../../../product/loginom-release.json',import.meta.url),'utf8'));
  const pinned=await pinActionCatalog(null,{manifestUri:release.actionManifestUri,manifestSha256:release.actionManifestSha256,
    allowCandidate:true,releases:BUNDLED_CATALOG_RELEASES});
  const targetOrigin=new URL(page.url()).origin,targetBuild=pinned.compatibility.loginom_build;
  const probe=createActionRuntime({pinned,allowCandidate:true,targetOrigin,targetBuild,execute,
    ...createCandidateNodeSupport({targetOrigin,targetBuild}),getPreparationReceipt:()=>state,
    getNodeContractPins:()=>({...pinned.pins,skillRevision:'live',loginomProfile:pinned.compatibility}),
    onRecord:async record=>record});
  const tool='dock_connection_card';
  let node;
  const checked=[];
  for (const {id,cache_size,synchronous,journal,temp,expected,sql} of sqlitePragmaCases()) {
    if (id==='discarded-wal') {
      await run([{id:'wal-test',tool,args:{action:'test_sqlite',label:database,settings:{journal:'wal'}},
        expected:{test_passed:true,journal_change_possible:true,settings:{journal:'default'},tested_settings:{journal:'wal'}}}]);
    }
    const settings={mode:'file',database,title:database,create_if_missing:false,single_session:true,
      cache_size,synchronous,journal,temp};
    await run([{id,tool,args:{action:'update_sqlite',label:node?database:'Ab_1.db',settings},expected:{settings}}]);
    const result=await probe.runNodeApply({document_id:state.document_id,workflow_ref:state.workflow_ref,
      operation_id:'query-'+id,contract_revision:'1.0.0',inputs:[],mappings:[],mode:'sql',
      target:node?{kind:'existing',type:'imports.database',ref:node}:{kind:'new',type:'imports.database'},
      parameters:{database:{database_path:database,sql}},finish:'execute',
      read:{ports:[0],sample_rows:1,require_exact_numbers:false},budgets:{configure_ms:90000,execute_ms:30000,total_ms:120000}});
    assert.equal(result.status,'SUCCEEDED',id);
    node=result.output.node;
    await run([{id:'off-'+id,tool,args:{action:'set_active',label:database,active:false},expected:{active:false}}]);
    verifyPragma(result.output.output,expected);
    checked.push('query-'+id);
  }
  return checked;
}

async function checkSqlite(context) {
  const {page,run}=context;
  const directory=process.env.STUDIO_QA_DIRECTORY;
  assert.ok(directory?.startsWith('/') && !directory.includes('..'));
  const database=directory+'/sqlite-'+randomUUID()+'.db';
  const storage=await page.evaluateHandle(()=>globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session.get_FileStorage());
  assert.equal(await storage.evaluate((fs,name)=>fs.DirectoryExists(name),directory),true);
  assert.equal(await storage.evaluate((fs,name)=>fs.FileExists(name),database),false);
  try {
    const cases=sqliteCases(database);
    const create=cases.findIndex(step=>step.id==='create-file');
    const prompt=cases.findIndex(step=>step.id==='prompt-new-file');
    const encryption=await run(cases.slice(0,prompt+1));
    assert.equal(await storage.evaluate((fs,name)=>fs.FileExists(name),database),false);
    const before=await run(cases.slice(prompt+1,create));
    assert.equal(await storage.evaluate((fs,name)=>fs.FileExists(name),database),false);
    const created=await run([cases[create]]);
    assert.equal(await storage.evaluate((fs,name)=>fs.FileExists(name),database),true);
    const controls=await run(cases.slice(create+1));
    return encryption.concat(before,created,controls,await querySettings(context,database));
  } finally {
    const removed=await storage.evaluate(async(fs,path)=>{
      if (await fs.FileExists(path)) await fs.DeleteFile(path);
      return await fs.FileExists(path)===false;
    },database);
    await storage.dispose();
    assert.ok(removed,'Temporary database cleanup failed');
  }
}

if (import.meta.main) runLive(checkSqlite).then(report=>console.log(JSON.stringify(report))).catch(error=>{
  console.error('Studio matrix failed',error.name);
  process.exitCode=1;
});
