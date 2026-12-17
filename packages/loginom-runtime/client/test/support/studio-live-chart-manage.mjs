import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {runLive} from './studio-live.mjs';

// Run via scripts/studio-capabilities/run-cli-attempt.sh with the isolated Studio QA profile.
export async function chartManageSmoke({page,state,execute}) {
  const targetBuild='7.4.2',targetOrigin=new URL(page.url()).origin,redactor=createRedactor();
  const artifacts=resolve(process.env.ATTEMPT_DIR,'chart-manage-artifacts');
  await mkdir(artifacts,{mode:0o700});
  try {
    const metadata={sessionId:'live',workspaceReady:true,workflowRef:state.workflow_ref,artifacts,
      workspacePreparation:{operation_id:'prepare',state}};
    const runtime=createActionRuntime({targetBuild,targetOrigin,redactor,allowCandidate:true,
      pinned:{actions:new Map(),selectors:new Map()},execute,studioWorkspace:{metadata,loginomUrl:page.url()},
      onRecord:async event=>event,
      ...createJavascriptCodeNodeSupport({targetBuild,targetOrigin,redactor}),
    });
    const passed=[];
    async function seed(id,y) {
      const result=await runtime.runNodeApply({
        operation_id:id,contract_revision:'1.0.0',document_id:state.document_id,workflow_ref:state.workflow_ref,
        target:{kind:'new',type:'programming.javascript',position:{x:240,y}},mode:'script',
        inputs:[],mappings:[],finish:'execute',read:{ports:[0],sample_rows:2,require_exact_numbers:false},
        budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
        parameters:{schema_mode:'code',input_state:'unconnected',source_text:`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([{Name:"Value",DataType:DataType.Integer}]);
for (const value of [2,3]) {
  OutputTable.Append();
  OutputTable.Set("Value",value);
}`},
      });
      assert.equal(result.status,'SUCCEEDED',id+' '+(result.error?.code??''));
      return result.output.node.node_id;
    }
    const node_id=await seed('manage-source',160);
    const target_node_id=await seed('manage-target',320);
    const common={document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,node_id,output_port:'Output_Data-0'};
    async function step(id,action,patch={},tool='dock_visualizer_chart_manage') {
      console.log('CASE',id);
      const result=await runtime.runStudioOp(findStudioOp(tool),{operation_id:id,...common,action,...patch});
      assert.equal(result.status,'SUCCEEDED',id+' '+(result.error?.message??''));
      assert.equal(result.output.package_saved,false);
      assert.equal(result.output.returned_to_scenario,true);
      passed.push(id);
      return result.output;
    }
    const {view_guid}=await step('create-chart','configure',{series_add:[{y:'Value'}]},'dock_visualizer_chart');
    const magic={svg:null,png:'89504e470d0a1a0a',jpg:'ffd8ff',pdf:'255044462d'};
    for (const [format,signature] of Object.entries(magic)) {
      const result=await step('export-'+format,'export',{format,view_guid});
      const artifact=result.export;
      const bytes=await readFile(join(artifacts,artifact.relative_path));
      assert.ok(signature?bytes.subarray(0,signature.length/2).toString('hex')===signature:
        /^(?:<\?xml\s[^?]*\?>\s*)?<svg(?=[\s/>])/.test(bytes.toString('utf8').trimStart()));
      assert.equal(artifact.size_bytes,bytes.length);
      assert.equal(artifact.sha256,createHash('sha256').update(bytes).digest('hex'));
      assert.equal(artifact.temp_cleaned,true);
      assert.ok((await readdir(join(artifacts,'chart-exports'))).every(name=>!name.startsWith('.tmp-')));
    }
    await step('rename-card','card_rename',{view_guid,name:'Manage smoke'});
    const {cloned_view_guid}=await step('clone-card','card_clone',{view_guid});
    await step('copy-card','card_copy',{view_guid});
    const {pasted_view_guids}=await step('paste-copy','card_paste',{target_node_id});
    await step('cut-card','card_cut',{view_guid:cloned_view_guid});
    const beforePaste=await step('cut-retains-original','cards_list');
    assert.ok(beforePaste.cards.some(row=>row.view_guid===cloned_view_guid));
    await step('paste-cut','card_paste',{target_node_id});
    const afterPaste=await step('cut-moves-original','cards_list');
    assert.ok(!afterPaste.cards.some(row=>row.view_guid===cloned_view_guid));
    await step('delete-copy','card_delete',{node_id:target_node_id,view_guids:pasted_view_guids});
    await step('delete-all-target','card_delete_all',{node_id:target_node_id});

    const group_path=['Charts','Weekly'];
    await step('add-root','report_add',{view_guid});
    await step('show-single','report_show',{view_guid,group_path:[]});
    await step('add-group','report_add',{view_guid,group_path:group_path.slice(0,1)});
    await step('add-subgroup','report_add',{view_guid,group_path});
    await step('show-subgroup','report_show',{view_guid,group_path});
    await step('rename-report','report_rename',{view_guid,group_path,name:'Shared smoke name'});
    const renamed=await step('check-source-name','cards_list');
    assert.equal(renamed.cards.find(row=>row.view_guid===view_guid)?.name,'Shared smoke name');
    await step('reload-report','report_reload',{view_guid,group_path});
    const removed=await step('delete-report','report_delete',{view_guid,group_path});
    assert.equal(removed.source_card_retained,true);
    const retained=await step('check-source-retained','cards_list');
    assert.ok(retained.cards.some(row=>row.view_guid===view_guid));
    const remaining=await step('show-root','report_show',{view_guid,group_path:[]});
    assert.ok(remaining.reports.some(row=>row.name==='Shared smoke name'));
    return passed;
  } finally {
    await rm(artifacts,{recursive:true,force:true});
  }
}

if (import.meta.main) {
  runLive(chartManageSmoke).then(report=>console.log(JSON.stringify(report))).catch(error=>{
    console.error('Studio Chart Manage smoke failed',error.name);
    process.exitCode=1;
  });
}
