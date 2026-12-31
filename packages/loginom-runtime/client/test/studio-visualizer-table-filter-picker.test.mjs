import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {FILTER_OPERATORS} from '../lib/filter-parameters.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('clicks the load item and exact typed option, then verifies the applied filter and rows',async()=>{
  const studio=filterFixture();
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['load','Alpha','Enter','apply']);
  assert.deepEqual(result.output.condition,{field:'Category',operator:'contains',value:'Alpha',case_sensitive:false});
  assert.equal(result.output.row_count,3);
  assert.deepEqual(result.output.rows,[['Alpha'],['alpha'],['Alpha tail']]);
  assert.equal(result.output.package_saved,false);
});

test('waits for ViewsForm before reading inventory after launching Table visualizers',async()=>{
  const studio=filterFixture({delayLaunch:true});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.returned_to_scenario,true);
  assert.deepEqual(studio.events,['load','Alpha','Enter','apply']);
});

test('reports only a safe reason when inventory fails in ViewsForm',async()=>{
  const preflight='VISUALIZER_PREFLIGHT (stage=inventory)';
  for (const [inventorySocket,message] of [
    [()=>({Status:3}),preflight+': Table port changed'],
    [()=>{throw Error('Table port changed: private diagnostic');},preflight],
  ]) {
    const studio=filterFixture({delayLaunch:true,inventorySocket});
    const result=await studio.run();
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(result.error,{code:'VISUALIZER_PREFLIGHT',message});
    assert.deepEqual(studio.events,[]);
  }
});

test('clicks both numeric bounds and verifies the inclusive interval and rows',async()=>{
  const studio=filterFixture({dataType:4,dataKind:2});
  const result=await studio.run({operator:'between',lower:2,upper:5});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['open interval','load',2,5,'interval OK','apply']);
  assert.deepEqual(result.output.condition,{field:'Quantity',operator:'between',lower:2,upper:5});
  assert.equal(result.output.row_count,4);
  assert.deepEqual(result.output.rows,[['2'],['3'],['4'],['5']]);
  assert.equal(result.output.package_saved,false);
});

test('keeps reversed interval bounds in their requested slots',async()=>{
  const studio=filterFixture({dataType:4,dataKind:2});
  const result=await studio.run({operator:'between',lower:6,upper:2});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['open interval','load',6,2,'interval OK','apply']);
  assert.deepEqual(result.output.condition,{field:'Quantity',operator:'between',lower:6,upper:2});
  assert.equal(result.output.row_count,0);
  assert.deepEqual(result.output.rows,[]);
});

test('replaces an interval with not_between and verifies the outside rows',async()=>{
  const initial={data:{Name:'Quantity',DataType:4,RelationType:8,CompareValueLowerBound:2,CompareValueUpperBound:5}};
  const studio=filterFixture({dataType:4,dataKind:2,initial:[initial]});
  const result=await studio.run({operator:'not_between',lower:3,upper:6,replace_existing:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['open interval','load',3,6,'interval OK','apply']);
  assert.deepEqual(result.output.condition,{field:'Quantity',operator:'not_between',lower:3,upper:6});
  assert.equal(result.output.row_count,3);
  assert.deepEqual(result.output.rows,[['1'],['2'],['7']]);
});

for (const [upper,options,code] of [
  [99,{},'TABLE_FILTER_VALUE_UNAVAILABLE'],
  [6,{upperEntries:['6']},'TABLE_FILTER_VALUE_UNAVAILABLE'],
  [6,{upperEntries:[6,6]},'TABLE_FILTER_VALUE_AMBIGUOUS'],
  [6,{upperTotalDelta:1},'TABLE_FILTER_LIST_UNCONFIRMED'],
]) {
  test('cancels the nested interval then BrowseFilter on '+code+' with upper '+upper,async()=>{
    const studio=filterFixture({
      dataType:4,dataKind:2,initial:[savedInterval],...options,
    });
    const result=await studio.run({operator:'between',lower:4,upper,replace_existing:true});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,code);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(studio.events,['open interval','load',4,'Escape','interval cancel','filter cancel']);
    assert.deepEqual(studio.saved(),[savedInterval]);
    assert.deepEqual(studio.values(),[1,2,7]);
  });
}

test('rechecks the first bound display after selecting the second bound',async()=>{
  const studio=filterFixture({dataType:4,dataKind:2,changedLowerDisplay:true});
  const result=await studio.run({operator:'between',lower:2,upper:5});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(studio.events,['open interval','load',2,5,'interval cancel','filter cancel']);
  assert.deepEqual(studio.saved(),[]);
});

test('refuses interval dropdowns for a continuous integer before changing the draft',async()=>{
  const studio=filterFixture({dataType:4,initial:[savedInterval]});
  const result=await studio.run({operator:'between',lower:2,upper:5,replace_existing:true});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'TABLE_FILTER_OPERATOR_UNSUPPORTED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(studio.events,[]);
  assert.deepEqual(studio.saved(),[savedInterval]);
});

test('requires permission to replace a disabled interval',async()=>{
  const studio=filterFixture({dataType:4,dataKind:2,initial:[savedInterval],initiallyEnabled:false});
  const result=await studio.run({operator:'between',lower:2,upper:5});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'TABLE_FILTER_REPLACE_REQUIRED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(studio.events,[]);
  assert.deepEqual(studio.saved(),[savedInterval]);
});

test('validates interval operands before opening Studio',async()=>{
  const studio=filterFixture({dataType:4,dataKind:2});
  for (const operands of [
    {lower:2},{lower:'2',upper:5},{lower:2.5,upper:5},
    {lower:0,upper:Number.MAX_SAFE_INTEGER+1},{lower:2,upper:5,value:'2'},
    {lower:2,upper:5,case_sensitive:true},
  ]) {
    await assert.rejects(studio.run({operator:'between',...operands}),/Invalid parameters|Interval requires|Filter integer/);
  }
  assert.deepEqual(studio.events,[]);
});

test('does not confirm safe cancellation if the original result rows changed',async()=>{
  const studio=filterFixture({changeRowsOnCancel:true});
  const result=await studio.run({value:'Missing'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.deepEqual(studio.events,['load','Escape']);
});

test('selects Beta from the dropdown for a comparison operator',async()=>{
  const studio=filterFixture();
  const result=await studio.run({operator:'<',value:'Beta'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['load','Beta','Enter','apply']);
  assert.deepEqual(result.output.rows,[['Alpha'],['alpha'],['Alpha tail']]);
});

test('waits for the reopened filter to read back the applied condition',async()=>{
  const studio=filterFixture({delayedReadback:true});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['load','Alpha','Enter','apply']);
  assert.equal(result.output.condition.value,'Alpha');
});

test('requires explicit replacement of saved conditions even when the filter is disabled',async()=>{
  const studio=filterFixture({initial:[savedCondition],initiallyEnabled:false});
  const result=await studio.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'TABLE_FILTER_REPLACE_REQUIRED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(studio.events,[]);
  assert.deepEqual(studio.saved(),[savedCondition]);
});

test('replaces the full filter only with explicit permission',async()=>{
  const studio=filterFixture({initial:[savedCondition]});
  const result=await studio.run({replace_existing:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(studio.events,['load','Alpha','Enter','apply']);
  assert.equal(studio.saved().length,1);
  assert.equal(studio.saved()[0].data.CompareValue,'Alpha');
});

for (const [options,value,code] of [
  [{},'Missing','TABLE_FILTER_VALUE_UNAVAILABLE'],
  [{entries:[123]},'123','TABLE_FILTER_VALUE_UNAVAILABLE'],
  [{entries:['Alpha','Alpha']},'Alpha','TABLE_FILTER_VALUE_AMBIGUOUS'],
  [{extraTotal:1},'Alpha','TABLE_FILTER_LIST_UNCONFIRMED'],
]) {
  test('cancels replacement and preserves the original filter on '+code+' for '+JSON.stringify(value),async()=>{
    const studio=filterFixture({initial:[savedCondition],...options});
    const result=await studio.run({value,replace_existing:true});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,code);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(studio.events,['load','Escape']);
    assert.deepEqual(studio.saved(),[savedCondition]);
  });
}

test('leaves a picker with foreign ownership alone',async()=>{
  const studio=filterFixture({foreignPicker:true});
  const result=await studio.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,false);
  assert.deepEqual(studio.events,[]);
});

test('refuses a continuous integer field before editing the filter',async()=>{
  const studio=filterFixture({dataType:4});
  const result=await studio.run({value:'2',operator:'<'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'TABLE_FILTER_OPERATOR_UNSUPPORTED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(studio.events,[]);
});

const savedInterval={data:{
  Name:'Quantity',DataType:4,RelationType:9,CompareValueLowerBound:3,CompareValueUpperBound:6,
}};

const savedCondition={data:{Name:'Category',DataType:5,RelationType:0,CompareValue:'Beta',CaseSensitive:true}};

function filterFixture({
  initial=[], initiallyEnabled=initial.length>0, entries=['Beta','Alpha','alpha','Alpha tail'],
  extraTotal=0, foreignPicker=false, changeRowsOnCancel=false, dataType=5, dataKind=1, delayedReadback=false,
  upperEntries, upperTotalDelta=0, changedLowerDisplay=false, delayLaunch=false, inventorySocket,
}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,workspaceContext,makeStore}=ui;
  const prefix='MF;TF-1', nodeTid=prefix+';Graph;Source', viewsTid=prefix+';ViewsForm';
  const port='11111111-1111-1111-1111-111111111111', view='22222222-2222-2222-2222-222222222222';
  const modalTid='MF;ModalWindow_BrowseFilter';
  let serial=0, elapsed=0, operation=0;
  const events=[];
  const add=(parent,tid,{ext,click,tag='div',className,text,attrs}={})=>{
    const el=ui.addElement(parent,tag,{tid,ext,className,text,attrs});
    el.rect={x:20+serial++%30*35,y:80+Math.floor(serial/30)*40,width:30,height:30};
    el.click=click;
    return el;
  };
  const dom=el=>({el:{dom:el}});
  const graph=add(document.body,prefix+';ModelForm;cmpDiagram');
  const drawing=add(graph,nodeTid);
  const scenario=controller.FController;
  let pendingLaunch;
  const settleLaunch=()=>{
    const launch=pendingLaunch;
    pendingLaunch=undefined;
    launch?.();
  };
  const node={FGuid:'source',FCell:{},data:{
    get Status() {
      return pendingLaunch?Promise.resolve().then(()=>{settleLaunch();return 4;}):4;
    },
  }};
  const socket={Status:3};
  const output={FGuid:port,parent:node,FCell:{parent:node.FCell},FType:1,data:{
    get Socket() {
      return inventorySocket && controller.FController===views && !views.FActiveViewGuid
        ?inventorySocket():socket;
    },
  }};
  node.FPorts=[{FCollection:[output]}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:cell=>
    cell===node.FCell?nodeTid:cell===output.FCell?nodeTid+';Output_Data-0':null},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],
      view:{getState:()=>({shape:{node:drawing}})}}};
  workflow.FCustomForm=scenario;
  const root=add(document.body,viewsTid);
  const panel=dom(add(root,viewsTid+';cntPorts;'+port));
  const table=add(root,viewsTid+';BrowseView');
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  let saved=structuredClone(initial), enabled=initiallyEnabled;
  const interval=dataType===4;
  const name=interval?'Quantity':'Category';
  const tableValues=interval?[1,2,3,4,5,6,7]:['Beta','Alpha','alpha','Alpha tail'];
  const filterValues=({RelationType,CompareValue,CompareValueLowerBound:lower,CompareValueUpperBound:upper})=>{
    if (RelationType===8) return tableValues.filter(value=>value>=lower && value<=upper);
    if (RelationType===9) return tableValues.filter(value=>value<lower || value>upper);
    const query=CompareValue.toLowerCase();
    return tableValues.filter(value=>RelationType===12
      ?value.toLowerCase().includes(query):value.toLowerCase()<query);
  };
  let values=enabled && interval?filterValues(saved[0].data):tableValues;
  const proxy={FPageIndex:0,FPageSize:10,FTotalRowCount:values.length,FViewDataInvalid:false,FRequiredPrepareViewData:false};
  const dataStore={totalCount:values.length,isLoading:()=>false,getAt:i=>({data:{
    $RowIndex:i,[name]:{ValueText:values[i]},
  }})};
  const base=Object.assign(new BrowseView(),{
    FStatus:4,FView:dom(table),FBrowseViewDataSourceController:{FDataStore:dataStore},
    FBrowseViewDataProxyController:proxy,FBrowseViewColumnsController:{FColumnNames:[name]},
    FBrowseViewSortingController:{FSortingStore:makeStore([]),FLocaleAware:true,FBufferWhole:false},
    FBrowseViewFilterController:{GetEnable:()=>enabled,FFilterColumns:{get_Count:()=>saved.length}},
    Items:{grdData:{normalGrid:{headerCt:{getGridColumns:()=>[{dataIndex:name,text:name}]}}}},
  });
  const card={PortPanel:panel,Vendor:new BrowseViewVendor(),BaseView:base};
  const views=Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FPortList:{[port]:{Type:0,Panel:panel}},
    FViewDescList:{[view]:card},FCardsContextMenu:{},Items:{pnlVendors:dom(add(root,viewsTid+';vendors'))},
  });
  const openTable=()=>{
    views.FActiveViewGuid=view;
    root.appendChild(table);
  };
  const openViews=()=>{
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:'source',FModelNode:node.data};
  };
  card.ViewerCard={FView:dom(add(panel.el.dom,viewsTid+';ViewerCard',{click:openTable}))};
  add(graph,nodeTid+';Visualizers',{click:()=>{pendingLaunch=openViews;}});
  if (delayLaunch) {
    root.remove();
    table.remove();
  } else {
    openViews();
    openTable();
  }
  const crumb='MF;SourceBreadcrumb';
  add(document.body,crumb,{ext:{_node:{data:{node:workflow}}},click:()=>{
    root.remove();
    document.body.appendChild(graph);
    controller.FController=scenario;
    controller.Node.data.node=workflow;
  }});
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path=[{tid:crumb}];

  let draft=[], draftEnabled, modal, range, picker, combo, settled=false, finishReadback;
  const storedRow=(name,relation,value)=>({data:{
    Name:name,DataType:dataType,RelationType:relation,CompareValue:value,CaseSensitive:false,
  }});
  const fields=[{data:{Name:name,Value:name,DisplayText:name,DataType:dataType,DataKind:dataKind}}];
  const columns=['colField','colRelationType','colValue','colCaseSensitive'].map(itemId=>({itemId}));

  function valueCombo(root,tid,options,{ready=false,totalDelta=extraTotal,onSelect}={}) {
    let ownPicker;
    const host=add(root,tid,{ext:{getPicker:()=>ownPicker && globals.Ext.getCmp(ownPicker.id)}});
    const control=globals.Ext.getCmp(host.id);
    const input=add(host,null,{tag:'input'});
    let selected;
    input.value='';
    control.inputEl={dom:input};
    control.getValue=()=>selected;
    control.setValue=()=>assert.fail('The filter operand must be selected by a real click');
    control.fireEvent=()=>assert.fail('Do not synthesize selection events for the operand');
    const openList=loaded=>{
      picker?.remove();
      const rows=(loaded?options.map(Value=>({Value,DisplayText:String(Value)})):[
        {Value:null,DisplayText:''},
      ]).map(data=>({data}));
      const listStore=makeStore(rows,{totalCount:loaded?rows.length+totalDelta:0});
      const nodes=new Map();
      picker=ownPicker=add(document.body,tid+';boundlist',{ext:{
        pickerField:foreignPicker?{}:control,getStore:()=>listStore,getNode:record=>nodes.get(record),
      }});
      for (const record of rows) nodes.set(record,add(picker,null,{
        tag:'li',attrs:{role:'option'},text:loaded?record.data.DisplayText:'Получить список',
        click:()=>{
          if (!loaded) {
            events.push('load');
            openList(true);
          } else {
            selected=record.data.Value;
            events.push(selected);
            input.value=record.data.DisplayText;
            picker.remove();
            onSelect?.();
          }
        },
      }));
    };
    add(host,tid+';trg_picker',{click:()=>openList(ready)});
    return control;
  }

  function openInterval(record) {
    events.push('open interval');
    const tid='MF;ModalWindow_BetweenValuesEditor-2';
    range=add(document.body,tid,{className:'x-window',ext:{}});
    const lower=valueCombo(range,tid+';edtMinValue;ValueContainer;cbx',tableValues);
    const upper=valueCombo(range,tid+';edtMaxValue;ValueContainer;cbx',upperEntries??tableValues,{
      ready:true,totalDelta:upperTotalDelta,
      onSelect:()=>{if (changedLowerDisplay) lower.inputEl.dom.value='changed';},
    });
    add(range,tid+';btnApply',{ext:{},click:()=>{
      assert.equal(picker?.isConnected??false,false);
      assert.equal(typeof lower.getValue(),'number');
      assert.equal(typeof upper.getValue(),'number');
      assert.equal(lower.inputEl.dom.value,String(lower.getValue()));
      assert.equal(upper.inputEl.dom.value,String(upper.getValue()));
      record.data.CompareValueLowerBound=lower.getValue();
      record.data.CompareValueUpperBound=upper.getValue();
      events.push('interval OK');
      range.remove();
    }});
    add(range,tid+';btnCancel',{ext:{},click:()=>{
      assert.equal(picker?.isConnected??false,false);
      events.push('interval cancel');
      range.remove();
    }});
  }

  const plugin={
    startEdit(record,column) {
      this.editing=true;
      this.context={record,column};
      if (column.itemId==='colValue') {
        const tid=modalTid+';BrowseFilter;colValue_'+name+';PropTriggerEditor';
        const editor=add(modal,tid);
        this.field=dom(editor);
        if ([8,9].includes(record.data.RelationType)) {
          add(editor,tid+';pickerfield;trg_picker',{click:()=>openInterval(record)});
        } else {
          combo=valueCombo(editor,tid+';VariantPropEdit;ValueContainer;cbx',entries);
        }
      } else {
        const field=column.itemId==='colField';
        const choices=field?fields:Object.values(FILTER_OPERATORS).map(({code:Value})=>({data:{Value}}));
        this.field={
          isXType:type=>type==='combobox',valueField:'Value',setValue:()=>{},
          getStore:()=>({findRecord:(key,value)=>choices.find(item=>item.data[key]===value)}),
          fireEvent:(event,_combo,choice)=>{
            assert.equal(event,'select');
            if (field) Object.assign(record.data,{Name:choice.data.Value,DataType:choice.data.DataType});
            else record.data.RelationType=choice.data.Value;
          },
          down:()=>({setValue:value=>{record.data.CaseSensitive=value;}}),
        };
      }
    },
    getActiveEditor(){return {field:this.field};},
    completeEdit(){this.editing=false;},
  };
  add(table,viewsTid+';BrowseView;btnDataGridFilter',{ext:{},click:()=>{
    draft=saved.map(row=>({data:{...row.data}}));
    draftEnabled=enabled;
    range=undefined;
    if (delayedReadback && events.includes('apply') && !settled) {
      draft[0].data.CompareValue='Beta';
      finishReadback=()=>{
        draft[0].data.CompareValue=saved[0].data.CompareValue;
        settled=true;
      };
    }
    const filter={
      FColumnInfoStore:makeStore(fields),FCellEditing:plugin,GetEnable:()=>draftEnabled,
      FFilterItemsStore:{getRange:()=>draft,getCount:()=>draft.length},
    };
    modal=add(document.body,modalTid,{className:'x-window',ext:{Controller:{FModalWindowContent:filter}}});
    const rows=new Map();
    const grid=add(modal,modalTid+';BrowseFilter',{ext:{
      getColumnManager:()=>({getColumns:()=>columns}),getView:()=>({getNode:row=>rows.get(row)}),
    }});
    for (const row of draft) {
      const rowEl=add(grid,null);
      rows.set(row,rowEl);
      const cell=add(rowEl,null,{tag:'td',attrs:{'data-columnid':'colDelete'}});
      add(cell,null,{className:'x-action-col-icon',click:()=>{
        draft=draft.filter(item=>item!==row);
        rowEl.remove();
      }});
    }
    add(grid,modalTid+';BrowseFilter;btnAdd',{ext:{},click:()=>draft.push(storedRow('',4,null))});
    add(grid,modalTid+';BrowseFilter;chkEnableFilter;DisplayEl',{click:()=>{draftEnabled=!draftEnabled;}});
    add(modal,modalTid+';btnCancel',{ext:{},click:()=>{
      assert.equal(picker?.isConnected??false,false);
      assert.equal(range?.isConnected??false,false);
      if (range) events.push('filter cancel');
      plugin.editing=false;
      if (changeRowsOnCancel) values=['Changed',...values.slice(1)];
      modal.remove();
    }});
    add(modal,modalTid+';btnApply',{ext:{},click:()=>{
      events.push('apply');
      enabled=draftEnabled;
      saved=draft;
      values=filterValues(saved[0].data);
      proxy.FTotalRowCount=dataStore.totalCount=values.length;
      modal.remove();
    }});
  }});
  const page={
    evaluate:async code=>{
      let result;
      try { result=structuredClone(await runInNewContext(code,globals)); }
      catch (error) { throw Error('page.evaluate: '+error.stack); }
      if (code.includes('"saved":true') && finishReadback) {
        finishReadback();
        finishReadback=undefined;
      }
      return result;
    },
    mouse:{click:async(x,y)=>document.elementFromPoint(x,y).click?.()},
    keyboard:{press:async key=>{
      events.push(key);
      if (key==='Escape') picker?.remove();
      if (key==='Enter') {
        plugin.context.record.data.CompareValue=combo.getValue();
        plugin.field.el.dom.remove();
        plugin.completeEdit();
      }
    }},
    waitForTimeout:async ms=>{
      if (pendingLaunch) settleLaunch();
      else elapsed+=ms*100;
    },
  };
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,
    pinned:{actions:new Map(),selectors:new Map()},execute:code=>{
      elapsed=0;
      class PollClock extends Date {static now(){return Date.now()+elapsed;}}
      return runInNewContext(code,{Date:PollClock})(page);
    }});
  return {events, saved:()=>saved, values:()=>values, run:(args={})=>{
    const op=findStudioOp('dock_visualizer_table_filter_picker');
    assert.ok(op,'Table filter picker must be registered in Dock');
    return runtime.runStudioOp(op,{
      operation_id:'filter-picker-'+ ++operation,document_id:'doc-1',workflow_id:'wf-1',node_id:'source',
      output_port:'Output_Data-0',view_guid:view,field:name,...(interval?{}:{operator:'contains',value:'Alpha'}),...args,
    });
  }};
}
