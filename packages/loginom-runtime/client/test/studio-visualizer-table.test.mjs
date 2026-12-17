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

test('a filter type error leaves the editor and saved conditions intact',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'filter',filter:{groups:[[{field:'ID',operator:'contains',value:'x'}]]}});
  assert.equal(result.error?.code,'TABLE_FILTER_OPERATOR_UNSUPPORTED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.applies(),0);
});

test('nested list keeps NULL distinct from empty text and confirms the applied condition',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'filter',filter:{groups:[[
    {field:'City',operator:'in',values:[null,''],load_unique_values:true},
  ]]}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:true,condition_count:1,groups:[[{field:'City',operator:'in',case_sensitive:false,values:[null,'']}]],
  });
  assert.equal(fixture.applies(),1);
});

test('ordered Table sort preserves flags, cancels identical requests, and clears all keys',async()=>{
  const fixture=tableFixture();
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

test('native search reports the selected cell and closes its menu between steps',async()=>{
  const fixture=tableFixture();
  const search={query:'A',scope:'in_column',column:'City',match:'whole'};
  const first=await fixture.run({action:'search',search,return_to_scenario:false});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.deepEqual(first.output.selected_cell,{row_index:0,column:'City',value:'A'});
  assert.equal(first.output.search.visible_match_count,1);
  const next=await fixture.run({action:'search',search:{...search,step:'next'}});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.equal(next.output.search.matched,false);
  assert.equal(next.output.selected_cell,null);
  assert.equal(next.output.returned_to_scenario,true);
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

function tableFixture({enabled=false}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,workspaceContext,makeStore}=ui;
  const scenario=controller.FController, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', port='11111111-1111-1111-1111-111111111111';
  const view='22222222-2222-2222-2222-222222222222';
  let serial=0, operation=0, applied=0;
  const add=(parent,tid,click,ext=null,className='',tag='div')=>{
    const el=ui.addElement(parent,tag,{tid,ext,className});
    el.rect={x:20+serial++*28,y:80,width:24,height:24};
    el.click=click;
    return el;
  };
  const dom=el=>({el:{dom:el}});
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
  const portRoot=add(root,viewsTid+';cntPorts;'+port), panel=dom(portRoot);
  root.remove();
  table.remove();
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  const names=['ID','City'];
  const fields=names.map((name,i)=>({data:{Value:name,DisplayText:name,DataType:i===0?4:5}}));
  let conditions=[{data:{Name:'ID',RelationType:2,CompareValue:9,DataType:4,RowNumberer:0}}], draftConditions=[];
  const proxy={FPageIndex:0,FPageSize:2,FRequiredPrepareViewData:false,FViewDataInvalid:false};
  const records=['A','B',null].map((city,i)=>({data:{$RowIndex:i,ID:{ValueText:String(i+1)},City:{ValueText:city}}}));
  let sortRecords=[],locale=true,buffer=false;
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
    FBrowseViewSortingController:{FSortingStore:makeStore([]),FLocaleAware:true,FBufferWhole:false},
    FBrowseViewFilterController:{GetEnable:()=>enabled},
    Items:{grdData:{lockedGrid:grid([columns[0]]),normalGrid:grid([columns[1]])}},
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
  let modal, draft=enabled;
  const filterTid='MF;ModalWindow_BrowseFilter';
  const editor={FColumnInfoStore:makeStore(fields),GetEnable:()=>draft};
  const show=()=>{
    draft=enabled;
    draftConditions=conditions.map(row=>({data:structuredClone(row.data)}));
    document.body.appendChild(modal);
  };
  add(table,viewsTid+';BrowseView;btnDataGridFilter',show,{});
  modal=add(document.body,filterTid,null,{Controller:{FModalWindowContent:editor}},'x-window');
  add(modal,filterTid+';BrowseFilter;chkEnableFilter;DisplayEl',()=>{draft=!draft;});
  add(modal,filterTid+';btnCancel',()=>modal.remove(),{});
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
    add(cell,null,()=>{draftConditions=draftConditions.filter(item=>item!==row);row.el.remove();},null,'x-action-col-icon');
    return row.el;
  };
  const filterGrid=add(modal,filterTid+';BrowseFilter',null,{
    getColumnManager:()=>({getColumns:()=>filterColumns}),getView:()=>({getNode:rowDom}),
  });
  editor.FFilterItemsStore={getRange:()=>draftConditions,getCount:()=>draftConditions.length};
  const plugin={
    startEdit(record,column){this.context={record,column};this.editing=true;},
    getActiveEditor(){return {field:{setValue:value=>{
      const {record,column}=this.context, d=record.data;
      if (column.itemId==='colField') Object.assign(d,{Name:value,DataType:value==='City'?5:4});
      if (column.itemId==='colRelationType') d.RelationType=value;
    }}};},
    completeEdit(){this.editing=false;},
  };
  editor.FCellEditing=plugin;
  add(filterGrid,filterTid+';BrowseFilter;btnAdd',()=>{
    draftConditions.push({data:{Name:'',RowNumberer:0,DataType:0,RelationType:4,CaseSensitive:false}});
  },{});
  const listTid='MF;ModalWindow_ValueListEditor';
  const list=add(document.body,listTid,null,{},'x-window');
  let listRows=[];
  const listGrid=add(list,listTid+';ValueListEditor;grdCheckList',null,{
    getStore:()=>makeStore(listRows),getView:()=>({getNode:record=>record.el}),
  });
  const listValues=[null,'','A'];
  add(list,listTid+';ValueListEditor;btnGetValueList',()=>{
    listRows=listValues.map(Value=>{
      const record={data:{Value,Checked:false,Valid:true}};
      record.el=add(listGrid,null);
      const check=add(record.el,null,()=>{record.data.Checked=!record.data.Checked;},null,'','td');
      check.setAttribute('data-columnid','colChecked');
      return record;
    });
  },{});
  add(list,listTid+';btnApply',()=>{
    plugin.context.record.data.CompareValueList=listRows.filter(row=>row.data.Checked).map(row=>row.data.Value);
    list.remove();
  },{});
  add(list,listTid+';btnCancel',()=>list.remove(),{});
  list.remove();
  add(filterGrid,filterTid+';PropTriggerEditor;pickerfield;trg_picker',()=>document.body.appendChild(list));
  modal.remove();
  const sorting=base.FBrowseViewSortingController;
  const sortTid='MF;ModalWindow_BrowseSorting';
  const sortDialog=add(document.body,sortTid,null,{},'x-window');
  let selectedField;
  const sortGrid=add(sortDialog,sortTid+';grdSorting',null,{
    getStore:()=>makeStore(draftKeys),getView:()=>({getNode:row=>row.el}),
  });
  const sortFields=names.map((Name,i)=>({data:{Name,DisplayName:Name,DataType:i===0?4:5}}));
  add(sortDialog,sortTid+';grdFields',null,{
    getStore:()=>makeStore(sortFields),
    getSelectionModel:()=>({select:row=>{selectedField=row;},getSelection:()=>[selectedField]}),
  });
  let draftKeys=[],draftLocale,draftBuffer;
  const addKey=data=>{
    const row={data:{...data}};
    row.el=add(sortGrid,null);
    for (const [id,change] of [
      ['colSortDirection',()=>{row.data.SortDirection=1-row.data.SortDirection;}],
      ['colCaseSensitive',()=>{row.data.CaseSensitive=!row.data.CaseSensitive;}],
      ['colActionDelete',()=>{draftKeys=draftKeys.filter(key=>key!==row);row.el.remove();}],
    ]) {
      const col=add(row.el,null,null,null,'','td');
      col.setAttribute('data-columnid',id);
      add(col,null,change,null,'x-action-col-icon');
    }
    draftKeys.push(row);
  };
  add(table,viewsTid+';BrowseView;btnDataGridSort',()=>{
    for (const row of draftKeys) row.el.remove();
    draftKeys=[];
    for (const row of sortRecords) addKey(row.data);
    draftLocale=locale;
    draftBuffer=buffer;
    document.body.appendChild(sortDialog);
  },{});
  sorting.FBrowseSortingModal={};
  add(sortDialog,sortTid+';btnSortingAdd',()=>addKey({...selectedField.data,SortDirection:0,CaseSensitive:false}),{});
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
  let query,scope=0,match=0,caseSensitive=false;
  add(table,viewsTid+';BrowseView;cbbHeaderSearch',null,{
    inputEl:dom(entry).el,setValue:value=>{query=value;},getValue:()=>query,
  });
  add(table,viewsTid+';BrowseView;btnHeaderSearch',null,{
    menu:dom(menu),showMenu:()=>table.appendChild(menu),hideMenu:()=>menu.remove(),
  });
  for (const [name,get,set] of [['rgpSearchMode',()=>scope,v=>{scope=v;}],['rgpSearchCompareType',()=>match,v=>{match=v;}]])
    add(menu,viewsTid+';'+name,null,{items:{items:[0,1,2].map(i=>({
      inputValue:String(i),getValue:()=>get()===i,setValue:()=>set(i),
    }))}});
  add(menu,viewsTid+';chbSearchCaseSensitive',null,{getValue:()=>caseSensitive,setValue:value=>{caseSensitive=value;}});
  add(menu,viewsTid+';cbxSearchColumn',null,{
    getStore:()=>({findRecord:()=>({get:()=> 'City'})}),setValue:()=>{},getValue:()=> 'City',
  });
  const label=add(table,viewsTid+';lblSearchResult');
  base.Items.lblSearchResult=dom(label);
  base.FBrowseViewDataGrid={};
  base.FBrowseViewSearch={};
  const find=first=>{
    base.FBrowseViewSearch.FSearchParamsCached={SearchText:query,CaseSensitive:caseSensitive,SearchMode:scope,CompareType:match};
    base.FBrowseViewSearch.FSearchResults=first?{'City%0':true}:{};
    base.FBrowseViewDataGrid.FCurrentSelectedCell=first?[0,'City']:undefined;
    label.textContent=first?'1':'Совпадений нет';
    if (!first) menu.remove();
  };
  add(menu,viewsTid+';btnFind',()=>find(true),{});
  add(menu,viewsTid+';btnFindAgain',()=>{setTimeout(()=>find(false),20);},{});
  add(menu,viewsTid+';btnSearchCancel',()=>menu.remove(),{});

  const page={
    evaluate:async code=>structuredClone(await runInNewContext(code,globals)),
    mouse:{click:async(x,y)=>document.elementFromPoint(x,y).click?.()},
    waitForTimeout:()=>new Promise(resolve=>setTimeout(resolve,1)),
  };
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,
    pinned:{actions:new Map(),selectors:new Map()},execute:code=>runInNewContext(code)(page)});
  return {applies:()=>applied,run:args=>runtime.runStudioOp(findStudioOp('dock_visualizer_table'),{
    operation_id:'table-'+ ++operation,document_id:'doc-1',workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...args,
  })};
}
