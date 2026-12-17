import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright-core';
import {safeStudioLogin} from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';
import {browserDownloadScript} from '../../lib/browser-downloads.mjs';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {makePackageCleanupCode} from '../../lib/package-cleanup.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {makeWorkspacePrepareCode} from '../../lib/workspace.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {runMatrix} from './studio-live.mjs';

async function seed(execute,state,loginomUrl) {
  const targetBuild='7.4.2', targetOrigin=new URL(loginomUrl).origin, redactor=createRedactor();
  const runtime=createActionRuntime({
    targetBuild,targetOrigin,redactor,allowCandidate:true,
    pinned:{actions:new Map(),selectors:new Map()},execute,onRecord:async event=>event,
    ...createJavascriptCodeNodeSupport({targetBuild,targetOrigin,redactor}),
  });
  const result=await runtime.runNodeApply({
    operation_id:'table-layout-smoke-source',contract_revision:'1.0.0',document_id:state.document_id,
    workflow_ref:state.workflow_ref,target:{kind:'new',type:'programming.javascript',position:{x:240,y:160}},
    mode:'script',inputs:[],mappings:[],finish:'execute',read:{ports:[0],sample_rows:3,require_exact_numbers:false},
    budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
    parameters:{
      schema_mode:'code',input_state:'unconnected',
      source_text:[
        'import {OutputTable,DataType} from "builtIn/Data";',
        'OutputTable.AssignColumns([{Name:"ID",DataType:DataType.Integer},',
        '{Name:"City",DataType:DataType.String},{Name:"Amount",DataType:DataType.Float},',
        '{Name:"Day",DataType:DataType.DateTime}]);',
        'for (const [id,city,amount] of [[1,"Alpha",1.25],[2,"Beta",2.5],[3,null,3.75]]) {',
        '  OutputTable.Append();',
        '  OutputTable.Set("ID",id);',
        '  OutputTable.Set("City",city);',
        '  OutputTable.Set("Amount",amount);',
        '  OutputTable.Set("Day",new Date(2026,0,id));',
        '}',
      ].join('\n'),
    },
  });
  assert.equal(result.status,'SUCCEEDED',result.error?.code);
  return result.output.node.node_id;
}

export function tableLayoutCases(node_id) {
  const target={node_id,output_port:'Output_Data-0'};
  const step=(id,action,patch={},expected={})=>({
    id,tool:'dock_visualizer_table_layout',args:{...target,action,...patch},expected:{package_saved:false,...expected},
  });
  return [
    {id:'layout-create-card',tool:'dock_visualizer_table',
      args:{...target,action:'read',create_if_missing:true,max_rows:0},expected:{package_saved:false}},
    step('layout-read','read',{},{
      columns:[{name:'ID',label:'ID',width:null,auto_width:true,display_format:null},
        {name:'City',label:'City'},{name:'Amount',label:'Amount'},{name:'Day',label:'Day',data_type:2}]}),
    step('layout-order','columns',{columns:{order:['City','ID','Amount','Day']}},
      {columns:[{name:'City'},{name:'ID'},{name:'Amount'},{name:'Day'}]}),
    step('layout-columns','columns',{columns:{
      hide:['City'],pin:['Amount'],show_row_number:false,show_record_number:true,
      header_word_wrap:true,show_type_icons:false,show_nulls:true,
    }},{flags:{show_row_number:false,show_record_number:true,header_word_wrap:true,show_type_icons:false,show_nulls:true},
      columns:[{name:'Amount',pinned:true},{name:'City',visible:false},{name:'ID',visible:true}]}),
    step('layout-format','format',{format:{columns:[{column:'Amount',width:177,custom_mask:'0.00E+00'}]}},
      {columns:[{name:'Amount',width:177,auto_width:false,use_custom_format:true,display_format:'0.00E+00'},
        {name:'City'},{name:'ID'}]}),
    {...step('layout-reject-mask','format',{format:{columns:[{column:'Amount',custom_mask:'0;0;0;0;0'}]}}),
      status:'NOT_APPLIED',code:'TABLE_FORMAT_INVALID',expected:{}},
    step('layout-number-reset','format',{format:{columns:[{column:'Amount',reset_format:true}]}},
      {columns:[{name:'Amount',width:177,auto_width:false,use_custom_format:false,display_format:null}]}),
    step('layout-date-preset','format',{format:{columns:[{column:'Day',date_preset:'DD/MM/YYYY'}]}},
      {columns:[{name:'Day',display_format:'DD/MM/YYYY'}]}),
    step('layout-date-mask','format',{format:{columns:[{column:'Day',custom_mask:'YYYY-MM-DD'}]}},
      {columns:[{name:'Day',display_format:'YYYY-MM-DD'}]}),
    ...['xlsx','html'].map(format=>step('layout-export-'+format,'export',{
      export:{format,file_name:'table'},
    },{export:{format,file_name:'table.'+format,relative_path:'table-exports/table.'+format,
      signature_verified:true,format_signature:format==='xlsx'?'zip_ooxml':'html',temp_cleaned:true}})),
    step('layout-restore','columns',{columns:{unpin_all:true,show_all:true,restore_order:true,
      show_row_number:true,show_record_number:false}},
    {columns:[{name:'ID',visible:true},{name:'City',visible:true},{name:'Amount',visible:true,pinned:false}]}),
    step('layout-reset-format','format',{format:{reset_all_widths:true,reset_all_formats:true}},
      {columns:[{name:'ID'},{name:'City'},
        {name:'Amount',width:null,auto_width:true,use_custom_format:false,display_format:null}]}),
  ];
}

// Use an isolated Studio account and run through scripts/studio-capabilities/run-cli-attempt.sh.
export async function runLiveTableLayout() {
  const {ATTEMPT_DIR,STUDIO_CONFIG,LOGINOM_DOCK_TEST_BROWSER}=process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && LOGINOM_DOCK_TEST_BROWSER && !process.env.DEBUG,
    'Use an isolated attempt without debug logs');
  const credentials=JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  const url=new URL(credentials.url);
  url.searchParams.set('testable','true');
  const loginomUrl=url.href, sessionId='live-layout',operationId='prepare-layout';
  const artifacts=await mkdtemp(resolve(ATTEMPT_DIR,'table-layout-artifacts-'));
  let browser;
  try {
    browser=await chromium.launch({executablePath:LOGINOM_DOCK_TEST_BROWSER,args:['--no-proxy-server']});
    const context=await browser.newContext({acceptDownloads:true,viewport:{width:1700,height:1100}});
    await context.addInitScript({content:browserDownloadScript(loginomUrl)});
    const page=await context.newPage();
    await page.goto(loginomUrl,{waitUntil:'domcontentloaded'});
    await safeStudioLogin(page,credentials);
    const execute=code=>runInNewContext(code)(page);
    const compatibility={loginom_build:'7.4.2',profile_id:'loginom-7.4.2-linux-chromium-ru',platform:'linux',browser:'chromium'};
    const state=await execute(makeWorkspacePrepareCode({sessionId,operationId,loginomUrl,compatibility}));
    assert.equal(state.status,'READY');
    assert.ok(state.created_draft && state.ownership_verified && state.package_ref.read_only===false);
    try {
      const probe=await page.evaluateHandle(()=>{
        const session=globalThis.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
        const methods=['SavePackage','SavePackageAs'];
        const originals=methods.map(name=>session[name]);
        if (originals.some(method=>typeof method!=='function')) throw Error('Save observation unavailable');
        const counts=[0,0];
        methods.forEach((name,index)=>{
          session[name]=()=>{counts[index]++;throw Error('Unexpected package write');};
        });
        return ()=>{
          methods.forEach((name,index)=>{session[name]=originals[index];});
          return counts;
        };
      });
      try {
        const node=await seed(execute,state,loginomUrl);
        const metadata={sessionId,artifacts,workspaceReady:true,workflowRef:state.workflow_ref,
          workspacePreparation:{operation_id:operationId,state}};
        const runtime=createActionRuntime({studioWorkspace:{metadata,loginomUrl},
          pinned:{actions:new Map(),selectors:new Map()},execute});
        const cases=tableLayoutCases(node);
        const passed=await runMatrix(runtime,state,cases);
        for (const format of ['xlsx','html']) {
          const file=join(artifacts,'table-exports','table.'+format);
          const assertSignature=bytes=>{
            assert.ok(bytes.length>0);
            if (format==='xlsx') {
              assert.equal(bytes.subarray(0,4).toString('hex'),'504b0304');
              assert.ok(bytes.includes(Buffer.from('[Content_Types].xml')));
            } else {
              assert.match(bytes.toString('utf8').trimStart(),/^(?:<!doctype html\b|<html\b)/i);
            }
          };
          const before=await readFile(file);
          assertSignature(before);
          const step=cases.find(({id})=>id==='layout-export-'+format);
          const id=step.id+'-exists';
          await assert.rejects(runtime.runStudioOp(findStudioOp(step.tool),{
            ...step.args,operation_id:id,document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,
          }),{message:'TABLE_EXPORT_EXISTS'});
          assert.deepEqual(await readFile(file),before);
          passed.push(id);
          passed.push(...await runMatrix(runtime,state,[{...step,id:step.id+'-overwrite',
            args:{...step.args,export:{...step.args.export,overwrite:true}}}]));
          assertSignature(await readFile(file));
        }
        assert.equal(await page.locator('.x-window:visible').count(),0);
        return {passed,save:0,save_as:0};
      } finally {
        const counts=await probe.evaluate(stop=>stop());
        await probe.dispose();
        assert.deepEqual(counts,[0,0]);
      }
    } finally {
      const closed=await execute(makePackageCleanupCode({sessionId,documentId:state.document_id,loginomUrl,
        loginomBuild:compatibility.loginom_build,account:state.loginom_account,tabTid:state.workflow_ref.tab_tid,
        packagePath:null,unsavedDraft:true,cliDiscard:'unsaved_mutations'}));
      assert.ok(closed.package_closed && closed.logged_out,'Draft cleanup failed');
    }
  } finally {
    try { await browser?.close(); }
    finally { await rm(artifacts,{recursive:true,force:true}); }
  }
}

if (import.meta.main) {
  runLiveTableLayout().then(report=>console.log(JSON.stringify(report))).catch(error=>{
    console.error('Studio Table layout smoke failed',error instanceof assert.AssertionError?error.message:error.name);
    process.exitCode=1;
  });
}
