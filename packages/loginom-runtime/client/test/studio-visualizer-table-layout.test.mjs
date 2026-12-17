import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {Readable} from 'node:stream';
import {lstatSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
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
  const {parameters}=op.prepare({...identity,action:'read'},createStudioFixture().workspaceContext);
  assert.equal(parameters.return_to_scenario,true);
});


function tableFixture({warning=false,bytes,beforeStage,rejectWidth}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,components,workspaceContext}=ui;
  const scenario=controller.FController, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', tableTid=viewsTid+';BrowseView';
  const modalTid='MF;ModalWindow_BrowseFormat', editorTid=modalTid+';BrowseFormat';
  const port='11111111-1111-4111-8111-111111111111', view='22222222-2222-4222-8222-222222222222';
  let serial=0, seq=0, elapsed=0, modal, notice, staged, deleted=0, applies=0;
  let exportFormat, resolveDownload;
  const clicks=[];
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
  root.remove();
  table.remove();
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  const source=[['ID','Source ID',4],['Amount','Precise amount',3],['Event','Event date',2],
    ['City','City name',5],['Active','Is active',1]];
  let rows=source.map(([Name,DisplayName,DataType],Index)=>({
    Name,DisplayName,DataType,Index,SourceColumnIndex:Index,InGrid:true,Locked:false,Width:75,
    AutoWidth:true,UseCustomFormat:false,DisplayFormat:null,
  }));
  function record(data) {
    return {data,set:(value)=>Object.assign(data,value)};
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
    const fields=new Map();
    const updateFormat=()=>{
      if (!selected) return;
      const val=id=>fields.get(id)?.getValue();
      selected.data.UseCustomFormat=Boolean(val('chb'));
      selected.data.DisplayFormat=val('cbFormatStr')?val('edtFormatStr'):
        selected.data.DataType===2?presets.getSelectionModel().getSelection()[0]?.data.Format??null:
          ['edtDecimalDigit','cbThousand','edtCurrency','cbScientific'].map(val).join('|');
    };
    const sel={select(rec){selected=rec;},getSelection:()=>[selected]};
    const gridView={getNode(rec){
      const tr=ui.addElement(modal,'div');
      const td=ui.addElement(tr,'td',{attrs:{'data-columnid':'colInAll'}});
      const icon=ui.addElement(td,'span',{className:'x-action-col-icon'});
      icon.click=()=>{rec.data.InGrid=!rec.data.InGrid;};
      return tr;
    }};
    const ctrl={FFormatPanelController:{},
      RestoreFieldOrderHandler:()=>draft.sort((a,b)=>a.data.SourceColumnIndex-b.data.SourceColumnIndex),
      MoveSelectedRecords(delta) {
        const index=draft.indexOf(selected);
        draft.splice(index,1);
        draft.splice(index+delta,0,selected);
      },
      ShowAllFieldsHandler() {
        const show=draft.some(row=>!row.data.InGrid);
        for (const row of draft) row.data.InGrid=show;
      },
      ResetWidthsHandler:()=>draft.forEach(row=>row.set({AutoWidth:true,Width:75})),
      ResetFormatsHandler:()=>draft.forEach(row=>row.set({UseCustomFormat:false,DisplayFormat:null})),
    };
    modal=tagged(document.body,modalTid,null,{Controller:{FModalWindowContent:ctrl}},'x-window');
    tagged(modal,editorTid+';grdFields',null,{getStore:()=>store(()=>draft),getSelectionModel:()=>sel,getView:()=>gridView});
    const panelTid=editorTid+';BrowseFormatPanel';
    for (const [id,initial] of Object.entries({edtWidth:75,chb:false,cbFormatStr:false,edtFormatStr:'',
      edtDecimalDigit:0,cbThousand:false,edtCurrency:'',cbScientific:false,edtSampleResult:''})) {
      let value=initial;
      const el=tagged(modal,panelTid+(id==='chb'?';cntFormat;cnt-1;':';')+id,null,{
        getValue:()=>id==='edtSampleResult'?'sample '+selected.data.Name:value,
        isValid:()=>id==='edtWidth'?value!==rejectWidth:id!=='edtFormatStr' || value!=='0;0;0;0;0',
        setValue(next) {
          value=next;
          if (id==='edtWidth') selected.set({AutoWidth:next===0,Width:next||75});
          else updateFormat();
        },
      });
      fields.set(id,components.get(el.id));
    }
    const dates=['DD/MM/YYYY','HH:NN:SS'].map(Format=>record({Format}));
    let preset;
    const presets=components.get(tagged(modal,panelTid+';grdDateFormat',null,{
      getStore:()=>store(()=>dates),
      getSelectionModel:()=>({select(rec){preset=rec;updateFormat();},getSelection:()=>preset?[preset]:[]}),
    }).id);
    tagged(modal,modalTid+';btnApply',()=>{
      applies++;
      rows=draft.map(({data},Index)=>({...data,Index}));
      modal.remove();
    },{});
    tagged(modal,modalTid+';btnCancel',()=>modal.remove(),{});
  }
  tagged(table,tableTid+';btnDataGridFormat',openFormat,{});
  function dispatchDownload() {
    const data=bytes??(exportFormat==='html'?Buffer.from('\uFEFF <!DOCTYPE html><html></html>')
      :Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from('[Content_Types].xml')]));
    resolveDownload({
      createReadStream:async()=>Readable.from([...data].map(byte=>Buffer.of(byte))),
      saveAs:async file=>{beforeStage?.();staged=file;writeFileSync(file,data);},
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
    waitForTimeout:async ms=>{elapsed+=ms*150;},
  };
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,
    pinned:{actions:new Map(),selectors:new Map()},execute:code=>{
      elapsed=0;
      class PollClock extends Date { static now(){return Date.now()+elapsed;} }
      // Match the Playwright VM: no process, Buffer or Node module loader.
      return runInNewContext(code,{Date:PollClock})(page);
    }});
  return {clicks,applies:()=>applies,staged:()=>staged,deleted:()=>deleted,
    modals:()=>document.querySelectorAll('.x-window').length,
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
    pinned:false,order_index:1,width:75,auto_width:true,use_custom_format:false,display_format:null});
  assert.equal(result.output.package_saved,false);
});

test('applies layout, refuses invalid visibility and numbering before clicks, and restores columns',async()=>{
  const f=tableFixture();
  const refused=await f.run({action:'columns',columns:{show_row_number:false,hide:['City']}});
  assert.equal(refused.error?.code,'TABLE_LAYOUT_INVALID');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(f.clicks,[]);
  assert.equal(f.applies(),0);
  const hide=['ID','Amount','Event','City','Active'];
  for (const columns of [{hide},{pin:hide}]) {
    const invalid=await f.run({action:'columns',columns});
    assert.equal(invalid.error?.code,'TABLE_LAYOUT_INVALID');
  }
  await assert.rejects(f.run({action:'columns',columns:{hide:['City'],pin:['City']}}),/TABLE_LAYOUT_INVALID/);
  const order=['Amount','ID','City','Event','Active'];
  const result=await f.run({action:'columns',columns:{
    hide:['City'],pin:['Amount'],order,show_row_number:false,show_record_number:true,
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

test('uses Format for numbers, dates and widths, cancels invalid masks, and applies resets',async()=>{
  const f=tableFixture();
  const request=format=>f.run({action:'format',format});
  const configured=await request({columns:[
    {column:'Amount',width:1000,decimals:2,thousands_separator:true,currency:'¤',scientific:true},
    {column:'Event',date_preset:'DD/MM/YYYY'},
    {column:'City',width:50},
  ]});
  assert.equal(configured.status,'SUCCEEDED',JSON.stringify(configured));
  assert.equal(configured.output.columns[1].display_format,'2|true|¤|true');
  assert.equal(configured.output.columns[1].width,1000);
  assert.equal(configured.output.columns[1].sample_result,'sample Amount');
  assert.equal(configured.output.columns[2].display_format,'DD/MM/YYYY');
  assert.equal(configured.output.columns[3].width,50);
  assert.equal(configured.output.package_saved,false);
  const custom=await request({columns:[{column:'Amount',custom_mask:'0.00E+00'},{column:'Event',custom_mask:'DD.MM.YYYY'}]});
  assert.equal(custom.status,'SUCCEEDED',JSON.stringify(custom));
  assert.equal(custom.output.columns[1].display_format,'0.00E+00');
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
  const all=await request({reset_all_widths:true,reset_all_formats:true,restore_order:true});
  assert.equal(all.status,'SUCCEEDED',JSON.stringify(all));
  assert.ok(all.output.columns.every(row=>row.auto_width && !row.use_custom_format));
});

test('cancels Format if the Studio width editor rejects an in-range width',async()=>{
  const f=tableFixture({rejectWidth:99});
  const result=await f.run({action:'format',format:{columns:[{column:'ID',width:99}]}});
  assert.equal(result.error?.code,'TABLE_FORMAT_INVALID');
  assert.equal(f.applies(),0);
  assert.equal(f.modals(),0);
});

function exportDir(t) {
  const dir=mkdtempSync(resolve('.table-layout-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('admits only an explicit format-matching destination inside the working directory',async t=>{
  const dir=exportDir(t);
  const f=tableFixture();
  const run=(destination_path,overwrite=false)=>f.run({action:'export',export:{format:'html',destination_path,overwrite}});
  const existing=join(dir,'existing.html');
  writeFileSync(existing,'keep');
  const sym=join(dir,'linked.html');
  symlinkSync(existing,sym,'file');
  const directory=join(dir,'directory.html');
  mkdirSync(directory);
  const alias=join(dir,'alias');
  symlinkSync(dir,alias,'junction');
  for (const path of ['../table.html',join(dir,'nested','table.html'),join(dir,'table.xlsx'),join(alias,'table.html'),
    '',join(dir,'bad\0.html')]) await assert.rejects(run(path),/TABLE_EXPORT_PATH_INVALID/);
  await assert.rejects(run(existing),/TABLE_EXPORT_EXISTS/);
  await assert.rejects(run(sym,true),/TABLE_EXPORT_EXISTS/);
  await assert.rejects(run(directory,true),/TABLE_EXPORT_EXISTS/);
  assert.equal(readFileSync(existing,'utf8'),'keep');
  assert.equal(f.staged(),undefined);
});

test('confirms warnings explicitly, verifies XLSX and HTML before publishing, and checks the disk receipt',async t=>{
  const dir=exportDir(t);
  const f=tableFixture({warning:true});
  const destination_path=join(dir,'warning.xlsx');
  const args={action:'export',export:{format:'xlsx',destination_path}};
  const refused=await f.run(args);
  assert.equal(refused.error?.code,'TABLE_EXPORT_CONFIRMATION_REQUIRED',JSON.stringify(refused));
  assert.equal(refused.effect_possible,false);
  assert.equal(lstatSync(destination_path,{throwIfNoEntry:false}),undefined);
  assert.equal(f.modals(),0);
  const confirmed=await f.run({...args,export:{...args.export,confirm_large_export:true}});
  assert.equal(confirmed.status,'SUCCEEDED',JSON.stringify(confirmed));
  assert.deepEqual(confirmed.output.export,{format:'xlsx',destination_path,size_bytes:23,
    signature_verified:true,format_signature:'zip_ooxml'});
  assert.equal(confirmed.output.package_saved,false);
  assert.equal(f.deleted(),1);
  assert.equal(lstatSync(f.staged(),{throwIfNoEntry:false}),undefined);

  const html=join(dir,'table.htm');
  writeFileSync(html,'old');
  const good=await tableFixture().run({action:'export',export:{format:'html',destination_path:html,overwrite:true}});
  assert.equal(good.status,'SUCCEEDED',JSON.stringify(good));
  assert.equal(good.output.export.format_signature,'html');
  assert.match(readFileSync(html,'utf8'),/<!DOCTYPE html>/i);
  writeFileSync(html,Buffer.alloc(good.output.export.size_bytes));
  assert.throws(()=>operation().validateReceipt({parameters:{...identity,action:'export',return_to_scenario:true,
    export:{format:'html',destination_path:html}}},good),/TABLE_EXPORT_INVALID_SIGNATURE/);
});

test('deletes invalid or empty downloads without creating or replacing the destination',async t=>{
  const dir=exportDir(t);
  for (const [format,bytes] of [['xlsx',Buffer.from([0x50,0x4b,3,4])],
    ['html',Buffer.from('not html')],['html',Buffer.alloc(0)]]) {
    const f=tableFixture({bytes});
    const destination_path=join(dir,'bad.'+format);
    const result=await f.run({action:'export',export:{format,destination_path}});
    assert.equal(result.error?.code,'TABLE_EXPORT_INVALID_SIGNATURE',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(f.staged(),undefined);
    assert.equal(f.deleted(),1);
    assert.equal(lstatSync(destination_path,{throwIfNoEntry:false}),undefined);
  }
});

test('preserves a file created at the destination during a no-overwrite export',async t=>{
  const destination_path=join(exportDir(t),'concurrent.html');
  const f=tableFixture({beforeStage:()=>writeFileSync(destination_path,'concurrent result')});
  const result=await f.run({action:'export',export:{format:'html',destination_path}});
  assert.equal(result.error?.code,'TABLE_EXPORT_EXISTS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(readFileSync(destination_path,'utf8'),'concurrent result');
  assert.equal(lstatSync(f.staged(),{throwIfNoEntry:false}),undefined);
});
