import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {validateTextImportNodeParameters} from '../lib/text-import-node.mjs';
import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {tableDetailImport} from './support/studio-live-table-detail.mjs';

const identity={
  operation_id:'table-detail-test',document_id:'doc-1',workflow_id:'wf-1',
  node_id:'00000000-0000-4000-8000-000000000001',output_port:'Output_Data-0',
};
const operation=()=>findStudioOp('dock_visualizer_table_detail');

test('live table detail source passes imports.text admission',()=>{
  const {state}=createStudioFixture().workspaceContext.studioWorkspace.metadata.workspacePreparation;
  const source={artifact_id:'detail-csv',upload_operation_id:'detail-delivery:upload',destination:'/test/detail.csv'};
  const request=tableDetailImport(state,source);
  validateTextImportNodeParameters(request.parameters,request.mode,request);
  assert.equal(request.parameters.settings.source.source_path,source.destination);
});

test('Dock admits a read of an existing Table in the prepared writable scenario',()=>{
  const op=operation();
  assert.ok(op);
  assert.equal(op.action.action_key,'visualizer.table.detail');
  assert.equal(op.tool.inputSchema.allOf,undefined);
  assert.match(op.tool.inputSchema.properties.row.description??'',/go_to_row/);
  assert.match(op.tool.inputSchema.properties.column.description??'',/copy_cell/);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,['read','configure','go_to_row','copy_cell']);
  const {workspaceContext}=createStudioFixture();
  assert.throws(()=>op.prepare({...identity,action:'go_to_row'},workspaceContext),/TABLE_DETAIL_ARGUMENTS.*row/);
  assert.throws(()=>op.prepare({...identity,action:'copy_cell'},workspaceContext),/TABLE_DETAIL_ARGUMENTS.*column/);
  const {parameters}=op.prepare({...identity,action:'read'},workspaceContext);
  assert.equal(parameters.return_to_scenario,true);
});

test('only copy_cell requires an isolated headless CLI browser',()=>{
  const op=operation();
  const {workspaceContext}=createStudioFixture();
  workspaceContext.studioWorkspace.metadata.browserWindowMode='headed';
  assert.throws(()=>op.prepare({...identity,action:'copy_cell',column:'City'},workspaceContext),
    /requires an isolated headless CLI browser/);
  for (const request of [{action:'read'},{action:'configure',open:true},{action:'go_to_row',row:1}]) {
    assert.equal(op.prepare({...identity,...request},workspaceContext).parameters.action,request.action);
  }
});

function fixture({
  count=3,columns=['ID','City','Amount'],hiddenFields=[],rowNoVisible=true,recNoVisible=false,
  limit=count,clipboard=true,clipboardDenied=false,ignoreDetailClick=false,
  nullMarker=false,timeoutGoTo=false,detailLag=0,syncGridMoves=true,firstCity='Alpha',tableId='BrowseView',
}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,workspaceContext}=ui;
  const scenario=controller.FController, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', tableTid=viewsTid+';'+tableId;
  const port='11111111-1111-4111-8111-111111111111', view='22222222-2222-4222-8222-222222222222';
  let serial=0, seq=0, elapsed=0, menu, modal, copiedCell, requestedRow, cancels=0;
  let open=false, selected=count?0:-1, selectedColumn='ID';
  let detailValueRow=selected, detailUpdatesLeft=0;
  const copyEvents=[];
  let clipboardText=clipboardDenied?'Alpha':null, showClipboardError=false, clipboardAcks=0, clipboardMask;
  const order=columns.filter(name=>!hiddenFields.includes(name));
  const detailOrder=[...order], moves=[];
  let detailSelection=[];
  const tagged=(parent,tid,click,ext=null,className='')=>{
    const el=ui.addElement(parent,'div',{tid,ext,className});
    el.rect={x:20+serial++*28,y:80,width:24,height:24};
    el.click=click??(()=>{});
    return el;
  };
  const dom=el=>({el:{dom:el}});
  const graph=tagged(document.body,prefix+';ModelForm;cmpDiagram');
  const drawing=tagged(graph,nodeTid);
  const node={FGuid:identity.node_id,FCell:{},data:{Status:4}};
  const output={FGuid:port,parent:node,FCell:{parent:node.FCell},FType:1,data:{Socket:{Status:3}}};
  node.FPorts=[{FCollection:[output]}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:()=>nodeTid+';Output_Data-0'},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],view:{getState:()=>({shape:{node:drawing}})}}};
  const root=tagged(document.body,viewsTid);
  const table=tagged(root,tableTid);
  const portRoot=tagged(root,viewsTid+';cntPorts;'+port), panel=dom(portRoot);
  const detailRoot=tagged(table,tableTid+';grdDataDetail');
  root.remove();
  table.remove();
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  const values=[
    {ID:'1',City:firstCity,Amount:'1 234,50'},
    {ID:'2',City:'<b>tag</b>',Amount:'5'},
    {ID:'3',City:null,Amount:''},
  ];
  const mainRecords=Array.from({length:count},(_,i)=>({data:Object.fromEntries(columns.map(name=>{
    const value=Object.hasOwn(values[i]??{},name)?values[i][name]:'Я"\\'.repeat(220);
    return [name,value===null?{Style:2,HorizontalAlignment:2}:{ValueText:value}];
  }))}));
  const mainColumns=columns.map(name=>({dataIndex:name,text:name==='City'?'City name':name}));
  const detailColumns=[{itemId:'colDetailName'},{itemId:'colName',hidden:true},{itemId:'colDetailValue'}];
  const systemRows=[
    {data:{Name:'RowNo',DisplayName:'#',InGrid:false,InDetail:rowNoVisible}},
    {data:{Name:'RecNo',DisplayName:'№',InGrid:false,InDetail:recNoVisible}},
  ];
  const detailRows=new Map(columns.map(name=>[name,{
    data:{Name:name,DisplayName:name==='City'?'City name':name,
      InGrid:!hiddenFields.includes(name),InDetail:!hiddenFields.includes(name)},
  }]));
  const detailRecords=()=>{
    const dataRows=[...detailOrder];
    for (const name of hiddenFields) dataRows.splice(columns.indexOf(name),0,name);
    return [...systemRows,...dataRows.map(name=>detailRows.get(name))];
  };
  const detailStore={getCount:()=>detailRecords().length,getRange:detailRecords};
  function showMenu(isDetail,name) {
    const id=isDetail?'mnContextDataDetail':'mnContextData';
    menu=tagged(document.body,id,null,null,'x-menu');
    const add=(suffix,fn,disabled=false)=>tagged(menu,id+';'+suffix,()=>{
      assert.equal(disabled,false);
      menu.remove();
      menu=null;
      fn();
    },{disabled});
    if (isDetail) {
      const index=detailOrder.indexOf(name);
      const move=(item,to)=>()=>{
        assert.equal(copiedCell.name,name);
        moves.push({item,name});
        detailOrder.splice(index,1);
        detailOrder.splice(to,0,name);
        if (syncGridMoves) {
          order.splice(order.indexOf(name),1);
          order.splice(to,0,name);
        }
      };
      add('mn.ch',()=>{detailColumns[0].hidden=!detailColumns[0].hidden;},detailColumns[1].hidden);
      add('mn.ch-1',()=>{detailColumns[1].hidden=!detailColumns[1].hidden;},detailColumns[0].hidden);
      add('mn.i',move('mn.i',index-1),index<=0);
      add('mn.i-1',move('mn.i-1',index+2),index<0 || index===detailOrder.length-1);
    } else {
      add('mn.i-2',()=>{
        const tid=tableTid+';ModalWindow_BrowseGoToLine';
        modal=tagged(document.body,tid,null,null,'x-window');
        if (!timeoutGoTo) tagged(modal,tid+';BrowseGoToLine;cbbRowNo',null,{minValue:1,maxValue:limit,
          setValue:value=>{requestedRow=value;}});
        tagged(modal,tid+';btnApply',()=>{
          modal.remove();
          modal=null;
          selected=requestedRow-1;
          detailUpdatesLeft=detailLag;
          if (!detailUpdatesLeft) detailValueRow=selected;
        },{});
        tagged(modal,tid+';btnCancel',()=>{
          cancels++;
          modal.remove();
          modal=null;
        },{});
      });
    }
  }
  const mainCells=new Map(), detailCells=new Map();
  function getCell(record,col,isDetail) {
    if (isDetail) assert.notEqual(record.data.InDetail,false,'Hidden detail records have no ExtJS cell');
    const name=isDetail?record.data.Name:col.dataIndex;
    const i=isDetail?selected:mainRecords.indexOf(record);
    const cellMap=isDetail?detailCells:mainCells, key=isDetail?name:i+':'+name;
    if (!cellMap.has(key)) {
      const el=tagged(isDetail?detailRoot:table,'cell-'+key,()=>{
        if (isDetail) {
          if (!ignoreDetailClick) detailSelection=[record];
        } else {
          selected=i;
          selectedColumn=name;
        }
        copiedCell={name,text:mainRecords[isDetail?detailValueRow:i]?.data[name]?.ValueText??''};
      });
      el.right=()=>showMenu(isDetail,name);
      cellMap.set(key,el);
    }
    const el=cellMap.get(key);
    const value=mainRecords[isDetail?detailValueRow:i]?.data[name];
    const text=name==='RowNo'?(i<0?'':String(i+1)):
      name==='RecNo'?(i<0?'':String(i+11)):value?.ValueText??(values[i]?.[name]===null && nullMarker?'NULL':'');
    el.innerHTML=text===' '?'&nbsp;':undefined;
    el.textContent=text===' '?'\u00a0':text.replaceAll('\r\n','\n');
    return el;
  }
  const base=Object.assign(new BrowseView(),{FStatus:4,FView:dom(table),Items:{
    grdData:{normalGrid:{headerCt:{getGridColumns:()=>order.map(name=>mainColumns.find(col=>col.dataIndex===name))},
      getView:()=>({getCell:(record,col)=>getCell(record,col,false)})}},
    grdDataDetail:{headerCt:{getGridColumns:()=>detailColumns},
      getSelectionModel:()=>({getSelection:()=>detailSelection}),
      getView:()=>({getCell:(record,col)=>getCell(record,col,true)})},
  },FBrowseViewDataGridDetail:{
    IsVisible:()=>open,IsRowNoVisible:()=>rowNoVisible,IsRecNoVisible:()=>recNoVisible,GetSystemRowCount:()=>2,
    get SelectedRow(){return selected;},FBrowseViewDataDetailStore:detailStore,
  },FBrowseViewDataGrid:{get FCurrentSelectedCell(){return [selected,selectedColumn];}},
  FBrowseViewColumnsController:{FColumnNames:columns},
  FBrowseViewDataSourceController:{FDataStore:{isLoading:()=>false,totalCount:count,getAt:i=>mainRecords[i]}},
  FBrowseViewDataProxyController:{FRequiredPrepareViewData:false,FViewDataInvalid:false,FTotalRowCount:count,FPageSize:100,FPageIndex:0},
  });
  tagged(table,tableTid+';btnDataGridDetail',()=>{
    open=!open;
    detailSelection=open && rowNoVisible?[systemRows[0]]:[];
  },{});
  const card={PortPanel:panel,Vendor:new BrowseViewVendor(),BaseView:base};
  const views=Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FPortList:{[port]:{Type:0,Panel:panel}},
    FViewDescList:{[view]:card},FCardsContextMenu:{},Items:{pnlVendors:dom(tagged(root,viewsTid+';vendors'))},
  });
  card.ViewerCard={FView:dom(tagged(portRoot,viewsTid+';ViewerCard',()=>{
    views.FActiveViewGuid=view;
    root.appendChild(table);
  }))};
  tagged(graph,nodeTid+';Visualizers',()=>{
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:identity.node_id,FModelNode:node.data};
  });
  const crumb='MF;SourceBreadcrumb';
  tagged(document.body,crumb,()=>{
    views.FActiveViewGuid=null;
    table.remove();
    root.remove();
    document.body.appendChild(graph);
    controller.FController=scenario;
    controller.Node.data.node=workflow;
  },{_node:{data:{node:workflow}}});
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path=[{tid:crumb}];
  Object.assign(globals,{setTimeout,clearTimeout});
  globals.navigator={clipboard:{readText:async()=>clipboardText}};
  class PollClock extends Date {static now(){return Date.now()+elapsed;}}
  globals.Date=PollClock;
  const page={
    context:()=>({grantPermissions:async(permissions,options)=>{
      copyEvents.push(structuredClone({permissions,options}));
    }}),
    evaluate:async code=>structuredClone(await runInNewContext(code,globals)),
    mouse:{click:async(x,y,options)=>{
      const el=document.elementFromPoint(x,y);
      if (options?.button==='right') el.right();
      else el.click();
    }},
    keyboard:{press:async key=>{
      if (key==='Escape') {
        menu.remove();
        menu=null;
      } else {
        assert.equal(key,'Control+c');
        copyEvents.push(key);
        if (clipboardDenied) showClipboardError=true;
        else if (clipboard) clipboardText=copiedCell.text;
      }
    }},
    waitForTimeout:async ms=>{
      if (detailUpdatesLeft>0 && --detailUpdatesLeft===0) detailValueRow=selected;
      if (clipboardMask && !modal) {
        clipboardMask.remove();
        clipboardMask=null;
      }
      if (showClipboardError) {
        showClipboardError=false;
        clipboardMask=tagged(document.body,'clipboard-mask',null,null,'x-mask');
        modal=tagged(document.body,'msgbox',null,null,'x-window x-message-box');
        modal.textContent="Loginom 7.4.2: Failed to execute 'write' on 'Clipboard': Write permission denied";
        tagged(modal,'msgbox;tlb;ok',()=>{
          clipboardAcks++;
          modal.remove();
          modal=null;
          // The backdrop remains until the next poll.
        },{});
      }
      elapsed+=timeoutGoTo && modal?operation().action.timeout_ms+1:ms*150;
    },
  };
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,
    pinned:{actions:new Map(),selectors:new Map()},execute:async code=>{
      elapsed=0;
      return runInNewContext(code,{Date:PollClock})(page);
    }});
  return {
    run:args=>runtime.runStudioOp(operation(),{...identity,operation_id:'detail-'+ ++seq,...args}),
    moves,selectedDetail:()=>detailSelection[0]?.data.Name,
    copyEvents,clipboardAcks:()=>clipboardAcks,
    cancels:()=>cancels,modalOpen:()=>Boolean(modal),onScenario:()=>controller.FController===scenario,
  };
}

async function success(ui,args) {
  const result=await ui.run(args);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.package_saved,false);
  return result.output;
}

async function refusal(ui,args,code) {
  const result=await ui.run(args);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
  assert.equal(result.error.code,code);
  assert.equal(result.cleanup_complete,true);
}

test('reads details and chains open, labels, names and close',async()=>{
  const ui=fixture();
  const initial=await success(ui,{action:'read'});
  assert.partialDeepStrictEqual(initial,{open:false,show_labels:true,show_names:false,selected_row:1,rows:[]});
  const both=await success(ui,{action:'configure',open:true,show_names:true,return_to_scenario:false});
  assert.partialDeepStrictEqual(both,{open:true,show_labels:true,show_names:true,returned_to_scenario:false,
    rows:[{kind:'row_number',name:'RowNo',display_value:'1'},{kind:'field',name:'ID',display_value:'1'},
      {kind:'field',name:'City',display_value:'Alpha'},{kind:'field',name:'Amount',display_value:'1 234,50'}]});
  const names=await success(ui,{action:'configure',show_labels:false});
  assert.partialDeepStrictEqual(names,{open:true,show_labels:false,show_names:true,returned_to_scenario:true});
  await refusal(ui,{action:'configure',show_labels:false,show_names:false},'TABLE_DETAIL_INVALID');
  const closed=await success(ui,{action:'configure',open:false,show_labels:true,show_names:false});
  assert.partialDeepStrictEqual(closed,{open:false,show_labels:true,show_names:false,rows:[]});
});

test('opens details on a numbered BrowseView card',async t=>{
  await t.test('configure opens the panel',async()=>{
    const ui=fixture({tableId:'BrowseView-1'});
    const result=await success(ui,{action:'configure',open:true});
    assert.partialDeepStrictEqual(result,{open:true,selected_row:1});
  });
  await t.test('go_to_row opens the panel and selects the requested row',async()=>{
    const ui=fixture({tableId:'BrowseView-1'});
    const result=await success(ui,{action:'go_to_row',row:2,open_detail:true});
    assert.partialDeepStrictEqual(result,{open:true,selected_row:2});
    assert.equal(result.rows.find(row=>row.name==='City').display_value,'<b>tag</b>');
  });
});

test('configures detail names from a system row when all data fields are hidden',async()=>{
  for (const [rowNoVisible,row] of [
    [true,{kind:'row_number',name:'RowNo',display_value:'1'}],
    [false,{kind:'record_number',name:'RecNo',display_value:'11'}],
  ]) {
    const ui=fixture({columns:['ID','City'],hiddenFields:['ID','City'],rowNoVisible,recNoVisible:!rowNoVisible});
    const result=await success(ui,{action:'configure',open:true,show_names:true});
    assert.partialDeepStrictEqual(result,{open:true,show_labels:true,show_names:true,field_order:[],rows:[row]});
  }
});

test('reports both visible system rows and skips hidden fields among displayed fields',async()=>{
  const ui=fixture({recNoVisible:true,hiddenFields:['City']});
  const result=await success(ui,{action:'configure',open:true});
  assert.partialDeepStrictEqual(result,{field_order:['ID','Amount'],rows:[
    {kind:'row_number',name:'RowNo',display_value:'1'},
    {kind:'record_number',name:'RecNo',display_value:'11'},
    {kind:'field',name:'ID',display_value:'1'},
    {kind:'field',name:'Amount',display_value:'1 234,50'},
  ]});
  await refusal(ui,{action:'copy_cell',column:'City',surface:'detail'},'VISUALIZER_FIELD_UNAVAILABLE');
});

test('moves fields in both surfaces, stops at boundaries and refuses unavailable fields',async()=>{
  const ui=fixture();
  await refusal(ui,{action:'configure',move_field:{column:'Amount',direction:'up'}},'TABLE_DETAIL_INVALID');
  await refusal(ui,{action:'configure',open:true,move_field:{column:'RowNo',direction:'up'}},'VISUALIZER_FIELD_UNAVAILABLE');
  await refusal(ui,{action:'configure',open:true,move_field:{column:'Hidden',direction:'up'}},'VISUALIZER_FIELD_UNAVAILABLE');
  const moved=await success(ui,{action:'configure',open:true,move_field:{column:'Amount',direction:'up',steps:3}});
  assert.deepEqual(moved.field_order,['Amount','ID','City']);
  assert.deepEqual(moved.rows.slice(1).map(row=>row.name),moved.field_order);
  assert.equal(moved.moved,true);
  const boundary=await success(ui,{action:'configure',move_field:{column:'Amount',direction:'up'}});
  assert.equal(boundary.moved,false);
  const down=await success(ui,{action:'configure',move_field:{column:'Amount',direction:'down'}});
  assert.deepEqual(down.field_order,['ID','Amount','City']);
  assert.equal(down.moved,true);
  assert.deepEqual(ui.moves.at(-1),{item:'mn.i',name:'ID'});
  assert.equal(ui.selectedDetail(),'Amount');
  const last=await success(ui,{action:'configure',move_field:{column:'Amount',direction:'down',steps:2}});
  assert.deepEqual(last.field_order,['ID','City','Amount']);
  const lastBoundary=await success(ui,{action:'configure',move_field:{column:'Amount',direction:'down'}});
  assert.equal(lastBoundary.moved,false);
  assert.deepEqual(ui.moves.map(move=>move.item),['mn.i','mn.i','mn.i','mn.i']);
});

test('goes to a one-based row and reports the new detail values',async()=>{
  const ui=fixture();
  const result=await success(ui,{action:'go_to_row',row:2,open_detail:true});
  assert.partialDeepStrictEqual(result,{selected_row:2,row_count:3,open:true});
  assert.equal(result.rows.find(row=>row.name==='City').display_value,'<b>tag</b>');
  await refusal(ui,{action:'go_to_row',row:0},'TABLE_ROW_OUT_OF_RANGE');
  await refusal(ui,{action:'go_to_row',row:4},'TABLE_ROW_OUT_OF_RANGE');
  assert.equal(ui.cancels(),0);
  const limited=fixture({limit:2});
  await refusal(limited,{action:'go_to_row',row:3},'TABLE_ROW_OUT_OF_RANGE');
  assert.equal(limited.cancels(),1);
  assert.equal(limited.modalOpen(),false);
});

test('requires a field move to reach the independent grid order',async()=>{
  const ui=fixture({syncGridMoves:false});
  await success(ui,{action:'configure',open:true});
  const result=await ui.run({action:'configure',move_field:{column:'ID',direction:'down'}});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/reason=field_order_mismatch/);
});

test('waits for detail values after RowNo changes and skips hidden RecNo cells',async()=>{
  const ui=fixture({detailLag:2});
  await success(ui,{action:'configure',open:true});
  const result=await success(ui,{action:'go_to_row',row:2});
  assert.equal(result.selected_row,2);
  assert.equal(result.rows.find(row=>row.name==='City').display_value,'<b>tag</b>');
  assert.equal(result.rows.some(row=>row.name==='RecNo'),false);
});

test('reports an unresolved panel row mismatch without exposing cell text',async()=>{
  const ui=fixture({detailLag:Infinity});
  await success(ui,{action:'configure',open:true});
  const result=await ui.run({action:'go_to_row',row:2});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.error.message,'TABLE_DETAIL_UNCONFIRMED (stage=state, reason=panel_row_mismatch)');
});

test('cancels go-to and returns to the scenario after the operation deadline expires',async()=>{
  const ui=fixture({timeoutGoTo:true});
  await refusal(ui,{action:'go_to_row',row:2},'TABLE_DETAIL_UNCONFIRMED');
  assert.equal(ui.cancels(),1);
  assert.equal(ui.modalOpen(),false);
  assert.equal(ui.onScenario(),true);
});

test('keeps detail fields in an empty table and refuses navigation and copying',async()=>{
  for (const open of [false,true]) {
    const ui=fixture({count:0});
    if (open) await success(ui,{action:'configure',open:true});
    const result=await success(ui,{action:'read'});
    assert.partialDeepStrictEqual(result,{selected_row:null,row_count:0,open,returned_to_scenario:true});
    assert.deepEqual(result.rows.slice(1).map(row=>row.display_value),open?['','','']:[]);
    assert.equal(ui.onScenario(),true);
    await refusal(ui,{action:'go_to_row',row:1},'TABLE_EMPTY');
    assert.equal(ui.onScenario(),true);
    await refusal(ui,{action:'copy_cell',column:'City'},'TABLE_EMPTY');
  }
});

test('reads cached null and empty string as distinct values',async()=>{
  const ui=fixture();
  await success(ui,{action:'go_to_row',row:3,open_detail:true});
  const {rows}=await success(ui,{action:'read'});
  assert.partialDeepStrictEqual(rows.find(row=>row.name==='City'),{display_value:'',is_null:true});
  assert.partialDeepStrictEqual(rows.find(row=>row.name==='Amount'),{display_value:'',is_null:false});
  assert.equal(rows.find(row=>row.name==='RowNo').is_null,false);
});

test('copies grid and detail text literally and distinguishes null and empty string',async()=>{
  const ui=fixture();
  const cases=[
    [{column:'Amount'},{display_text:'1 234,50',copied_text:'1 234,50',is_null:false,row_index:1}],
    [{column:'City',row:2},{display_text:'<b>tag</b>',copied_text:'<b>tag</b>',is_null:false,row_index:2}],
    [{column:'City',row:3},{display_text:'',copied_text:'',is_null:true,row_index:3}],
    [{column:'City',row:3,surface:'detail'},{display_text:'',copied_text:'',is_null:true,row_index:3}],
    [{column:'Amount',surface:'detail'},{display_text:'',copied_text:'',is_null:false,row_index:3}],
  ];
  await success(ui,{action:'configure',open:true});
  for (const [args,expected] of cases) {
    const result=await success(ui,{action:'copy_cell',...args});
    assert.partialDeepStrictEqual(result,{surface:args.surface??'grid',column:args.column,value_truncated:false,...expected});
  }
  const markers=fixture({nullMarker:true});
  assert.partialDeepStrictEqual(await success(markers,{action:'copy_cell',column:'City',row:3}),
    {display_text:'NULL',copied_text:'',is_null:true});
});

for (const [name,nativeText,displayText] of [
  ['one ASCII space',' ',''],
  ['a CRLF line break','line 1\r\nline 2','line 1\nline 2'],
]) {
  test('confirms native clipboard text for '+name,async()=>{
    const ui=fixture({firstCity:nativeText});
    const result=await success(ui,{action:'copy_cell',column:'City'});
    assert.partialDeepStrictEqual(result,{display_text:displayText,copied_text:nativeText,is_null:false});
  });
}

test('grants clipboard permissions for the prepared origin before Control+c',async()=>{
  const ui=fixture();
  const {browserTask:{origin}}=operation().prepare(
    {...identity,action:'copy_cell',column:'City'},createStudioFixture().workspaceContext);
  assert.ok(origin);
  await success(ui,{action:'copy_cell',column:'City'});
  assert.deepEqual(ui.copyEvents,[
    {permissions:['clipboard-read','clipboard-write'],options:{origin}},
    'Control+c',
  ]);
});

test('acknowledges a clipboard write error and refuses even when stale clipboard text matches',async()=>{
  const ui=fixture({clipboardDenied:true});
  const result=await ui.run({action:'copy_cell',column:'City'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.message,'TABLE_DETAIL_UNCONFIRMED (stage=clipboard, reason=clipboard_denied)');
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.clipboardAcks(),1);
  assert.equal(ui.modalOpen(),false);
  assert.equal(ui.onScenario(),true);
});

test('refuses to copy when the requested detail record did not receive selection',async()=>{
  const ui=fixture({ignoreDetailClick:true});
  await success(ui,{action:'configure',open:true});
  assert.equal(ui.selectedDetail(),'RowNo');
  const result=await ui.run({action:'copy_cell',column:'City',surface:'detail'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.match(result.error.message,/reason=detail_selection_mismatch/);
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.copyEvents.includes('Control+c'),false);
});

test('does not substitute rendered cell text when clipboard contents cannot be confirmed',async()=>{
  const ui=fixture({clipboard:false});
  const result=await ui.run({action:'copy_cell',column:'City'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.match(result.error.message,/reason=clipboard_unconfirmed/);
  assert.equal(result.cleanup_complete,true);
});

test('truncates to 512 characters and bounds both serialized copies of the receipt',async()=>{
  const columns=Array.from({length:75},(_,i)=>'Field'+i);
  const ui=fixture({columns});
  const copied=await success(ui,{action:'copy_cell',column:columns[0]});
  assert.equal(copied.display_text.length,512);
  assert.equal(copied.copied_text,copied.display_text);
  assert.equal(copied.value_truncated,true);
  const result=await ui.run({action:'configure',open:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.rows_total,76);
  assert.equal(result.output.rows_truncated,true);
  assert.ok(result.output.rows.length>1);
  assert.ok(previewWireSize(result)+Buffer.byteLength(JSON.stringify(result))<=USER_PREVIEW_WIRE_BUDGET-1000);
});
