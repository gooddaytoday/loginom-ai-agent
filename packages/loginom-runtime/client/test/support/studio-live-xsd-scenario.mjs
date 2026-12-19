import assert from 'node:assert/strict';
import {posix} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createStorageBinding} from '../../lib/storage-policy.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {runLive} from './studio-live.mjs';

const tool = 'dock_connection_xsd_scenario';
const consumers = [
  ['import','Импорт',['XML_файл','XML-файл']],
  ['export','Экспорт',['XML_файл','XML-файл']],
  ['parse','Интеграция',['Разбор_XML']],
  ['build','Интеграция',['Формирование_XML']],
];

async function addConsumer(page, prefix, group, labels, index) {
  const selector = tid=>'[data-tid='+JSON.stringify(tid)+']';
  const base = prefix+';ModelForm;';
  const groupTid = base+'colVendors_Компоненты>'+group;
  await page.evaluate(({base,group})=>{
    const model = bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
    const accordion = model.Items.pnlVendorsAccordeon;
    if (accordion.collapsed) accordion.expand(false);
    if (model.Items.pnlVendorsContainer.collapsed) model.Items.pnlVendorsContainer.expand(false);
    const el = document.querySelector('[data-tid='+JSON.stringify(base+'pnlVendors;tree')+']');
    const tree = Ext.getCmp(el?.id);
    const root = tree?.getStore?.().getRoot?.();
    const category = root?.findChild('text',group,true);
    if (!category) throw Error('XML fixture vendor group is unavailable');
    if (!category.isExpanded()) category.expand(false);
  },{base,group});
  const vendor = page.locator(labels.map(label=>selector(groupTid+'>'+label+';TreeText')).join(','));
  await vendor.waitFor({state:'visible',timeout:8_000});
  await vendor.scrollIntoViewIfNeeded();
  const canvas = page.locator(selector(base+'cmpDiagram'));
  const box = await canvas.boundingBox(), row = await vendor.boundingBox();
  assert.ok(box?.width>550 && box.height>360 && row,'Fixture needs the scenario and vendor tree in view');
  const ids = ()=>page.evaluate(()=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab()
    .Controller.FController.FDiagram.FNodes.FCollection.map(node=>node.FGuid));
  const before = await ids();
  await page.mouse.move(row.x+row.width/2,row.y+row.height/2);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x+box.width*(0.43+index*0.12),box.y+245,{steps:18});
  } finally {
    await page.mouse.up();
  }
  await page.waitForFunction(count=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab()
    .Controller.FController.FDiagram.FNodes.FCollection.length===count+1,before.length,{timeout:10_000});
  const added = (await ids()).filter(id=>!before.includes(id));
  assert.equal(added.length,1);
  return added[0];
}

// Use run-cli-attempt.sh and one synthetic standalone .xsd under the QA account's inputs directory.
export async function smokeXsdScenario(path = process.env.STUDIO_XSD_PATH) {
  assert.ok(path?.startsWith('/') && path.endsWith('.xsd'),'Set STUDIO_XSD_PATH to the synthetic XSD fixture');
  return runLive(async ({page,state,execute})=>{
    const url = new URL(page.url()), sessionId = 'live', dir = posix.dirname(path);
    const metadata = {sessionId,workspaceReady:true,workflowRef:state.workflow_ref,
      workspacePreparation:{operation_id:'prepare',state}};
    const storage = createStorageBinding({sessionId,origin:url.origin,build:'7.4.2',documentId:state.document_id,
      account:state.loginom_account,directories:{inputs:dir,packages:dir,exports:dir}});
    const runtime = createActionRuntime({studioWorkspace:{metadata,loginomUrl:url.href},
      pinned:{actions:new Map(),selectors:new Map()},execute,getStorageBinding:()=>storage});
    const passed = [];
    async function step(id,action,args={},expected={},code,toolName=tool) {
      const result = await runtime.runStudioOp(findStudioOp(toolName),{operation_id:id,action,...args,
        document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id});
      assert.equal(result.status,code?'NOT_APPLIED':'SUCCEEDED',id+' '+(result.error?.code??''));
      assert.equal(result.error?.code,code,id);
      assert.equal(result.cleanup_complete,true,id);
      if (!code) assert.equal(result.output.package_saved,false,id);
      assert.partialDeepStrictEqual(result.output,expected,id);
      passed.push(id);
      return result.output;
    }
    const label = 'SmokeXSDScenario';
    const card = await step('source-card','create_xsd',{label,xsd_path:path},{provider:'xsd'},undefined,'dock_connection_card');
    const {connections} = await step('palette','list_palette');
    assert.ok(connections.some(entry=>entry.label===label && entry.scope==='current_module'));
    const selector = {connection_id:card.connection_id};
    const reference = await step('reference','add_reference',selector,{node_kind:'reference',port:'Output_Connection-0'});
    const derived = await step('derived','add_derived',selector,{node_kind:'derived',port:'Output_Connection-0'});
    const node_id = derived.node_id;
    const initial = await step('read','read_node',{node_id});
    assert.equal(typeof initial.use_base_file_storage_icon,'boolean');
    assert.equal(initial.settings.files.length,1);
    await step('local-empty','update_node',{node_id,settings:{files:[]}},{settings:{files:[]}});
    await step('restore','restore_node',{node_id},{files:initial.settings.files});
    await step('refresh-unavailable','refresh_node',{node_id},{},'XSD_SCENARIO_UNAVAILABLE');
    await step('view','view_node',{node_id},{viewed:true});
    const packageVariables = await page.evaluate(()=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab()
      .Controller.FController.FDiagram.FNodes.FCollection.filter(node=>node.FIconCls==='bg-vendor-icon-modelvariables')
      .map(node=>node.FGuid));
    assert.equal(packageVariables.length,1);
    await step('package-variables','link_control_variables',{source_node_id:packageVariables[0],target_node_id:node_id},
      {link:{source_port:'Output_Var-3'}});
    const targets = [];
    for (const [index,[id,group,labels]] of consumers.entries()) {
      const target_node_id = await addConsumer(page,state.workflow_ref.prefix,group,labels,index);
      targets.push(target_node_id);
      await step('link-'+id,'link_xsd',{source_node_id:node_id,target_node_id},{linked:true});
    }
    await step('refuse-table','link_xsd',{source_node_id:node_id,target_node_id:targets[1],target_port_tid:'Input_Data-0'},
      {},'XSD_INCOMPATIBLE_PORT');
    const link = {source_node_id:reference.node_id,target_node_id:targets[0]};
    await step('retarget','link_xsd',{...link,retarget:true},{retargeted:true});
    await step('unlink-cancel','unlink_xsd',{...link,cancel:true},{cancelled:true,linked:true});
    await step('unlink-confirm','unlink_xsd',{...link,confirm:true},{cancelled:false,linked:false});
    await step('relink-reference','link_xsd',link,{linked:true});
    await step('execute','update_node',{node_id,finish:'execute'},{output_status:{name:'active'}});
    const {nodes} = await step('inspect','inspect_nodes');
    const xsd = nodes.find(node=>node.node_id===node_id);
    assert.equal(xsd.outgoing_xsd.length,3);
    assert.equal(xsd.incoming_control_variables.length,1);
    await step('delete-cancel','delete_node',{node_id:reference.node_id,cancel:true},{cancelled:true,deleted:false});
    await step('delete-reference','delete_node',{node_id:reference.node_id,confirm_delete:true},{deleted:true});
    await step('delete-derived','delete_node',{node_id,confirm_delete:true},{deleted:true});
    await step('inspect-empty','inspect_nodes',{}, {nodes:[]});
    return passed;
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await smokeXsdScenario()));
