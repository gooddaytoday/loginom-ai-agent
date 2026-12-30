import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

for (const section of ['derived', 'connections']) for (const scenario of
  ['open_entry','open_list',...(section==='derived'?['go_to_base','go_to_root_base','go_to_base_parent_guid','go_to_external_base','closed_owner']:[])]) {
  const fromSubmodel = scenario === 'go_to_root_base';
  const externalBase = scenario === 'go_to_external_base';
  const externalOwner = externalBase || scenario === 'closed_owner';
  const nativeBase = fromSubmodel || scenario === 'go_to_base';
  const action = scenario.startsWith('go_to_') ? 'go_to_base' : scenario==='closed_owner' ? 'open_entry' : scenario;
  test((action==='go_to_base'?'PAL-110':scenario==='closed_owner'?'PAL-109':'PAL-108/PAL-158') +
    ' ' + scenario + ' in ' + section + (externalBase ? ' refuses before opening the menu' : ' verifies the exact destination'), async () => {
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
    pkg.DisplayName = 'Package1';
    const groupName = fromSubmodel ? pkg.DisplayName : externalOwner ? 'Внешний пакет' : 'Текущий модуль';
    const vendor = {};
    let baseComponent = nativeBase ? {} : {ParentNode:{Guid:'{base-node}'}};
    globals.bg.IBGDerivedModelComponentVendor = Symbol('derived vendor interface');
    globals.safeCast = (value, type) => {
      assert.equal(value, vendor);
      assert.equal(type, globals.bg.IBGDerivedModelComponentVendor);
      return {BaseComponent:Promise.resolve(baseComponent)};
    };
    const source = {data:{text:sourceName, leaf:true, vendorGuid:'known-id', modelNode:{Guid:'known-id'},
      vendor:Promise.resolve(vendor),
      ...(fromSubmodel || externalOwner ? {remoteNode:{}} : {}),
    }};
    const emptyConnections = !derived && action==='open_list';
    const group = {data:{text:groupName, expanded:true, leaf:emptyConnections},
      isLeaf:() => emptyConnections, childNodes:emptyConnections ? [] : [source]};
    let selected = [];
    let menuClicks = 0;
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
    const listRows = emptyConnections ? [] : [listRecord];
    const listStore = {isLoading:() => false, isLoaded:() => true, getCount:() => listRows.length,
      getTotalCount:() => listRows.length, getData:() => ({items:listRows})};
    const listRoot = addElement(document.body, 'div', {tid:prefix + ';' + listName});
    const list = {getStore:() => listStore, getSelectionModel:() => ({getSelection:() => [listRecord]})};
    addElement(listRoot, 'div', {tid:prefix + ';' + listName + ';ListView', ext:list});
    listRoot.style.display = 'none';
    const moduleList = derived ? new (class VendorsTreeNode {})() : {};
    class ModelUnitItemTreeNode {}
    const module = Object.assign(new ModelUnitItemTreeNode(), {
      ParentNode:pkg, FConnectionsNode:moduleList, FSubNodes:{FItems:[moduleList]},
    });
    moduleList.ParentNode = module;
    const entryDestination = scenario==='open_entry';
    class VendorTreeNode {}
    const child = Object.assign(derived ? new VendorTreeNode() : {}, {
      ParentNode:moduleList,
      ...(derived ? {FVendor:{VendorGuid:Promise.resolve('{known-id}')}} : {FConnectionNode:{Guid:Promise.resolve('{known-id}')}}),
    });
    moduleList.FSubNodes = {FItems:[child]};
    let openedChild = child;
    module.FWorkflowNode = {ParentNode:module};
    workflow.ParentNode = {ParentNode:{ParentNode:module.FWorkflowNode}};
    if (fromSubmodel) workflow.ParentNode = {ParentNode:workflow.ParentNode, FWorkflowNode:workflow};
    if (scenario === 'go_to_base') {
      workflow.ParentNode = module;
      module.FWorkflowNode = workflow;
    }
    const destination = action==='go_to_base'?module.FWorkflowNode:moduleList;
    class ModelNodeTreeNode {}
    const baseData = {Guid:'base-node'};
    const baseNode = {FGuid:'base-node', GetData:async () => baseData};
    const baseTree = Object.assign(new ModelNodeTreeNode(), {
      ParentNode:destination, FGuid:baseNode.FGuid, FModelNode:baseData,
    });
    let referring = true;
    const modelUnit = {FindReferringVendor:async data => referring && data === baseData
      ? {VendorGuid:Promise.resolve('{known-id}')} : null};
    if (nativeBase) {
      destination.FSubNodes = {FItems:[baseTree]};
      module.FModelUnit = Promise.resolve(modelUnit);
      if (!fromSubmodel) {
        model.FModelUnit = modelUnit;
        model.FDiagram.FNodes = {FCollection:[baseNode]};
      }
    }
    const rootForm = addElement(document.body, 'div', {tid:prefix + ';ModelForm'});
    const rootCanvas = addElement(rootForm, 'div', {tid:prefix + ';ModelForm;cmpDiagram'});
    rootForm.style.display = 'none';
    rootCanvas.style.display = 'none';
    const rootModel = {FView:{el:{dom:rootForm}}, FDiagram:{
      FmxGraph:{container:rootCanvas},FNodes:{FCollection:[baseNode]},
    }};
    controller.FMapStore = {GetNodeByRef:node => [workflow,destination].includes(node) ? {data:{node}} : null};
    const show = node => {
      controller.Node = {data:{node}};
      const opened = node === baseTree || (node !== workflow && (node === destination || node === openedChild));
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
        menuClicks += 1;
        assert.equal(document.elementFromPoint(x,y), label);
        assert.equal(button, 'right');
        assert.deepEqual(selected, [action==='open_list'?group:source]);
        const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu'});
        const command = addElement(menu, 'button', {tid:'mn;' + commandName, ext:{}});
        command.click = () => {
          checkedMenu += 1;
          menu.remove();
          if (externalBase) return show({ParentNode:{DisplayName:groupName}});
          if (scenario!=='closed_owner') return show(nativeBase ? baseTree : entryDestination ? openedChild : destination);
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
    if (externalBase) {
      assert.deepEqual({
        status: result.status, code: result.error?.code, effectPossible: result.effect_possible,
        cleanupComplete: result.cleanup_complete, menuClicks, commandClicks: checkedMenu,
      }, {
        status: 'NOT_APPLIED', code: 'DERIVED_BASE_UNVERIFIED', effectPossible: false,
        cleanupComplete: true, menuClicks: 0, commandClicks: 0,
      });
      return;
    }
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
    if (emptyConnections) assert.equal(result.output.row_count, 0);
    assert.equal(checkedMenu, 1);
    assert.deepEqual(selected, []);
    assert.equal(controller.Node.data.node, workflow);
    if (action==='go_to_base') {
      if (scenario === 'go_to_base') {
        model.FDiagram.FNodes.FCollection.push({...baseNode, FGuid:'ambiguous-base'});
        const ambiguous = await runtime.runStudioOp(operation,{...args,operation_id:'ambiguous-base'});
        assert.equal(ambiguous.status, 'NOT_APPLIED', JSON.stringify(ambiguous));
        assert.equal(ambiguous.error.code, 'DERIVED_BASE_UNVERIFIED');
        model.FDiagram.FNodes.FCollection.pop();
      }
      referring = false;
      baseComponent = null;
      const missing = await runtime.runStudioOp(operation,{...args,operation_id:'missing-base'});
      assert.equal(missing.status, 'NOT_APPLIED', JSON.stringify(missing));
      assert.equal(missing.error.code, 'DERIVED_BASE_UNVERIFIED');
      assert.equal(checkedMenu, 1);
      return;
    }
    destination.ParentNode = {ParentNode:{}};
    const foreign = await runtime.runStudioOp(operation,{...args,operation_id:'foreign-target'});
    assert.equal(foreign.status, 'NOT_APPLIED', JSON.stringify(foreign));
    assert.equal(checkedMenu, 1);
    assert.equal(controller.Node.data.node, workflow);
    if (!entryDestination) return;
    destination.ParentNode = module;
    openedChild = Object.assign(derived ? new VendorTreeNode() : {}, {
      ParentNode:moduleList,
      ...(derived ? {FVendor:{get_VendorGuid:async () => 'another-id'}} : {FConnectionNode:{Guid:'another-id'}}),
    });
    moduleList.FSubNodes.FItems.push(openedChild);
    const wrongChild = await runtime.runStudioOp(operation,{...args,operation_id:'wrong-child'});
    assert.equal(wrongChild.status, 'AMBIGUOUS', JSON.stringify(wrongChild));
    assert.equal(wrongChild.error.code, 'ACCESS_WORKSPACE_CHANGED');
  });
}

test('PAL-87 reads Create Derivative only at a visible point of the requested cell', async t => {
  for (const [type,available] of [
    ['reference',true], ['inherited',true], ['annotation',false], ['foreign-cell',false],
    ['partly-covered',true], ['fully-covered',false],
  ]) {
    await t.test(type, async()=>{
      const {globals,controller,document,addElement,workspaceContext,prep,main}=createStudioFixture();
      main.Save=main.SaveAs=()=>assert.fail('Inspecting a node menu must not save');
      const {workflowRef}=workspaceContext.studioWorkspace.metadata;
      const prefix=workflowRef.prefix+';ModelForm';
      const model=controller.FController;
      const form=addElement(document.body,'div',{tid:prefix});
      const canvas=addElement(form,'div',{tid:prefix+';cmpDiagram'});
      const annotation=type==='annotation';
      const drawing=addElement(canvas,annotation?'div':'g',{tid:prefix+';Graph;'+type});
      const target=annotation?drawing:addElement(drawing,'path');
      const item={FGuid:type,FCell:{}};
      const foreign=type==='foreign-cell';
      const covered=type.endsWith('-covered');
      const blocked=foreign || type==='fully-covered';
      const bounds={x:100,y:100,width:40,height:30};
      let overlay;
      if (covered) {
        drawing.rect=target.rect=bounds;
        overlay=addElement(canvas,'rect');
        overlay.rect=blocked ? bounds : {x:107,y:105,width:33,height:25};
        assert.equal(document.elementFromPoint(120,115),overlay);
      } else if (!annotation) {
        const hit=document.elementFromPoint.bind(document);
        drawing.rect={x:0,y:0,width:0,height:0};
        target.rect=bounds;
        document.elementFromPoint=(x,y)=>x===120 && y===115 ? target : hit(x,y);
      }
      canvas.rect={x:20,y:25,width:480,height:480};
      canvas.scrollLeft=8;
      canvas.scrollTop=5;
      let selected=[];
      const otherCell={};
      model.FView.el.dom=form;
      model.FDiagram={
        FNodes:{FCollection:annotation?[]:[item]},FAnnotation:{FCollection:annotation?[item]:[]},
        FmxGraph:{container:canvas,view:{getState:cell=>cell===item.FCell?{shape:{node:drawing}}:null},
          getCellAt(x,y) {
            if (covered) {
              const screenX=x+canvas.rect.x-canvas.scrollLeft;
              const screenY=y+canvas.rect.y-canvas.scrollTop;
              const hit=document.elementFromPoint(screenX,screenY);
              return hit===overlay ? otherCell : target.contains(hit) ? item.FCell : null;
            }
            return (annotation || x===108 && y===95) && !foreign ? item.FCell : null;
          },
          getSelectionCells:()=>selected,setSelectionCells:cells=>{selected=cells;},model:{contains:()=>true}},
        SelectItems(nodes,annotations){selected=[...nodes,...annotations].map(target=>target.FCell);},
      };
      const scope=runInNewContext('globalThis',{...globals,setTimeout:resolve=>{
        // An unavailable target should fail without waiting in real time.
        scope.Date = class extends Date { static now() { return Date.now() + 4000; } };
        return setTimeout(resolve,0);
      }});
      let seen=0;
      const page={
        evaluate:async code=>structuredClone(await scope.eval(code)),
        mouse:{click:async(x,y,{button})=>{
          seen++;
          assert.equal(document.elementFromPoint(x,y),target);
          if (covered) assert.ok(x<overlay.rect.x || y<overlay.rect.y, 'Right-click must hit an exposed edge');
          assert.equal(button,'right');
          assert.deepEqual(selected,[item.FCell]);
          const menu=addElement(document.body,'div',{tid:'mn-1',className:'x-menu',
            ext:{hide:()=>menu.remove(),ownerCmp:{el:{dom:canvas}}}});
          model.FNodeContextMenu=annotation?null:{el:{dom:menu}};
          if (available) addElement(menu,'button',{tid:'mn-1;mniDeriveNode',ext:{}}).click=
            ()=>assert.fail('Inspecting the menu must not create a component');
        }},
      };
      const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},...workspaceContext,
        execute:code=>runInNewContext(code)(page)});
      const operation=findStudioOp('dock_canvas_nodes_palette_source');
      assert.ok(operation);
      const result=await runtime.runStudioOp(operation,{document_id:prep.id,workflow_id:workflowRef.workflow_id,
        operation_id:'source-menu',node_id:type,action:'inspect'});
      if (blocked) {
        assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
        assert.equal(result.error.code,'ACCESS_CONTEXT_TARGET_UNAVAILABLE');
        assert.equal(seen,0);
        assert.deepEqual(selected,[]);
        return;
      }
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.create_definition,available?'available':'unavailable');
      assert.equal(result.output.applied,false);
      assert.equal(seen,1);
      assert.equal(document.querySelectorAll('.x-menu').length,0);
      assert.deepEqual(selected,[]);
    });
  }
});
