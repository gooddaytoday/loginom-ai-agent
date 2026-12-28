import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

for (const section of ['derived', 'connections']) {
  test('PAL-108/PAL-158 opens the selected ' + section + ' entry and verifies its GUID before returning', async () => {
    const {globals, workflow, controller, pkg, document, addElement, workspaceContext, prep, main} = createStudioFixture();
    main.Save = main.SaveAs = () => assert.fail('Navigation must not save');
    const {workflowRef} = workspaceContext.studioWorkspace.metadata;
    const prefix = workflowRef.prefix;
    const model = controller.FController;
    const derived = section === 'derived';
    const treeName = derived ? 'pnlDerivedVendors' : 'pnlConnections';
    const listName = derived ? 'VendorsListForm' : 'ConnectionsViewWizard';
    const commandName = derived ? 'mniGoToDerivedVendor' : 'mniGoToConnection';
    const form = addElement(document.body, 'div', {tid:prefix + ';ModelForm'});
    const canvas = addElement(form, 'div', {tid:prefix + ';ModelForm;cmpDiagram'});
    const accordion = addElement(form, 'div', {tid:prefix + ';ModelForm;pnlVendorsAccordeon'});
    const pane = addElement(accordion, 'div', {tid:prefix + ';ModelForm;' + treeName + 'Container', ext:{collapsed:false}});
    model.FView.el.dom = form;
    model.FDiagram = {FmxGraph:{container:canvas}};
    const source = {data:{text:'Источник', leaf:true, vendorGuid:'known-id', modelNode:{Guid:'known-id'}}};
    const group = {data:{text:'Текущий модуль', expanded:true}, childNodes:[source]};
    let selected = [];
    let checkedMenu = 0;
    const store = {getRoot:() => ({childNodes:[group]}), isLoading:() => false};
    const tree = addElement(pane, 'div', {tid:prefix + ';ModelForm;' + treeName, ext:{
      getStore:() => store, getView:() => ({getRecord:node => node === row ? source : null}),
      getSelection:() => selected,
      getSelectionModel:() => ({getSelection:() => selected, select:record => { selected = [record]; }, deselectAll:() => { selected = []; }}),
    }});
    const row = addElement(tree, 'tr');
    const label = addElement(row, 'span', {tid:prefix + ';ModelForm;row;TreeText'});
    const entry = {data:{Data:{VendorGuid:'known-id'}, Node:{Guid:'known-id'}}};
    const listRecord = {data:{node:entry.data.Node, Data:entry.data.Data}};
    const listStore = {isLoading:() => false, isLoaded:() => true, getCount:() => 1,
      getTotalCount:() => 1, getData:() => ({items:[listRecord]})};
    const listRoot = addElement(document.body, 'div', {tid:prefix + ';' + listName});
    const list = {getStore:() => listStore, getSelectionModel:() => ({getSelection:() => [listRecord]})};
    addElement(listRoot, 'div', {tid:prefix + ';' + listName + ';ListView', ext:list});
    listRoot.style.display = 'none';
    const destination = derived ? new (class VendorsTreeNode {})() : {};
    const module = {ParentNode:pkg,FWorkflowNode:workflow,FConnectionsNode:destination,FSubNodes:{FItems:[destination]}};
    workflow.ParentNode = module;
    controller.FMapStore = {GetNodeByRef:node => node === workflow ? {data:{node}} : null};
    const show = node => {
      controller.Node = {data:{node}};
      const opened = node === destination;
      controller.FController = opened ? {FView:{el:{dom:listRoot}}, ListView:list, Store:listStore} : model;
      listRoot.style.display = opened ? '' : 'none';
      form.style.display = opened ? 'none' : '';
    };
    controller.DoShowNode = async record => show(record.data.node);
    globals.bg.ext = {GetSelectedGridRecords:() => [listRecord]};
    const scope = runInNewContext('globalThis', {...globals, setTimeout});
    const page = {
      evaluate:async code => structuredClone(await scope.eval(code)),
      mouse:{click:async (x, y, {button}) => {
        assert.equal(document.elementFromPoint(x,y), label);
        assert.equal(button, 'right');
        assert.deepEqual(selected, [source]);
        const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu'});
        const command = addElement(menu, 'button', {tid:'mn;' + commandName, ext:{}});
        command.click = () => {
          checkedMenu += 1;
          menu.remove();
          show(destination);
        };
      }},
    };
    const runtime = createActionRuntime({pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
      execute:code => runInNewContext(code)(page)});
    const operation = findStudioOp('dock_canvas_nodes_palette_navigation');
    assert.ok(operation);
    const result = await runtime.runStudioOp(operation, {
      document_id:prep.id, workflow_id:workflowRef.workflow_id, operation_id:'visit-palette',
      action:'open_entry', section, path:['Текущий модуль','Источник'], guid:'known-id',
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.selected_guid, 'known-id');
    assert.equal(checkedMenu, 1);
    assert.deepEqual(selected, []);
    assert.equal(controller.Node.data.node, workflow);
  });
}
