import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,readFile,readdir,rm,symlink,truncate,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Dock registers the Chart companion with all lifecycle actions and a bounded description',()=>{
  const op=findStudioOp('dock_visualizer_chart_manage');
  assert.ok(op);
  assert.equal(op.action.action_key,'visualizer.chart.manage');
  assert.equal(op.enabled({userProfile:'studio'}),true);
  assert.equal(op.enabled({}),false);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,[
    'export','cards_list','card_rename','card_clone','card_copy','card_cut','card_paste',
    'card_delete','card_delete_all','report_add','report_show','report_rename','report_delete','report_reload',
  ]);
  assert.ok(Buffer.byteLength(op.tool.description)<=1024);
});

const op=()=>findStudioOp('dock_visualizer_chart_manage');
const files={
  svg:Buffer.from('<?xml version="1.0"?><svg/>'),
  png:Buffer.from('89504e470d0a1a0a','hex'),
  jpg:Buffer.from('ffd8ff','hex'),
  pdf:Buffer.from('%PDF-1.4'),
};
const first='11111111-1111-4111-8111-111111111111';
const second='22222222-2222-4222-8222-222222222222';

test('exports all four formats, retries the same operation without downloading, and preserves earlier files',async t=>{
  const f=await fixture(t);
  for (const [format,bytes] of Object.entries(files)) {
    const patch={action:'export',format,file_name:'sales.other',operation_id:'export-'+format};
    const result=await f.run(patch);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.export,{
      format,file_name:'sales.'+format,relative_path:'chart-exports/sales.'+format,size_bytes:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),signature_verified:true,temp_cleaned:true,
    });
    assert.deepEqual(await readFile(join(f.artifacts,result.output.export.relative_path)),bytes);
    assert.deepEqual(await f.run(patch),result);
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.returned_to_scenario,true);
  }
  const other=await f.run({action:'export',format:'pdf',file_name:'sales'});
  assert.equal(other.output.export.file_name,'sales-2.pdf');
  assert.equal(f.downloads(),5);
  assert.equal(f.downloadDeletes(),5);
  assert.ok(!JSON.stringify(other).includes(f.artifacts));
  assert.deepEqual((await f.exportFiles()).sort(),['sales-2.pdf','sales.jpg','sales.pdf','sales.png','sales.svg']);

  const recovered=await fixture(t,{onRecord(record) {
    if (record.phase==='studio_op_completed') throw Error('test journal unavailable');
  }});
  const operation_id='published-before-inspect';
  const unconfirmed=await recovered.run({action:'export',format:'pdf',operation_id});
  assert.equal(unconfirmed.error?.code,'CHART_MANAGE_UNCONFIRMED');
  const checked=await recovered.runtime.inspect({operationId:operation_id});
  assert.equal(checked.output.state,'resolved');
  assert.equal(checked.output.outcome.status,'SUCCEEDED');
  assert.equal(checked.output.outcome.output.export.file_name,'chart.pdf');
  assert.deepEqual(await recovered.exportFiles(),['chart.pdf']);
  assert.equal(recovered.downloads(),1);
});

test('rejects invalid bytes and cleans export temporary directories',async t=>{
  const f=await fixture(t,{bytes:Buffer.from('bogus')});
  const result=await f.run({action:'export',format:'png'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'CHART_EXPORT_INVALID_SIGNATURE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await f.exportFiles(),[]);

  for (const size of [0,25*1024*1024+1]) {
    const invalid=await fixture(t,{size});
    assert.equal((await invalid.run({action:'export',format:'png'})).error?.code,'CHART_EXPORT_INVALID_SIGNATURE');
    assert.deepEqual(await invalid.exportFiles(),[]);
  }
  const disabled=await fixture(t,{exportDisabled:true});
  assert.equal((await disabled.run({action:'export',format:'svg'})).error?.code,'CHART_EXPORT_UNAVAILABLE');
  assert.equal(disabled.atGraph(),true);
  assert.deepEqual(await disabled.exportFiles(),[]);
});

test('a canceled export cleans up and immediately unblocks Dock',async t=>{
  const failed=await fixture(t,{downloadFailure:true});
  const result=await failed.run({action:'export',format:'png',operation_id:'canceled'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'CHART_EXPORT_FAILED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(failed.atGraph(),true);
  assert.deepEqual(await failed.exportFiles(),[]);
  assert.equal(failed.downloadDeletes(),1);
  assert.equal((await failed.runtime.inspect({operationId:'canceled'})).output.state,'resolved');
  assert.equal((await failed.run({action:'cards_list'})).status,'SUCCEEDED');
});

test('rejects traversal, a symlink export directory, and leaves browser untouched',async t=>{
  const f=await fixture(t);
  for (const file_name of ['../test','a/b','a\\b','.hidden','a..b','a\0b','a'.repeat(65)]) {
    await assert.rejects(f.run({action:'export',format:'svg',file_name}),/CHART_EXPORT_FILE_NAME_INVALID/);
  }
  await symlink(f.artifacts,join(f.artifacts,'chart-exports'),'dir');
  await assert.rejects(f.run({action:'export',format:'svg'}),/CHART_EXPORT_DIRECTORY_INVALID/);
  assert.equal(f.downloads(),0);
  assert.equal(f.atGraph(),true);
});

test('inspect resolves an interrupted export after temporary download cleanup and unblocks Dock',async t=>{
  const f=await fixture(t,{disconnect:true});
  const result=await f.run({action:'export',format:'jpg',operation_id:'interrupted'});
  assert.equal(result.error?.code,'CHART_MANAGE_UNCONFIRMED');
  assert.equal(f.atGraph(),true);
  assert.deepEqual(await f.exportFiles(),[]);
  const checked=await f.runtime.inspect({operationId:'interrupted'});
  const {state,outcome}=checked.output;
  assert.equal(outcome.error?.code,'CHART_EXPORT_INTERRUPTED',JSON.stringify(outcome));
  assert.equal(outcome.status,'NOT_APPLIED');
  assert.equal(outcome.phase,'preconditions');
  assert.deepEqual(outcome.output,{});
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(state,'resolved');
  assert.deepEqual(await f.exportFiles(),[]);
  assert.equal((await f.run({action:'cards_list'})).status,'SUCCEEDED');
});

test('inspect removes temporary bytes written after the interrupted export was first cleaned up',async t=>{
  const saving=Promise.withResolvers();
  const resume=Promise.withResolvers();
  const transport=new AbortController();
  const f=await fixture(t,{async beforeSaveAs(path) {
    saving.resolve(path);
    await resume.promise;
    await mkdir(dirname(path),{recursive:true});
  }});
  const operationId='late-export';
  const exporting=f.run({action:'export',format:'pdf',operation_id:operationId},{signal:transport.signal});
  const path=await Promise.race([saving.promise,exporting.then(()=>{
    throw Error('Export completed before saveAs started');
  })]);
  const tempDir=dirname(path);
  transport.abort();
  try {
    assert.equal((await exporting).error?.code,'CHART_MANAGE_UNCONFIRMED');
    await assert.rejects(lstat(tempDir),{code:'ENOENT'});
  } finally {
    resume.resolve();
    assert.equal((await f.browserCall()).phase,'downloaded');
  }
  assert.deepEqual(await readFile(path),files.pdf);

  const {output:{state,outcome}}=await f.runtime.inspect({operationId});
  assert.equal(outcome.error?.code,'CHART_EXPORT_INTERRUPTED');
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(state,'resolved');
  await assert.rejects(lstat(tempDir),{code:'ENOENT'});
  assert.deepEqual(await f.exportFiles(),[]);
  assert.equal((await f.run({action:'cards_list'})).status,'SUCCEEDED');
});

test('card lifecycle selects labels, keeps cut originals until paste and supports a target port menu',async t=>{
  const f=await fixture(t);
  const a=async (action,patch={})=>{
    const result=await f.run({action,...patch});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    return result.output;
  };
  assert.deepEqual((await a('cards_list')).cards,[{view_guid:first,name:'Sales',kind:'Chart',output_port:'Output_Data-0'}]);
  assert.equal((await a('card_rename',{name:' Quarterly '})).name,'Quarterly');
  const clone=(await a('card_clone')).cloned_view_guid;
  const selection=[first,clone];
  assert.deepEqual((await a('card_copy',{view_guids:selection})).view_guids,selection);
  assert.equal((await f.run({action:'card_paste',target_output_port:'Output_DataTree-2'})).error?.code,'VISUALIZER_INCOMPATIBLE_OUTPUT');
  const target={target_output_port:'Output_Data-1'};
  const pasted=(await a('card_paste',target)).pasted_view_guids;
  assert.equal(pasted.length,2);
  assert.deepEqual((await a('card_cut',{view_guids:selection})).view_guids,selection);
  assert.equal((await a('cards_list')).cards_total,2);
  await a('card_paste',target);
  assert.equal((await a('cards_list')).cards_total,0);
  assert.deepEqual((await a('card_delete',{output_port:'Output_Data-1',view_guids:pasted})).deleted_view_guids,pasted);
  assert.equal((await a('card_delete_all',{output_port:'Output_Data-1'})).deleted_total,2);
  assert.equal((await a('cards_list',{output_port:'Output_Data-1'})).cards_total,0);
  assert.equal((await f.run({action:'card_paste'})).error?.code,'CHART_CLIPBOARD_EMPTY');
  await assert.rejects(f.run({action:'card_rename',name:'   '}),/CHART_CARD_NAME_INVALID/);
  assert.equal(f.chartEntries(),0);
});

test('report_add selects the source with a left click before opening the toolbar menu',async t=>{
  const f=await fixture(t);
  const result=await f.run({action:'report_add'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.sourceClicks,['left','right']); // Placement, then verification via «Показать в Отчетах».
});

test('report_add traverses existing groups in one menu opening',async t=>{
  const f=await fixture(t);
  const parent=['North','Quarterly'];
  const seeded=await f.run({action:'report_add',group_path:parent});
  assert.equal(seeded.status,'SUCCEEDED',JSON.stringify(seeded));
  const before=f.addMenuOpens();
  const group_path=[...parent,'Weekly'];
  const added=await f.run({action:'report_add',group_path});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.deepEqual(added.output.group_path,group_path);
  assert.equal(f.addMenuOpens()-before,1);

  const repeated=await f.run({action:'report_add',group_path,create_groups:false});
  assert.equal(repeated.status,'SUCCEEDED',JSON.stringify(repeated));
  assert.equal(repeated.output.already_in_group,true);
  assert.equal(f.addMenuOpens()-before,2);
});

test('report_add closes an unfocused toolbar menu on a missing group',async t=>{
  const f=await fixture(t);
  const result=await f.run({action:'report_add',group_path:['Missing'],create_groups:false});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'CHART_REPORT_GROUP_NOT_FOUND');
  assert.equal(f.atGraph(),true);
});

test('report operations handle dynamic menus, both show shapes, and preserve the source on removal',async t=>{
  const f=await fixture(t);
  const a=async (action,patch={})=>{
    const result=await f.run({action,...patch});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    return result.output;
  };
  const missing=await f.run({action:'report_show'});
  assert.equal(missing.error?.code,'CHART_REPORT_NOT_FOUND',JSON.stringify(missing));
  await assert.rejects(f.run({action:'report_add',group_path:[' ']}),/CHART_REPORT_GROUP_INVALID/);
  assert.equal((await f.run({action:'report_add',group_path:['Missing'],create_groups:false})).error?.code,'CHART_REPORT_GROUP_NOT_FOUND');
  assert.equal((await a('report_add')).already_in_group,false);
  assert.deepEqual((await a('report_show',{group_path:[]})).group_path,[]);
  assert.equal((await a('report_add')).already_in_group,true);
  const group_path=['North','Quarterly'];
  await a('report_add',{group_path});
  const shown=await a('report_show',{group_path});
  assert.deepEqual(shown.group_path,group_path);
  assert.equal(shown.view_guid,first);
  assert.deepEqual(shown.reports,[{report_id:'report-'+first,name:'Sales',kind:'Chart'}]);
  const missingSubgroup=await f.run({action:'report_show',group_path:['North','Missing']});
  assert.equal(missingSubgroup.status,'NOT_APPLIED');
  assert.equal(missingSubgroup.error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal(f.atGraph(),true);
  await a('report_rename',{group_path,name:'Shared name'});
  assert.equal((await a('cards_list')).cards[0].name,'Shared name');
  assert.equal((await a('report_reload',{group_path})).reloaded,true);
  assert.equal((await a('report_delete',{group_path})).source_card_retained,true);
  assert.equal((await f.run({action:'report_show',group_path})).error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal((await a('report_show',{group_path:[]})).reports[0].name,'Shared name');
  const leftOpen=await f.run({action:'report_show',group_path:[],return_to_scenario:false});
  assert.equal(leftOpen.output.returned_to_scenario,false);
  assert.equal((await a('cards_list')).cards[0].view_guid,first);
  assert.ok(f.dynamicIds()>10);
});

test('report_delete refuses a subgroup containing only a different chart with the same name',async t=>{
  const f=await fixture(t);
  assert.equal((await f.run({action:'card_rename',name:'Диаграмма'})).status,'SUCCEEDED');
  const clone=await f.run({action:'card_clone'});
  const cloneId=clone.output.cloned_view_guid;
  const group_path=['North','Weekly'];
  assert.equal((await f.run({action:'report_add',view_guid:first,group_path:['North']})).status,'SUCCEEDED');
  assert.equal((await f.run({action:'report_add',view_guid:cloneId,group_path})).status,'SUCCEEDED');

  const deleted=await f.run({action:'report_delete',view_guid:first,group_path});
  assert.equal(deleted.status,'NOT_APPLIED',JSON.stringify(deleted));
  assert.equal(deleted.error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal(deleted.effect_possible,false);
  assert.equal(deleted.cleanup_complete,true);
  assert.equal(f.atGraph(),true);
  const leftOpen=await f.run({action:'report_delete',view_guid:first,group_path,return_to_scenario:false});
  assert.equal(leftOpen.error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal(f.atGraph(),false);
  const shown=await f.run({action:'report_show',view_guid:cloneId,group_path});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.deepEqual(shown.output.reports,[{report_id:'report-'+cloneId,name:'Диаграмма',kind:'Chart'}]);
});

test('reports distinguish same-name charts within a subgroup',async t=>{
  const f=await fixture(t);
  const clone=await f.run({action:'card_clone'});
  const cloneId=clone.output.cloned_view_guid;
  const group_path=['North','Quarterly'];
  for (const patch of [{view_guid:first},{view_guid:first,group_path},{view_guid:cloneId,group_path}]) {
    const added=await f.run({action:'report_add',...patch});
    assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  }
  const shown=await f.run({action:'report_show',view_guid:cloneId,group_path});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.deepEqual(shown.output.reports.map(row=>row.report_id),['report-'+first,'report-'+cloneId]);

  const deletion=await f.run({action:'report_delete',view_guid:first,group_path});
  assert.equal(deletion.status,'SUCCEEDED',JSON.stringify(deletion));
  assert.equal(deletion.output.source_card_retained,true);
  assert.equal(f.atGraph(),true);
  const remaining=await f.run({action:'report_show',view_guid:cloneId,group_path});
  assert.deepEqual(remaining.output.reports.map(row=>row.report_id),['report-'+cloneId]);
});

test('a progress mask prevents confirming card deletion',async t=>{
  const f=await fixture(t,{busyDialog:true});
  const result=await f.run({action:'card_delete'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.confirmations(),0);
});

async function fixture(t,options={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,pkg,components,workspaceContext}=ui;
  const artifacts=await mkdtemp(join(tmpdir(),'chart-manage-'));
  t.after(()=>rm(artifacts,{recursive:true,force:true}));
  const metadata=workspaceContext.studioWorkspace.metadata;
  metadata.artifacts=artifacts;
  const body=document.body, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', reportsTid=prefix+';ReportsForm';
  const crumbTid=prefix+';Navigation>Сценарий';
  class TabForm {
    SetNode(record) {
      assert.equal(record.data.node,workflow);
      graphOnly();
    }
  }
  globals.bg.app.TabForm=TabForm;
  Object.setPrototypeOf(controller,TabForm.prototype);
  controller.FMapStore={GetNodeByRef:node=>({data:{node}})};
  metadata.workflowRef.navigation_path=[{tid:crumbTid}];
  const scenario=controller.FController;
  const dom=el=>({el:{dom:el}});
  let seq=0, operation=0, downloaded=0, downloadDeletes=0, chartEntries=0, menuIds=0, confirmations=0;
  let viewsRoot, reportRoot, currentReport, chartRoot, clipboard, dialog, editor, edit, selected=[], control=false;
  let resolveDownload, lost=options.disconnect, lastStep, interruptedBrowserCall;
  const menus=[];
  const sourceClicks=[];
  let addMenuOpens=0;
  const dismiss=()=>{ for (const menu of menus.splice(0)) menu.el.dom.remove(); };
  const el=(parent,tid,click,{ext={},tag='div',text='',className=''}={})=>{
    const element=ui.addElement(parent,tag,{tid,text,className,ext});
    element.rect={x:20+seq++*26,y:40,width:24,height:24};
    element.click=click??(()=>{});
    element.querySelector=selector=>element.querySelectorAll(selector)[0]??null;
    element.focus=()=>{editor=element;};
    return element;
  };
  const cmp=element=>components.get(element.id);
  const graph=el(body,prefix+';ModelForm;cmpDiagram');
  const drawing=el(graph,nodeTid);
  const node={FGuid:'source',FCell:{},data:{}};
  const outputs=['Output_Data-0','Output_Data-1','Output_DataTree-2'];
  const ports=outputs.map((name,index)=>({
    FGuid:'port-'+index,FType:1,parent:node,FCell:{parent:node.FCell,tid:nodeTid+';'+name},
  }));
  node.FPorts=[{FCollection:ports}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:cell=>cell.tid},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],view:{getState:()=>({shape:{node:drawing}})}}};
  const activeViews={FGuid:'source',FModelNode:node.data,ParentNode:workflow};
  class ViewsForm {}
  class ReportsForm {}
  class ReportsTreeNode {}
  class ReportsGroupTreeNode {}
  class ChartViewVendor {}
  class ChartView {}
  const sourceRows=new Map([[first,{name:'Sales',port:0}]]);
  const reportsTree=Object.assign(new ReportsTreeNode(),{ParentNode:pkg,entries:new Set(),children:new Map()});
  const getGroup=(parent,name)=>parent.children.get(name);
  const nextId=()=>second.slice(0,-5)+String(++seq).padStart(5,'0');

  function graphOnly() {
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    controller.Node.data.node=workflow;
    controller.FController=scenario;
    graph.style.display='';
  }
  const crumb=el(body,crumbTid,graphOnly,{ext:{_node:{data:{node:workflow}}}});
  el(graph,nodeTid+';Visualizers',openViews);

  function drawCards(root,model,rows) {
    model.FViewDescList={};
    for (const [id,row] of rows) {
      const panel=model.FPortList?.[ports[row.port].FGuid]?.Panel;
      const card=el(panel?.el.dom??root,root.getAttribute('data-tid')+';ViewerCard-'+seq,options=>{
        if (options?.clickCount===2) openChart(model,desc,id);
      });
      const desc={Vendor:new ChartViewVendor(),PortPanel:panel,ViewerCard:{FView:dom(card),FGuid:id}};
      model.FViewDescList[id]=desc;
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        selected=control?[...selected,id]:[id];
        sourceClicks.push(options?.button??'left');
        model.Items.btnAddToReports.disabled=false;
        if (options?.button==='right') sourceContext(id);
      },{text:row.name});
    }
  }

  function buttons(root,entries) {
    for (const [key,invoke] of Object.entries(entries)) el(root,root.getAttribute('data-tid')+';'+key,invoke);
  }
  function rename(root,redraw) {
    const field=el(root,root.getAttribute('data-tid')+';fldDisplayName');
    const input=el(field,null,undefined,{tag:'input'});
    input.value=sourceRows.get(selected[0]).name;
    edit=()=>{
      sourceRows.get(selected[0]).name=input.value;
      redraw();
    };
  }
  function modal(text,button,invoke,withInput=false) {
    dismiss();
    const root=controller.FController.FView.el.dom;
    root.className='x-panel bg-mask-message';
    const busy=options.busyDialog?el(root,null,undefined,{className:'x-mask-msg'}):null;
    dialog=el(body,'dialog',undefined,{className:'x-window x-message-box',text});
    let input;
    if (withInput) {
      const holder=el(dialog,'msgbox;cnt;cnt;txt');
      input=el(holder,null,()=>input.focus(),{tag:'input'});
    }
    el(dialog,'msgbox;tlb;'+button,()=>{
      confirmations++;
      dialog.remove();
      dialog=null;
      root.className='x-panel';
      busy?.remove();
      invoke(input?.value);
    });
  }
  function openViews() {
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    chartRoot=null;
    graph.style.display='none';
    viewsRoot=el(body,viewsTid);
    controller.Node.data.node=activeViews;
    selected=[];
    const model=Object.assign(new ViewsForm(),{FView:dom(viewsRoot),FModelNode:node.data,FCardsContextMenu:{},Items:{},FPortList:{}});
    controller.FController=model;
    for (const [index,port] of ports.entries()) {
      const panel=el(viewsRoot,viewsTid+';cntPorts;'+port.FGuid);
      model.FPortList[port.FGuid]={Panel:{...dom(panel),title:'Port '+index}};
    }
    const addToReports=cmp(el(viewsRoot,viewsTid+';btnAddToReports',undefined,{ext:{disabled:true}}));
    addToReports.showMenu=()=>{
      addMenuOpens++;
      addToReports.menu=menu(addGroups(selected[0],reportsTree));
    };
    addToReports.hideMenu=()=>{if (menus.includes(addToReports.menu)) dismiss();};
    model.Items.btnAddToReports=addToReports;
    drawCards(viewsRoot,model,sourceRows);
    buttons(viewsRoot,{
      btnRename:()=>rename(viewsRoot,openViews),
      btnClone:()=>{
        sourceRows.set(nextId(),{...sourceRows.get(selected[0])});
        openViews();
      },
      btnCopy:()=>setClipboard(false),btnCut:()=>setClipboard(true),
      btnDelete:()=>removeCards([...selected]),btnDeleteAll:()=>removeCards([...sourceRows.keys()]),
    });
    function setClipboard(cut) {
      clipboard={cut,ids:[...selected]};
      paste.disabled=false;
      paste.menu={};
    }
    function removeCards(ids) {
      modal('Удалить карточки?','yes',()=>{
        for (const id of ids) sourceRows.delete(id);
        openViews();
      });
    }
    function pasteInto(port) {
      dismiss();
      if (port===2) {
        modal('Выбран несовместимый с портом визуализатор','ok',()=>{});
        return;
      }
      for (const id of clipboard.ids) {
        const row=sourceRows.get(id);
        if (clipboard.cut) row.port=port;
        else sourceRows.set(nextId(),{...row,port});
      }
      if (clipboard.cut) clipboard=null;
      openViews();
    }
    const paste=cmp(el(viewsRoot,viewsTid+';btnPaste',()=>pasteInto(0),{ext:{disabled:!clipboard,menu:clipboard?{}:null}}));
    paste.showMenu=()=>{paste.menu=menu(outputs.map((_,i)=>({label:'Port '+i,invoke:()=>pasteInto(i)})));};
  }

  function openChart(model,desc,id) {
    chartEntries++;
    chartRoot=el(viewsRoot,viewsTid+';ChartView');
    desc.BaseView=Object.assign(new ChartView(),{FStatus:4,FView:dom(chartRoot)});
    model.FActiveViewGuid=id;
    el(chartRoot,prefix+';Navigation>Визуализаторы',openViews);
    const button=cmp(el(chartRoot,viewsTid+';ChartView;spltBtnExport',undefined,{ext:{disabled:options.exportDisabled??false}}));
    button.showMenu=()=>{
      button.menu=menu(Object.keys(files).map(format=>({label:'Экспорт в '+format.toUpperCase(),invoke:()=>{
        dismiss();
        downloaded++;
        resolveDownload({
          async saveAs(path) {
            if (options.beforeSaveAs) await options.beforeSaveAs(path);
            await writeFile(path,options.bytes??files[format]);
            if (options.size!==undefined) await truncate(path,options.size);
          },
          async failure() { return options.downloadFailure?'canceled':null; },
          async delete() { downloadDeletes++; },
          suggestedFilename:()=>'/browser/chart.'+format,
        });
      }})));
    };
  }

  function menu(specs,prefix='mn') {
    const root=el(body,prefix,undefined,{className:'x-menu'});
    const result={...dom(root),items:{items:[]}};
    menus.push(result);
    for (const {label,invoke,children,suffix,disabled} of specs) {
      const item=cmp(el(root,prefix+';'+(suffix??'mn.i-'+(++menuIds)),invoke,{text:label,ext:{text:label,disabled}}));
      if (children) {
        item.menu={};
        item.showMenu=()=>{item.menu=menu(children());};
        item.el.dom.hover=()=>{if (!item.menu.el) item.showMenu();};
      }
      result.items.items.push(item);
    }
    return result;
  }

  function addGroups(id,parent) {
    function addHere(group) {
      dismiss();
      if (group.entries.has(id)) {
        const toast=ui.showInfoToast();
        toast.textContent='Визуализатор уже добавлен';
        toast.querySelectorAll('[data-tid]').forEach(node=>{node.rect={x:0,y:0,width:0,height:0};});
      } else group.entries.add(id);
    }
    return [
      {label:'Без группы',invoke:()=>addHere(parent)},
      {label:'Создать группу...',invoke:()=>modal('Создание группы','ok',name=>{
        const group=Object.assign(new ReportsGroupTreeNode(),{FDisplayName:name,ParentNode:parent,entries:new Set(),children:new Map()});
        parent.children.set(name,group);
        addHere(group);
      },true)},
      ...[...parent.children].map(([label,group])=>({label,children:()=>addGroups(id,group)})),
    ];
  }

  function sourceContext(id) {
    dismiss();
    const placements=group=>[
      ...(group.entries.has(id)?[group]:[]),
      ...[...group.children.values()].flatMap(placements),
    ];
    const matches=placements(reportsTree);
    const choices=[...reportsTree.children].filter(([,group])=>placements(group).length)
      .map(([label,group])=>({label,invoke:()=>openReport(group,id)}));
    if (reportsTree.entries.has(id))
      choices.push({label:'Без группы',invoke:()=>openReport(reportsTree,id)});
    const controls=menu([
      {label:'Показать в Отчетах',suffix:'ShowInReportsItemId',disabled:!matches.length,
        invoke:()=>openReport(matches[0],id),children:matches.length>1?()=>choices:undefined},
    ]);
    controls.items.items[0].hasMenu=matches.length>1;
  }
  function reportContext() {
    dismiss();
    controller.FController.FViewersContextMenu=menu([
      {label:'Перейти к исходному визуализатору',suffix:'mn.i',invoke:openViews},
      {label:'Перечитать данные',suffix:'btnReloadViewData',invoke:()=>{
        modal('Перевыполнение расчетов может занять продолжительное время. Продолжить?','yes',()=>{});
      }},
      {label:'Удалить',suffix:'btnDelete',invoke:()=>{
        modal('Вы действительно хотите удалить выделенное?','yes',()=>{
          for (const id of selected) currentReport.entries.delete(id);
          openReport(currentReport);
        });
      }},
    ]);
  }
  function openReport(group,selectedId) {
    crumb.style.display='none';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    reportRoot=el(body,reportsTid);
    currentReport=group;
    controller.Node.data.node=group;
    selected=selectedId?[selectedId]:[];
    const model=Object.assign(new ReportsForm(),{FView:dom(reportRoot),FReportCards:{},FGroupCards:{}});
    controller.FController=model;
    for (const id of group.entries) {
      const reportId='report-'+id;
      const card=el(reportRoot,reportsTid+';ReportAnalyticCard-'+seq);
      const name=sourceRows.get(id).name;
      model.FReportCards[reportId]={
        FId:reportId,FDisplayName:name,FView:dom(card),FSelectionState:Number(id===selectedId),FStatus:4,
        FData:{get_Guid:async()=>reportId,get_ViewNode:async()=>({get_Guid:async()=>id})},
      };
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        selected=[id];
        if (options?.button==='right') reportContext();
      },{text:name});
    }
    for (const [name,child] of group.children) {
      const card=el(reportRoot,reportsTid+';ReportGroupCard-'+seq,options=>{
        if (options?.clickCount===2) openReport(child);
      });
      model.FGroupCards[name]={FId:name,FDisplayName:name,FView:dom(card)};
    }
    buttons(reportRoot,{
      btnRename:()=>rename(reportRoot,()=>openReport(currentReport)),
    });
    el(reportRoot,reportsTid+';btnReloadViewData').style.display='none';
  }

  const page={
    async evaluate(code) {
      lastStep=typeof code==='string'?code.match(/"step":"([a-z_]+)"/)?.[1]:undefined;
      const value=typeof code==='string'?runInNewContext(code,globals):runInNewContext('('+code+')()',globals);
      return structuredClone(await value);
    },
    async waitForTimeout() { throw Error('Fixture unexpectedly waited at '+lastStep); },
    waitForEvent() { return new Promise(resolve=>{resolveDownload=resolve;}); },
    mouse:{
      click:async(x,y,options)=>document.elementFromPoint(x,y).click(options),
      move:async(x,y)=>document.elementFromPoint(x,y).hover?.(),
    },
    keyboard:{
      down:async key=>{assert.equal(key,'Control'); control=true;},
      up:async key=>{assert.equal(key,'Control'); control=false;},
      async press(key) {
        if (key==='Escape') {
          // A toolbar menu opened with showMenu() has no keyboard focus.
          if (!menus.includes(controller.FController.Items?.btnAddToReports?.menu)) dismiss();
        }
        else if (key==='Control+a') editor.value='';
        else if (key==='Enter') edit();
      },
      async insertText(value) { editor.value=value; },
    },
  };
  const execute=async (code,{signal}={})=>{
    const browserCall=runInNewContext(code)(page);
    if (signal) interruptedBrowserCall=browserCall;
    const result=await (signal
      ? Promise.race([browserCall,once(signal,'abort').then(()=>signal.throwIfAborted())])
      : browserCall);
    if (lost && result.phase==='downloaded') {
      lost=false;
      throw Error('test transport disconnected');
    }
    return structuredClone(result);
  };
  const runtime=createActionRuntime({...workspaceContext,execute,onRecord:options.onRecord,pinned:{actions:new Map(),selectors:new Map()}});
  const run=(patch,settings)=>runtime.runStudioOp(op(),{operation_id:'manage-'+(++operation),document_id:'doc-1',
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch},settings);
  return {run,runtime,artifacts,browserCall:()=>interruptedBrowserCall,downloads:()=>downloaded,downloadDeletes:()=>downloadDeletes,chartEntries:()=>chartEntries,
    confirmations:()=>confirmations,sourceClicks,addMenuOpens:()=>addMenuOpens,
    dynamicIds:()=>menuIds,atGraph:()=>controller.FController===scenario,exportFiles:()=>readdir(join(artifacts,'chart-exports'))};
}
