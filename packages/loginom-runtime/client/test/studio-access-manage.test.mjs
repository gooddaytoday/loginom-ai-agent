import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';

test('access management admits read-only module inventory and refuses unsupported module levels', () => {
  const op = findStudioOp('dock_access_manage');
  assert.ok(op);
  assert.equal(op.enabled({userProfile:true}),true);
  assert.equal(typeof op.verifyCode,'function');
  const f = createStudioFixture({readOnly:true});
  const base = {operation_id:'read',document_id:'doc-1',workflow_id:'wf-1'};
  assert.equal(op.prepare({...base,action:'module_list'},f.workspaceContext).browserTask.writable,false);
  assert.throws(() => op.prepare({...base,action:'module_set_visibility',module_id:'Unit1',
    visibility:'published'},f.workspaceContext),/ACCESS_MODULE_VISIBILITY_UNSUPPORTED/);
});

test('access management exposes a flat object inputSchema within 4096 bytes and validates per-action contracts', () => {
  const op = findStudioOp('dock_access_manage');
  const schema = op.tool.inputSchema;
  assert.equal(schema.type, 'object');
  assert.equal(schema.oneOf, undefined);
  assert.equal(schema.anyOf, undefined);
  assert.equal(schema.allOf, undefined);
  assert.deepEqual(schema.required, ['operation_id', 'document_id', 'action']);
  assert.equal(schema.properties.action.enum.length, 12);
  assert.ok(Buffer.byteLength(JSON.stringify(schema)) <= 4096,
    `inputSchema exceeds 4096 bytes: ${Buffer.byteLength(JSON.stringify(schema))}`);

  const f = createStudioFixture();
  const base = {operation_id:'validate',document_id:'doc-1',workflow_id:'wf-1'};
  const refuses = (request, pattern) =>
    assert.throws(() => op.prepare({...base, ...request}, f.workspaceContext), pattern);

  // Mutually exclusive selectors: both supplied or neither supplied
  refuses({action:'module_rename', module_id:'Unit1', module_label:'Scenario', new_label:'Next'}, /exactly one/i);
  refuses({action:'module_rename', new_label:'Next'}, /exactly one/i);
  refuses({action:'reference_add', package_path:'/a.lgp', open_package_name:'pkg'}, /exactly one/i);
  refuses({action:'reference_add'}, /exactly one/i);
  refuses({action:'reference_delete', name:'Provider', hint_path:'/p.lgp', confirm_delete:true}, /exactly one/i);
  refuses({action:'reference_delete', confirm_delete:true}, /exactly one/i);

  // Missing required fields per action
  refuses({action:'module_rename', module_id:'Unit1'}, /new_label/);
  refuses({action:'module_set_visibility', module_id:'Unit1'}, /visibility/);
  refuses({action:'module_delete', module_id:'Unit1'}, /confirm_delete/);
  refuses({action:'reference_delete', name:'Provider'}, /confirm_delete/);
  refuses({action:'reference_set_version', name:'Provider'}, /version_mask/);
  refuses({action:'find_object', search_by:'label', query:'x'}, /object_type/);
  refuses({action:'find_object', object_type:'node', query:'x'}, /search_by/);
  refuses({action:'find_object', object_type:'node', search_by:'label'}, /query/);
  refuses({action:'package_properties_set'}, /ACCESS_PACKAGE_PROPERTIES_REQUIRED/);

  // Unexpected fields for an action
  refuses({action:'module_list', new_label:'Extra'}, /unexpected/i);
  refuses({action:'module_create', package_path:'/a.lgp'}, /unexpected/i);
  refuses({action:'unknown_action'}, /unknown action/i);
});

function fixture({publish=true,...options}={}) {
  const f=createStudioFixture(options);
  const scope=runInNewContext('globalThis',{...f.globals,setTimeout});
  f.page.evaluate=async expr=>structuredClone(await scope.eval(expr));
  const prefix=f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const model=f.controller.FController;
  const canvas=f.addElement(f.document.body,'div',{tid:prefix+';ModelForm;cmpDiagram'});
  model.FDiagram={FmxGraph:{container:canvas}};
  const views=new Map([[f.workflow,model]]);
  const addWorkflow=workflow=>views.set(workflow,model);
  const nav=[];
  f.controller.FMapStore={GetNodeByRef:node=>views.has(node)?{data:{node}}:null};
  f.controller.DoShowNode=async record=>{
    const current=f.controller.FController.FView.el.dom;
    if (current!==f.document.body) current.style.display='none';
    canvas.style.display='none';
    const node=record.data.node;
    nav.push(node);
    f.controller.Node=record;
    f.controller.FController=views.get(node);
    f.controller.FController.FView.el.dom.style.display='';
    if (f.controller.FController===model) canvas.style.display='';
  };
  const makeView=(node,name)=>{
    const root=f.addElement(f.document.body,'div',{tid:prefix+';'+name});
    root.style.display='none';
    views.set(node,{FView:{el:{dom:root}}});
    return root;
  };
  const click=(root,tid,fn,text='')=>{
    const el=f.addElement(root,'button',{tid,text,ext:{}});
    el.click=fn;
    return el;
  };
  const makeDialog=(name,body)=>{
    const root=f.addElement(f.document.body,'div',{tid:name,className:'x-window',ext:{modal:true}});
    body(root);
    return root;
  };
  const makeList=(root,records,{storeOptions, name="cntTile;ListView", column="title"}={})=> {
    let selected=[];
    const rowNodes=new Map();
    const list=f.addElement(root,'div',{tid:root.getAttribute('data-tid')+';'+name,ext:{
      getStore:()=>f.makeStore(records,storeOptions),
      getSelectionModel:()=>({getSelection:()=>selected}),
      getNode:record=>rowNodes.get(record),
    }});
    const addRecord=(record,suffix)=>{
      const row=f.addElement(list,'div');
      rowNodes.set(record,row);
      click(row,column+'_'+suffix,()=>{selected=[record];},record.data.Title??record.data.Name);
      return row;
    };
    return {addRecord,selected:()=>selected[0]};
  };
  const execute=code=>runInNewContext(code)(f.page);
  const published=[];
  if (publish) Object.assign(f.workspaceContext.studioWorkspace,{remember:state=>published.push(state),save:async()=>{}});
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},execute,...f.workspaceContext});
  const run=(action,fields={})=>runtime.runStudioOp(findStudioOp('dock_access_manage'),{
    operation_id:'access-'+action,document_id:'doc-1',workflow_id:'wf-1',action,...fields,
  });
  return {...f,prefix,nav,runtime,run,addWorkflow,makeView,makeDialog,makeList,click,published,model};
}

function modules(f) {
  const guid='01234567-89ab-cdef-0123-456789abcdef';
  const unit={ParentNode:f.pkg,FWorkflowNode:f.workflow,DisplayName:'Scenario',FModelUnit:{Visibility:3},
    GetNodeName:()=>['Unit1',guid]};
  f.workflow.ParentNode=unit;
  f.pkg.FSubNodes={FItems:[unit]};
  const records=[{data:{Title:'Scenario',Visibility:3,Data:unit.FModelUnit}},
    ...['Переменные','Ссылки','Отчеты'].map(Title=>({data:{Title,Visibility:null}}))];
  const root=f.makeView(f.pkg,'PackageListForm');
  const list=f.makeList(root,records,{storeOptions:{loaded:false,totalCount:0}});
  const row=list.addRecord(records[0],'Scenario');
  for (const record of records.slice(1)) list.addRecord(record,record.data.Title);
  const cell=f.addElement(row,'div',{tid:'visibility_Scenario',text:'Открытый'});
  return {guid,unit,records,root,list,row,cell};
}

test('module_list reads the bound package on a read-only tab and restores its canvas',async()=>{
  const f=fixture({readOnly:true}), m=modules(f);
  const result=await f.run('module_list');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.modules,[{module_id:'Unit1',guid:m.guid,label:'Scenario',
    visibility:'public',is_active:true,available_actions:[]}]);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.nav,[f.pkg,f.workflow]);
});

test('module_list leaves a user-opened rename dialog in place',async()=>{
  const f=fixture(), m=modules(f);
  const getNodeName=m.unit.GetNodeName;
  let rename;
  m.unit.GetNodeName=async()=>{
    rename=f.makeDialog(null,modal=>{
      f.addElement(modal,'div',{tid:'msgbox;p.h;p.t',text:'Редактирование метки модуля'});
      f.click(modal,'msgbox;tlb;cancel',()=>modal.remove());
    });
    return getNodeName();
  };
  const result=await f.run('module_list');
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.equal(result.effect_possible,false);
  assert.equal(result.error.code,'ACCESS_NAVIGATION_BLOCKED');
  assert.equal(f.document.querySelectorAll('.x-window')[0],rename);
});

for (const [visibility,radioId,level,label] of [
  ['private','rdoPrivate',0,'Закрытый'], ['internal','rdoInternal',2,'Внутренний'],
]) {
  test('module_set_visibility applies '+visibility+' after Studio unlocks the modal',async()=>{
    const f=fixture(), m=modules(f);
    const events=[];
    f.click(m.root,'btnVisibility',()=>f.makeDialog('SelectVisibilityForm',modal=>{
      let selected='rdoPublic';
      for (const id of ['rdoPrivate','rdoInternal','rdoPublic']) {
        const inputEl={};
        const radio=f.addElement(modal,'div',{tid:id,ext:{inputEl,getRawValue:()=>selected===id}});
        radio.click=()=>{};
        inputEl.dom=f.addElement(radio,'input',{tid:id+';InputEl'});
        inputEl.dom.click=()=>{
          events.push(id);
          selected=id;
          modal.classList.add('bg-mask-message');
          setTimeout(()=>modal.classList.remove('bg-mask-message'),100);
        };
      }
      f.click(modal,'btnApply',()=>{
        if (modal.classList.contains('bg-mask-message')) return;
        assert.equal(selected,radioId);
        m.records[0].data.Visibility=level;
        m.unit.FModelUnit.Visibility=level;
        m.cell.textContent=label;
        modal.remove();
      });
    }));
    const result=await f.run('module_set_visibility',{module_id:m.guid,visibility});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.module.visibility,visibility);
    assert.equal(result.effect_possible,true);
    assert.equal(result.output.package_saved,false);
    assert.deepEqual(events,[radioId]);
    assert.deepEqual(f.nav,[f.pkg,f.workflow]);
  });
}

test('visibility cleanup dismisses the modal after a locked radio update fails readback',async()=>{
  const f=fixture(), m=modules(f);
  f.click(m.root,'btnVisibility',()=>f.makeDialog('SelectVisibilityForm',modal=>{
    for (const id of ['rdoPrivate','rdoInternal','rdoPublic']) {
      const radio=f.addElement(modal,'button',{tid:id,ext:{getRawValue:()=>id==='rdoPublic'}});
      radio.click=()=>{
        modal.classList.add('bg-mask-message');
        setTimeout(()=>modal.classList.remove('bg-mask-message'),100);
      };
    }
    f.click(modal,'btnCancel',()=>{
      if (!modal.classList.contains('bg-mask-message')) modal.remove();
    });
  }));
  const result=await f.run('module_set_visibility',{module_id:m.guid,visibility:'internal'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'ACCESS_MODULE_VISIBILITY_UNVERIFIED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.nav,[f.pkg,f.workflow]);
});

function breadcrumbs(f) {
  const names=['Server','Packages','Package','Scenario','Сценарий'];
  const crumbs=names.map((label,i)=>{
    const tid=f.prefix+';cnrNaviMode;b.s_'+names.slice(0,i+1).join('>');
    const el=f.addElement(f.document.body,'div',{tid,text:label});
    return {el,tid,label};
  });
  const metadata=f.workspaceContext.studioWorkspace.metadata;
  metadata.workflowRef.navigation_path=crumbs.map(({tid,label})=>({tid,label}));
  metadata.workspacePreparation.state.workflow_ref=metadata.workflowRef;
  return crumbs;
}

function activeModuleRenameFixture({mask='bg-mask-message',foreign=false,...options}={}) {
  const f=fixture(options), m=modules(f);
  const crumbs=breadcrumbs(f);
  f.click(m.root,'btnEdit',()=>f.makeDialog(null,modal=>{
    const dimmed=foreign ? f.addElement(f.document.body,'div') : m.root;
    dimmed.className=mask;
    if (mask!=='bg-mask-message' || foreign) setTimeout(()=>{dimmed.className='';},100);
    const header=f.addElement(modal,'div',{tid:'msgbox;p.h'});
    f.addElement(header,'div',{tid:'msgbox;p.h;p.t',text:'Редактирование метки модуля'});
    let label=m.unit.DisplayName;
    f.addElement(modal,'input',{tid:'msgbox;cnt;cnt;txt',ext:{setValue:value=>{label=value;},getValue:()=>label}});
    f.click(modal,'msgbox;tlb;ok',()=>{
      if (mask==='x-mask-msg' || foreign) assert.equal(dimmed.className,'');
      dimmed.className='';
      m.unit.DisplayName=label;
      m.records[0].data.Title=label;
      crumbs[3].el.textContent=label;
      crumbs[3].el.setAttribute('data-tid',crumbs[3].tid.replace('>Scenario','>'+label));
      modal.remove();
    });
  }));
  return {f,m,metadata:f.workspaceContext.studioWorkspace.metadata};
}

test('renaming the active module publishes breadcrumbs and replays its saved receipt',async()=>{
  const {f,m,metadata}=activeModuleRenameFixture();
  const evaluate=f.page.evaluate;
  let browserEvaluations=0;
  f.page.evaluate=async expr=>{
    browserEvaluations++;
    return evaluate(expr);
  };
  const fields={module_label:'Scenario',new_label:'Renamed'};
  const result=await f.run('module_rename',fields);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.module.guid,m.guid);
  assert.equal(result.output.module.visibility,'public');
  assert.equal(result.output.workflow_ref.navigation_path[3].label,'Renamed');
  assert.deepEqual(result.output.workflow_ref,metadata.workflowRef);
  const evaluationsAfterRename=browserEvaluations;
  assert.deepEqual(await f.run('module_rename',fields),result);
  await assert.rejects(f.run('module_rename',{...fields,new_label:'Different'}),/Studio operation ID conflicts/);
  assert.equal(browserEvaluations,evaluationsAfterRename);
  assert.deepEqual(f.nav,[f.pkg,f.workflow]);
  assert.equal(f.published.length,1);
});

test('a saved package rename verifies its breadcrumbs without persistence callbacks',async()=>{
  const {f,metadata}=activeModuleRenameFixture({packagePath:'/packages/demo.lgp',publish:false});
  const result=await f.run('module_rename',{module_id:'Unit1',new_label:'Renamed'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(metadata.workflowRef,result.output.workflow_ref);
  assert.deepEqual(metadata.workflowRef.navigation_path.map(({label})=>label),
    ['Server','Packages','Package','Renamed','Сценарий']);
});

test('a failed persistence callback restores the previous workspace preparation',async()=>{
  const {f,metadata}=activeModuleRenameFixture();
  const previous=metadata.workspacePreparation;
  const previousRef=metadata.workflowRef;
  f.workspaceContext.studioWorkspace.save=async()=>{throw Error('Persistence failed');};
  const result=await f.run('module_rename',{module_id:'Unit1',new_label:'Renamed'});
  assert.equal(result.error?.code,'ACCESS_MANAGE_UNCONFIRMED',JSON.stringify(result));
  assert.equal(metadata.workspacePreparation,previous);
  assert.equal(metadata.workflowRef,previousRef);
  assert.deepEqual(f.published,[]);
});

for (const [mask,foreign] of [['x-mask-msg',false],['bg-mask-message',true]]) {
  test('module rename waits for '+(foreign?'a foreign ': '')+mask,async()=>{
    const {f}=activeModuleRenameFixture({mask,foreign,publish:false});
    const result=await f.run('module_rename',{module_id:'Unit1',new_label:'Renamed'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.module.label,'Renamed');
  });
}

test('repeating an active module rename with reordered keys replays its saved receipt',async()=>{
  const {f,metadata}=activeModuleRenameFixture();
  const result=await f.run('module_rename',{module_label:'Scenario',new_label:'Renamed'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const {workflow_id,prefix,tab_tid,navigation_path}=metadata.workflowRef;
  metadata.workflowRef={navigation_path,tab_tid,prefix,workflow_id};
  metadata.workspacePreparation.state.workflow_ref=metadata.workflowRef;
  f.page.evaluate=()=>assert.fail('The replay entered the browser');
  const replay=await f.runtime.runStudioOp(findStudioOp('dock_access_manage'),{
    operation_id:'access-module_rename',workflow_id:'wf-1',document_id:'doc-1',action:'module_rename',
    new_label:'Renamed',module_label:'Scenario',
  });
  assert.deepEqual(replay,result);
});

test('repeating an active module rename after the package path changes conflicts',async()=>{
  const {f,metadata}=activeModuleRenameFixture();
  const fields={module_label:'Scenario',new_label:'Renamed'};
  const result=await f.run('module_rename',fields);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const preparation=metadata.workspacePreparation;
  metadata.workspacePreparation={...preparation,state:{...preparation.state,
    package_ref:{...preparation.state.package_ref,path:'/packages/renamed.lgp'}}};
  await assert.rejects(f.run('module_rename',fields),/Studio operation ID conflicts with an existing operation/);
});

for (const remaining of [0,1]) {
  test(`deleting the active module with ${remaining} remaining rejects the stale workflow ID`,async()=>{
    const f=fixture({publish:remaining===1}), m=modules(f);
    const crumbs=breadcrumbs(f);
    const metadata=f.workspaceContext.studioWorkspace.metadata;
    const nextWorkflow=new f.workflow.constructor();
    if (remaining) {
      const nextUnit={ParentNode:f.pkg,FWorkflowNode:nextWorkflow,DisplayName:'Next',FModelUnit:{Visibility:3},
        GetNodeName:()=>['Unit2','87654321-89ab-cdef-0123-456789abcdef']};
      nextWorkflow.ParentNode=nextUnit;
      f.pkg.FSubNodes.FItems.push(nextUnit);
      const nextRecord={data:{Title:'Next',Visibility:3,Data:nextUnit}};
      m.records.push(nextRecord);
      m.list.addRecord(nextRecord,'Next');
      f.addWorkflow(nextWorkflow);
    }
    f.click(m.root,'btnDelete',()=>f.makeDialog(null,modal=>{
      m.root.className='bg-mask-message';
      f.addElement(modal,'div',{tid:'msgbox;cnt;cnt;cmp',text:'Вы действительно хотите удалить модуль "Scenario"?'});
      f.click(modal,'msgbox;tlb;yes',()=>{
        m.root.className='';
        f.pkg.FSubNodes.FItems.shift();
        m.records.shift();
        m.row.remove();
        if (remaining) {
          crumbs[3].el.textContent='Next';
          for (const {el,tid} of crumbs.slice(3)) el.setAttribute('data-tid',tid.replace('>Scenario','>Next'));
        }
        modal.remove();
      });
    }));
    const fields={module_id:'Unit1',confirm_delete:true};
    const result=await f.run('module_delete',fields);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.remaining_modules,remaining);
    assert.equal(result.output.active_scenario_removed,true);
    const nextRef=metadata.workflowRef;
    if (remaining) {
      assert.deepEqual(nextRef,result.output.workflow_ref);
      assert.notEqual(nextRef.workflow_id,'wf-1');
      assert.equal(nextRef.navigation_path[3].label,'Next');
    } else {
      assert.equal(nextRef,null);
    }
    await assert.rejects(f.run('module_delete',fields),/matching writable prepared Studio scenario/);
    assert.equal(metadata.workflowRef,nextRef);
    assert.equal(metadata.workspacePreparation.state.workflow_ref,nextRef);
    assert.equal(f.published.length,remaining);
    assert.deepEqual(f.nav,remaining?[f.pkg,nextWorkflow]:[f.pkg]);
    if (remaining) return;

    assert.deepEqual(metadata.workspacePreparation.state.package_tab.navigation_path,
      crumbs.slice(0,3).map(({tid,label})=>({tid,label})));
    assert.equal(metadata.workspacePreparation.operation_id,'access-module_delete');
    assert.equal(metadata.workspacePreparation.state.operation_id,'access-module_delete');
    const runPackage=(action,fields={})=>f.runtime.runStudioOp(findStudioOp('dock_access_manage'),{
      operation_id:'package-'+action,document_id:'doc-1',action,...fields,
    });
    const list=await runPackage('module_list');
    assert.equal(list.status,'SUCCEEDED',JSON.stringify(list));
    assert.deepEqual(list.output.modules,[]);
    assert.equal(Object.hasOwn(list.output,'workflow_id'),false);
    assert.equal(f.controller.Node.data.node,f.pkg);
    await assert.rejects(runPackage('module_rename',{module_id:'Unit1',new_label:'Other'}),/matching writable prepared Studio scenario/);

    f.pkg.ReadOnly=true;
    const refused=await runPackage('module_create',{operation_id:'read-only-create'});
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    assert.equal(refused.error.code,'ACCESS_WORKSPACE_CHANGED');
    assert.equal(refused.effect_possible,false);
    f.pkg.ReadOnly=false;

    packageProperties(f);
    const properties=await runPackage('package_properties_read');
    assert.equal(properties.status,'SUCCEEDED',JSON.stringify(properties));
    assert.equal(properties.output.locale,'ru_RU');
    assert.equal(f.controller.Node.data.node,f.pkg);

    const unavailable=await runPackage('module_create',{operation_id:'missing-add-button'});
    assert.equal(unavailable.status,'NOT_APPLIED',JSON.stringify(unavailable));
    assert.equal(unavailable.effect_possible,false);
    assert.equal(unavailable.cleanup_complete,true);
    assert.equal(f.controller.Node.data.node,f.pkg);

    f.click(m.root,'btnAdd',()=>{
      const unit={ParentNode:f.pkg,FWorkflowNode:nextWorkflow,DisplayName:'New',FModelUnit:{Visibility:3},
        GetNodeName:()=>['Unit2','87654321-89ab-cdef-0123-456789abcdef']};
      nextWorkflow.ParentNode=unit;
      f.pkg.FSubNodes.FItems.push(unit);
      const record={data:{Title:'New',Visibility:3,Data:unit}};
      m.records.push(record);
      m.list.addRecord(record,'New');
      const mask=f.addElement(m.root,'div',{className:'bg-mask-message'});
      setTimeout(()=>mask.remove(),80);
      setTimeout(()=>f.addWorkflow(nextWorkflow),160);
      crumbs[3].el.textContent='New';
      for (const {el,tid} of crumbs.slice(3)) el.setAttribute('data-tid',tid.replace('>Scenario','>New'));
    });
    const created=await runPackage('module_create');
    assert.equal(created.status,'SUCCEEDED',JSON.stringify(created));
    const ref=created.output.workflow_ref;
    assert.notEqual(ref.workflow_id,'wf-1');
    assert.deepEqual(metadata.workflowRef,ref);
    assert.deepEqual(metadata.workspacePreparation.state.workflow_ref,ref);
    assert.equal(metadata.workspacePreparation.state.package_tab,undefined);
    assert.equal(f.controller.Node.data.node,nextWorkflow);
    await assert.rejects(runPackage('reference_list'),/matching prepared Studio scenario/);
    const after=await f.run('module_list',{workflow_id:ref.workflow_id});
    assert.equal(after.status,'SUCCEEDED',JSON.stringify(after));
    assert.equal(after.output.modules[0].is_active,true);
  });
}

test('a read-only reference version field refuses the edit and restores the scenario',async()=>{
  const f=fixture();
  const links=new (class ReferencesTreeNode {})();
  f.pkg.FSubNodes={FItems:[links]};
  const root=f.makeView(links,'ReferencesListForm');
  const record={data:{Title:'Provider',HintPath:'/packages/provider.lgp',VersionMask:'^1.0.0'}};
  f.makeList(root,[record],{storeOptions:{loaded:false,totalCount:0}}).addRecord(record,0);
  f.click(root,'btnSetup',()=>f.makeDialog('PackageLinkForm',modal=>{
    f.addElement(modal,'input',{tid:'edtVersion',ext:{readOnly:true,setValue:()=>assert.fail('read-only mask changed')}});
    f.click(modal,'btnCancel',()=>modal.remove());
  }));
  const result=await f.run('reference_set_version',{name:'Provider',version_mask:'^2.0.0'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'ACCESS_VERSION_MASK_READONLY');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.nav,[links,f.workflow]);
});

for (const [box,dropped] of [['msgbox',false],['msgbox-1',true],['other;msgbox',false],['msgbox;extra',false]]) {
  test('reference_delete checks the Studio prompt namespace '+box,async()=>{
    const f=fixture();
    const links=new (class ReferencesTreeNode {})();
    f.pkg.FSubNodes={FItems:[links]};
    const root=f.makeView(links,'ReferencesListForm');
    const record={data:{Title:'Provider',HintPath:'/packages/provider.lgp',VersionMask:'^1.0.0'}};
    const records=[record];
    const list=f.makeList(root,records);
    const row=list.addRecord(record,0);
    const [cell]=row.querySelectorAll('[data-tid="title_0"]');
    const select=cell.click;
    cell.click=()=>{
      select();
      const lock=f.addElement(root,'div',{className:'bg-mask-message'});
      setTimeout(()=>lock.remove(),65);
    };
    const foreign=box!=='msgbox' && box!=='msgbox-1';
    let attempts=0, confirmations=0;
    f.click(root,'btnDelete',()=>{
      assert.equal(list.selected(),record);
      assert.equal(root.querySelectorAll('.bg-mask-message').length,0);
      if (++attempts===1 && dropped) return;
      f.makeDialog(null,modal=>{
        root.classList.add('bg-mask-message');
        const lock=f.addElement(root,'div',{className:'bg-mask-message'});
        f.addElement(modal,'div',{tid:(foreign?'msgbox-1':box)+';cnt;cnt;cmp',text:'Удалить ссылку?'});
        if (foreign) f.click(modal,'msgbox-1;tlb;no',()=>{
          root.classList.remove('bg-mask-message');
          lock.remove();
          modal.remove();
        });
        f.click(modal,box+';tlb;yes',()=>{
          confirmations++;
          records.pop();
          root.classList.remove('bg-mask-message');
          lock.remove();
          modal.remove();
        });
      });
    });
    const result=await f.run('reference_delete',{name:'Provider',confirm_delete:true});
    if (foreign) {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'ACCESS_CONTROL_UNAVAILABLE');
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.equal(confirmations,0);
      assert.deepEqual(records,[record]);
      return;
    }
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.deleted,true);
    assert.equal(result.output.confirmation_text,'Удалить ссылку?');
    assert.equal(attempts,dropped?2:1);
    assert.equal(confirmations,1);
    assert.deepEqual(f.nav,[links,f.workflow]);
  });
}

for (const dismiss of ['msgbox;tlb;ok','.x-tool-close']) {
  test('cleanup dismisses an expected unregistered message with '+dismiss+' before its dialog',async()=>{
    const f=fixture(), m=modules(f);
    const closed=[];
    f.click(m.root,'btnEdit',()=>f.makeDialog('msgbox',rename=>{
      f.addElement(rename,'div',{tid:'msgbox;p.h;p.t',text:'Редактирование метки модуля'});
      f.click(rename,'msgbox;tlb;cancel',()=>{closed.push('rename');rename.remove();});
      const field=f.addElement(rename,'input',{tid:'msgbox;cnt;cnt;txt',ext:{}});
      Object.defineProperty(f.globals.Ext.getCmp(field.id),'readOnly',{get(){
        f.makeDialog(null,notice=>{
          const button=f.click(notice,'msgbox;tlb;ok',()=>{closed.push('notice');notice.remove();});
          if (dismiss==='.x-tool-close') {
            button.setAttribute('data-tid','msgbox;p.h;close');
            button.className='x-tool-close';
          }
        });
        return true;
      }});
    }));
    const result=await f.run('module_rename',{module_id:'Unit1',new_label:'Renamed'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'ACCESS_FIELD_READONLY');
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(closed,['notice','rename']);
    assert.deepEqual(f.nav,[f.pkg,f.workflow]);
  });
}

function searchFixture({criteria=['По метке','По имени','По GUID'],initialCriterion=0,
  expectedType,expectedCriterion,query,miss,staleToast=false,
  initialLabel='Package',resultLabel='Result',resultBranch=['','Сценарий','Компоненты','Подключения'][expectedType],
  resultNode={},resultParentNode,unexpectedResult}) {
  const f=fixture({readOnly:true}), body=f.document.body;
  const original={data:{DisplayName:initialLabel}};
  let selected=original, navigatorClicks=0, cancels=0, acknowledgments=0, rightClicks=0;
  let selectionCleared;
  let ensured=false, originallyCollapsed=true;
  const treeRoot={cascadeBy(){treeRootRead=true;}};
  const branch={parentNode:treeRoot,isExpanded:()=>!originallyCollapsed,collapse:()=>{originallyCollapsed=true;}};
  let treeRootRead=false;
  const panel=f.addElement(body,'div',{tid:'MF;MapTreeForm',ext:{
    getSelectionModel:()=>({
      getSelection:()=>selected?[selected]:[],select:records=>{[selected]=records;},
      deselectAll:()=>{selected=null;},
    }),
    getStore:()=>({getRoot:()=>treeRoot}),
    ensureVisible:record=>{assert.equal(record,original);ensured=true;},
    getView:()=>view,
  }});
  const view={getNode:record=>record===original?null:row};
  const tree=f.addElement(panel,'div',{tid:'MF;MapTreeForm;tree',ext:view});
  panel.style.display=tree.style.display='none';
  f.click(body,'MF;cntMain;tlbMainToolbar;btnNavigator',()=>{
    navigatorClicks++;
    panel.style.display=tree.style.display=tree.style.display==='none'?'':'none';
  });
  const rowLabel=unexpectedResult??(miss ? initialLabel : resultLabel);
  const row=f.addElement(tree,'tr');
  const tid=`MF;MapTreeForm;colNavigation_Сервер>Пакеты>Package1>${resultBranch}>${rowLabel}`;
  const cell=f.addElement(row,'td',{tid,text:rowLabel});
  f.addElement(cell,'img',{tid:tid+';TreeExpander'});
  f.addElement(cell,'span',{tid:tid+';TreeText',text:rowLabel});
  cell.rect={x:170,y:100,width:120,height:28};
  const choices=labels=>f.makeStore(labels.map((label,value)=>{
    const data={DisplayText:label,Value:value};
    return {data,get:key=>data[key]};
  }));
  const toast=()=>{
    const root=f.addElement(body,'div',{className:'bg-notify-msg bg-notify-msg-color-info',
      text:'Информация Ничего не найдено.'});
    f.addElement(root,'div',{tid:'toast;p.h;p.t',text:'Информация'});
    f.addElement(root,'div',{tid:'toast;cnt;cnt;cmp',text:'Ничего не найдено.'});
  };
  if (staleToast) toast();
  f.page.mouse={click:async (x,y,options)=>{
    assert.deepEqual({...options},{button:'right'});
    assert.equal(f.document.elementFromPoint(x,y),cell);
    assert.ok(ensured && treeRootRead);
    rightClicks++;
    const menu=f.addElement(body,'div',{tid:'mn',className:'x-menu'});
    f.click(menu,'mn;btnFindNode',()=>{
      menu.remove();
      f.makeDialog('MF;FindNodeForm',modal=>{
        modal.className='';
        let type=0, criterion=initialCriterion, entered, fromSelection=true;
        f.addElement(modal,'input',{tid:'chkFindFromSelection',ext:{
          getValue:()=>fromSelection,setValue:value=>{fromSelection=value;},
        }});
        f.addElement(modal,'div',{tid:'cbxNodeType',ext:{
          getStore:()=>choices(['Все','Узел сценария','Производный компонент','Подключение']),
          select:record=>{type=record.data.Value;},
          fireEvent:(event,cmp,record)=>{
            assert.equal(event,'select');
            assert.equal(record.data.Value,cmp.getValue());
            if (type>=2 && criterion!==0) {
              criterion=0;
              showEditor();
            }
          },
          displayField:'DisplayText',valueField:'Value',getValue:()=>type,
        }});
        f.addElement(modal,'div',{tid:'cbxSearchBy',ext:{
          getRawValue:()=>criteria[criterion],
          getStore:()=>choices(criteria),
          select:record=>{criterion=record.data.Value;},
          fireEvent:(event,cmp,record)=>{
            assert.equal(event,'select');
            assert.equal(record.data.Value,cmp.getValue());
            setTimeout(showEditor,10);
          },
          displayField:'DisplayText',valueField:'Value',getValue:()=>criterion,
        }});
        const editors=['edtLabel','edtName','edtGUID'].map(tid=>
          f.addElement(modal,'input',{tid,ext:{
            setValue:value=>{
              entered=value;
              if (value===query) setTimeout(()=>{apply.disabled=false;},45);
            },
            getValue:()=>entered,
            isValid:()=>entered===query,
          }}));
        const showEditor=()=>editors.forEach((editor,index)=>{editor.style.display=index===criterion?'':'none';});
        showEditor();
        f.click(modal,'btnCancel',()=>{
          cancels++;
          modal.remove();
        });
        const apply=f.click(modal,'btnApply',()=>{
          assert.equal(type,expectedType);
          assert.equal(criterion,expectedCriterion);
          assert.equal(entered,query);
          assert.equal(fromSelection,false);
          selectionCleared=!selected;
          if (unexpectedResult) selected={data:{DisplayName:unexpectedResult}};
          if (miss==='toast') return setTimeout(toast,10);
          if (miss==='msgbox') {
            return f.makeDialog(null,message=>{
              f.addElement(message,'div',{tid:'msgbox;cnt;cnt;cmp',text:'Ничего не найдено.'});
              f.click(message,'msgbox;tlb;ok',()=>{
                acknowledgments++;
                message.remove();
              });
            });
          }
          setTimeout(()=>{
            resultNode.DisplayName=resultLabel;
            if (expectedType===2) resultNode.Vendor={VendorGuid:Promise.resolve(query)};
            else resultNode.ModelNode=Promise.resolve({Name:Promise.resolve('Result'),GlobalNodeID:Promise.resolve(query)});
            branch.data={node:resultParentNode};
            originallyCollapsed=false;
            selected={data:{node:resultNode},parentNode:branch};
            modal.remove();
          },10);
        });
        apply.disabled=true;
      });
    });
  }};
  return {...f,tree:panel,originalSelection:()=>selected===original,selectionCleared:()=>selectionCleared,branchCollapsed:()=>originallyCollapsed,
    events:()=>({navigatorClicks,cancels,acknowledgments,rightClicks})};
}

for (const resultBranch of ['Подключения>Сценарий','Компоненты>Сценарий','Компоненты>Сценарий>Sub1']) {
  test(`node search finds Result under ${resultBranch}`,async()=>{
    const query='Result';
    const f=searchFixture({query,expectedType:1,expectedCriterion:0,resultBranch});
    const result=await f.run('find_object',{object_type:'node',search_by:'label',query});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.found,true);
  });
}

const nestedConnectionBranch='Модуль1>Сценарий>Sub1>Модуль>Подключения';
for (const [object_type,expectedType,resultBranch,query] of [
  ['connection',3,nestedConnectionBranch,'Conn1'],
  ['component',2,'Модуль1>Компоненты','Comp1'],
  ['node',1,'Модуль1>Сценарий','Подключения'],
]) {
  test(`${object_type} search finds ${query} under ${resultBranch}`,async()=>{
    const f=searchFixture({query,expectedType,expectedCriterion:0,resultBranch,resultLabel:query});
    const result=await f.run('find_object',{object_type,search_by:'label',query});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.found,true);
  });
}

test('node search rejects a same-label connection inside a submodel',async()=>{
  const query='Conn1';
  const f=searchFixture({query,expectedType:1,expectedCriterion:0,resultBranch:nestedConnectionBranch,
    unexpectedResult:query,miss:'toast'});
  const result=await f.run('find_object',{object_type:'node',search_by:'label',query});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.found,false);
  assert.equal(f.originalSelection(),true);
});

for (const [object_type,expectedType,resultBranch,native] of [
  ['node',1,'Модуль1>Подключения',{resultNode:new (class ModelNode {})()}],
  ['node',1,'Модуль1>Компоненты',{resultParentNode:new (class WorkflowTreeNode {})()}],
  ['component',2,'Модуль1>Сценарий',{resultParentNode:new (class VendorsTreeNode {})()}],
  ['connection',3,'Модуль1>Сценарий',{resultNode:{ParentNode:new (class ConnectionsTreeNode {})()}}],
]) {
  test(`${object_type} search trusts native type under ${resultBranch}`,async()=>{
    const query='Result';
    const f=searchFixture({query,expectedType,expectedCriterion:0,resultBranch,...native});
    const result=await f.run('find_object',{object_type,search_by:'label',query});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.found,true);
  });
}

test('component search with the same label as the selected scenario node waits for not found',async()=>{
  const query='Same';
  const f=searchFixture({query,expectedType:2,expectedCriterion:0,miss:'toast',
    initialLabel:query,resultBranch:'Сценарий'});
  const result=await f.run('find_object',{object_type:'component',search_by:'label',query});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.found,false);
  assert.equal(f.selectionCleared(),true);
  assert.equal(f.originalSelection(),true);
});

for (const [resultBranch,unexpectedResult] of [['Сценарий','Same'],['Компоненты','Other']]) {
  test(`component search rejects a fresh selection of ${resultBranch}>${unexpectedResult}`,async()=>{
    const query='Same';
    const f=searchFixture({query,expectedType:2,expectedCriterion:0,miss:'toast',resultBranch,unexpectedResult});
    const result=await f.run('find_object',{object_type:'component',search_by:'label',query});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.found,false);
    assert.equal(f.originalSelection(),true);
  });
}

for (const [object_type,search_by,effective,expectedType,expectedCriterion,guidLabel] of [
  ['node','name','name',1,1],
  ['node','guid','guid',1,2],
  ['component','guid','guid',2,2,'GUID (Уникальный идентификатор узла)'],
  ['connection','name','label',3,0],
  ['connection','guid','guid',3,2],
]) {
  test(`search selects Studio 7.4.2 labels for ${object_type} by ${guidLabel??search_by}`,async()=>{
    const query=search_by==='guid'?'01234567-89ab-cdef-0123-456789abcdef':'Result';
    const f=searchFixture({query,expectedType,expectedCriterion,staleToast:true,
      initialCriterion:object_type==='connection'?(search_by==='guid'?2:1):0,
      ...(guidLabel?{criteria:['По метке','По имени',guidLabel]}:{})});
    const result=await f.run('find_object',{object_type,search_by,query});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.effective_search_by,effective);
    assert.equal(result.output.found,true);
    assert.equal(result.output.label,'Result');
    assert.match(result.output.navigation_tid,/>Result$/);
    assert.equal(result.effect_possible,false);
    assert.equal(f.branchCollapsed(),true);
    assert.deepEqual(f.events(),{navigatorClicks:2,cancels:0,acknowledgments:0,rightClicks:1});
    assert.equal(f.originalSelection(),true);
    assert.deepEqual(f.nav,[]);
  });
}

for (const miss of ['toast','msgbox']) {
  test(`search closes the find form and navigator after a not-found ${miss}`,async()=>{
    const query='Missing';
    const f=searchFixture({query,expectedType:3,expectedCriterion:0,miss});
    const result=await f.run('find_object',{object_type:'connection',search_by:'label',query});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.found,false);
    assert.equal(result.output.effective_search_by,'label');
    assert.equal(result.output.applied,false);
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(f.events(),{navigatorClicks:2,cancels:1,acknowledgments:Number(miss==='msgbox'),rightClicks:1});
    assert.equal(f.tree.style.display,'none');
    assert.equal(f.document.querySelectorAll('[data-tid="MF;FindNodeForm"],[data-tid="msgbox"]').length,0);
  });
}

test('derived definitions list reads item visibility and vendor flags on a read-only package',async()=>{
  const f=fixture({readOnly:true});
  const unit={ParentNode:f.pkg};
  f.workflow.ParentNode=unit;
  const vendors=Object.assign(new (class VendorsTreeNode {})(),{ParentNode:unit});
  unit.FSubNodes={FItems:[vendors]};
  const item={VendorGuid:'vendor',DisplayName:'Definition',Visibility:1,Description:'Fixture definition',
    Vendor:{Targets:2,BaseComponent:{ParentNode:{Guid:'base'}}}};
  f.model.FModelUnit={Vendors:{Count:1,Items:()=>item}};
  Object.assign(f.globals.bg,{TBGDerivedModelComponentTarget:{ctExecNode:0,ctDerivedNode:1}});
  // The VM holds Studio globals and the fixture supplies the native vendor cast.
  const scope=runInNewContext('globalThis',{...f.globals,setTimeout,SetOf:{in:(bit,mask)=>Boolean((1<<bit)&mask)},
    safeCast:async value=>value});
  f.page.evaluate=async expr=>structuredClone(await scope.eval(expr));
  const root=f.makeView(vendors,'VendorsListForm');
  const record={data:{Title:'Definition',Data:item,Deletable:false}};
  f.makeList(root,[record],{storeOptions:{loaded:false,totalCount:0}}).addRecord(record,0);
  const result=await f.runtime.runStudioOp(findStudioOp('dock_derived_component'),{
    operation_id:'definitions',document_id:'doc-1',workflow_id:'wf-1',change:{kind:'list'},
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.vendors,[{vendor_id:'vendor',display_name:'Definition',description:'Fixture definition',
    visibility:'protected',allow_execute:false,allow_derived:true,base_node_id:'base',base_missing:false,
    deletable:false,is_external:false}]);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.nav,[vendors,f.workflow]);
});

function packageProperties(f) {
  const packages={};
  f.pkg.ParentNode=packages;
  f.pkg.DisplayName='Consumer';
  const root=f.makeView(packages,'PackagesListForm');
  const records=[{data:{Name:'Consumer',PackageNode:f.pkg}}];
  const list=f.makeList(root,records,{name:'grdPackagesList',column:'colName'});
  let row=list.addRecord(records[0],'Consumer');
  let saved={locale:'ru_RU',storage:true}, opens=0;
  f.click(root,'btnEdit',()=>f.makeDialog('PackageForm',modal=>{
    assert.equal(list.selected(),records[0]);
    opens++;
    const draft={...saved};
    f.addElement(modal,'input',{tid:'edtVersion',ext:{getValue:()=>'1.0.0',isDisabled:()=>true}});
    const locales=Array.from({length:624},(_,i)=>({Name:'locale_'+i,DisplayText:'Locale '+i,Value:{}}));
    locales.push({Name:'en_US',DisplayText:'English (United States)',Value:{}});
    f.addElement(modal,'div',{tid:'cbxLocale',ext:{
      getStore:()=>f.makeStore(locales.map(data=>({data,get:key=>data[key]})),{loaded:false,totalCount:0}),
      displayField:'DisplayText',valueField:'Value',getValue:()=>draft.locale,
      select:record=>{draft.locale=record.data.Name;},
      fireEvent:(event,cmp,record)=>{
        assert.equal(event,'select');
        assert.equal(cmp.getValue(),record.data.Name);
      },
    }});
    f.addElement(modal,'div',{tid:'chbUseBasePackageFileStorage',ext:{
      getValue:()=>draft.storage,setValue:value=>{draft.storage=value;},
    }});
    f.click(modal,'btnCancel',()=>modal.remove());
    f.click(modal,'btnApply',()=>{
      saved=draft;
      modal.remove();
      root.className='bg-mask-message';
      setTimeout(()=>{
        row.remove();
        records[0]={data:{Name:'Consumer',PackageNode:f.pkg}};
        row=list.addRecord(records[0],'Consumer');
        root.className='';
      },80);
    });
  }));
  return {packages,get opens(){return opens;}};
}

test('package properties report disabled flags separately and reopen to verify a changed draft',async()=>{
  const f=fixture();
  const properties=packageProperties(f);
  const result=await f.run('package_properties_set',{locale:'en_US',use_base_package_file_storage:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.version,'1.0.0');
  assert.equal(result.output.locale,'en_US');
  assert.equal(result.output.use_base_package_file_storage,false);
  assert.deepEqual(result.output.disabled,{version:true,locale:false,use_base_package_file_storage:false});
  assert.equal(properties.opens,2);
  assert.deepEqual(f.nav,[properties.packages,f.workflow]);
});
