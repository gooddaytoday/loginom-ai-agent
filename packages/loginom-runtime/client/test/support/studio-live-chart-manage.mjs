import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright-core';
import catalogActions from '../../../executor/catalog/actions.json' with {type:'json'};
import catalogSelectors from '../../../executor/catalog/selectors.json' with {type:'json'};
import {safeStudioLogin} from '../../../../../scripts/studio-capabilities/studio-safe-login.mjs';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createCandidateNodeSupport} from '../../lib/node-support.mjs';
import {createRedactor,createTextRedactor} from '../../lib/redact.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {makeWorkspacePrepareCode} from '../../lib/workspace.mjs';
import {runLive} from './studio-live.mjs';

const manage='dock_visualizer_chart_manage';
const chart='dock_visualizer_chart';
const dataPort='Output_Data-0';
const pinned={
  actions:new Map(catalogActions.actions.map(action=>[action.action_key,action])),
  selectors:new Map(catalogSelectors.selectors.map(selector=>[selector.symbol,selector])),
};
const compatibility={loginom_build:'7.4.2',profile_id:'loginom-7.4.2-linux-chromium-ru',platform:'linux',browser:'chromium'};

function harness({page,state,execute,operationId='prepare'},artifacts,passed) {
  const targetBuild='7.4.2',targetOrigin=new URL(page.url()).origin,redactor=createRedactor();
  const identity={document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id};
  const metadata={sessionId:'live',workspaceReady:true,workflowRef:state.workflow_ref,artifacts,
    workspacePreparation:{operation_id:operationId,state}};
  const runtime=createActionRuntime({targetBuild,targetOrigin,redactor,allowCandidate:true,
    pinned,execute,studioWorkspace:{metadata,loginomUrl:page.url()},
    onRecord:async event=>event,...createCandidateNodeSupport({targetBuild,targetOrigin,redactor}),
  });
  const record=(id,chart_ids)=>passed.push({id,chart_ids});
  async function dock(id,tool,args,chart_ids=[],code) {
    console.log('CASE',id);
    const result=await runtime.runStudioOp(findStudioOp(tool),{operation_id:id,...identity,...args});
    assert.equal(result.status,code?'NOT_APPLIED':'SUCCEEDED',id+' '+(result.error?.message??''));
    assert.equal(result.error?.code,code,id);
    if (code) assert.equal(result.effect_possible,false,id);
    if (!code && [chart,manage].includes(tool)) {
      assert.equal(result.output.package_saved,false);
      assert.equal(result.output.returned_to_scenario,args.return_to_scenario??true);
    }
    record(id,chart_ids);
    return result.output;
  }
  async function applyNode(id,target,mode,parameters,{inputs=[],ports=[0],variable_ports}={}) {
    const result=await runtime.runNodeApply({
      operation_id:id,contract_revision:'1.0.0',document_id:state.document_id,workflow_ref:state.workflow_ref,
      target,mode,parameters,inputs,mappings:[],finish:'execute',
      read:{ports,...(variable_ports?{variable_ports}:{}),sample_rows:2,require_exact_numbers:false},
      budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
    });
    assert.equal(result.status,'SUCCEEDED',id+' '+(result.error?.code??''));
    return result.output.node;
  }
  function javascript(id,target,{rows=12,variant=false,shiftAt}={}) {
    const source_text=variant?`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([{Name:"Variant",DataType:DataType.Variant}]);
OutputTable.Append();
OutputTable.Set("Variant","sample");`:`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns(["Step","Value","Upper","Size","Other"].map(Name=>({Name,DataType:DataType.Integer})));
const shift = ${shiftAt===undefined?'0':'Date.now() >= '+shiftAt+' ? 100 : 0'};
for (let step=1;step<=${rows};step++) {
  OutputTable.Append();
  OutputTable.Set("Step",step);
  OutputTable.Set("Value",step%13+2+shift);
  OutputTable.Set("Upper",step%13+12+shift);
  OutputTable.Set("Size",step%5+1);
  OutputTable.Set("Other",step%3+1);
}`;
    return applyNode(id,{...target,type:'programming.javascript'},'script',
      {schema_mode:'code',input_state:'unconnected',source_text});
  }
  const seed=(id,position,options)=>javascript(id,{
    kind:'new',label:id,position:typeof position==='number'?{x:240,y:position}:position,
  },options);
  async function deleteNode(id,node_id) {
    console.log('CASE',id);
    const {outcome}=await runtime.deleteNode({
      operation_id:id,document_id:state.document_id,workflow_ref:state.workflow_ref,node:{...identity,node_id},
    });
    assert.equal(outcome.status,'SUCCEEDED',id+' '+(outcome.error?.code??''));
    assert.equal(outcome.output.deleted_node.ref.node_id,node_id);
  }
  const on=node_id=>(id,action,patch={},tool=manage,chart_ids=[],code)=>
    dock(id,tool,{node_id,output_port:dataPort,action,...patch},chart_ids,code);
  const activate=(id,node_id)=>dock(id,'dock_scenario_execution',{
    mode:'activate_node',node_id,wait_ms:30_000,confirm_external_effects:true,
  });
  return {dock,seed,applyNode,on,activate,record,deleteNode};
}

async function studioServerTime(page) {
  const response=await page.request.head(page.url(),{timeout:5000}).catch(()=>null);
  if (!response) return Date.now();
  try {
    const serverNow=Date.parse(response.headers().date);
    return Number.isFinite(serverNow)?serverNow:Date.now();
  } finally { await response.dispose(); }
}

// Run via scripts/studio-capabilities/run-cli-attempt.sh with the isolated Studio QA profile.
export async function chartManageSmoke(context) {
  const artifacts=resolve(process.env.ATTEMPT_DIR,'chart-manage-artifacts');
  await mkdir(artifacts,{mode:0o700});
  const passed=[];
  try {
    const {dock,seed,applyNode,on,activate,record,deleteNode}=harness(context,artifacts,passed);
    const shiftAt=await studioServerTime(context.page)+60_000;
    const source=await seed('manage-source',160,{shiftAt});
    const seededAt=Date.now();
    const {node_id}=source;
    const {node_id:target_node_id}=await seed('manage-target',{x:640,y:160});
    const step=on(node_id);
    const {view_guid,series}=await step('create-chart','configure',{
      x:{column:'Step'},options:{title:'Original chart'},
      series_add:[{name:'Revenue',y:'Value'},{name:'Ceiling',y:'Upper',axis:'right'}],
    },chart);
    assert.equal(series[0].sample_points[0]?.y,3,'Initial source data must be evaluated before the shift');
    const magic={svg:null,png:'89504e470d0a1a0a',jpg:'ffd8ff',pdf:'255044462d'};
    for (const [format,signature] of Object.entries(magic)) {
      const result=await step('export-'+format,'export',{format,view_guid},manage,['CHART-280']);
      const artifact=result.export;
      const bytes=await readFile(join(artifacts,artifact.relative_path));
      assert.ok(signature?bytes.subarray(0,signature.length/2).toString('hex')===signature:
        /^(?:<\?xml\s[^?]*\?>\s*)?<svg(?=[\s/>])/.test(bytes.toString('utf8').trimStart()));
      assert.equal(artifact.size_bytes,bytes.length);
      assert.equal(artifact.sha256,createHash('sha256').update(bytes).digest('hex'));
      assert.equal(artifact.temp_cleaned,true);
      assert.equal(artifact.button_format,format);
      assert.ok((await readdir(join(artifacts,'chart-exports'))).every(name=>!name.startsWith('.tmp-')));
    }
    const pdf=await step('pdf-again','export',{format:'pdf',view_guid,return_to_scenario:false},manage,['CHART-280']);
    assert.equal(pdf.export.button_format,'pdf');
    assert.match(pdf.export.file_name,/-2[.]pdf$/);
    await repeatPdf(context.page,artifacts,pdf.export.size_bytes);
    record('repeat-pdf-main-button',['CHART-125']);
    await assert.rejects(step('empty-card-name','card_rename',{view_guid,name:''}),/CHART_CARD_NAME_INVALID/);
    record('empty-card-name',['CHART-180']);
    await step('rename-card','card_rename',{view_guid,name:'Manage smoke'});
    const {cloned_view_guid}=await step('clone-card','card_clone',{view_guid});
    await step('give-clone-distinct-name','card_rename',{view_guid:cloned_view_guid,name:'Distinct chart'});
    await step('duplicate-name','card_rename',{view_guid:cloned_view_guid,name:'Manage smoke'},manage,['CHART-301']);
    const duplicate=await step('check-duplicate-name','cards_list');
    assert.equal(duplicate.cards.filter(row=>row.kind==='Chart' && row.name==='Manage smoke').length,2);
    await step('name-second','card_rename',{view_guid:cloned_view_guid,name:'Second chart'});

    const pair=[view_guid,cloned_view_guid];
    assert.deepEqual((await step('copy-pair','card_copy',{view_guids:pair},manage,['CHART-282'])).view_guids,pair);
    const {pasted_view_guids:firstPaste}=await step('paste-pair','card_paste',{},manage,['CHART-128']);
    const {pasted_view_guids:secondPaste}=await step('paste-pair-again','card_paste',{},manage,['CHART-129']);
    assert.equal(firstPaste.length,2);
    assert.equal(secondPaste.length,2);
    const six=await step('verify-six','cards_list');
    assert.equal(six.cards_total,6);
    assert.equal(six.cards_truncated,false);
    assert.equal(six.cards.length,6);
    await step('cut-same','card_cut',{view_guid:firstPaste[0]});
    await step('paste-same','card_paste',{},manage,['CHART-131']);
    assert.equal((await step('verify-same-count','cards_list')).cards_total,6);
    await step('paste-cut-again','card_paste',{},manage,[],'CHART_CLIPBOARD_EMPTY');
    const fresh=await step('list-for-group-delete','cards_list');
    const extras=fresh.cards.filter(row=>!pair.includes(row.view_guid)).map(row=>row.view_guid);
    assert.equal(extras.length,4);
    assert.deepEqual((await step('delete-group','card_delete',{view_guids:extras},manage,['CHART-285'])).deleted_view_guids,extras);

    const root=[], group=['Charts'], sub=['Charts','Weekly'], branch=['Other'];
    await step('add-root','report_add',{view_guid});
    await step('show-single','report_show',{view_guid,group_path:root});
    await step('add-group','report_add',{view_guid,group_path:group});
    const multi=await step('add-both','report_add',{view_guids:pair,group_path:group},manage,
      ['CHART-145','CHART-178','CHART-179']);
    assert.deepEqual(multi.already_in_group_view_guids,[view_guid]);
    assert.deepEqual(multi.added_view_guids,[cloned_view_guid]);
    await step('open-cards-for-group-conflict','cards_list',{return_to_scenario:false});
    await checkGroupConflict(context.page,view_guid,group[0]);
    record('duplicate-report-group',['CHART-143']);
    await step('add-subgroup','report_add',{view_guid:cloned_view_guid,group_path:sub});
    await step('add-branch','report_add',{view_guid:cloned_view_guid,group_path:branch});
    await step('move-to-branch','report_move',{view_guid,group_path:root,target_group_path:branch},manage,['CHART-151']);
    await step('move-to-subgroup','report_move',{view_guid,group_path:branch,target_group_path:sub},manage,['CHART-151']);
    await step('move-to-root','report_move',{view_guid,group_path:sub,target_group_path:root},manage,['CHART-151']);

    // Reproduce a move whose only placement ends up hidden from Show in Reports.
    const {cloned_view_guid:onlyInGroup}=await step('clone-for-only-subgroup','card_clone',{view_guid});
    const nestedName='Nested-only chart';
    await step('name-for-only-subgroup','card_rename',{view_guid:onlyInGroup,name:nestedName});
    await step('add-only-to-parent','report_add',{view_guid:onlyInGroup,group_path:group});
    const moved=await step('move-only-to-own-subgroup','report_move',{
      view_guid:onlyInGroup,group_path:group,target_group_path:sub,
    },manage,['CHART-151']);
    assert.deepEqual(moved.target_group_path,sub);
    const nested=await step('show-only-in-subgroup','report_show',{view_guid:onlyInGroup,group_path:sub});
    assert.deepEqual(nested.group_path,sub);
    assert.ok(nested.reports.some(row=>row.name===nestedName));
    await step('absent-from-parent','report_show',{view_guid:onlyInGroup,group_path:group},manage,[],'CHART_REPORT_NOT_FOUND');
    await step('delete-only-subgroup-report','report_delete',{view_guid:onlyInGroup,group_path:sub});
    await step('delete-only-subgroup-source','card_delete',{view_guid:onlyInGroup});

    await step('same-report-name','card_rename',{view_guid:cloned_view_guid,name:'Manage smoke'});
    await step('move-conflict','report_move',{view_guid,group_path:root,target_group_path:sub},manage,
      ['CHART-292'],'CHART_REPORT_GROUP_CONFLICT');
    assert.ok((await step('report-retained','report_show',{view_guid,group_path:root})).in_reports);
    await assert.rejects(step('empty-group','report_add',{view_guid,group_path:['']}),/CHART_REPORT_GROUP_INVALID/);
    record('empty-group',['CHART-289']);

    const open=await step('open-report','report_open',{view_guid,group_path:root},manage,['CHART-147']);
    assert.equal(open.title,'Original chart');
    assert.deepEqual(open.series_names,['Revenue','Ceiling']);
    assert.ok(open.viewport.x_range && open.viewport.left_range && open.viewport.right_range);
    const title='Shared chart title';
    assert.equal((await step('edit-report-title','report_set_title',{view_guid,group_path:root,title},manage,
      ['CHART-149'])).title,title);
    const origin=await step('go-to-source','report_source',{view_guid,group_path:root,return_to_scenario:false},
      manage,['CHART-290']);
    assert.equal(origin.source_name,'Manage smoke');
    await step('verify-source-list','cards_list');
    assert.equal((await step('read-source-title','read',{view_guid},chart)).options.title,title);
    const zoomed=await zoomReport(context.page,step,'reload',view_guid,root);
    // Reexecute unchanged code so the report remains active until Reload.
    await context.page.waitForTimeout(Math.max(0,62_000-(Date.now()-seededAt)));
    const reset=await step('reload-report','report_reload',{view_guid,group_path:root,reset_y:true},manage,['CHART-291']);
    assert.ok(reset.reloaded && reset.y_reset && reset.viewport.left_range);
    assert.deepEqual(reset.viewport.x_range,zoomed.x_range);
    assert.notDeepEqual(reset.viewport.left_range,zoomed.left_range);

    await step('rename-report','report_rename',{view_guid,group_path:group,name:'Shared smoke name'});
    const removed=await step('delete-report','report_delete',{view_guid,group_path:group});
    assert.equal(removed.source_card_retained,true);
    await copyNodes({dock,step,on,activate,deleteNode,node_id,view_guid,cloned_view_guid,title});
    await step('restore-group-for-cascade','report_add',{view_guid,group_path:group});
    await step('add-for-cascade','report_add',{view_guid,group_path:sub});
    await step('delete-source','card_delete',{view_guid},manage,['CHART-153']);
    for (const [id,group_path] of [['group',group],['subgroup',sub]]) {
      const retained=await step('check-cascade-'+id,'report_show',{view_guid:cloned_view_guid,group_path});
      assert.ok(!retained.reports.some(row=>row.name==='Shared smoke name'));
    }
    await step('add-root-anchor','report_add',{view_guid:cloned_view_guid});
    const remaining=await step('check-cascade-root','report_show',{view_guid:cloned_view_guid,group_path:root});
    assert.ok(!remaining.reports.some(row=>row.name==='Shared smoke name'));

    for (const [id,y,rows,chart_ids,variant] of [
      ['large-svg',480,5000,['CHART-126'],false],
      ['empty-svg',630,0,['CHART-281'],false],
      ['variant-svg',780,1,['CHART-300'],true],
    ]) {
      const fixture=await seed(id+'-source',y,{rows,variant});
      const run=on(fixture.node_id);
      const series_add=[{name:'Fixture',y:variant?null:'Value'}];
      if (rows===0) series_add.push({name:'Ceiling',y:'Upper',axis:'right'});
      const configured=await run(id+'-chart','configure',{series_add},chart);
      const result=await run(id,'export',{view_guid:configured.view_guid,format:'svg'},manage,chart_ids);
      assert.equal(result.export.button_format,'svg');
      if (rows===5000) assert.ok(configured.series[0].point_count>0);
    }

    await manageMultiport(context,{source,applyNode,dock,on,target_node_id,record});
    return passed;
  } finally {
    await rm(artifacts,{recursive:true,force:true});
  }
}

async function copyNodes({dock,step,on,activate,deleteNode,node_id,view_guid,cloned_view_guid,title}) {
  const {clone_node_id}=await dock('clone-node','dock_scenario_clone_node',{node_id},['CHART-137']);
  await activate('activate-clone',clone_node_id);
  const cloned=await on(clone_node_id)('cloned-card-names','cards_list');
  assert.deepEqual(cloned.cards.map(row=>row.name).sort(),['Manage smoke','Shared smoke name']);
  await deleteNode('delete-clone-node',clone_node_id);
  const {pasted_node_ids:[copy]}=await dock('copy-node','dock_scenario_clipboard',{node_ids:[node_id]},['CHART-138']);
  await activate('activate-copy',copy);
  const other=on(copy);
  const cards=await other('copied-card-names','cards_list');
  assert.deepEqual(cards.cards.map(row=>row.name).sort(),cloned.cards.map(row=>row.name).sort());
  const copied=cards.cards.find(row=>row.name==='Shared smoke name');
  const original=await step('original-properties','read',{view_guid},chart);
  const copiedChart=await other('copied-properties','read',{view_guid:copied.view_guid},chart);
  for (const field of ['options','axes','series']) assert.deepEqual(copiedChart[field],original[field]);
  const edited=await other('edit-node-copy','configure',{
    view_guid:copied.view_guid,options:{title:'Only the copy'},
    axes:{left:{title:'Copy axis'}},series_update:[{index:0,type:'spline',name:'Copy series'}],
  },chart,['CHART-284']);
  assert.partialDeepStrictEqual(edited,{options:{title:'Only the copy'},axes:{left:{title:'Copy axis'}}});
  assert.equal(edited.series[0].name,'Copy series');
  const unchanged=await step('verify-original','read',{view_guid},chart);
  assert.equal(unchanged.options.title,title);
  for (const field of ['options','axes','series']) assert.deepEqual(unchanged[field],original[field]);
  assert.equal((await step('verify-neighbor','read',{view_guid:cloned_view_guid},chart)).options.title,'Original chart');
  await deleteNode('delete-copy-node',copy);
}

// Use the card descriptors bound by the preceding cards_list in this draft.
async function clickCard(page,id,modifiers=[]) {
  const handle=await page.evaluateHandle(guid=>{
    const main=globalThis.bg.app.Application.FInstance.FMainForm;
    const model=main.Items.Workspace.getActiveTab().Controller.FController;
    if (model.constructor.name!=='ViewsForm' || model.FActiveViewGuid) return null;
    const card=model.FViewDescList?.[guid]?.ViewerCard?.FView?.el?.dom;
    return model.FView.el.dom.contains(card)?card.querySelector('[data-tid$=";dspViewerDisplayName"]'):null;
  },id);
  try {
    assert.ok(handle.asElement(),'Card is missing in live ViewsForm');
    await handle.asElement().click({modifiers});
  } finally { await handle.dispose(); }
}

const tid=(page,value)=>page.locator('[data-tid='+JSON.stringify(value)+']:visible');
const suffix=(page,value)=>page.locator('[data-tid$='+JSON.stringify(value)+']:visible');

async function repeatPdf(page,artifacts,size) {
  const button=suffix(page,';spltBtnExport');
  const box=await button.boundingBox();
  assert.ok(box?.width>30);
  const [delivery,click]=await Promise.allSettled([
    page.waitForEvent('download',{timeout:15_000}),
    button.click({position:{x:10,y:box.height/2}}),
  ]);
  if (delivery.status==='rejected') throw delivery.reason;
  const download=delivery.value;
  const path=join(artifacts,'repeat.pdf');
  try {
    if (click.status==='rejected') throw click.reason;
    await download.saveAs(path);
    assert.equal(await download.failure(),null);
    const bytes=await readFile(path);
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
    assert.equal(bytes.length,size);
  } finally { await download.delete(); }
}

async function checkGroupConflict(page,id,group) {
  await clickCard(page,id);
  await suffix(page,';ViewsForm;btnAddToReports').evaluate(button=>{
    globalThis.Ext.getCmp(button.id).showMenu();
  });
  await page.getByText('Создать группу...',{exact:true}).filter({visible:true}).click();
  const dialog=page.locator('.x-message-box:visible').filter({hasText:'Создание группы'});
  const input=dialog.locator('input:visible');
  await input.fill(group);
  await tid(dialog,'msgbox;tlb;ok').click();
  const conflict=page.locator('.bg-notify-msg-color-error:visible').filter({
    hasText:/групп[ауы].*(?:уже существует|уже есть)|(?:имя|названи).*(?:занято|уже существует)/i,
  });
  await conflict.waitFor({state:'visible'});
  await conflict.waitFor({state:'hidden'});
}

async function manageMultiport({page},{source,applyNode,dock,on,target_node_id,record}) {
  const node=await applyNode('manage-clustering',{
    kind:'new',type:'datamining.clustering',position:{x:570,y:480},
  },'k_means',{clusters:2,seed:42,features:[{kind:'input_field',name:'Value'},{kind:'input_field',name:'Size'}]},{
    inputs:[{source:{document_id:source.document_id,workflow_id:source.workflow_id,node_id:source.node_id},output:0,input:0}],
    ports:[0,1],
  });
  const run=on(node.node_id);
  const {view_guid}=await run('multipurpose-chart','configure',{series_add:[{y:'Value'}]},chart);
  await run('multiport-inventory','cards_list',{return_to_scenario:false});
  const ports=await page.evaluate(()=>{
    const bindings=[...globalThis.__loginomDockPreparationV1.receipts.values()];
    return Object.keys(bindings.find(receipt=>receipt.chartManageBinding)?.chartManageBinding?.ports??{});
  });
  assert.deepEqual(ports.sort(),[dataPort,'Output_Data-1']);
  const secondary='Output_Data-1';
  await run('copy-for-multiport','card_copy',{view_guid});
  const chosen=await run('paste-selected-port','card_paste',{target_output_port:secondary},manage,['CHART-133']);
  assert.equal(chosen.target_output_port,secondary);
  assert.equal(chosen.pasted_view_guids.length,1);
  await run('open-for-keyboard-paste','cards_list',{return_to_scenario:false});
  await clickCard(page,view_guid);
  await page.keyboard.press('Control+v');
  const firstPort=await run('verify-default-port','cards_list',{},manage,['CHART-134']);
  assert.equal(firstPort.cards_total,2);
  const variables=await applyNode('manage-variables',{
    kind:'new',type:'variables.from_table',label:'manage-variables',position:{x:920,y:160},
  },'aggregate',{fields:[{field:{kind:'input_field',name:'Value'},aggregations:['count']}]},{
    inputs:[{source:{document_id:source.document_id,workflow_id:source.workflow_id,node_id:target_node_id},output:0,input:0}],
    ports:[],variable_ports:[0],
  });
  await run('paste-incompatible','card_paste',{
    target_node_id:variables.node_id,target_output_port:'Output_Var-0',
  },manage,['CHART-136'],'VISUALIZER_INCOMPATIBLE_OUTPUT');
  await run('cut-secondary','card_cut',{output_port:secondary,view_guid:chosen.pasted_view_guids[0]});
  await run('paste-from-secondary','card_paste',{target_output_port:dataPort},manage,['CHART-135']);
  assert.equal((await run('secondary-is-empty','cards_list',{output_port:secondary})).cards_total,0);
  assert.equal((await run('primary-gained-cut-card','cards_list')).cards_total,3);

  const {view_guid:table}=await dock('mixed-table','dock_visualizer_card',{
    node_id:node.node_id,output_port:dataPort,kind:'table',return_to_scenario:true,
  });
  await run('mixed-inventory','cards_list',{return_to_scenario:false});
  const beforeProfileIds=await page.evaluate(clusterProfileIds);
  await page.getByText('Профили кластеров',{exact:true}).filter({visible:true}).click();
  const add=await page.evaluateHandle(()=>{
    const main=globalThis.bg.app.Application.FInstance.FMainForm;
    const model=main.Items.Workspace.getActiveTab().Controller.FController;
    const componentPort=Object.values(model.FPortList??{}).find(port=>port.Type===1);
    const portRoot=componentPort?.Panel?.el?.dom;
    return portRoot?.querySelector('[data-tid$=";ViewerAddCard"],[data-tid*=";ViewerAddCard-"]')??null;
  });
  try {
    assert.ok(add.asElement(),'Missing add-card control on the model output');
    await add.asElement().click();
  } finally { await add.dispose(); }
  const added=await page.waitForFunction(clusterProfileIds,beforeProfileIds.length+1,{timeout:10_000});
  await added.dispose();
  await run('verify-cluster-profile','cards_list',{return_to_scenario:false});
  const afterProfileIds=await page.evaluate(clusterProfileIds);
  const profiles=afterProfileIds.filter(id=>!beforeProfileIds.includes(id));
  assert.equal(profiles.length,1);
  await clickCard(page,view_guid);
  await clickCard(page,table,['Control']);
  await clickCard(page,profiles[0],['Control']);
  await suffix(page,';ViewsForm;btnCopy').click();
  const destination=on(target_node_id);
  const pasted=await destination('paste-mixed','card_paste',{},manage,['CHART-163']);
  assert.equal(pasted.incompatible_skipped,true);
  assert.equal(pasted.pasted_view_guids.length,2);
  const got=await destination('mixed-destination','cards_list');
  const compatible=got.cards.filter(row=>pasted.pasted_view_guids.includes(row.view_guid));
  assert.deepEqual(compatible.map(row=>row.kind).sort(),['Browse','Chart']);
  const copied=await destination('mixed-chart-settings','read',{
    view_guid:compatible.find(row=>row.kind==='Chart').view_guid,
  },chart);
  const original=await run('mixed-source-settings','read',{view_guid},chart);
  assert.deepEqual(copied.axes,original.axes,'mixed-chart-settings: axes');
  const seriesSettings=({sample_points,...settings})=>settings;
  assert.deepEqual(copied.series.map(seriesSettings),original.series.map(seriesSettings),'mixed-chart-settings: series');
  const copiedY=copied.series[0].sample_points.map(point=>point.y);
  const originalY=original.series[0].sample_points.map(point=>point.y);
  assert.deepEqual(copiedY,[3,4,5,6,7,8,9,10],'mixed-chart-settings: target Value samples');
  assert.notDeepEqual(copiedY,originalY,'mixed-chart-settings: source Value samples must differ');
  await run('mixed-source-model-retained','cards_list',{return_to_scenario:false});
  const retainedProfiles=await page.evaluate(clusterProfileIds);
  assert.deepEqual(retainedProfiles.sort(),afterProfileIds.sort());
  record('mixed-source-retained',['CHART-163']);

  const deleted=await destination('delete-all-target','card_delete_all',{},manage,['CHART-140']);
  assert.equal(deleted.deleted_total,got.cards_total);
  assert.equal((await destination('verify-delete-all-target','cards_list')).cards_total,0);
}

function clusterProfileIds(minCount=0) {
  const main=globalThis.bg.app.Application.FInstance.FMainForm;
  const model=main.Items.Workspace.getActiveTab().Controller.FController;
  const panel=Object.values(model.FPortList??{}).find(port=>port.Type===1)?.Panel;
  if (!panel) throw Error('Missing Clustering model output');
  const ids=Object.entries(model.FViewDescList??{}).filter(([,desc])=>desc.PortPanel===panel).map(([id])=>id);
  return ids.length>=minCount?ids:null;
}

async function zoomReport(page,step,id,view_guid,group_path=[]) {
  const before=await step(id+'-open','report_open',{view_guid,group_path,return_to_scenario:false});
  const drag=page.locator('[data-tid*=";ReportsView;ChartView"] .nsewdrag:visible').first();
  await drag.waitFor({state:'visible'});
  const box=await drag.boundingBox();
  assert.ok(box?.width>80 && box.height>80);
  await page.mouse.move(box.x+box.width*.2,box.y+box.height*.2);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.7,box.y+box.height*.7,{steps:10});
  await page.mouse.up();
  const after=await step(id+'-viewport','report_open',{view_guid,group_path});
  assert.notDeepEqual(after.viewport.x_range,before.viewport.x_range);
  assert.notDeepEqual(after.viewport.left_range,before.viewport.left_range);
  return after.viewport;
}

// Separate authenticated browser so the ordinary draft's Save/Save As trap stays active.
async function chartSaveReopen() {
  const {ATTEMPT_DIR,STUDIO_CONFIG,LOGINOM_DOCK_TEST_BROWSER,STUDIO_QA_DIRECTORY}=process.env;
  assert.ok(ATTEMPT_DIR && STUDIO_CONFIG && !process.env.DEBUG);
  const credentials=JSON.parse(await readFile(STUDIO_CONFIG,'utf8'));
  const url=new URL(credentials.url);
  url.searchParams.set('testable','true');
  const home='/'+credentials.username;
  const directory=STUDIO_QA_DIRECTORY??home;
  assert.ok(directory===home || directory.startsWith(home+'/'),'Use the isolated QA account storage');
  assert.ok(directory.split('/').slice(1).every(part=>part && part!=='.' && part!=='..' && !part.includes('\\')));
  const path=directory+'/chart-manage-'+randomUUID()+'.lgp';
  const artifacts=resolve(ATTEMPT_DIR,'chart-save-reopen');
  await mkdir(artifacts,{mode:0o700});
  const passed=[];
  let browser,storage,ownsPath=false,canCloseDraft=false;
  try {
    browser=await chromium.launch({executablePath:LOGINOM_DOCK_TEST_BROWSER,args:['--no-proxy-server']});
    const page=await browser.newPage({viewport:{width:1700,height:1100}});
    page.setDefaultTimeout(15_000);
    await page.goto(url.href,{waitUntil:'domcontentloaded'});
    await safeStudioLogin(page,credentials);
    const execute=code=>runInNewContext(code)(page);
    storage=await page.evaluateHandle(async()=>{
      const map=globalThis.bg.app.Application.FInstance.FMainForm.FMapTree;
      if (map.PackageNodes.Count!==0) throw Error('Expected an isolated empty session');
      return map.FServerConnection.Session.get_FileStorage();
    });
    const exists=()=>storage.evaluate((fs,path)=>fs.FileExists(path),path);
    assert.equal(await storage.evaluate((fs,dir)=>fs.DirectoryExists(dir),directory),true);
    assert.equal(await exists(),false);
    ownsPath=true;
    async function prepare(operationId,open=false) {
      const state=await execute(makeWorkspacePrepareCode({loginomUrl:url.href,sessionId:'live',operationId,compatibility,
        ...(open?{intent:'open_package',packagePath:path}:{})}));
      assert.equal(state.status,'READY',state.error?.code);
      assert.equal(state.package_ref.read_only,false);
      assert.equal(state.package_ref.path,open?path:null);
      return harness({page,state,execute,operationId},artifacts,passed);
    }
    const fileName=suffix(page,'DialogForm;edtFileName').locator('input');
    const menu=tid(page,'MF;cntMain;tlbMainToolbar;btnPackagesMenu');
    const saveButton=tid(page,'MF;MainMenuForm;btnSaveAsPackage');
    async function save(replace=false) {
      assert.equal(await exists(),replace);
      await menu.click();
      await saveButton.click();
      await fileName.fill(path);
      await fileName.press('Tab');
      assert.equal(await fileName.inputValue(),path);
      await suffix(page,'DialogForm;btnOpen').click();
      if (replace) {
        const prompt=page.locator('.x-message-box:visible').filter({hasText:'"'+path+'" уже существует'});
        await tid(prompt,'msgbox;tlb;yes').click();
      }
      await fileName.waitFor({state:'hidden'});
      await saveButton.waitFor({state:'hidden'});
      assert.equal(await exists(),true);
    }
    async function close(discard=false) {
      const closing=await page.evaluate(({path,discard,canCloseDraft})=>{
        const map=globalThis.bg.app.Application.FInstance.FMainForm.FMapTree;
        if (map.PackageNodes.Count===0) return null;
        const pkg=map.PackageNodes.Items(0);
        const current=pkg.PackageFileName?'/'+pkg.PackageFileName.replaceAll('\\','/').split('/').filter(Boolean).join('/'):null;
        if (map.PackageNodes.Count!==1 || pkg.ReadOnly!==false || current!==path && !(canCloseDraft && current===null))
          throw Error('Temporary package identity changed');
        if (globalThis.chartManageClose?.pkg!==pkg || globalThis.chartManageClose.done) {
          const state={pkg,done:false};
          globalThis.chartManageClose=state;
          Promise.resolve(map.ClosePackage(pkg,false,true)).then(
            result=>Object.assign(state,{done:true,closed:result===true && map.PackageNodes.Count===0}),
            ()=>Object.assign(state,{done:true,closed:false}),
          );
        }
        return {name:pkg.DisplayName,discard};
      },{path,discard,canCloseDraft});
      if (!closing) return;
      const confirm=page.locator('.x-message-box:visible').filter({hasText:/сохранить изменения в пакете/i})
        .filter({hasText:closing.name});
      const completed=page.waitForFunction(()=>globalThis.chartManageClose?.done,null,{timeout:12_000});
      const prompt=confirm.waitFor({state:'visible',timeout:12_000});
      const result=await Promise.race([completed.then(()=>true),prompt.then(()=>false)]);
      if (!result && closing.discard) await tid(confirm,'msgbox;tlb;no').click();
      assert.ok(result || closing.discard,'Temporary package still requests a save after Save As');
      await (await completed).dispose();
      assert.ok(await page.evaluate(()=>globalThis.chartManageClose.closed),'Temporary package did not close');
    }
    try {
      const draft=await prepare('save-draft');
      canCloseDraft=true;
      const source=await draft.seed('persist-source',170);
      const step=draft.on(source.node_id);
      const {view_guid}=await step('persist-chart','configure',{
        x:{column:'Step'},axes:{left:{title:'Revenue'},right:{title:'Ceiling'}},options:{title:'Saved original',legend:'none'},
        series_add:[{type:'bubble',name:'Plan',y:'Value',size_field:'Size',color_field:'Other'},
          {type:'area_range',name:'Band',y:'Value',y_max:'Upper'},
          {name:'Styled',y:'Upper',axis:'right',line_width:7,point_size:9,color:'#1266AAA6'}],
      },chart);
      await step('hide-bindings-and-styles','configure',{
        view_guid,series_update:[{index:0,type:'line'},{index:1,type:'line'},{index:2,type:'waterfall'}],
      },chart);
      await step('persist-report','report_add',{view_guid});
      const {pasted_node_ids:[copy]}=await draft.dock('persist-copy','dock_scenario_clipboard',{node_ids:[source.node_id]});
      await draft.activate('persist-activate-copy',copy);
      const changed=draft.on(copy);
      await changed('persist-copy-title','configure',{options:{title:'Saved copy'}},chart);
      const viewport=await zoomReport(page,step,'persist',view_guid);
      await save();
      await close();

      const reopened=await prepare('first-reopen',true);
      const fromDisk=reopened.on(source.node_id);
      await reopened.activate('first-activate-source',source.node_id);
      await reopened.activate('first-activate-copy',copy);
      const proof=await fromDisk('persisted-report','report_open',{view_guid},manage,['CHART-159','CHART-279']);
      assert.equal(proof.title,'Saved original');
      assert.deepEqual(proof.series_names,['Plan','Band','Styled']);
      assert.deepEqual(proof.viewport,viewport);
      const settings=await fromDisk('persisted-chart-settings','read',{view_guid},chart);
      assert.partialDeepStrictEqual(settings,{options:{title:'Saved original',legend:'none'},x:{column:'Step'},
        axes:{left:{title:'Revenue'},right:{title:'Ceiling'}}});
      assert.equal((await reopened.on(copy)('persisted-copy','read',{},chart,['CHART-284'])).options.title,'Saved copy');
      const restored=await fromDisk('restore-types','configure',{
        view_guid,series_update:[{index:0,type:'bubble'},{index:1,type:'area_range'},{index:2,type:'line'}],
      },chart,['CHART-217','CHART-218','CHART-220']);
      assert.partialDeepStrictEqual(restored.series,[
        {size_field:'Size',color_field:'Other'},{y_max:'Upper'},{line_width:7,point_size:9},
      ]);
      assert.match(restored.series[2].color,/^#1266AA(?:[0-9A-F]{2})?$/i);
      await fromDisk('rename-after-reopen','configure',{view_guid,series_update:[{index:0,name:'Plan 2'}]},chart);
      await save(true);
      await close();
      const second=await prepare('second-reopen',true);
      await second.activate('second-activate-source',source.node_id);
      const renamed=await second.on(source.node_id)('persisted-rename','read',{view_guid},chart,['CHART-160']);
      assert.equal(renamed.series[0].name,'Plan 2');
    } finally {
      try { await close(true); }
      finally {
        if (ownsPath && await exists()) await storage.evaluate((fs,path)=>fs.DeleteFile(path),path);
        assert.equal(await exists(),false,'Temporary package cleanup failed');
      }
      await tid(page,'MF;cntMain;tlbMainToolbar;btnAvatar').click();
      await tid(page,'MF;AppMenuForm;btnLogOut').click();
      await tid(page,'LoginForm;Login;edtUsername').waitFor();
    }
    return passed;
  } finally {
    await storage?.dispose();
    await browser?.close();
    await rm(artifacts,{recursive:true,force:true});
  }
}

if (import.meta.main) {
  try {
    const report=await runLive(chartManageSmoke);
    if (process.env.CHART_LIVE_SAVE_REOPEN==='1') report.save_reopen=await chartSaveReopen();
    console.log(JSON.stringify(report));
  } catch (error) {
    const configPath=process.env.STUDIO_CONFIG;
    const credentials=configPath?await readFile(configPath,'utf8').then(JSON.parse).catch(()=>null):{};
    const message=credentials
      ? createTextRedactor(new Set(Object.values(credentials).filter(value=>typeof value==='string' && value)))
        .text(String(error?.message??error),true).replace(/\s+/g,' ').slice(0,300)
      : 'Studio configuration could not be read';
    console.error('Studio Chart Manage smoke failed',error?.name??'Error',message);
    process.exitCode=1;
  }
}
