import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import fs,{lstatSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync,mkdirSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {basename,dirname,join,resolve} from 'node:path';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const identity={
  operation_id:'layout-test',document_id:'doc-1',workflow_id:'wf-1',
  node_id:'00000000-0000-4000-8000-000000000001',output_port:'Output_Data-0',
};
const operation=()=>findStudioOp('dock_visualizer_table_layout');

test('Dock admits a read of an existing Table in the prepared writable scenario',()=>{
  const op=operation();
  assert.ok(op);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,['read','columns','format','export']);
  const descriptionBytes=Buffer.byteLength(op.tool.description);
  assert.ok(descriptionBytes>500 && descriptionBytes<=3026,`description ${descriptionBytes} B`);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<=4096);
  const {parameters}=op.prepare({...identity,action:'read'},createStudioFixture().workspaceContext);
  assert.equal(parameters.return_to_scenario,true);
});


function tableFixture({warning=false,bytes,beforeStage,stagedBytes,rejectWidth,rejectSample,asyncSample=false,
  disableSample=false,mutateOnCancel=false,decimalSeparator=',',columnCount=0,staleFormatStr='',
  recalculateWidthOnShow=false,nestedDisabledMask=false,nestedMaskClass='x-mask x-border-box',nestedMaskText='',
  stallEnsureVisible=false,modalStaysOpenOnApply=false,ignoreWidthApply=false,
  disconnect=false,onRecord,artifacts,dateMaskClass='x-mask x-border-box',delayLaunch=false}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,components,workspaceContext}=ui;
  globals.Ext={...globals.Ext,util:{...globals.Ext?.util,Format:{decimalSeparator}}};
  if (artifacts) workspaceContext.studioWorkspace.metadata.artifacts=artifacts;
  const scenario=controller.FController, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', tableTid=viewsTid+';BrowseView';
  const modalTid='MF;ModalWindow_BrowseFormat', editorTid=modalTid+';BrowseFormat';
  const port='11111111-1111-4111-8111-111111111111', view='22222222-2222-4222-8222-222222222222';
  let serial=0, seq=0, elapsed=0, modal, notice, staged, deleted=0, applies=0, cancels=0;
  let exportFormat, resolveDownload;
  const clicks=[], testedMasks=[];
  const tagged=(parent,tid,click,ext=null,className='')=>{
    const el=ui.addElement(parent,'div',{tid,ext,className});
    el.rect={x:20+serial++*28,y:80,width:24,height:24};
    el.click=click??(()=>{});
    return el;
  };
  const dom=el=>({el:{dom:el}});
  const graph=tagged(document.body,prefix+';ModelForm;cmpDiagram');
  const drawing=tagged(graph,nodeTid);
  let pendingLaunch, transientMask, waits=0;
  const settleLaunch=()=>{
    const launch=pendingLaunch;
    pendingLaunch=null;
    launch?.();
  };
  const node={FGuid:identity.node_id,FCell:{},data:{
    get Status() {
      return pendingLaunch?Promise.resolve().then(()=>{settleLaunch();return 4;}):4;
    },
  }};
  const output={FGuid:port,parent:node,FCell:{parent:node.FCell},FType:1,data:{Socket:{Status:3}}};
  node.FPorts=[{FCollection:[output]}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:()=>nodeTid+';Output_Data-0'},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],view:{getState:()=>({shape:{node:drawing}})}}};
  const root=tagged(document.body,viewsTid);
  const table=tagged(root,tableTid);
  const portRoot=tagged(root,viewsTid+';cntPorts;'+port), panel=dom(portRoot);
  root.remove();
  table.remove();
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  const source=columnCount>0
    ?Array.from({length:columnCount},(_,i)=>[`Column_${String(i).padStart(3,'0')}`,`Column ${i} label`,3])
    :[['ID','Source ID',4],['Amount','Precise amount',3],['Event','Event date',2],
      ['City','City name',5],['Active','Is active',1]];
  let rows=source.map(([Name,DisplayName,DataType],Index)=>({
    Name,DisplayName,DataType,Index,SourceColumnIndex:Index,InGrid:true,Locked:false,Width:0,
    AutoWidth:75,UseCustomFormat:false,DisplayFormat:'',
  }));
  const reindex=data=>[...data.filter(row=>row.Locked),...data.filter(row=>!row.Locked)]
    .map((row,Index)=>({...row,Index}));
  function record(data) {
    return {data,set:(key,value)=>typeof key==='string'?data[key]=value:Object.assign(data,key)};
  }
  const store=getRows=>({
    isLoaded:()=>true,getCount:()=>getRows().length,getData:()=>({items:getRows()}),getRange:getRows,
  });
  const base=Object.assign(new BrowseView(),{FStatus:4,FView:dom(table),
    ViewColumnsStore:store(()=>rows.map(record)),Items:{}});
  const card={PortPanel:panel,Vendor:new BrowseViewVendor(),BaseView:base};
  const views=Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FPortList:{[port]:{Type:0,Panel:panel}},
    FViewDescList:{[view]:card},FCardsContextMenu:{},Items:{pnlVendors:dom(tagged(root,viewsTid+';vendors'))},
  });
  card.ViewerCard={FView:dom(tagged(portRoot,viewsTid+';ViewerCard',()=>{
    views.FActiveViewGuid=view;
    root.appendChild(table);
  }))};
  const openViews=()=>{
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:identity.node_id,FModelNode:node.data};
  };
  tagged(graph,nodeTid+';Visualizers',()=>{
    if (delayLaunch) pendingLaunch=openViews;
    else openViews();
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
  const flags={btnShowRowNo:true,btnShowRecNo:false,btnDataGridDataTypeIcon:true,
    btnHeaderWordWrap:false,btnDataGridShowNulls:false};
  for (const [id,pressed] of Object.entries(flags)) {
    const isDisabled=()=>id==='btnShowRowNo' && !flags.btnShowRecNo || id==='btnShowRecNo' && !flags.btnShowRowNo;
    const el=tagged(table,tableTid+';'+id,()=>{
      assert.equal(isDisabled(),false);
      flags[id] = cmp.pressed = !cmp.pressed;
      clicks.push(id);
    },{pressed,isDisabled});
    const cmp=components.get(el.id);
  }
  // Header actions use different menu items depending on which side owns the column.
  function grid(locked) {
    let menu, item;
    return {headerCt:{
      getGridColumns:()=>rows.filter(row=>row.Locked===locked && row.InGrid)
        .map(row=>({dataIndex:row.Name,el:{dom:table}})),
      showMenuBy(_event,_el,col) {
        const row=rows.find(row=>row.Name===col.dataIndex);
        menu=tagged(document.body,'header-menu',null,null,'x-menu');
        item=tagged(menu,'menu;'+(locked?'unlockItem':'lockItem'),()=>{
          row.Locked=!locked;
          rows=reindex(rows);
          menu.remove();
        },{disabled:!locked && rows.filter(r=>r.InGrid && !r.Locked).length<=1});
      },
      getMenu:()=>({hide:()=>menu.remove(),getComponent:()=>components.get(item.id)}),
    }};
  }
  base.Items.grdData={lockedGrid:grid(true),normalGrid:grid(false)};
  function openFormat() {
    const draft=rows.map(data=>record({...data}));
    let selected=draft[0];
    const values={edtWidth:0,chb:false,cbFormatStr:false,edtFormatStr:'',
      edtDecimalDigit:0,cbThousand:false,edtCurrency:'',cbScientific:false,
      edtSampleSource:'1234,5678',edtSampleResult:''};
    let preset, formatEdited=false, evaluatedSample='1234,5678';
    const mask=()=>{
      if (!formatEdited || values.cbFormatStr) return values.edtFormatStr;
      if (selected.data.DataType===2) return preset?.data.Format??'';
      const integer=values.cbThousand?'#,##0':'0';
      const decimals=values.edtDecimalDigit?'.'+'0'.repeat(values.edtDecimalDigit):'';
      const exponent=values.cbScientific?'E+00':'';
      const currency=values.edtCurrency?' "'+values.edtCurrency+'"':'';
      return integer+decimals+exponent+currency;
    };
    const flush=()=>selected.set({
      Width:values.edtWidth,AutoWidth:values.edtWidth||75,UseCustomFormat:false,
      DisplayFormat:values.chb?mask():selected.data.DisplayFormat,
    });
    const load=()=>{
      values.edtWidth=selected.data.Width;
      values.edtFormatStr=selected.data.DisplayFormat || staleFormatStr;
      values.chb=Boolean(selected.data.DisplayFormat);
      formatEdited=false;
    };
    load();
    const sel={select(rec){flush();selected=rec;load();},getSelection:()=>[selected]};
    const gridView={getNode(rec){
      if (stallEnsureVisible && rec.data.Name==='City') return null;
      const tr=ui.addElement(modal,'div');
      const td=ui.addElement(tr,'td',{attrs:{'data-columnid':'colInAll'}});
      const icon=ui.addElement(td,'span',{className:'x-action-col-icon'});
      icon.click=()=>{rec.data.InGrid=!rec.data.InGrid;};
      return tr;
    }};
    const fieldStore={...store(()=>draft),beginUpdate(){},endUpdate(){}};
    const panelCtrl={GridUpdateContext(cb){flush();cb();load();}};
    if (asyncSample) {
      panelCtrl.TestDisplayFormat=async m=>{
        testedMasks.push(m);
        await Promise.resolve();
        if (values.edtSampleSource==='throw') throw Error('sample rejected');
        if (values.edtSampleSource==='empty') {
          evaluatedSample='';
          return;
        }
        evaluatedSample=m?`${values.edtSampleSource}@${m}`:String(values.edtSampleSource);
      };
    }
    const ctrl={FFormatPanelController:panelCtrl,
      RestoreFieldOrderHandler:()=>draft.sort((a,b)=>a.data.SourceColumnIndex-b.data.SourceColumnIndex),
      async MoveSelectedRecords(selection, direction) {
        assert.ok(Array.isArray(selection));
        await Promise.resolve();
        for (const record of selection) {
          const index=draft.indexOf(record);
          draft.splice(index,1);
          draft.splice(index+direction,0,record);
        }
      },
      ShowAllFieldsHandler() {
        const show=draft.some(row=>!row.data.InGrid);
        for (const row of draft) row.data.InGrid=show;
      },
      ResetWidthsHandler:()=>{ draft.forEach(row=>row.set({AutoWidth:75,Width:0})); load(); },
      ResetFormatsHandler:()=>{ draft.forEach(row=>row.set({UseCustomFormat:false,DisplayFormat:''})); load(); },
    };
    modal=tagged(document.body,modalTid,null,{Controller:{FModalWindowContent:ctrl}},'x-window');
    if (nestedDisabledMask && selected.data.DisplayFormat) {
      const disabled=ui.addElement(modal,'div',{className:'x-item-disabled'});
      const body=ui.addElement(disabled,'div',{className:'x-panel-body'});
      const mask=tagged(body,'nested-disabled-mask',null,null,nestedMaskClass);
      mask.textContent=nestedMaskText;
    }
    tagged(modal,editorTid+';grdFields',null,{
      getStore:()=>fieldStore,getSelectionModel:()=>sel,getView:()=>gridView,
      ...(stallEnsureVisible?{ensureVisible(){}}:{}),
    });
    const panelTid=editorTid+';BrowseFormatPanel';
    let dateGrid, dateMask;
    for (const id of Object.keys(values)) {
      tagged(modal,panelTid+(id==='chb'?';cntFormat;cnt-1;':';')+id,null,{
        getValue:()=>id==='edtSampleResult'?(asyncSample?evaluatedSample:'sample '+selected.data.Name)
          :id==='edtFormatStr'?mask():values[id],
        isDisabled:()=>id==='edtSampleSource' && disableSample,
        isValid:()=>id==='edtWidth'?values[id]!==rejectWidth
          :id==='edtSampleSource'?values[id]!==rejectSample && values[id]!==''
            :id!=='edtFormatStr' || values[id]!=='0;0;0;0;0',
        setValue(next) {
          values[id]=next;
          if (id!=='edtWidth' && id!=='edtSampleSource') formatEdited=true;
          if (id==='cbFormatStr' && selected.data.DataType===2) {
            dateGrid.setAttribute('class',next?'x-item-disabled':'');
            dateMask?.remove();
            if (next) dateMask=tagged(dateGrid,'date-mask',null,null,dateMaskClass);
          }
        },
      });
    }
    const dates=['DD/MM/YYYY','HH:NN:SS'].map(Format=>record({Format}));
    dateGrid=tagged(modal,panelTid+';grdDateFormat',null,{
      getStore:()=>store(()=>dates),
      getSelectionModel:()=>({select(rec){preset=rec;},getSelection:()=>preset?[preset]:[]}),
    });
    tagged(modal,modalTid+';btnApply',()=>{
      applies++;
      if (modalStaysOpenOnApply) return;
      flush();
      const wasHidden=new Map(rows.map(row=>[row.Name,!row.InGrid]));
      const previousWidth=new Map(rows.map(row=>[row.Name,row.Width]));
      rows=reindex(draft.map(({data})=>{
        const next=ignoreWidthApply?{...data,Width:previousWidth.get(data.Name)}:data;
        return recalculateWidthOnShow && wasHidden.get(next.Name) && next.InGrid && !(next.Width>0)
          ?{...next,Width:84}:next;
      }));
      modal.remove();
    },{});
    tagged(modal,modalTid+';btnCancel',()=>{
      cancels++;
      if (mutateOnCancel) rows=rows.map(row=>row.Name==='Amount'?{...row,Width:123,AutoWidth:false}:row);
      modal.remove();
    },{});
  }
  tagged(table,tableTid+';btnDataGridFormat',openFormat,{});
  function dispatchDownload() {
    const data=bytes??(exportFormat==='html'?Buffer.from('\uFEFF <!DOCTYPE html><html></html>')
      :Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from('[Content_Types].xml')]));
    resolveDownload({
      createReadStream:async()=>Readable.from([...data].map(byte=>Buffer.of(byte))),
      saveAs:async file=>{beforeStage?.();staged=file;writeFileSync(file,stagedBytes??data);},
      delete:async()=>{deleted++;},
    });
  }
  let menu;
  tagged(table,tableTid+';btnExport',null,{
    getMenu:()=>dom(menu),showMenu() {
      menu=tagged(document.body,tableTid+';btnExport;mn',null,null,'x-menu');
      for (const format of ['xlsx','html']) {
        tagged(menu,tableTid+';btnExport;'+(format==='xlsx'?'mn.ch':'mn.ch-1'),()=>{
          menu.remove();
          exportFormat=format;
          if (!warning) return dispatchDownload();
          notice=tagged(document.body,'msgbox',null,null,'x-window');
          notice.setAttribute('role','alertdialog');
          notice.textContent='Экспорт больше 100 МБ. Продолжить?';
          tagged(notice,'msgbox;tlb;yes',()=>{notice.remove();dispatchDownload();},{});
          tagged(notice,'msgbox;tlb;no',()=>notice.remove(),{});
        },{});
      }
    },
  });
  const page={
    evaluate:async code=>structuredClone(await runInNewContext(code,globals)),
    mouse:{click:async(x,y)=>document.elementFromPoint(x,y).click?.()},
    waitForEvent:()=>new Promise(resolve=>{resolveDownload=resolve;}),
    waitForTimeout:async ms=>{
      waits++;
      if (pendingLaunch) settleLaunch();
      else if (transientMask) {
        transientMask.remove();
        transientMask=null;
      }
      else elapsed+=ms*150;
    },
  };
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,onRecord,
    pinned:{actions:new Map(),selectors:new Map()},execute:async code=>{
      elapsed=0;
      class PollClock extends Date { static now(){return Date.now()+elapsed;} }
      // Match the Playwright VM: no process, Buffer or Node module loader.
      const result=await runInNewContext(code,{Date:PollClock})(page);
      if (disconnect && result.phase==='downloaded') {
        disconnect=false;
        throw Error('test transport disconnected');
      }
      return result;
    }});
  return {runtime,clicks,testedMasks,applies:()=>applies,cancels:()=>cancels,staged:()=>staged,deleted:()=>deleted,
    modals:()=>document.querySelectorAll('.x-window').length,
    openTable({foreign=false,masked=false}={}) {
      // Another Dock tool can open this card without setting prepare.tableTarget.
      openViews();
      card.ViewerCard.FView.el.dom.click();
      if (foreign) controller.Node.data.node.ParentNode={};
      if (masked) {
        table.setAttribute('class','bg-mask-message');
        transientMask=tagged(document.body,'transition-mask',null,null,'x-mask');
      }
    },
    tableOpen:()=>controller.FController===views && views.FActiveViewGuid===view,
    waits:()=>waits,
    run:args=>runtime.runStudioOp(operation(),{...identity,operation_id:'layout-'+ ++seq,...args})};
}

test('reads exact names and labels through the Dock action runtime',async()=>{
  const result=await tableFixture().run({action:'read'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.flags,{
    show_row_number:true,show_record_number:false,show_type_icons:true,header_word_wrap:false,show_nulls:false,
  });
  assert.equal(result.output.columns_total,5);
  assert.deepEqual(result.output.columns[1],{name:'Amount',label:'Precise amount',data_type:3,visible:true,
    pinned:false,order_index:1,width:null,auto_width:true,use_custom_format:false,display_format:null});
  assert.equal(result.output.package_saved,false);
});

test('waits for ViewsForm before reading inventory when reopening a Table',async()=>{
  const ui=tableFixture({delayLaunch:true});
  for (let attempt=0;attempt<2;attempt++) {
    const result=await ui.run({action:'read',return_to_scenario:true});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.returned_to_scenario,true);
  }
});

test('formats a Table after navigating back from ViewsForm left by another tool',async()=>{
  for (const return_to_scenario of [false,true]) {
    const ui=tableFixture();
    ui.openTable({masked:!return_to_scenario});
    const result=await ui.run({action:'format',format:{columns:[{column:'Amount',width:175}]},return_to_scenario});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.columns.find(row=>row.name==='Amount').width,175);
    assert.equal(result.output.returned_to_scenario,return_to_scenario);
    assert.equal(ui.tableOpen(),!return_to_scenario);
    assert.equal(ui.waits(),return_to_scenario?0:1);
  }
});

test('refuses a ViewsForm outside the prepared scenario without waiting or applying Format',async()=>{
  const ui=tableFixture();
  ui.openTable({foreign:true});
  const result=await ui.run({action:'format',format:{columns:[{column:'Amount',width:175}]}});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_SCENARIO_REQUIRED');
  assert.equal(ui.tableOpen(),true);
  assert.equal(ui.waits(),0);
  assert.equal(ui.applies(),0);
});

test('applies layout, refuses invalid visibility and numbering before clicks, and restores columns',async()=>{
  const f=tableFixture();
  const refused=await f.run({action:'columns',columns:{show_row_number:false,hide:['City']}});
  assert.equal(refused.error?.code,'TABLE_LAYOUT_INVALID');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(f.clicks,[]);
  assert.equal(f.applies(),0);
  const hide=['ID','Amount','Event','City','Active'];
  for (const columns of [{pin:hide},{hide:['Amount','Event','City','Active'],pin:['ID']}]) {
    const invalid=await f.run({action:'columns',columns});
    assert.equal(invalid.error?.code,'TABLE_LAYOUT_INVALID');
    assert.equal(invalid.effect_possible,false);
  }
  await assert.rejects(f.run({action:'columns',columns:{hide,pin:['ID']}}),/TABLE_LAYOUT_INVALID/);
  assert.deepEqual(f.clicks,[]);
  assert.equal(f.applies(),0);
  await assert.rejects(f.run({action:'columns',columns:{hide:['City'],pin:['City']}}),/TABLE_LAYOUT_INVALID/);
  const order=['Amount','ID','City','Event','Active'];
  const result=await f.run({action:'columns',columns:{
    hide:['City'],pin:['Amount'],order:['ID','Amount','City','Event','Active'],show_row_number:false,show_record_number:true,
    show_type_icons:false,header_word_wrap:true,show_nulls:true,
  }});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.clicks.slice(0,2),['btnShowRecNo','btnHeaderWordWrap']);
  assert.ok(f.clicks.indexOf('btnShowRowNo')>f.clicks.indexOf('btnShowRecNo'));
  assert.deepEqual(result.output.columns.map(row=>row.name),order);
  assert.equal(result.output.columns.find(row=>row.name==='City').visible,false);
  assert.equal(result.output.columns[0].pinned,true);
  assert.equal(result.output.package_saved,false);
  const shown=await f.run({action:'columns',columns:{show:['City'],unpin:['Amount']}});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.ok(shown.output.columns.every(row=>row.visible && !row.pinned));
  await f.run({action:'columns',columns:{hide:['Event'],pin:['ID']}});
  const restored=await f.run({action:'columns',columns:{show_all:true,unpin_all:true,restore_order:true}});
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.ok(restored.output.columns.every(row=>row.visible && !row.pinned));
  assert.deepEqual(restored.output.columns.map(row=>row.name),['ID','Amount','Event','City','Active']);
});

test('pinning a later column moves it to the left without an explicit order',async()=>{
  const f=tableFixture();
  const result=await f.run({action:'columns',columns:{pin:['Amount']}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.columns.map(row=>row.name),['Amount','ID','Event','City','Active']);
  assert.equal(result.output.columns[0].pinned,true);
  assert.equal(f.applies(),0);
});

test('uses Format for numbers, dates and widths, cancels invalid masks, and applies resets',async()=>{
  const f=tableFixture();
  const request=format=>f.run({action:'format',format});
  const configured=await request({columns:[
    {column:'Amount',width:1000,decimals:2,thousands_separator:true,currency:'¤',scientific:false},
    {column:'Event',date_preset:'DD/MM/YYYY'},
    {column:'City',width:50},
  ]});
  assert.equal(configured.status,'SUCCEEDED',JSON.stringify(configured));
  assert.equal(configured.output.columns[1].display_format,'#,##0.00 "¤"');
  assert.equal(configured.output.columns[1].use_custom_format,true);
  assert.equal(configured.output.columns[1].width,1000);
  assert.equal(configured.output.columns[1].auto_width,false);
  assert.equal(configured.output.columns[1].sample_result,'sample Amount');
  assert.equal(configured.output.columns[2].display_format,'DD/MM/YYYY');
  assert.equal(configured.output.columns[3].width,50);
  assert.equal(configured.output.package_saved,false);
  const custom=await request({columns:[{column:'Event',custom_mask:'DD.MM.YYYY'},{column:'Amount',width:177,custom_mask:'0.00E+00'}]});
  assert.equal(custom.status,'SUCCEEDED',JSON.stringify(custom));
  assert.equal(custom.output.columns[1].display_format,'0.00E+00');
  assert.equal(custom.output.columns[1].width,177);
  assert.equal(custom.output.columns[2].display_format,'DD.MM.YYYY');
  const applied=f.applies();
  const invalid=await request({columns:[{column:'ID',width:99},{column:'Amount',custom_mask:'0;0;0;0;0'}]});
  assert.equal(invalid.error?.code,'TABLE_FORMAT_INVALID');
  assert.equal(invalid.effect_possible,false);
  assert.equal(f.applies(),applied);
  assert.equal(f.modals(),0);
  await assert.rejects(request({columns:[{column:'ID',width:1001}]}),/TABLE_FORMAT_INVALID/);
  await assert.rejects(request({columns:[{column:'ID',width:-1}]}),/TABLE_FORMAT_INVALID/);
  await assert.rejects(request({columns:[{column:'ID',horizontal_alignment:'right'}]}),/TABLE_FORMAT_UNSUPPORTED/);
  for (const column of ['City','Active']) {
    const refused=await request({columns:[{column,custom_mask:'0'}]});
    assert.equal(refused.error?.code,'TABLE_FORMAT_UNSUPPORTED');
  }
  const one=await request({columns:[{column:'Amount',reset_format:true,reset_width:true},
    {column:'City',width:null},{column:'Active',width:0}]});
  assert.equal(one.status,'SUCCEEDED',JSON.stringify(one));
  assert.equal(one.output.columns[1].use_custom_format,false);
  assert.equal(one.output.columns[1].auto_width,true);
  assert.equal(one.output.columns[1].width,null);
  assert.equal(one.output.columns[1].display_format,null);
  const all=await request({reset_all_widths:true,reset_all_formats:true,restore_order:true,
    columns:[{column:'Amount',width:177,custom_mask:'0.00E+00'}]});
  assert.equal(all.status,'SUCCEEDED',JSON.stringify(all));
  assert.ok(all.output.columns.filter(row=>row.name!=='Amount')
    .every(row=>row.auto_width && row.width===null && !row.use_custom_format && row.display_format===null));
  assert.equal(all.output.columns[1].width,177);
  assert.equal(all.output.columns[1].display_format,'0.00E+00');
});

test('applies a DateTime mask after the preset grid becomes disabled',async()=>{
  const f=tableFixture();
  const formatEvent=patch=>f.run({action:'format',format:{columns:[{column:'Event',...patch}]}});
  const preset=await formatEvent({date_preset:'DD/MM/YYYY'});
  assert.equal(preset.output.columns[2].display_format,'DD/MM/YYYY');
  const custom=await formatEvent({custom_mask:'YYYY-MM-DD'});
  assert.equal(custom.status,'SUCCEEDED',JSON.stringify(custom));
  assert.equal(custom.output.columns[2].display_format,'YYYY-MM-DD');
  assert.equal(f.applies(),2);
  assert.equal(f.modals(),0);
});

test('a loading mask on the disabled preset grid still blocks Apply',async()=>{
  const f=tableFixture({dateMaskClass:'x-mask x-mask-msg'});
  const result=await f.run({action:'format',format:{columns:[{column:'Event',custom_mask:'YYYY-MM-DD'}]}});
  assert.equal(result.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.match(result.error.message,/stage=apply/);
  assert.equal(result.effect_possible,false);
  assert.equal(f.applies(),0);
});

test('cancels Format if the Studio width editor rejects an in-range width',async()=>{
  const f=tableFixture({rejectWidth:99});
  const result=await f.run({action:'format',format:{columns:[{column:'ID',width:99}]}});
  assert.equal(result.error?.code,'TABLE_FORMAT_INVALID');
  assert.equal(f.applies(),0);
  assert.equal(f.modals(),0);
});

test('resets the stored number format independently of the width',async()=>{
  const f=tableFixture();
  const formatAmount=patch=>f.run({action:'format',format:{columns:[{column:'Amount',...patch}]}});
  for (const [patch,width] of [[{},177],[{width:150},150],[{reset_width:true},null]]) {
    const before=await formatAmount({width:177,custom_mask:'0.00E+00'});
    assert.equal(before.output.columns[1].display_format,'0.00E+00');
    const reset=await formatAmount({reset_format:true,...patch});
    assert.equal(reset.status,'SUCCEEDED',JSON.stringify(reset));
    const amount=reset.output.columns[1];
    assert.equal(amount.display_format,null);
    assert.equal(amount.use_custom_format,false);
    assert.equal(amount.width,width);
    assert.equal(amount.auto_width,width===null);
    assert.equal(f.modals(),0);
  }
});

function makeArtifacts(t) {
  const dir=mkdtempSync(resolve('.table-layout-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('exports by default to table.xlsx under artifacts with a relative receipt',async t=>{
  const artifacts=makeArtifacts(t);
  const result=await tableFixture({artifacts}).run({action:'export',export:{format:'xlsx'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.export.relative_path,'table-exports/table.xlsx');
  assert.ok(readFileSync(join(artifacts,result.output.export.relative_path)).length>0);
  assert.ok(!JSON.stringify(result).includes(artifacts));
});

test('rejects invalid names and occupied targets before entering the browser',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  mkdirSync(dir);
  const f=tableFixture({artifacts});
  const run=(file_name,overwrite=false)=>f.run({action:'export',export:{format:'html',file_name,overwrite}});
  const existing=join(dir,'existing.html');
  writeFileSync(existing,'keep');
  symlinkSync(existing,join(dir,'linked.html'),'file');
  mkdirSync(join(dir,'directory.html'));
  for (const name of ['', '.hidden', 'sales..html', '../sales.html', 'folder/sales.html', 'folder\\sales.html',
    'sales\0.html', 'sales.xlsx', 'sales.csv', 'x'.repeat(65)])
    await assert.rejects(run(name),/TABLE_EXPORT_FILE_NAME_INVALID/);
  await assert.rejects(run('existing.html'),/TABLE_EXPORT_EXISTS/);
  await assert.rejects(run('linked.html',true),/TABLE_EXPORT_EXISTS/);
  await assert.rejects(run('directory.html',true),/TABLE_EXPORT_EXISTS/);
  assert.equal(readFileSync(existing,'utf8'),'keep');
  assert.equal(f.staged(),undefined);
});

test('requires absolute artifacts metadata and refuses symlinked export directories',async t=>{
  const base=makeArtifacts(t);
  const artifacts=join(base,'artifacts');
  const alias=join(base,'alias');
  mkdirSync(artifacts);
  symlinkSync(artifacts,alias,'junction');
  symlinkSync(base,join(artifacts,'table-exports'),'junction');
  const args={action:'export',export:{format:'html'}};
  for (const dir of [undefined,'relative','/bad\0path',alias,artifacts]) {
    const f=tableFixture({artifacts:dir});
    await assert.rejects(f.run(args),{message:'TABLE_EXPORT_DIRECTORY_INVALID'});
    assert.equal(f.staged(),undefined);
  }
  assert.deepEqual(readdirSync(artifacts),['table-exports']);
});

test('confirms warnings explicitly, verifies XLSX and HTML before publishing, and checks the disk receipt',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  const f=tableFixture({warning:true,artifacts});
  const target=join(dir,'warning.xlsx');
  const args={action:'export',export:{format:'xlsx',file_name:'warning'}};
  const refused=await f.run(args);
  assert.equal(refused.error?.code,'TABLE_EXPORT_CONFIRMATION_REQUIRED',JSON.stringify(refused));
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(readdirSync(dir),[]);
  assert.equal(f.modals(),0);
  const confirmed=await f.run({...args,export:{...args.export,confirm_large_export:true}});
  assert.equal(confirmed.status,'SUCCEEDED',JSON.stringify(confirmed));
  const sha256=createHash('sha256').update(readFileSync(target)).digest('hex');
  assert.deepEqual(confirmed.output.export,{format:'xlsx',file_name:'warning.xlsx',
    relative_path:'table-exports/warning.xlsx',size_bytes:23,sha256,signature_verified:true,
    format_signature:'zip_ooxml',temp_cleaned:true});
  assert.equal(confirmed.output.package_saved,false);
  assert.equal(f.deleted(),1);
  assert.equal(lstatSync(dirname(f.staged()),{throwIfNoEntry:false}),undefined);

  const html=join(dir,'table.HTM');
  writeFileSync(html,'old');
  const htmlArgs={action:'export',export:{format:'html',file_name:'table.HTM',overwrite:true}};
  const good=await tableFixture({artifacts}).run(htmlArgs);
  assert.equal(good.status,'SUCCEEDED',JSON.stringify(good));
  assert.equal(good.phase,'verified');
  assert.equal(good.output.export.format_signature,'html');
  assert.equal(good.output.export.file_name,'table.HTM');
  assert.match(readFileSync(html,'utf8'),/<!DOCTYPE html>/i);
  const context=createStudioFixture().workspaceContext;
  context.studioWorkspace.metadata.artifacts=artifacts;
  const prepared=operation().prepare({...identity,...htmlArgs},context);
  const published={...prepared,verifiedExport:structuredClone(good.output.export)};
  assert.doesNotThrow(()=>operation().validateReceipt(published,good));
  assert.throws(()=>operation().validateReceipt(prepared,good),/TABLE_EXPORT_INVALID_SIGNATURE/);
  const altered=readFileSync(html);
  altered[altered.length-1]=0x20;
  writeFileSync(html,altered);
  assert.throws(()=>operation().validateReceipt(published,good),/TABLE_EXPORT_INVALID_SIGNATURE/);
});

test('deletes invalid or empty downloads without creating or replacing the destination',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  for (const [format,bytes] of [['xlsx',Buffer.from([0x50,0x4b,3,4])],
    ['html',Buffer.from('not html')],['html',Buffer.alloc(0)]]) {
    const f=tableFixture({bytes,artifacts});
    const result=await f.run({action:'export',export:{format,file_name:'bad'}});
    assert.equal(result.error?.code,'TABLE_EXPORT_INVALID_SIGNATURE',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(f.staged(),undefined);
    assert.equal(f.deleted(),1);
    assert.deepEqual(readdirSync(dir),[]);
  }
});

test('refuses staged bytes that differ from the verified download size or signature',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  for (const bytes of [Buffer.from('<html>short'),Buffer.alloc(Buffer.byteLength('\uFEFF <!DOCTYPE html><html></html>'))]) {
    const f=tableFixture({artifacts,stagedBytes:bytes});
    const result=await f.run({action:'export',export:{format:'html'}});
    assert.equal(result.error?.code,'TABLE_EXPORT_INVALID_SIGNATURE',JSON.stringify(result));
    assert.deepEqual(readdirSync(dir),[]);
  }
});

test('preserves a file created at the destination during a no-overwrite export',async t=>{
  const artifacts=makeArtifacts(t);
  const target=join(artifacts,'table-exports','concurrent.html');
  const f=tableFixture({artifacts,beforeStage:()=>writeFileSync(target,'concurrent result')});
  const result=await f.run({action:'export',export:{format:'html',file_name:'concurrent'}});
  assert.equal(result.error?.code,'TABLE_EXPORT_EXISTS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(readFileSync(target,'utf8'),'concurrent result');
  assert.equal(lstatSync(dirname(f.staged()),{throwIfNoEntry:false}),undefined);
});

test('inspect settles a lost download response after staging cleanup and unblocks Dock',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  const f=tableFixture({disconnect:true,artifacts});
  const operation_id='interrupted-table-export';
  const result=await f.run({operation_id,action:'export',export:{format:'html'}});
  assert.equal(result.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.equal(lstatSync(dirname(f.staged()),{throwIfNoEntry:false}),undefined);

  const {output:{state,outcome}}=await f.runtime.inspect({operationId:operation_id});
  assert.equal(outcome.error?.code,'TABLE_EXPORT_INTERRUPTED',JSON.stringify(outcome));
  assert.equal(outcome.status,'NOT_APPLIED');
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(state,'resolved');
  assert.deepEqual(readdirSync(dir),[]);
  assert.equal((await f.run({action:'read'})).status,'SUCCEEDED');
});

test('inspect recovers a published export after the completion journal fails',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  const target=join(dir,'table.html');
  const operation_id='published-table-export';
  const bytes=Buffer.from('<!DOCTYPE html><html>'+'x'.repeat(64*1024)+'</html>');
  let published;
  const f=tableFixture({bytes,artifacts,onRecord:event=>{
    if (!published && event.operation_id===operation_id && event.phase==='studio_op_completed') {
      published=event.outcome.output.export;
      throw Object.assign(Error('no space left in the journal'),{code:'ENOSPC'});
    }
  }});
  const result=await f.run({operation_id,action:'export',export:{format:'html'}});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.equal(published.relative_path,'table-exports/table.html');
  assert.deepEqual(readFileSync(target),bytes);
  assert.equal(bytes.length,published.size_bytes);
  assert.equal(published.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(readdirSync(dir),['table.html']);

  const {output:{state,outcome}}=await f.runtime.inspect({operationId:operation_id});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.export,published);
  assert.equal(state,'resolved');
  assert.deepEqual(readFileSync(target),bytes);
  assert.equal((await f.run({action:'read'})).status,'SUCCEEDED');
});

test('inspect confirms an overwrite that was published before temporary cleanup failed',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  mkdirSync(dir);
  const target=join(dir,'table.html');
  writeFileSync(target,'old export');
  const operation_id='overwrite-cleanup-retry';
  const f=tableFixture({artifacts});
  const remove=fs.rmSync;
  const cleanup=t.mock.method(fs,'rmSync',(file,options)=>{
    if (file.endsWith(basename(dirname(f.staged())))) {
      cleanup.mock.restore();
      syncBuiltinESMExports();
      throw Object.assign(Error('cleanup temporarily unavailable'),{code:'EBUSY'});
    }
    return remove(file,options);
  });
  syncBuiltinESMExports();
  try {
    const result=await f.run({operation_id,action:'export',export:{format:'html',overwrite:true}});
    assert.equal(result.status,'AMBIGUOUS');
  } finally {
    cleanup.mock.restore();
    syncBuiltinESMExports();
  }
  assert.match(readFileSync(target,'utf8'),/<!DOCTYPE html>/i);
  const {output:{state,outcome}}=await f.runtime.inspect({operationId:operation_id});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.export.temp_cleaned,true);
  assert.equal(state,'resolved');
  assert.deepEqual(readdirSync(dir),['table.html']);
});

test('inspect confirms a no-overwrite export after cleanup and rollback both fail',async t=>{
  const artifacts=makeArtifacts(t);
  const dir=join(artifacts,'table-exports');
  const target=join(dir,'table.html');
  const operation_id='no-overwrite-cleanup-retry';
  const f=tableFixture({artifacts});
  const remove=fs.rmSync, unlink=fs.unlinkSync;
  const readOnly=()=>Object.assign(Error('filesystem temporarily read-only'),{code:'EROFS'});
  const cleanup=t.mock.method(fs,'rmSync',(file,options)=>{
    if (f.staged() && basename(file)===basename(dirname(f.staged()))) throw readOnly();
    return remove(file,options);
  });
  const rollback=t.mock.method(fs,'unlinkSync',file=>{
    if (basename(file)===basename(target)) throw readOnly();
    return unlink(file);
  });
  syncBuiltinESMExports();
  try {
    const result=await f.run({operation_id,action:'export',export:{format:'html'}});
    assert.equal(result.status,'AMBIGUOUS');
    assert.equal(f.runtime.hasUnsettledWork(),true);
  } finally {
    cleanup.mock.restore();
    rollback.mock.restore();
    syncBuiltinESMExports();
  }
  const bytes=readFileSync(target);
  assert.match(bytes.toString(),/<!DOCTYPE html>/i);
  const {output:{state,outcome}}=await f.runtime.inspect({operationId:operation_id});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.export.temp_cleaned,true);
  assert.equal(outcome.output.export.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(state,'resolved');
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(readdirSync(dir),['table.html']);
  assert.equal((await f.run({action:'read'})).status,'SUCCEEDED');
});

for (const method of process.platform==='linux'?['lstatSync','openSync']:['lstatSync']) {
  test(`export admission and inspect hide the artifacts path on ${method} EACCES`,async t=>{
    const artifacts=makeArtifacts(t);
    const f=tableFixture({artifacts,disconnect:true});
    const operation_id='private-export-fs-error';
    const args={operation_id,action:'export',export:{format:'html'}};
    const original=fs[method];
    let deny=true;
    const denied=t.mock.method(fs,method,(file,...options)=>{
      if (deny && file===artifacts) {
        throw Object.assign(Error(`EACCES: ${method} '${file}'`),{code:'EACCES'});
      }
      return original(file,...options);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(f.run(args),{message:'TABLE_EXPORT_DIRECTORY_INVALID'});
      assert.equal(f.staged(),undefined);
      deny=false;
      assert.equal((await f.run(args)).error?.code,'TABLE_LAYOUT_UNCONFIRMED');
      deny=true;
      const {output:{outcome}}=await f.runtime.inspect({operationId:operation_id});
      assert.equal(JSON.stringify(outcome).includes(artifacts),false,'inspect exposed the host artifacts path');
      assert.match(outcome.error?.message,/^(TABLE_EXPORT_DIRECTORY_INVALID|TABLE_LAYOUT_UNCONFIRMED)$/);
    } finally {
      denied.mock.restore();
      syncBuiltinESMExports();
    }
    const {output:{state}}=await f.runtime.inspect({operationId:operation_id});
    assert.equal(state,'resolved');
  });
}

test('refuses to publish or claim cleanup through a replaced export directory',async t=>{
  const base=makeArtifacts(t);
  const artifacts=join(base,'artifacts');
  const dir=join(artifacts,'table-exports');
  const moved=join(base,'moved');
  mkdirSync(artifacts);
  const f=tableFixture({artifacts,beforeStage:()=>{
    renameSync(dir,moved);
    symlinkSync(moved,dir,'junction');
  }});
  const result=await f.run({action:'export',export:{format:'html'}});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.equal(lstatSync(join(moved,'table.html'),{throwIfNoEntry:false}),undefined);
});

test('supports hide_all, keeps flags and Format working with zero visible data columns, and guards pinned columns',async()=>{
  const f=tableFixture();
  const manual=await f.run({action:'format',format:{columns:[{column:'Amount',width:177}]}});
  assert.equal(manual.status,'SUCCEEDED',JSON.stringify(manual));
  assert.equal(manual.output.applied,true);
  const appliesBefore=f.applies();

  const hidden=await f.run({action:'columns',columns:{hide_all:true}});
  assert.equal(hidden.status,'SUCCEEDED',JSON.stringify(hidden));
  assert.equal(hidden.output.applied,true);
  assert.ok(hidden.output.columns.every(col=>!col.visible));
  assert.equal(hidden.output.columns.find(col=>col.name==='Amount').width,177);
  assert.equal(hidden.output.flags.show_row_number,true);
  const appliesAfterHide=f.applies();
  assert.equal(appliesAfterHide,appliesBefore+1);

  const wrapped=await f.run({action:'columns',columns:{header_word_wrap:true}});
  assert.equal(wrapped.status,'SUCCEEDED',JSON.stringify(wrapped));
  assert.equal(wrapped.output.applied,true);
  assert.equal(wrapped.output.flags.header_word_wrap,true);
  assert.ok(wrapped.output.columns.every(col=>!col.visible));
  assert.equal(f.applies(),appliesAfterHide);

  const formatted=await f.run({action:'format',format:{columns:[{column:'ID',width:120}]}});
  assert.equal(formatted.status,'SUCCEEDED',JSON.stringify(formatted));
  assert.equal(formatted.output.applied,true);
  assert.equal(formatted.output.columns.find(col=>col.name==='ID').width,120);

  const shown=await f.run({action:'columns',columns:{show_all:true}});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.ok(shown.output.columns.every(col=>col.visible));
  assert.equal(shown.output.columns.find(col=>col.name==='Amount').width,177);
  assert.equal(shown.output.columns.find(col=>col.name==='City').auto_width,true);

  const onlyId=await f.run({action:'columns',columns:{hide_all:true,show:['ID']}});
  assert.equal(onlyId.status,'SUCCEEDED',JSON.stringify(onlyId));
  assert.deepEqual(onlyId.output.columns.filter(col=>col.visible).map(col=>col.name),['ID']);

  const restored=await f.run({action:'columns',columns:{show_all:true,pin:['ID']}});
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  const clicksBefore=f.clicks.length;
  const appliesBeforeRefusal=f.applies();
  const pinnedHide=await f.run({action:'columns',columns:{hide_all:true}});
  assert.equal(pinnedHide.status,'NOT_APPLIED');
  assert.equal(pinnedHide.error?.code,'TABLE_LAYOUT_INVALID');
  assert.equal(pinnedHide.effect_possible,false);
  assert.equal(f.clicks.length,clicksBefore);
  assert.equal(f.applies(),appliesBeforeRefusal);

  const unpinnedHide=await f.run({action:'columns',columns:{hide_all:true,unpin_all:true}});
  assert.equal(unpinnedHide.status,'SUCCEEDED',JSON.stringify(unpinnedHide));
  assert.ok(unpinnedHide.output.columns.every(col=>!col.visible && !col.pinned));

  const op=operation();
  const ctx=createStudioFixture().workspaceContext;
  assert.throws(()=>op.prepare({...identity,action:'columns',columns:{show_all:true,hide_all:true}},ctx),/TABLE_LAYOUT_INVALID/);
  assert.throws(()=>op.prepare({...identity,action:'columns',columns:{hide_all:true,pin:['ID']}},ctx),/TABLE_LAYOUT_INVALID/);
});

test('previews custom sample values asynchronously and rejects invalid or unsupported samples',async()=>{
  const f=tableFixture({asyncSample:true,rejectSample:'bad',decimalSeparator:','});
  const sampleOnly=await f.run({action:'format',apply:false,format:{columns:[{column:'Amount',sample_value:'1234,567'}]}});
  assert.equal(sampleOnly.status,'SUCCEEDED',JSON.stringify(sampleOnly));
  assert.equal(sampleOnly.output.applied,false);
  assert.equal(sampleOnly.effect_possible,false);
  assert.equal(f.applies(),0);
  assert.equal(f.cancels(),1);
  assert.equal(f.modals(),0);
  const sampleCol=sampleOnly.output.columns.find(col=>col.name==='Amount');
  assert.equal(sampleCol.sample_value,'1234,567');
  assert.equal(sampleCol.sample_result,'1234,567');
  assert.equal(sampleCol.display_format,null);

  const numericMask=await f.run({action:'format',format:{columns:[{column:'Amount',custom_mask:'#,##0',sample_value:1234.567}]}});
  assert.equal(numericMask.status,'SUCCEEDED',JSON.stringify(numericMask));
  assert.equal(numericMask.output.applied,true);
  const maskedCol=numericMask.output.columns.find(col=>col.name==='Amount');
  assert.equal(maskedCol.sample_value,'1234,567');
  assert.equal(maskedCol.sample_result,'1234,567@#,##0');
  assert.equal(maskedCol.display_format,'#,##0');

  const withoutSample=await f.run({action:'format',format:{columns:[{column:'Amount',custom_mask:'0.00'}]}});
  assert.equal(withoutSample.status,'SUCCEEDED',JSON.stringify(withoutSample));
  assert.equal(withoutSample.output.columns.find(col=>col.name==='Amount').sample_result,'1234,5678@0.00');

  for (const column of ['City','Active']) {
    const unsupported=await f.run({action:'format',format:{columns:[{column,sample_value:'1'}]}});
    assert.equal(unsupported.status,'NOT_APPLIED');
    assert.equal(unsupported.error?.code,'TABLE_FORMAT_UNSUPPORTED');
  }
  const appliesBefore=f.applies();
  for (const sample_value of ['bad','throw','empty']) {
    const refused=await f.run({action:'format',format:{columns:[{column:'Amount',sample_value}]}});
    assert.equal(refused.status,'NOT_APPLIED',`${sample_value}: ${JSON.stringify(refused)}`);
    assert.equal(refused.error?.code,'TABLE_FORMAT_INVALID');
    assert.equal(f.modals(),0);
  }
  assert.equal(f.applies(),appliesBefore);

  const disabled=tableFixture({asyncSample:true,disableSample:true});
  const disabledRes=await disabled.run({action:'format',format:{columns:[{column:'Amount',sample_value:'1234,567'}]}});
  assert.equal(disabledRes.status,'NOT_APPLIED');
  assert.equal(disabledRes.error?.code,'TABLE_FORMAT_INVALID');
  assert.equal(disabled.applies(),0);
  assert.equal(disabled.modals(),0);

  const op=operation();
  const ctx=createStudioFixture().workspaceContext;
  assert.throws(()=>op.prepare({...identity,action:'format',format:{columns:[{column:'Amount',sample_value:''}]}},ctx),/TABLE_FORMAT_INVALID/);
  assert.throws(()=>op.prepare({...identity,action:'format',format:{columns:[{column:'Amount',sample_value:Number.NaN}]}},ctx),/TABLE_FORMAT_INVALID/);
  assert.throws(()=>op.prepare({...identity,action:'format',format:{columns:[{column:'Amount',reset_format:true,sample_value:'1'}]}},ctx),/TABLE_FORMAT_INVALID/);
});

test('supports apply:false dry-run preview with verified Cancel for columns and format',async()=>{
  const f=tableFixture();
  const hidePreview=await f.run({action:'columns',apply:false,columns:{hide_all:true}});
  assert.equal(hidePreview.status,'SUCCEEDED',JSON.stringify(hidePreview));
  assert.equal(hidePreview.output.applied,false);
  assert.equal(hidePreview.effect_possible,false);
  assert.equal(f.applies(),0);
  assert.equal(f.cancels(),1);
  assert.ok(hidePreview.output.columns.every(col=>!col.visible));
  const afterHidePreview=await f.run({action:'read'});
  assert.ok(afterHidePreview.output.columns.every(col=>col.visible));
  assert.equal(afterHidePreview.output.applied,undefined);

  const orderPreview=await f.run({action:'columns',apply:false,
    columns:{order:['Amount','ID','Event','City','Active'],hide:['City']}});
  assert.equal(orderPreview.status,'SUCCEEDED',JSON.stringify(orderPreview));
  assert.deepEqual(orderPreview.output.columns.map(col=>col.name),['Amount','ID','Event','City','Active']);
  assert.deepEqual(orderPreview.output.columns.map(col=>col.order_index),[0,1,2,3,4]);
  assert.equal(orderPreview.output.columns.find(col=>col.name==='City').visible,false);
  const afterOrderPreview=await f.run({action:'read'});
  assert.deepEqual(afterOrderPreview.output.columns.map(col=>col.name),['ID','Amount','Event','City','Active']);
  assert.equal(afterOrderPreview.output.columns.find(col=>col.name==='City').visible,true);

  const formatPreview=await f.run({action:'format',apply:false,
    format:{columns:[{column:'Amount',width:177,custom_mask:'0.00E+00'}]}});
  assert.equal(formatPreview.status,'SUCCEEDED',JSON.stringify(formatPreview));
  assert.equal(formatPreview.output.applied,false);
  assert.equal(formatPreview.effect_possible,false);
  const draftAmount=formatPreview.output.columns.find(col=>col.name==='Amount');
  assert.equal(draftAmount.width,177);
  assert.equal(draftAmount.display_format,'0.00E+00');
  assert.equal(f.applies(),0);
  const afterFormatPreview=await f.run({action:'read'});
  const liveAmount=afterFormatPreview.output.columns.find(col=>col.name==='Amount');
  assert.equal(liveAmount.width,null);
  assert.equal(liveAmount.display_format,null);

  const cancelsBefore=f.cancels();
  const noopPreview=await f.run({action:'format',apply:false,format:{}});
  assert.equal(noopPreview.status,'SUCCEEDED',JSON.stringify(noopPreview));
  assert.equal(noopPreview.output.applied,false);
  assert.equal(f.applies(),0);
  assert.equal(f.cancels(),cancelsBefore+1);

  const drifted=tableFixture({mutateOnCancel:true});
  const driftResult=await drifted.run({action:'format',apply:false,format:{columns:[{column:'Amount',width:150}]}});
  assert.equal(driftResult.status,'AMBIGUOUS');
  assert.equal(driftResult.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.equal(driftResult.effect_possible,true);

  const op=operation();
  const ctx=createStudioFixture().workspaceContext;
  assert.throws(()=>op.prepare({...identity,action:'read',apply:false},ctx),/TABLE_LAYOUT_INVALID/);
  assert.throws(()=>op.prepare({...identity,action:'export',apply:false,export:{format:'xlsx'}},ctx),/TABLE_LAYOUT_INVALID/);
  for (const columns of [{pin:['ID']},{unpin:['ID']},{unpin_all:true},{header_word_wrap:true},{show_row_number:true}]) {
    assert.throws(()=>op.prepare({...identity,action:'columns',apply:false,columns},ctx),/TABLE_LAYOUT_INVALID/);
  }
});

test('fails closed when sample_value is requested without TestDisplayFormat',async()=>{
  const f=tableFixture({asyncSample:false});
  for (const apply of [true,false]) {
    const result=await f.run({action:'format',apply,format:{columns:[{column:'Amount',sample_value:'1234,567'}]}});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error?.code,'TABLE_FORMAT_INVALID');
    assert.equal(result.effect_possible,false);
  }
  assert.equal(f.applies(),0);
  assert.equal(f.modals(),0);
});

test('sample-only preview uses record DisplayFormat and ignores inactive edtFormatStr',async()=>{
  const f=tableFixture({asyncSample:true,staleFormatStr:'#,##0.00'});
  const unsaved=await f.run({action:'format',apply:false,format:{columns:[{column:'Amount',sample_value:'1234,567'}]}});
  assert.equal(unsaved.status,'SUCCEEDED',JSON.stringify(unsaved));
  assert.deepEqual(f.testedMasks,['']);
  const unsavedCol=unsaved.output.columns.find(col=>col.name==='Amount');
  assert.equal(unsavedCol.sample_value,'1234,567');
  assert.equal(unsavedCol.sample_result,'1234,567');
  assert.equal(unsavedCol.display_format,null);

  const saved=await f.run({action:'format',format:{columns:[{column:'Amount',custom_mask:'#,##0'}]}});
  assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
  const afterSaved=await f.run({action:'format',apply:false,format:{columns:[{column:'Amount',sample_value:'1234,567'}]}});
  assert.equal(afterSaved.status,'SUCCEEDED',JSON.stringify(afterSaved));
  assert.equal(f.testedMasks.at(-1),'#,##0');
  assert.equal(afterSaved.output.columns.find(col=>col.name==='Amount').sample_result,'1234,567@#,##0');

  const invalidLeftover=tableFixture({asyncSample:true,staleFormatStr:'0;0;0;0;0'});
  const leftoverRes=await invalidLeftover.run({action:'format',apply:false,
    format:{columns:[{column:'Amount',sample_value:'1234,567'}]}});
  assert.equal(leftoverRes.status,'SUCCEEDED',JSON.stringify(leftoverRes));
  assert.deepEqual(invalidLeftover.testedMasks,['']);
  assert.equal(leftoverRes.output.columns.find(col=>col.name==='Amount').sample_result,'1234,567');
});

test('retains requested sample columns when wide tables truncate and validates them unconditionally',async()=>{
  const f=tableFixture({asyncSample:true,columnCount:200});
  const req={action:'format',apply:false,
    format:{columns:[{column:'Column_194',custom_mask:'#,##0',sample_value:'1234,567'}]}};
  const preview=await f.run(req);
  assert.equal(preview.status,'SUCCEEDED',JSON.stringify(preview));
  assert.equal(preview.output.applied,false);
  assert.equal(preview.effect_possible,false);
  assert.equal(preview.output.columns_total,200);
  assert.equal(preview.output.columns_truncated,true);
  assert.ok(preview.output.columns.length<200);
  const col194=preview.output.columns.find(col=>col.name==='Column_194');
  assert.ok(col194,'Column_194 sample must survive truncation');
  assert.equal(col194.order_index,194);
  assert.equal(col194.sample_value,'1234,567');
  assert.equal(col194.sample_result,'1234,567@#,##0');
  assert.equal(col194.display_format,'#,##0');
  const names=preview.output.columns.map(col=>col.name);
  assert.equal(new Set(names).size,names.length);
  for (let i=1;i<preview.output.columns.length;i++) {
    assert.ok(preview.output.columns[i-1].order_index<preview.output.columns[i].order_index);
  }

  const applied=await f.run({action:'format',apply:true,
    format:{columns:[{column:'Column_194',custom_mask:'#,##0',sample_value:'1234,567'}]}});
  assert.equal(applied.status,'SUCCEEDED',JSON.stringify(applied));
  assert.equal(applied.output.applied,true);
  assert.equal(applied.output.columns_truncated,true);
  const appliedCol=applied.output.columns.find(col=>col.name==='Column_194');
  assert.ok(appliedCol,'Column_194 sample must survive truncation after apply');
  assert.equal(appliedCol.display_format,'#,##0');
  assert.equal(appliedCol.sample_value,'1234,567');
  assert.equal(appliedCol.sample_result,'1234,567@#,##0');

  const op=operation();
  const prepared=op.prepare({...identity,operation_id:'dropped-sample-check',...req},
    createStudioFixture().workspaceContext);
  const dropped=structuredClone(preview);
  dropped.output.columns=dropped.output.columns.filter(col=>col.name!=='Column_194');
  assert.throws(()=>op.validateReceipt(prepared,dropped),/TABLE_LAYOUT_UNCONFIRMED/);
});

test('refuses hiding a pinned column directly without mutating live layout',async()=>{
  const f=tableFixture();
  const pinned=await f.run({action:'columns',columns:{pin:['ID']}});
  assert.equal(pinned.status,'SUCCEEDED',JSON.stringify(pinned));
  assert.equal(pinned.output.columns.find(col=>col.name==='ID').pinned,true);

  const clicksBefore=f.clicks.length;
  const appliesBefore=f.applies();
  for (const apply of [true,false]) {
    const refused=await f.run({action:'columns',apply,columns:{hide:['ID']}});
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    assert.equal(refused.error?.code,'TABLE_LAYOUT_INVALID');
    assert.equal(refused.effect_possible,false);
  }
  assert.equal(f.clicks.length,clicksBefore);
  assert.equal(f.applies(),appliesBefore);

  const after=await f.run({action:'read'});
  assert.equal(after.status,'SUCCEEDED');
  assert.equal(after.output.columns.find(col=>col.name==='ID').visible,true);
  assert.equal(after.output.columns.find(col=>col.name==='ID').pinned,true);

  const unpinned=await f.run({action:'columns',columns:{hide:['ID'],unpin:['ID']}});
  assert.equal(unpinned.status,'SUCCEEDED',JSON.stringify(unpinned));
  assert.equal(unpinned.output.columns.find(col=>col.name==='ID').visible,false);
  assert.equal(unpinned.output.columns.find(col=>col.name==='ID').pinned,false);
});

test('restores all columns after hide_all and formatting hidden ID despite recalculated widths and nested disabled masks',async()=>{
  const f=tableFixture({asyncSample:true,recalculateWidthOnShow:true,nestedDisabledMask:true});
  const hidden=await f.run({action:'columns',columns:{hide_all:true}});
  assert.equal(hidden.status,'SUCCEEDED',JSON.stringify(hidden));
  assert.ok(hidden.output.columns.every(col=>!col.visible));
  assert.equal(hidden.output.flags.show_row_number,true);

  const formatted=await f.run({action:'format',format:{columns:[{column:'ID',custom_mask:'0000',sample_value:27}]}});
  assert.equal(formatted.status,'SUCCEEDED',JSON.stringify(formatted));
  const formattedId=formatted.output.columns.find(col=>col.name==='ID');
  assert.equal(formattedId.display_format,'0000');
  assert.equal(formattedId.sample_result,'27@0000');

  const shown=await f.run({action:'columns',columns:{show_all:true}});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.equal(shown.cleanup_complete,true);
  assert.ok(shown.output.columns.every(col=>col.visible));
  assert.equal(shown.output.columns.find(col=>col.name==='ID').display_format,'0000');
  assert.equal(shown.output.columns.find(col=>col.name==='ID').width,84);
  assert.equal(shown.output.columns.find(col=>col.name==='ID').auto_width,false);
  assert.equal(f.modals(),0);
});

test('keeps blocking on text or loading masks inside disabled Format containers and unconfirmed explicit width edits',async()=>{
  for (const options of [
    {nestedDisabledMask:true,nestedMaskText:'Загрузка...'},
    {nestedDisabledMask:true,nestedMaskClass:'x-mask x-mask-msg'},
  ]) {
    const f=tableFixture(options);
    const seed=await f.run({action:'format',format:{columns:[{column:'ID',custom_mask:'0000'}]}});
    assert.equal(seed.status,'SUCCEEDED',JSON.stringify(seed));
    const blocked=await f.run({action:'columns',columns:{hide_all:true}});
    assert.equal(blocked.error?.code,'TABLE_LAYOUT_UNCONFIRMED',JSON.stringify(blocked));
    assert.match(blocked.error.message,/stage=draft/);
    assert.equal(blocked.effect_possible,false);
    assert.equal(f.applies(),1);
  }

  const staleWidth=tableFixture({ignoreWidthApply:true});
  const unconfirmed=await staleWidth.run({action:'format',format:{columns:[{column:'Amount',width:177}]}});
  assert.equal(unconfirmed.status,'AMBIGUOUS',JSON.stringify(unconfirmed));
  assert.equal(unconfirmed.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.equal(unconfirmed.cleanup_complete,true);
});

test('refreshes cleanup deadline after timeout and bounds stalled ensureVisible',async()=>{
  const stuck=tableFixture({modalStaysOpenOnApply:true});
  const timedOut=await stuck.run({action:'columns',columns:{hide_all:true}});
  assert.equal(timedOut.status,'AMBIGUOUS',JSON.stringify(timedOut));
  assert.equal(timedOut.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.equal(timedOut.cleanup_complete,true);
  assert.equal(stuck.cancels(),1);
  assert.equal(stuck.modals(),0);
  assert.equal(stuck.tableOpen(),false);

  const stalled=tableFixture({stallEnsureVisible:true});
  const failed=await stalled.run({action:'columns',columns:{hide:['City']}});
  assert.equal(failed.status,'NOT_APPLIED',JSON.stringify(failed));
  assert.equal(failed.error?.code,'TABLE_LAYOUT_UNCONFIRMED');
  assert.equal(failed.cleanup_complete,true);
  assert.equal(stalled.modals(),0);
  assert.equal(stalled.tableOpen(),false);
});
