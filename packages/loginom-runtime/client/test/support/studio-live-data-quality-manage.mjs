import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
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

async function seed(execute,state,loginomUrl,id,y) {
  const targetBuild='7.4.2', targetOrigin=new URL(loginomUrl).origin, redactor=createRedactor();
  const runtime=createActionRuntime({
    targetBuild,targetOrigin,redactor,allowCandidate:true,
    pinned:{actions:new Map(),selectors:new Map()},execute,onRecord:async event=>event,
    ...createJavascriptCodeNodeSupport({targetBuild,targetOrigin,redactor}),
  });
  const result=await runtime.runNodeApply({
    operation_id:id,contract_revision:'1.0.0',document_id:state.document_id,
    workflow_ref:state.workflow_ref,target:{kind:'new',type:'programming.javascript',position:{x:240,y}},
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

// Contour A drives the released Dock operation through the prepared Studio form.
export async function dataQualityManageMatrix(runtime,state,artifacts,node_id,target_node_id) {
  const tool=findStudioOp('dock_visualizer_data_quality_manage');
  const common={document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,node_id,output_port:'Output_Data-0'};
  const passed=[];
  async function step(id,action,patch={}) {
    console.log('CASE',id);
    const result=await runtime.runStudioOp(tool,{...common,operation_id:id,action,...patch});
    assert.equal(result.status,'SUCCEEDED',id+' '+(result.error?.message??''));
    assert.equal(result.output.package_saved,false);
    assert.deepEqual([result.output.save,result.output.save_as],[0,0]);
    assert.equal(result.output.returned_to_scenario,true);
    passed.push(id);
    return result.output;
  }

  assert.equal((await step('empty-list','cards_list')).cards_total,0);
  const {view_guid}=await step('add-card','card_add');
  const duplicate=(await step('add-duplicate','card_add')).view_guid;
  const twins=(await step('check-duplicate','cards_list')).cards;
  assert.notEqual(view_guid,duplicate);
  assert.equal(twins.length,2);
  assert.equal(twins[0].name,twins[1].name);
  await step('rename-card','card_rename',{view_guid:duplicate,name:'Quality duplicate'});
  const clone=(await step('clone-card','card_clone',{view_guid:duplicate})).cloned_view_guid;
  await step('copy-card','card_copy',{view_guid});
  const copy=(await step('paste-copy','card_paste',{target_node_id})).pasted_view_guids;
  await step('cut-card','card_cut',{view_guid:clone});
  assert.ok((await step('before-cut-paste','cards_list')).cards.some(row=>row.view_guid===clone));
  await step('paste-cut','card_paste',{target_node_id});
  assert.ok(!(await step('after-cut-paste','cards_list')).cards.some(row=>row.view_guid===clone));
  await step('delete-copy','card_delete',{node_id:target_node_id,view_guids:copy});
  await step('delete-all-target','card_delete_all',{node_id:target_node_id});

  for (const [format,target] of [['xlsx','continuous'],['html','summary'],['xlsx','discrete'],['html','detail']]) {
    const selection=target==='detail'?{field:'City',metric:'Пропуски'}:{};
    const result=await step('export-'+target,'export',{view_guid,format,target,file_name:target,...selection});
    const artifact=result.export;
    const bytes=await readFile(join(artifacts,artifact.relative_path));
    assert.equal(artifact.size_bytes,bytes.length);
    assert.ok(bytes.length>0);
    assert.equal(artifact.sha256,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(artifact.signature_verified,true);
    assert.equal(artifact.temp_cleaned,true);
    if (format==='xlsx') assert.equal(bytes.subarray(0,4).toString('hex'),'504b0304');
    else assert.match(bytes.toString('utf8').trimStart(),/^(?:<!doctype html\b|<html\b)/i);
  }
  assert.ok((await readdir(join(artifacts,'data-quality-exports'))).every(name=>!name.startsWith('.tmp-')));

  const group_path=['Quality','Weekly'];
  await step('report-add-root','report_add',{view_guid});
  await step('report-add-nested','report_add',{view_guid,group_path});
  await step('report-show-nested','report_show',{view_guid,group_path});
  await step('report-rename','report_rename',{view_guid,group_path,name:'Weekly Quality'});
  await step('report-reload','report_reload',{view_guid,group_path});
  const removed=await step('report-delete','report_delete',{view_guid,group_path});
  assert.equal(removed.source_card_retained,true);
  await step('report-show-root','report_show',{view_guid,group_path:[]});
  return passed;
}

// Use an isolated Studio account and run through scripts/studio-capabilities/run-cli-attempt.sh.
export async function runLiveDataQualityManage() {
  const {ATTEMPT_DIR,STUDIO_CONFIG,LOGINOM_DOCK_TEST_BROWSER}=process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && LOGINOM_DOCK_TEST_BROWSER && !process.env.DEBUG,
    'Use an isolated attempt without debug logs');
  const credentials=JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  const url=new URL(credentials.url);
  url.searchParams.set('testable','true');
  const loginomUrl=url.href, sessionId='live-quality',operationId='prepare-quality';
  const artifacts=await mkdtemp(resolve(ATTEMPT_DIR,'quality-manage-artifacts-'));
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
        const source=await seed(execute,state,loginomUrl,'quality-source',160);
        const destination=await seed(execute,state,loginomUrl,'quality-destination',360);
        const metadata={sessionId,artifacts,workspaceReady:true,workflowRef:state.workflow_ref,
          workspacePreparation:{operation_id:operationId,state}};
        const runtime=createActionRuntime({studioWorkspace:{metadata,loginomUrl},
          pinned:{actions:new Map(),selectors:new Map()},execute});
        const passed=await dataQualityManageMatrix(runtime,state,artifacts,source,destination);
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
  runLiveDataQualityManage().then(report=>console.log(JSON.stringify(report))).catch(error=>{
    console.error('Studio Data Quality Manage smoke failed',error instanceof assert.AssertionError?error.message:error.name);
    process.exitCode=1;
  });
}
