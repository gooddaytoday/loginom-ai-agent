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

function fixture(options={}) {
  const f=createStudioFixture(options);
  const scope=runInNewContext('globalThis',{...f.globals,setTimeout,MouseEvent:class {constructor(type){this.type=type;}}});
  f.page.evaluate=async expr=>structuredClone(await scope.eval(expr));
  const prefix=f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const model=f.controller.FController;
  const canvas=f.addElement(f.document.body,'div',{tid:prefix+';ModelForm;cmpDiagram'});
  model.FDiagram={FmxGraph:{container:canvas}};
  const views=new Map([[f.workflow,model]]);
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
    if (node===f.workflow) canvas.style.display='';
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
  const makeList=(root,records)=> {
    let selected=[];
    const rowNodes=new Map();
    const list=f.addElement(root,'div',{tid:root.getAttribute('data-tid')+';cntTile;ListView',ext:{
      getStore:()=>f.makeStore(records),
      getSelectionModel:()=>({getSelection:()=>selected}),
      getNode:record=>rowNodes.get(record),
    }});
    const addRecord=(record,suffix)=>{
      const row=f.addElement(list,'div');
      rowNodes.set(record,row);
      click(row,'title_'+suffix,()=>{selected=[record];},record.data.Title);
      return row;
    };
    return {addRecord,selected:()=>selected[0]};
  };
  const execute=code=>runInNewContext(code)(f.page);
  const published=[];
  Object.assign(f.workspaceContext.studioWorkspace,{remember:state=>published.push(state),save:async()=>{}});
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},execute,...f.workspaceContext});
  const run=(action,fields={})=>runtime.runStudioOp(findStudioOp('dock_access_manage'),{
    operation_id:'access-'+action,document_id:'doc-1',workflow_id:'wf-1',action,...fields,
  });
  return {...f,prefix,nav,runtime,run,makeView,makeDialog,makeList,click,published,model};
}

function modules(f) {
  const guid='01234567-89ab-cdef-0123-456789abcdef';
  const unit={ParentNode:f.pkg,FWorkflowNode:f.workflow,DisplayName:'Scenario',FModelUnit:{Visibility:3},
    GetNodeName:()=>['Unit1',guid]};
  f.workflow.ParentNode=unit;
  f.pkg.FSubNodes={FItems:[unit]};
  const records=[{data:{Title:'Scenario',Visibility:3,Data:unit}}];
  const root=f.makeView(f.pkg,'PackageListForm');
  const list=f.makeList(root,records);
  const row=list.addRecord(records[0],'Scenario');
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

test('module_set_visibility clicks the module radio wrapper, proves row and native state, and returns',async()=>{
  const f=fixture(), m=modules(f);
  const events=[];
  f.click(m.root,'btnVisibility',()=>f.makeDialog('SelectVisibilityForm',modal=>{
    let selected='rdoPublic';
    for (const id of ['rdoPrivate','rdoInternal','rdoPublic']) {
      const radio=f.addElement(modal,'div',{tid:id,ext:{getRawValue:()=>selected===id}});
      radio.click=()=>{events.push(id);selected=id;};
    }
    f.click(modal,'btnApply',()=>{
      assert.equal(selected,'rdoInternal');
      m.records[0].data.Visibility=2;
      m.unit.FModelUnit.Visibility=2;
      m.cell.textContent='Внутренний';
      modal.remove();
    });
  }));
  const result=await f.run('module_set_visibility',{module_id:m.guid,visibility:'internal'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.module.visibility,'internal');
  assert.equal(result.effect_possible,true);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(events,['rdoInternal']);
  assert.deepEqual(f.nav,[f.pkg,f.workflow]);
});

test('renaming the active module publishes its fresh Studio breadcrumbs',async()=>{
  const f=fixture(), m=modules(f);
  const names=['Server','Packages','Package','Scenario','Сценарий'];
  const crumbs=names.map((label,i)=>{
    const tid=f.prefix+';cnrNaviMode;b.s_'+names.slice(0,i+1).join('>');
    const el=f.addElement(f.document.body,'div',{tid,text:label});
    return {el,tid,label};
  });
  const metadata=f.workspaceContext.studioWorkspace.metadata;
  metadata.workflowRef.navigation_path=crumbs.map(({tid,label})=>({tid,label}));
  metadata.workspacePreparation.state.workflow_ref=metadata.workflowRef;
  f.click(m.root,'btnEdit',()=>f.makeDialog('msgbox',modal=>{
    f.addElement(modal,'div',{tid:'msgbox;p.h;p.t',text:'Редактирование метки модуля'});
    let label=m.unit.DisplayName;
    f.addElement(modal,'input',{tid:'msgbox;cnt;cnt;txt',ext:{setValue:value=>{label=value;},getValue:()=>label}});
    f.click(modal,'msgbox;tlb;ok',()=>{
      m.unit.DisplayName=label;
      m.records[0].data.Title=label;
      crumbs[3].el.textContent=label;
      crumbs[3].el.setAttribute('data-tid',crumbs[3].tid.replace('>Scenario','>'+label));
      modal.remove();
    });
  }));
  const result=await f.run('module_rename',{module_label:'Scenario',new_label:'Renamed'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.module.guid,m.guid);
  assert.equal(result.output.module.visibility,'public');
  assert.equal(result.output.workflow_ref.navigation_path[3].label,'Renamed');
  assert.deepEqual(result.output.workflow_ref,metadata.workflowRef);
  assert.equal(f.published.length,1);
});

test('deleting the last active module leaves the package list and clears the stale workflow',async()=>{
  const f=fixture(), m=modules(f);
  f.click(m.root,'btnDelete',()=>f.makeDialog('msgbox',modal=>{
    f.addElement(modal,'div',{tid:'msgbox;cnt;cnt;cmp',text:'Вы действительно хотите удалить модуль "Scenario"?'});
    f.click(modal,'msgbox;tlb;yes',()=>{
      f.pkg.FSubNodes.FItems.length=0;
      m.records.length=0;
      m.row.remove();
      modal.remove();
    });
  }));
  const result=await f.run('module_delete',{module_id:'Unit1',confirm_delete:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.remaining_modules,0);
  assert.equal(result.output.active_scenario_removed,true);
  assert.equal(f.workspaceContext.studioWorkspace.metadata.workflowRef,null);
  assert.deepEqual(f.nav,[f.pkg]);
});

test('a read-only reference version field refuses the edit and restores the scenario',async()=>{
  const f=fixture();
  const links=new (class ReferencesTreeNode {})();
  f.pkg.FSubNodes={FItems:[links]};
  const root=f.makeView(links,'ReferencesListForm');
  const record={data:{Title:'Provider',HintPath:'/packages/provider.lgp',VersionMask:'^1.0.0'}};
  f.makeList(root,[record]).addRecord(record,0);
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

test('search rereads the criterion after Studio switches a connection name search to label',async()=>{
  const f=fixture({readOnly:true}), body=f.document.body;
  let selected, currentSearch='name', query;
  const tree=f.addElement(body,'div',{tid:'MF;MapTreeForm;tree',ext:{
    getSelectionModel:()=>({getSelection:()=>selected?[selected]:[]}),
    getView:()=>({getNode:()=>selected?row:null}),
  }});
  const row=f.addElement(tree,'div',{tid:'MF;MapTreeForm;colNavigation_Package>Connection;TreeText',text:'Input'});
  const choices=(values)=>f.makeStore(values.map(([id,text])=>({data:{id,text},get:key=>({id,text})[key]})));
  tree.dispatchEvent=event=>{
    assert.equal(event.type,'contextmenu');
    const menu=f.addElement(body,'div',{className:'x-menu'});
    f.click(menu,'mn;btnFindNode',()=>{
      menu.remove();
      f.makeDialog('MF;FindNodeForm',modal=>{
        let type='node';
        f.addElement(modal,'div',{tid:'cbxNodeType',ext:{
          getStore:()=>choices([['node','Узел'],['connection','Подключение']]),
          select:record=>{type=record.data.id;currentSearch='label';},
          displayField:'text',valueField:'id',getValue:()=>type,
        }});
        f.addElement(modal,'div',{tid:'cbxSearchBy',ext:{
          getRawValue:()=>currentSearch==='label'?'По метке':'По имени',
          getStore:()=>choices([['label','По метке']]),displayField:'text',valueField:'id',
        }});
        f.addElement(modal,'input',{tid:'edtLabel',ext:{setValue:value=>{query=value;},getValue:()=>query}});
        f.click(modal,'btnApply',()=>{
          assert.equal(type,'connection');
          assert.equal(query,'Input');
          selected={data:{DisplayName:'Input'}};
          modal.remove();
        });
      });
    });
  };
  const result=await f.run('find_object',{object_type:'connection',search_by:'name',query:'Input'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.effective_search_by,'label');
  assert.equal(result.output.found,true);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.nav,[]);
});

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
  f.makeList(root,[record]).addRecord(record,0);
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

test('package properties report disabled flags separately and reopen to verify a changed draft',async()=>{
  const f=fixture();
  const packages={};
  f.pkg.ParentNode=packages;
  f.pkg.DisplayName='Consumer';
  const root=f.makeView(packages,'PackagesListForm');
  const record={data:{Title:'Consumer',Data:f.pkg}};
  f.makeList(root,[record]).addRecord(record,'Consumer');
  let saved={locale:'ru_RU',storage:true}, opens=0;
  f.click(root,'btnEdit',()=>f.makeDialog('PackageForm',modal=>{
    opens++;
    const draft={...saved};
    f.addElement(modal,'input',{tid:'edtVersion',ext:{getValue:()=>'1.0.0',isDisabled:()=>true}});
    f.addElement(modal,'div',{tid:'cbxLocale',ext:{
      getStore:()=>f.makeStore([{data:{label:'English',value:'en_US'},get:()=> 'en_US'}]),
      displayField:'label',valueField:'value',getValue:()=>draft.locale,setValue:value=>{draft.locale=value;},
    }});
    f.addElement(modal,'div',{tid:'chbUseBasePackageFileStorage',ext:{
      getValue:()=>draft.storage,setValue:value=>{draft.storage=value;},
    }});
    f.click(modal,'btnCancel',()=>modal.remove());
    f.click(modal,'btnApply',()=>{saved=draft;modal.remove();});
  }));
  const result=await f.run('package_properties_set',{locale:'en_US',use_base_package_file_storage:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.version,'1.0.0');
  assert.equal(result.output.locale,'en_US');
  assert.equal(result.output.use_base_package_file_storage,false);
  assert.deepEqual(result.output.disabled,{version:true,locale:false,use_base_package_file_storage:false});
  assert.equal(opens,2);
  assert.deepEqual(f.nav,[packages,f.workflow]);
});
