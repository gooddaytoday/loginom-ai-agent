import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

for (const section of ['derived', 'connections']) for (const scenario of
  ['open_entry','open_list',...(section==='derived'?['go_to_base','closed_owner']:[])]) {
  const action = scenario==='closed_owner'?'open_entry':scenario;
  test((action==='go_to_base'?'PAL-110':scenario==='closed_owner'?'PAL-109':'PAL-108/PAL-158') +
    ' ' + scenario + ' in ' + section + ' verifies the destination from a submodel', async () => {
    const {globals, workflow, controller, pkg, document, addElement, workspaceContext, prep, main} = createStudioFixture();
    main.Save = main.SaveAs = () => assert.fail('Navigation must not save');
    const {workflowRef} = workspaceContext.studioWorkspace.metadata;
    const prefix = workflowRef.prefix;
    const model = controller.FController;
    const derived = section === 'derived';
    const treeName = derived ? 'pnlDerivedVendors' : 'pnlConnections';
    const listName = derived ? 'VendorsListForm' : 'ConnectionsViewWizard';
    const commandName = action==='go_to_base'?'mniGoToBaseNodeOfDerived':derived ? action==='open_entry'?'mniGoToDerivedVendor':'mniGoToDerivedVendors'
      : action==='open_entry'?'mniGoToConnection':'mniGoToConnections';
    const form = addElement(document.body, 'div', {tid:prefix + ';ModelForm'});
    const canvas = addElement(form, 'div', {tid:prefix + ';ModelForm;cmpDiagram'});
    const accordion = addElement(form, 'div', {tid:prefix + ';ModelForm;pnlVendorsAccordeon'});
    const pane = addElement(accordion, 'div', {tid:prefix + ';ModelForm;' + treeName + 'Container', ext:{collapsed:false}});
    model.FView.el.dom = form;
    model.FDiagram = {FmxGraph:{container:canvas}};
    const sourceName = 'Источник';
    const groupName = scenario==='closed_owner'?'Внешний пакет':'Текущий модуль';
    const source = {data:{text:sourceName, leaf:true, vendorGuid:'known-id', modelNode:{Guid:'known-id'},
      vendor:{BaseComponent:{ParentNode:{Guid:'{base-node}'}}},
      ...(scenario==='closed_owner'?{remoteNode:{}}:{}),
    }};
    const group = {data:{text:groupName, expanded:true}, childNodes:[source]};
    let selected = [];
    let checkedMenu = 0;
    const store = {getRoot:() => ({childNodes:[group]}), isLoading:() => false};
    const tree = addElement(pane, 'div', {tid:prefix + ';ModelForm;' + treeName, ext:{
      getStore:() => store, getView:() => ({getRecord:node => node === row ? (action==='open_list'?group:source) : null}),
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
    const moduleList = derived ? new (class VendorsTreeNode {})() : {};
    const module = {ParentNode:pkg,FConnectionsNode:moduleList,FSubNodes:{FItems:[moduleList]}};
    moduleList.ParentNode = module;
    module.FWorkflowNode = {ParentNode:module};
    workflow.ParentNode = {ParentNode:{ParentNode:module.FWorkflowNode}};
    const destination = action==='go_to_base'?module.FWorkflowNode:moduleList;
    const rootForm = addElement(document.body, 'div', {tid:prefix + ';ModelForm'});
    const rootCanvas = addElement(rootForm, 'div', {tid:prefix + ';ModelForm;cmpDiagram'});
    rootForm.style.display = 'none';
    rootCanvas.style.display = 'none';
    const rootModel = {FView:{el:{dom:rootForm}}, FDiagram:{
      FmxGraph:{container:rootCanvas},FNodes:{FCollection:[{FGuid:'base-node'}]},
    }};
    controller.FMapStore = {GetNodeByRef:node => [workflow,destination].includes(node) ? {data:{node}} : null};
    const show = node => {
      controller.Node = {data:{node}};
      const opened = node === destination;
      controller.FController = opened ? action==='go_to_base'?rootModel:{FView:{el:{dom:listRoot}}, ListView:list, Store:listStore} : model;
      listRoot.style.display = opened && action!=='go_to_base' ? '' : 'none';
      rootForm.style.display = opened && action==='go_to_base' ? '' : 'none';
      rootCanvas.style.display = rootForm.style.display;
      form.style.display = opened ? 'none' : '';
      canvas.style.display = form.style.display;
    };
    controller.DoShowNode = async record => show(record.data.node);
    globals.bg.ext = {GetSelectedGridRecords:() => [listRecord]};
    const scope = runInNewContext('globalThis', {...globals, setTimeout});
    let declined = 0, unrelated = false;
    const page = {
      evaluate:async code => structuredClone(await scope.eval(code)),
      mouse:{click:async (x, y, {button}) => {
        assert.equal(document.elementFromPoint(x,y), label);
        assert.equal(button, 'right');
        assert.deepEqual(selected, [action==='open_list'?group:source]);
        const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu'});
        const command = addElement(menu, 'button', {tid:'mn;' + commandName, ext:{}});
        command.click = () => {
          checkedMenu += 1;
          menu.remove();
          if (scenario!=='closed_owner') return show(destination);
          const prompt = addElement(document.body,'div',{tid:'',className:'x-window x-message-box',ext:{modal:true}});
          addElement(prompt,'div',{tid:'msgbox-1;p.h;p.t',text:'Loginom 7.4.2'});
          addElement(prompt,'div',{tid:'msgbox-1;cnt;cnt;cmp',
            text:'В открытых пакетах не найден связанный производный компонент: ' +
              (unrelated?'Другое определение':sourceName) + '. Попробовать открыть пакет?',
          });
          addElement(prompt,'button',{tid:'msgbox-1;tlb;yes',text:'Открыть'}).click=()=>assert.fail('External package opened');
          addElement(prompt,'button',{tid:'msgbox-1;tlb;no',text:'Нет'}).click=()=>{declined++;prompt.remove();};
        };
      }},
    };
    const runtime = createActionRuntime({pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
      execute:code => runInNewContext(code)(page)});
    const operation = findStudioOp('dock_canvas_nodes_palette_navigation');
    assert.ok(operation);
    const args = {
      document_id:prep.id, workflow_id:workflowRef.workflow_id, operation_id:'visit-palette',
      action, section, path:action==='open_list'?[groupName]:[groupName,sourceName],
      ...(action==='open_list'?{}:{guid:'known-id'}),
    };
    const result = await runtime.runStudioOp(operation,args);
    if (scenario==='closed_owner') {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'ACCESS_EXTERNAL_OWNER_CLOSED');
      assert.equal(declined, 1);
      assert.equal(result.cleanup_complete, true);
      assert.equal(controller.Node.data.node, workflow);
      unrelated = true;
      const foreign = await runtime.runStudioOp(operation,{...args,operation_id:'foreign-prompt'});
      assert.equal(foreign.status, 'AMBIGUOUS', JSON.stringify(foreign));
      assert.equal(declined, 1);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.selected_guid, action==='open_list'?null:'known-id');
    if (action==='go_to_base') assert.equal(result.output.base_node_id, 'base-node');
    assert.equal(checkedMenu, 1);
    assert.deepEqual(selected, []);
    assert.equal(controller.Node.data.node, workflow);
    if (action==='go_to_base') return;
    destination.ParentNode = {ParentNode:{}};
    const foreign = await runtime.runStudioOp(operation,{...args,operation_id:'foreign-target'});
    assert.equal(foreign.status, 'NOT_APPLIED', JSON.stringify(foreign));
    assert.equal(checkedMenu, 1);
    assert.equal(controller.Node.data.node, workflow);
  });
}

test('PAL-87 reads Create Derivative for both connection node types and its absence on an annotation', async t => {
  for (const [type,available] of [['reference',true],['inherited',true],['annotation',false]]) {
    await t.test(type, async()=>{
      const {globals,controller,document,addElement,workspaceContext,prep,main}=createStudioFixture();
      main.Save=main.SaveAs=()=>assert.fail('Inspecting a node menu must not save');
      const {workflowRef}=workspaceContext.studioWorkspace.metadata;
      const prefix=workflowRef.prefix+';ModelForm';
      const model=controller.FController;
      const form=addElement(document.body,'div',{tid:prefix});
      const canvas=addElement(form,'div',{tid:prefix+';cmpDiagram'});
      const drawing=addElement(canvas,'div',{tid:prefix+';Graph;'+type});
      const item={FGuid:type,FCell:{}};
      const annotation=type==='annotation';
      let selected=[];
      model.FView.el.dom=form;
      model.FDiagram={
        FNodes:{FCollection:annotation?[]:[item]},FAnnotation:{FCollection:annotation?[item]:[]},
        FmxGraph:{container:canvas,view:{getState:cell=>cell===item.FCell?{shape:{node:drawing}}:null},
          getSelectionCells:()=>selected,setSelectionCells:cells=>{selected=cells;},model:{contains:()=>true}},
        SelectItems(nodes,annotations){selected=[...nodes,...annotations].map(target=>target.FCell);},
      };
      const scope=runInNewContext('globalThis',{...globals,setTimeout});
      let seen=0;
      const page={
        evaluate:async code=>structuredClone(await scope.eval(code)),
        mouse:{click:async(x,y,{button})=>{
          assert.equal(document.elementFromPoint(x,y),drawing);
          assert.equal(button,'right');
          assert.deepEqual(selected,[item.FCell]);
          const menu=addElement(document.body,'div',{tid:'mn-1',className:'x-menu',
            ext:{hide:()=>menu.remove(),ownerCmp:{el:{dom:canvas}}}});
          model.FNodeContextMenu=annotation?null:{el:{dom:menu}};
          if (available) addElement(menu,'button',{tid:'mn-1;mniDeriveNode',ext:{}}).click=
            ()=>assert.fail('Inspecting the menu must not create a component');
          seen++;
        }},
      };
      const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},...workspaceContext,
        execute:code=>runInNewContext(code)(page)});
      const operation=findStudioOp('dock_canvas_nodes_palette_source');
      assert.ok(operation);
      const result=await runtime.runStudioOp(operation,{document_id:prep.id,workflow_id:workflowRef.workflow_id,
        operation_id:'source-menu',node_id:type,action:'inspect'});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.create_definition,available?'available':'unavailable');
      assert.equal(result.output.applied,false);
      assert.equal(seen,1);
      assert.equal(document.querySelectorAll('.x-menu').length,0);
      assert.deepEqual(selected,[]);
    });
  }
});
