import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {boundTableReceipt} from '../lib/studio-ops/visualizer-table-helpers.mjs';
import {previewWireSize} from '../lib/user-preview-budget.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('Dock registers Table and refuses an empty list before opening Studio',()=>{
  const op=findStudioOp('dock_visualizer_table');
  assert.ok(op);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,['read','sort','filter','search']);
  assert.throws(()=>op.prepare({
    action:'filter',filter:{groups:[[{field:'City',operator:'in',values:[]}]]},
  },{}),/nonempty.*values/i);
});

test('reads locked columns and the requested page through the Dock action runtime',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'read',page:2,max_rows:1});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.paging,{page:2,page_count:2,page_size:2,row_count:3,row_offset:2});
  assert.deepEqual(result.output.table.columns,[{name:'ID',label:'ID'},{name:'City',label:'City'}]);
  assert.deepEqual(result.output.table.rows,[['3',null]]);
  assert.equal(result.output.returned_to_scenario,true);
  assert.equal(result.output.package_saved,false);
  const refused=await fixture.run({action:'read',page:3});
  assert.equal(refused.error?.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  assert.equal(refused.cleanup_complete,true);
});

test('filter toggle preserves conditions and reads a valid empty result',async()=>{
  const fixture=tableFixture({enabled:false});
  const result=await fixture.run({action:'filter',filter:{enabled:true}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:true,condition_count:1,groups:[[{field:'ID',operator:'>',value:9}]],
  });
  assert.equal(result.output.paging.page_count,1);
  assert.equal(result.output.table.row_count,0);
  assert.deepEqual(result.output.table.rows,[]);
  const disabled=await fixture.run({action:'filter',filter:{enabled:false}});
  assert.equal(disabled.status,'SUCCEEDED',JSON.stringify(disabled));
  assert.deepEqual(disabled.output.filter,{...result.output.filter,enabled:false});
  assert.equal(disabled.output.table.row_count,3);
  assert.equal(fixture.applies(),2);
});

test('disabling a filter waits for its saved condition to load',async()=>{
  const fixture=tableFixture({enabled:true,delayedFilter:true});
  const result=await fixture.run({action:'filter',filter:{enabled:false}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:false,condition_count:1,groups:[[{field:'ID',operator:'>',value:9}]],
  });
  assert.equal(fixture.applies(),1);
});

test('disabling a filter waits for the saved OR separator',async()=>{
  const fixture=tableFixture({enabled:true,delayedOr:true});
  const result=await fixture.run({action:'filter',filter:{enabled:false}});
  assert.equal(fixture.savedFilterDisposals(),0,'saved filter proxies are owned by Studio');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:false,condition_count:2,groups:[
      [{field:'ID',operator:'>',value:9}],
      [{field:'City',operator:'=',value:'A',case_sensitive:false}],
    ],
  });
  assert.equal(fixture.applies(),1);
});

test('a filter type error leaves the editor and saved conditions intact',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'filter',filter:{groups:[[{field:'ID',operator:'contains',value:'x'}]]}});
  assert.equal(result.error?.code,'TABLE_FILTER_OPERATOR_UNSUPPORTED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.applies(),0);
});

test('filter editors wait for pending deletions when replacing and clearing conditions',async()=>{
  const fixture=tableFixture({delayedDelete:true});
  const groups=[[{field:'City',operator:'=',value:'A',case_sensitive:true},
    {field:'ID',operator:'>',value:100}]];
  const result=await fixture.run({action:'filter',filter:{groups}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{enabled:true,condition_count:2,groups});

  const cleared=await fixture.run({action:'filter',filter:{clear:true}});
  assert.equal(cleared.status,'SUCCEEDED',JSON.stringify(cleared));
  assert.deepEqual(cleared.output.filter,{enabled:false,condition_count:0,groups:[]});
});

test('enabling a filter without conditions is refused before applying',async()=>{
  const fixture=tableFixture({emptyFilter:true});
  const result=await fixture.run({action:'filter',filter:{enabled:true}});
  assert.equal(result.error?.code,'TABLE_FILTER_VALUE_INVALID');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.applies(),0);
});

test('filter selects the row number field even when ExtJS findRecord skips empty values',async()=>{
  const fixture=tableFixture();
  const groups=[[{field:'',operator:'<',value:4}]];
  const result=await fixture.run({action:'filter',filter:{groups}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{enabled:true,condition_count:1,groups});
});

test('nested list ignores the BrowseView panel marker and keeps NULL distinct from empty text',async()=>{
  const fixture=tableFixture({panelMask:true});
  const result=await fixture.run({action:'filter',filter:{groups:[[
    {field:'City',operator:'in',values:[null,''],load_unique_values:true},
  ]]}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:true,condition_count:1,groups:[[{field:'City',operator:'in',case_sensitive:false,values:[null,'']}]],
  });
  assert.equal(fixture.applies(),1);
});

test('a reopened value list loads NULL and closes on apply or cleanup',async()=>{
  const fixture=tableFixture({listSelectionFailsOn:3});
  const filter=value=>fixture.run({action:'filter',return_to_scenario:false,filter:{groups:[[
    {field:'City',operator:'in',values:[value],load_unique_values:true},
  ]]}});
  const empty=await filter('');
  assert.equal(empty.status,'SUCCEEDED',JSON.stringify(empty));
  assert.deepEqual(empty.output.filter.groups[0][0].values,['']);

  const missing=await filter(null);
  assert.equal(missing.status,'SUCCEEDED',JSON.stringify(missing));
  assert.deepEqual(missing.output.filter.groups[0][0].values,[null]);
  assert.equal(fixture.openDialogs(),0);

  const failed=await filter('');
  assert.match(failed.error?.message??'',/stage=list_selected/);
  assert.equal(failed.cleanup_complete,true);
  assert.equal(fixture.openDialogs(),0);
  assert.equal(fixture.applies(),2);
});

for (const listMask of ['x-mask','x-mask-msg']) {
  test(`unique values wait for RPC records and the ${listMask} to clear`,async()=>{
    const fixture=tableFixture({panelMask:true,listMask});
    const result=await fixture.run({action:'filter',filter:{groups:[[
      {field:'City',operator:'in',values:['A'],load_unique_values:true},
    ]]}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.filter.groups,[[{field:'City',operator:'in',case_sensitive:false,values:['A']}]]);
  });
}

test('the BrowseView panel marker leaves the interval editor usable',async()=>{
  const fixture=tableFixture({panelMask:true});
  const groups=[[{field:'ID',operator:'between',lower:1,upper:2}]];
  const result=await fixture.run({action:'filter',filter:{groups}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{enabled:true,condition_count:1,groups});
});

test('ordered Table sort preserves flags, cancels identical requests, and clears all keys',async()=>{
  const fixture=tableFixture({panelMask:true});
  const keys=[{column:'City',direction:'desc',case_sensitive:true},{column:'ID',direction:'asc',case_sensitive:false}];
  const sort={keys,locale_aware:false,buffer_whole:true};
  const applied=await fixture.run({action:'sort',sort});
  assert.equal(applied.status,'SUCCEEDED',JSON.stringify(applied));
  assert.deepEqual(applied.output.sort,sort);
  assert.deepEqual(applied.output.table.rows,[['2','B'],['1','A']]);
  const identical=await fixture.run({action:'sort',sort});
  assert.equal(identical.status,'SUCCEEDED',JSON.stringify(identical));
  assert.equal(identical.effect_possible,false);
  const cleared=await fixture.run({action:'sort',sort:{clear:true}});
  assert.equal(cleared.status,'SUCCEEDED',JSON.stringify(cleared));
  assert.deepEqual(cleared.output.sort,{...sort,keys:[]});
});

test('reading saved sort keys resolves missing types from the table columns',async()=>{
  const fixture=tableFixture({reopenedSort:true});
  const result=await fixture.run({action:'read'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.sort.keys,[
    {column:'City',direction:'asc',case_sensitive:true},
    {column:'ID',direction:'desc',case_sensitive:false},
  ]);
});

test('native search retries a refused menu reopen and reports the next match',async()=>{
  const fixture=tableFixture({repeatedCity:true,panelMask:true});
  const search={query:'A',scope:'in_column',column:'City',match:'whole'};
  const first=await fixture.run({action:'search',search,return_to_scenario:false});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.deepEqual(first.output.selected_cell,{row_index:0,column:'City',value:'A',value_truncated:false});
  assert.equal(first.output.search.visible_match_count,2);
  const next=await fixture.run({action:'search',search:{...search,step:'next'}});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.equal(next.output.search.matched,true);
  assert.deepEqual(next.output.selected_cell,{row_index:1,column:'City',value:'A',value_truncated:false});
  assert.equal(next.output.returned_to_scenario,true);
});

test('case-sensitive searches in one column use the new spelling of the query',async()=>{
  const fixture=tableFixture({firstCity:'alpha',secondCity:'Alpha'});
  const search={query:'alpha',scope:'in_column',column:'City',match:'whole',case_sensitive:true};
  const first=await fixture.run({action:'search',search,return_to_scenario:false});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.output.search.selected_cell.value,'alpha');

  const changed=await fixture.run({action:'search',search:{...search,query:'Alpha'}});
  assert.equal(changed.status,'SUCCEEDED',JSON.stringify(changed));
  assert.equal(changed.output.search.selected_cell.value,'Alpha');
});

test('a search match in a long cell reports truncation in both selected cells',async()=>{
  const fixture=tableFixture({firstCity:'x'.repeat(12000)+'NEEDLE'});
  const result=await fixture.run({action:'search',search:{query:'NEEDLE'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.search.matched,true);
  assert.equal(result.output.selected_cell.value_truncated,true);
  assert.equal(result.output.search.selected_cell.value_truncated,true);
  assert.equal(result.output.selected_cell.value.length,512);
  assert.deepEqual(result.output.search.selected_cell,result.output.selected_cell);
});

test('a Studio search miss clicks the toast close button and waits for it to disappear',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'search',search:{query:'missing'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.search.matched,false);
  assert.equal(result.output.search.visible_match_count,0);
  assert.equal(result.output.search.selected_cell,null);
  assert.equal(result.output.selected_cell,null);
  assert.equal(fixture.missToastCloseClicks(),1);
  assert.equal(fixture.missToastClosed(),true);
});

test('UTF-8 receipt bounding works in the serialized browser with whole groups and rows',()=>{
  const large='📊'.repeat(22000);
  const input={output:{
    fields:[{name:'City',label:large}],filter:{condition_count:1,groups:[[{field:'City',operator:'=',value:large}]]},
    table:{columns:[{name:'City',label:'Город'}],rows:[[large]],rows_truncated:false},
    selected_cell:null,
  }};
  const result=runInNewContext(`(${boundTableReceipt})(${JSON.stringify(input)},45000)`);
  assert.ok(previewWireSize(result)+Buffer.byteLength(JSON.stringify(result))<=45000);
  assert.equal(result.output.table.rows_truncated,true);
  assert.equal(result.output.fields_truncated,true);
  assert.equal(result.output.filter.condition_count,1);
  assert.equal(result.output.filter.groups.length,0);
});

function tableFixture({
  enabled=false,emptyFilter=false,repeatedCity=false,panelMask=false,listMask,delayedFilter=false,delayedOr=false,
  delayedDelete=false,reopenedSort=false,firstCity='A',secondCity=repeatedCity?firstCity:'B',listSelectionFailsOn,
}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,workspaceContext,makeStore}=ui;
  const scenario=controller.FController, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', port='11111111-1111-1111-1111-111111111111';
  const view='22222222-2222-2222-2222-222222222222';
  let serial=0, operation=0, applied=0, savedFilterDisposals=0;
  const onPoll=[];
  const add=(parent,tid,click,ext=null,className='',tag='div')=>{
    const el=ui.addElement(parent,tag,{tid,ext,className});
    el.rect={x:20+serial++*28,y:80,width:24,height:24};
    el.click=click;
    return el;
  };
  const dom=el=>({el:{dom:el}});
  const localStore=(rows,options)=>({...makeStore(rows,options),
    getRange:()=>options?.visibleRows??rows,
  });
  const graph=add(document.body,prefix+';ModelForm;cmpDiagram');
  const drawing=add(graph,nodeTid);
  const node={FGuid:'source',FCell:{},data:{Status:4}};
  const output={FGuid:port,parent:node,FCell:{parent:node.FCell},FType:1,data:{Socket:{Status:3}}};
  node.FPorts=[{FCollection:[output]}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:()=>nodeTid+';Output_Data-0'},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],
      view:{getState:()=>({shape:{node:drawing}})}}};
  const root=add(document.body,viewsTid);
  const table=add(root,viewsTid+';BrowseView');
  table.textContent='Таблица';
  const portRoot=add(root,viewsTid+';cntPorts;'+port), panel=dom(portRoot);
  root.remove();
  table.remove();
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  const names=['ID','City'];
  const fields=names.map((name,i)=>({data:{Value:name,DisplayText:name,DataType:i===0?4:5}}));
  fields.push({data:{Value:'',DisplayText:'Номер строки',DataType:4,RowNumberer:1}});
  let conditions=emptyFilter?[]:[{data:{Name:'ID',RelationType:2,CompareValue:9,DataType:4,RowNumberer:0}}];
  if (delayedOr) conditions.push(
    {data:{IsOperatorRecord:true}},
    {data:{Name:'City',RelationType:4,CompareValue:'A',DataType:5,RowNumberer:0}},
  );
  let draftConditions=[],draftFilterTotal=0;
  const proxy={FPageIndex:0,FPageSize:2,FRequiredPrepareViewData:false,FViewDataInvalid:false};
  const records=[firstCity,secondCity,null].map((city,i)=>({data:{$RowIndex:i,ID:{ValueText:String(i+1)},City:{ValueText:city}}}));
  let sortRecords=reopenedSort?['City','ID'].map((Name,SortDirection)=>({
    data:{Name,SortDirection,CaseSensitive:true,DataType:0},
  })):[],locale=true,buffer=false;
  const store={loadCount:0,isLoading:()=>false,getAt:i=>{
    const index=proxy.FPageIndex*2+i;
    const row=(sortRecords.length?[records[1],records[0],records[2]]:records)[index];
    return enabled || !row?null:{data:{...row.data,$RowIndex:index}};
  }};
  const setPage=i=>{
    proxy.FPageIndex=i;
    proxy.FTotalRowCount=enabled?0:3;
    store.totalCount=enabled?0:Math.min(2,3-i*2);
    store.loadCount++;
  };
  setPage(0);
  const columns=names.map(name=>({dataIndex:name,text:name}));
  const grid=cols=>({headerCt:{getGridColumns:()=>cols}});
  const base=Object.assign(new BrowseView(),{FStatus:4,FView:dom(table),
    FBrowseViewDataSourceController:{FDataStore:store},
    FBrowseViewDataProxyController:proxy,FBrowseViewColumnsController:{FColumnNames:names},
    FBrowseViewSortingController:{FSortingStore:makeStore(sortRecords),FLocaleAware:true,FBufferWhole:false},
    FBrowseViewFilterController:{GetEnable:()=>enabled},
    Items:{grdData:{lockedGrid:grid([columns[0]]),normalGrid:grid([columns[1]])}},
  });
  if (reopenedSort) base.ViewColumnsStore={
    findRecord:(key,value)=>fields.find(({data})=>key==='Name' && data.Value===value),
  };
  if (delayedFilter || delayedOr) Object.assign(base.FBrowseViewFilterController,{
    FFilterColumns:{get_Count:async()=>conditions.filter(row=>!row.data.IsOperatorRecord).length},
    FBrowseViewFilter:{get_Enabled:async()=>enabled},
  });
  if (delayedOr) base.FBrowseViewFilterController.FFilterColumns.getItem=async index=>({
    get_ConcatenationType:async()=>index===1?1:0,
    dispose:async()=>{savedFilterDisposals++;},
  });
  base.FBrowseViewPagingPanel={Owner:base,SetPageIndex:setPage};
  const card={PortPanel:panel,Vendor:new BrowseViewVendor(),BaseView:base};
  const views=Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FPortList:{[port]:{Type:0,Panel:panel}},
    FViewDescList:{[view]:card},FCardsContextMenu:{},Items:{pnlVendors:dom(add(root,viewsTid+';vendors'))},
  });
  card.ViewerCard={FView:dom(add(portRoot,viewsTid+';ViewerCard',()=>{
    views.FActiveViewGuid=view;
    root.appendChild(table);
    setPage(0);
  }))};
  add(graph,nodeTid+';Visualizers',()=>{
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:'source',FModelNode:node.data};
  });
  const crumb='MF;SourceBreadcrumb';
  add(document.body,crumb,()=>{
    views.FActiveViewGuid=null;
    table.remove();
    root.remove();
    document.body.appendChild(graph);
    controller.FController=scenario;
    controller.Node.data.node=workflow;
  },{_node:{data:{node:workflow}}});
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path=[{tid:crumb}];
  let modal, draft=enabled, finishFilterLoad;
  const filterTid='MF;ModalWindow_BrowseFilter';
  const editor={FColumnInfoStore:makeStore(fields),GetEnable:()=>draft};
  const loadFilter=()=>{
    draft=enabled;
    draftConditions=conditions.map(row=>({data:structuredClone(row.data)}));
    draftFilterTotal=draftConditions.length;
  };
  const show=()=>{
    if (delayedOr) {
      loadFilter();
      const [separator]=draftConditions.splice(1,1);
      draftFilterTotal--;
      finishFilterLoad=()=>{
        draftConditions.splice(1,0,separator);
        draftFilterTotal++;
      };
    } else if (delayedFilter) {
      draft=false;
      draftConditions=[];
      draftFilterTotal=0;
      finishFilterLoad=loadFilter;
    } else loadFilter();
    document.body.appendChild(modal);
  };
  add(table,viewsTid+';BrowseView;btnDataGridFilter',show,{});
  modal=add(document.body,filterTid,null,{Controller:{FModalWindowContent:editor}},'x-window');
  add(modal,filterTid+';BrowseFilter;chkEnableFilter;DisplayEl',()=>{if (draft || draftConditions.length) draft=!draft;});
  add(modal,filterTid+';btnCancel',()=>{
    assert.equal(list.isConnected,false,'The nested editor must close first');
    modal.remove();
  },{});
  add(modal,filterTid+';btnApply',()=>{
    enabled=draft;
    conditions=draftConditions;
    applied++;
    setPage(0);
    modal.remove();
  },{});
  const filterColumns=['colField','colRelationType','colValue','colCaseSensitive'].map(itemId=>({itemId}));
  const rowDom=row=>{
    if (row.el) return row.el;
    row.el=add(filterGrid,null);
    const cell=add(row.el,null,null,null,'','td');
    cell.setAttribute('data-columnid','colDelete');
    add(cell,null,()=>{
      const remove=()=>{
        draftConditions=draftConditions.filter(item=>item!==row);
        row.el.remove();
      };
      if (delayedDelete) onPoll.push(remove);
      else remove();
    },null,'x-action-col-icon');
    return row.el;
  };
  const filterGrid=add(modal,filterTid+';BrowseFilter',null,{
    getColumnManager:()=>({getColumns:()=>filterColumns}),getView:()=>({getNode:rowDom}),
  });
  editor.FFilterItemsStore={
    getRange:()=>draftConditions,getCount:()=>draftConditions.length,getTotalCount:()=>draftFilterTotal,
  };
  const plugin={
    startEdit(record,column){
      this.context={record,column};
      this.editing=true;
      const data=record.data;
      if (column.itemId==='colField' || column.itemId==='colRelationType') {
        const isField=column.itemId==='colField';
        const choices=isField?fields:[0,1,2,3,4,8,10].map(Value=>({data:{Value}}));
        this.field={
          isXType:type=>type==='combobox',valueField:'Value',
          getStore:()=>({
            ...makeStore(choices),
            findRecord:(key,value)=>value===''?null:choices.find(choice=>choice.data[key]===value),
          }),
          setValue:()=>{},
          fireEvent:(event,combo,choice)=>{
            if (event!=='select') return;
            const {Value,DisplayText,DataType,RowNumberer=0}=choice.data;
            if (isField) Object.assign(data,{Name:Value,DisplayName:DisplayText,DataType,RowNumberer});
            else data.RelationType=Value;
          },
        };
      } else if (column.itemId==='colValue') {
        this.inputRoot=add(filterGrid,null);
        const hidden=add(this.inputRoot,null,null,null,'','input');
        hidden.type='hidden';
        const input=add(this.inputRoot,filterTid+';VariantPropEdit;ValueContainer;txt',null,{},'','input');
        const inner=globals.Ext.getCmp(input.id);
        let value;
        Object.assign(inner,{inputEl:{dom:input},setValue:v=>{value=v;},checkChange:()=>{data.CompareValue=value;}});
        input.setAttribute('componentid',input.id);
        this.field={...dom(this.inputRoot),setValue:()=>{}};
      } else {
        this.field={setValue:()=>{},down:type=>type==='checkbox'?
          {setValue:value=>{data.CaseSensitive=value;}}:null};
      }
    },
    getActiveEditor(){return {field:this.field};},
    completeEdit(){
      this.inputRoot?.remove();
      this.inputRoot=null;
      this.editing=false;
    },
  };
  editor.FCellEditing=plugin;
  add(filterGrid,filterTid+';BrowseFilter;btnAdd',()=>{
    draftConditions.push({data:{Name:'',DisplayName:'',RowNumberer:0,DataType:0,RelationType:4,CaseSensitive:false}});
    draftFilterTotal=Math.max(draftFilterTotal,draftConditions.length);
  },{});
  const listTid='MF;ModalWindow_ValueListEditor';
  const list=add(document.body,listTid,null,{},'x-window');
  let listRows=[],listOpenings=0;
  const listGrid=add(list,listTid+';ValueListEditor;grdCheckList',null,{
    getStore:()=>makeStore(listRows),getView:()=>({getNode:record=>record.el}),
  });
  const listValues=[null,'','A'];
  const fillList=()=>{
    listRows=listValues.map(Value=>{
      const record={data:{Value,Checked:Boolean(listMask && Value===null),Valid:true}};
      record.el=add(listGrid,null);
      const check=add(record.el,null,()=>{
        if (listOpenings!==listSelectionFailsOn) record.data.Checked=!record.data.Checked;
      },null,'','td');
      check.setAttribute('data-columnid','colChecked');
      return record;
    });
  };
  add(list,listTid+';ValueListEditor;btnGetValueList',()=>{
    if (!listMask) return fillList();
    onPoll.push(()=>{
      fillList();
      const mask=add(list,null,null,null,listMask);
      onPoll.push(()=>mask.remove());
    });
  },{});
  add(list,listTid+';ValueListEditor;btnAdd',()=>assert.fail('Manual entry preceded the unique values response'),{});
  add(list,listTid+';ValueListEditor;btnUncheckAll',()=>{
    assert.equal(list.querySelectorAll('.x-mask,.x-mask-msg').length,0,'Cleared selection while loading');
    for (const row of listRows) row.data.Checked=false;
  },{});
  add(list,listTid+';btnApply',()=>{
    plugin.context.record.data.CompareValueList=listRows.filter(row=>row.data.Checked).map(row=>row.data.Value);
    list.remove();
  },{});
  add(list,listTid+';btnCancel',()=>list.remove(),{});
  list.remove();
  const rangeTid='MF;ModalWindow_BetweenValuesEditor';
  const range=add(document.body,rangeTid,null,{},'x-window');
  for (const [editorName,bound] of [['edtMinValue','Lower'],['edtMaxValue','Upper']]) {
    const input=add(range,rangeTid+';'+editorName+';ValueContainer;input',null,{},'','input');
    input.setAttribute('componentid',input.id);
    Object.assign(globals.Ext.getCmp(input.id),{inputEl:dom(input).el,
      setValue:value=>{plugin.context.record.data['CompareValue'+bound+'Bound']=value;},
    });
  }
  add(range,rangeTid+';btnApply',()=>range.remove(),{});
  add(range,rangeTid+';btnCancel',()=>range.remove(),{});
  range.remove();
  add(filterGrid,filterTid+';PropTriggerEditor;pickerfield;trg_picker',()=>{
    if (panelMask) table.classList.add('bg-mask-message');
    if (plugin.context.record.data.RelationType===8) {
      document.body.appendChild(range);
      return;
    }
    const previous=list.getAttribute('data-tid');
    listOpenings++;
    const tid=listOpenings===1?listTid:listTid+'-'+(listOpenings-1);
    for (const control of list.querySelectorAll('[data-tid]')) {
      control.setAttribute('data-tid',tid+control.getAttribute('data-tid').slice(previous.length));
    }
    list.setAttribute('data-tid',tid);
    document.body.appendChild(list);
  });
  modal.remove();
  const sorting=base.FBrowseViewSortingController;
  const sortTid='MF;ModalWindow_BrowseSorting';
  const sortDialog=add(document.body,sortTid,null,{},'x-window');
  let selectedField;
  const sortGrid=add(sortDialog,sortTid+';grdSorting',null,{
    getStore:()=>localStore(draftKeys,{totalCount:draftSortTotal}),
    getView:()=>({getNode:row=>row.el}),
  });
  const sortFields=names.map((Name,i)=>({data:{Name,DisplayName:Name,DataType:i===0?4:5}}));
  add(sortDialog,sortTid+';grdFields',null,{
    getStore:()=>localStore(sortFields,{visibleRows:sortFields.filter(field=>
      !draftKeys.some(key=>key.data.Name===field.data.Name)),filtered:true}),
    getSelectionModel:()=>({select:row=>{selectedField=row;},getSelection:()=>[selectedField]}),
  });
  let draftKeys=[],draftSortTotal=0,draftLocale,draftBuffer;
  const addKey=data=>{
    const row={data:{...data}};
    row.el=add(sortGrid,null);
    for (const [id,change] of [
      ['colSortDirection',()=>{row.data.SortDirection=1-row.data.SortDirection;}],
      ['colCaseSensitive',()=>{row.data.CaseSensitive=!row.data.CaseSensitive;}],
      ['colActionDelete',()=>{draftKeys=draftKeys.filter(key=>key!==row);row.el.remove();}],
    ]) {
      if (id==='colCaseSensitive' && data.DataType===4) continue;
      const col=add(row.el,null,null,null,'','td');
      col.setAttribute('data-columnid',id);
      add(col,null,change,null,'x-action-col-icon');
    }
    draftKeys.push(row);
    draftSortTotal=Math.max(draftSortTotal,draftKeys.length);
  };
  add(table,viewsTid+';BrowseView;btnDataGridSort',()=>{
    if (panelMask) table.classList.add('bg-mask-message');
    for (const row of draftKeys) row.el.remove();
    draftKeys=[];
    draftSortTotal=0;
    for (const row of sortRecords) addKey(row.data);
    draftLocale=locale;
    draftBuffer=buffer;
    document.body.appendChild(sortDialog);
  },{});
  sorting.FBrowseSortingModal={};
  add(sortDialog,sortTid+';btnSortingAdd',()=>addKey({...selectedField.data,SortDirection:0,CaseSensitive:true}),{});
  for (const [name,getValue,toggle] of [
    ['chkLocaleAware',()=>draftLocale,()=>{draftLocale=!draftLocale;}],
    ['chkBufferWhole',()=>draftBuffer,()=>{draftBuffer=!draftBuffer;}],
  ]) {
    const field=add(sortDialog,sortTid+';'+name,null,{getValue});
    add(field,sortTid+';'+name+';DisplayEl',toggle);
  }
  add(sortDialog,sortTid+';btnCancel',()=>sortDialog.remove(),{});
  add(sortDialog,sortTid+';btnApply',()=>{
    sortRecords=draftKeys.map(({data})=>({data:{...data}}));
    Object.assign(sorting,{FSortingStore:makeStore(sortRecords),FLocaleAware:draftLocale,FBufferWhole:draftBuffer});
    locale=draftLocale;
    buffer=draftBuffer;
    setPage(0);
    sortDialog.remove();
  },{});
  sortDialog.remove();

  const menu=add(table,viewsTid+';BrowseView;btnHeaderSearch;mn',null,null,'x-menu');
  menu.remove();
  const entry=add(table,viewsTid+';BrowseView;searchInput');
  let query,scope=0,match=0,caseSensitive=false,justClosed=false;
  add(table,viewsTid+';BrowseView;cbbHeaderSearch',null,{
    inputEl:dom(entry).el,getValue:()=>query,clearValue:()=>{query=undefined;},
    setValue:value=>{if (query?.toLowerCase()!==value.toLowerCase()) query=value;},
  });
  add(table,viewsTid+';BrowseView;btnHeaderSearch',null,{
    menu:dom(menu),showMenu:()=>{
      if (justClosed) {
        justClosed=false;
        return;
      }
      if (panelMask) table.classList.add('bg-mask-message');
      table.appendChild(menu);
    },
  });
  for (const [name,get,set] of [['rgpSearchMode',()=>scope,v=>{scope=v;}],['rgpSearchCompareType',()=>match,v=>{match=v;}]])
    add(menu,viewsTid+';'+name,null,{items:{items:[0,1,2].map(i=>({
      inputValue:String(i),getValue:()=>get()===i,setValue:()=>set(i),
    }))}});
  add(menu,viewsTid+';chbSearchCaseSensitive',null,{getValue:()=>caseSensitive,setValue:value=>{caseSensitive=value;}});
  let columnValue,selectedColumn,missToast,missToastCloseClicks=0;
  add(menu,viewsTid+';cbxSearchColumn',null,{
    valueField:'Name',
    getStore:()=>({findRecord:(key,value)=>key==='Name' && names.includes(value)?{get:()=>value}:null}),
    setValue:value=>{if (scope===2) columnValue=value;},
    getValue:()=>columnValue,
    fireEvent:(event,combo,record)=>{if (event==='select' && scope===2) selectedColumn=record.get('Name');},
  });
  const label=add(table,viewsTid+';lblSearchResult');
  base.Items.lblSearchResult=dom(label);
  base.FBrowseViewDataGrid={};
  base.FBrowseViewSearch={};
  const find=first=>{
    const rows=scope===2 && !selectedColumn?[]:records.filter(row=>{
      const city=row.data.City.ValueText;
      const value=caseSensitive?city:city?.toLowerCase();
      const needle=caseSensitive?query:query.toLowerCase();
      if (match===0) return value?.includes(needle);
      if (match===1) return value?.startsWith(needle);
      return value===needle;
    });
    const previous=base.FBrowseViewDataGrid.FCurrentSelectedCell?.[0]??-1;
    const matchRow=rows.find(row=>first || row.data.$RowIndex>previous);
    if (matchRow) {
      base.FBrowseViewSearch.FSearchParamsCached={
        SearchText:query,CaseSensitive:caseSensitive,SearchMode:scope===1?1:0,CompareType:match,
      };
      base.FBrowseViewSearch.FSearchResults=Object.fromEntries(rows.map(row=>['City%'+row.data.$RowIndex,true]));
      base.FBrowseViewDataGrid.FCurrentSelectedCell=[matchRow.data.$RowIndex,'City'];
      label.textContent=String(rows.length);
    } else {
      base.FBrowseViewSearch.FSearchResults={};
      base.FBrowseViewDataGrid.FCurrentSelectedCell=[0,'$RowIndex'];
      label.textContent='';
      missToast=add(document.body,'toast',null,{close() {}},'x-window bg-notify-msg-color-info');
      missToast.textContent='ПоискСовпадений не найдено';
      add(missToast,'toast;p.h;close',()=>{
        missToastCloseClicks++;
        onPoll.push(()=>missToast.remove());
      });
      menu.remove();
    }
  };
  add(menu,viewsTid+';btnFind',()=>find(true),{});
  add(menu,viewsTid+';btnFindAgain',()=>find(false),{});
  add(menu,viewsTid+';btnSearchCancel',()=>{
    menu.remove();
    justClosed=true;
  },{});

  // Fast-forward waits without skipping the runner's five-second cleanup budget.
  let elapsed=0;
  const page={
    evaluate:async code=>{
      const result=structuredClone(await runInNewContext(code,globals));
      finishFilterLoad?.();
      finishFilterLoad=undefined;
      return result;
    },
    mouse:{click:async(x,y)=>document.elementFromPoint(x,y).click?.()},
    waitForTimeout:async ms=>{elapsed+=ms*50;onPoll.shift()?.();},
  };
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,
    pinned:{actions:new Map(),selectors:new Map()},execute:code=>{
      elapsed=0;
      class PollClock extends Date { static now(){return Date.now()+elapsed;} }
      return runInNewContext(code,{Date:PollClock})(page);
    }});
  return {applies:()=>applied,savedFilterDisposals:()=>savedFilterDisposals,
    openDialogs:()=>document.querySelectorAll('.x-window').length,
    missToastCloseClicks:()=>missToastCloseClicks,
    missToastClosed:()=>missToast?.isConnected===false,
    run:args=>runtime.runStudioOp(findStudioOp('dock_visualizer_table'),{
      operation_id:'table-'+ ++operation,document_id:'doc-1',workflow_id:'wf-1',
      node_id:'source',output_port:'Output_Data-0',...args,
    }),
  };
}
