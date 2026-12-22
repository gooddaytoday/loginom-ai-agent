import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Duplicates rejects a search restricted to an unspecified column', () => {
  const op = findStudioOp('dock_visualizer_duplicates');
  const f = createStudioFixture();
  const request = {operation_id:'op-1', document_id:'doc-1', workflow_id:'wf-1', node_id:'node-1',
    action:'search',search:{query:'apple',scope:'in_column',column:'Word'}};
  assert.equal(op?.prepare(request, f.workspaceContext).parameters.search.column,'Word');
  assert.throws(()=>op.prepare({...request,search:{query:'apple',scope:'in_column'}},f.workspaceContext),/SEARCH_COLUMN_REQUIRED/);
});

for (const [format, bytes] of [
  ['xlsx',Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from('[Content_Types].xml')])],
  ['html',Buffer.from('<!DOCTYPE html><html></html>')],
]) {
  test('Duplicates publishes only a verified '+format+' export and cleans staging', async t=>{
    const {mkdtemp,readFile,readdir,rm,writeFile} = await import('node:fs/promises');
    const {createHash} = await import('node:crypto');
    const {tmpdir} = await import('node:os');
    const {join} = await import('node:path');
    const op = findStudioOp('dock_visualizer_duplicates');
    const f = createStudioFixture();
    const artifacts = await mkdtemp(join(tmpdir(),'duplicates-fixture-'));
    t.after(()=>rm(artifacts,{recursive:true,force:true}));
    f.workspaceContext.studioWorkspace.metadata.artifacts = artifacts;
    const binding = {document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1'};
    const admitted = op.prepare({operation_id:'export-1',...binding,action:'export',format},f.workspaceContext);
    const operation = {id:'export-1',action:op.action,...admitted};
    op.beforeExecute(operation);
    const browser = {operation_id:operation.id,action_key:op.action.action_key,action_revision:'1',
      status:'SUCCEEDED',phase:'downloaded',effect_possible:true,cleanup_complete:true,output:{
        ...binding,action:'export',returned_to_scenario:true,package_saved:false,save:0,save_as:0,wizard:0,
        data:{download:{format,file_name:admitted.exportPaths.fileName}},
      }};
    await writeFile(admitted.exportPaths.tempDownloadPath,'invalid');
    assert.throws(()=>op.finalize(operation,browser),/INVALID_SIGNATURE/);
    await writeFile(admitted.exportPaths.tempDownloadPath,bytes);
    const receipt = op.finalize(operation,browser);
    op.validateReceipt(operation,receipt);
    const proof = receipt.output.data.export;
    assert.equal(proof.sha256,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(proof.temp_cleaned,true);
    assert.deepEqual(await readFile(join(artifacts,proof.relative_path)),bytes);
    assert.deepEqual(await readdir(join(artifacts,'ml-visualizer-exports')),['duplicates.'+format]);
    assert.deepEqual(op.finalize(operation,browser),receipt);
  });
}

test('Duplicates reads both flags and native indices when either role list is empty', async ()=>{
  const {runInNewContext} = await import('node:vm');
  const op = findStudioOp('dock_visualizer_duplicates');
  const f = createStudioFixture();
  const view_id = '11111111-1111-4111-8111-111111111111';
  const port_id = '22222222-2222-4222-8222-222222222222';
  const tid = 'MF;TF-1;ViewsForm';
  const root = f.addElement(f.document.body,'div',{tid});
  const scope = f.addElement(root,'div',{tid:tid+';DuplicatesView'});
  const port = f.addElement(root,'div',{tid:tid+';cntPorts;'+port_id});
  const node = {FGuid:'node-1',data:{}};
  const panel = {el:{dom:port}};
  const dom = el=>({el:{dom:el}});
  class ViewsForm {}
  class DuplicatesViewVendor {}
  class DuplicatesView {}
  const record = {data:{Key:'K',Dup:true,Con:false,DupGroup:3,ConGroup:null,$RowIndex:1,$RecIndex:10}};
  const grid = {getStore:()=>f.makeStore([record]),getColumns:()=>[
    {dataIndex:'Key'},{dataIndex:'Dup',hidden:true},{dataIndex:'Con'},{dataIndex:'DupGroup'},
  ]};
  const base = Object.assign(new DuplicatesView(),{FView:dom(scope),FStatus:4,
    FDuplicateColumnName:'Dup',FDuplicateIndexColumnName:'DupGroup',
    FContradictionColumnName:'Con',FContradictionIndexColumnName:'ConGroup',
    FInputColumnNames:[],FOutputColumnNames:['Key'],Items:{grdData:grid}});
  f.controller.FController = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FActiveViewGuid:view_id,
    FPortList:{[port_id]:{Type:1,Panel:panel}},
    FViewDescList:{[view_id]:{PortPanel:panel,Vendor:new DuplicatesViewVendor(),BaseView:base}},
  });
  f.prepReceipt.chartManageBinding = {node,session:{controller:f.controller}};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  f.page.waitForTimeout = async ()=>assert.fail('The observed grid is ready');
  const admitted = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
    action:'read',view_guid:view_id,return_to_scenario:false},f.workspaceContext);
  const task = {...admitted.browserTask,operationId:'op-1',deadline:Date.now()+15000};
  const receipt = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page}));
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.deepEqual(receipt.output.data.table.rows,[
    {row:1,duplicate:true,contradiction:false,values:{Key:'K',Con:false,DupGroup:3,$RowIndex:1,$RecIndex:10}},
  ]);
  assert.deepEqual(receipt.output.data.columns.map(c=>[c.name,c.role,c.visible]),[
    ['Key','output',true],['Dup','duplicate',false],['Con','contradiction',true],['DupGroup','duplicate',true],
  ]);
  op.validateReceipt(admitted,receipt);
});
