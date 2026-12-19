import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {prepareNodeTarget} from '../lib/node-target.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {tableSeedOutputRequest} from './support/studio-live-table-manage.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const op = () => findStudioOp('dock_visualizer_table_manage');

test('live Table seed can connect the scenario variable output Output_Var-4', async () => {
  const document_id = 'doc';
  const workflow_ref = {workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
    prefix:'MF;TF-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
  const ref = node_id => ({document_id,workflow_id:workflow_ref.workflow_id,node_id});
  const source = {ref:ref('source'),type:'variables.user',label:'Scenario variables',position:{x:80,y:80},
    inputs:[],outputs:[],variable_outputs:[{kind:'variables',port:0,native_index:4,port_guid:'source-port'}]};
  const graph = {document_id,workflow_ref,complete:true,interaction_ready:true,dom_epoch:1,
    nodes:[source],links:[],variable_links:[]};
  const {operation_id,target,inputs,variable_inputs} = tableSeedOutputRequest({document_id,workflow_ref,inputs:[]},source);
  const request = {document_id,workflow_ref,target,inputs,variable_inputs};
  const adapter = {
    observe:async () => structuredClone(graph),
    preflight:async () => {},
    positionMatches:(node, position) => node.position.x === position.x && node.position.y === position.y,
    mutate:async ({kind,parameters}) => {
      if (kind === 'create') {
        graph.nodes.push({ref:ref('table'),type:target.type,label:'Table',position:parameters.position,
          inputs:[],outputs:[0],variable_inputs:[{kind:'variables',port:0,native_index:0,port_guid:'table-port'}]});
      } else {
        assert.equal(kind,'connect');
        graph.variable_links.push({...parameters.edge,source_port_guid:'source-port',target_port_guid:'table-port'});
      }
      return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
    },
  };
  const result = await prepareNodeTarget({request,operation:{id:operation_id,deadline:Date.now()+10_000},
    adapter,record:async event => event});
  assert.equal(result.status,'SUCCEEDED',result.error);
  assert.equal(graph.variable_links[0]?.output,0);
});

test('Dock registers Table management with all card and report actions', () => {
  assert.ok(op());
  assert.equal(op().action.action_key, 'visualizer.table.manage');
  assert.deepEqual(op().tool.inputSchema.properties.action.enum, [
    'cards_list', 'card_create', 'card_rename', 'card_clone', 'card_copy', 'card_cut',
    'card_paste', 'card_delete', 'card_delete_all', 'report_add', 'report_show',
    'report_rename', 'report_reload', 'report_delete',
  ]);
});

const first = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';

test('cards_list reports Table on its native port and preserves neighboring kinds', async () => {
  const ui = fixture({otherCard:true});
  const result = await ui.success({action:'cards_list'});
  assert.deepEqual(result.cards.map(({view_guid,kind}) => [view_guid,kind]), [[first,'Table'],[other,'Chart']]);
  assert.equal(result.cards_total,2);
  assert.equal(result.cards_truncated,false);
});

test('card inventory stays inside its receipt budget and reports the full count', async () => {
  const ui = fixture({extraTables:45});
  const result = await ui.success({action:'cards_list'});
  assert.equal(result.cards_total,46);
  assert.equal(result.cards_truncated,true);
  assert.ok(result.cards.length > 0 && result.cards.length <= 40);
});

test('create adds a second Table to an explicit port and optionally renames it', async () => {
  const ui = fixture({otherPort:true});
  await ui.refuse({action:'card_create',output_port:'Output_DataTree-2'},'VISUALIZER_INCOMPATIBLE_OUTPUT');
  const result = await ui.success({action:'card_create', output_port:'Output_Data-1', name:'Second table'});
  assert.equal(result.kind,'Table');
  assert.equal(result.name,'Second table');
  assert.notEqual(result.view_guid,other);
  const added = await ui.success({action:'card_create', output_port:'Output_Data-1', return_to_scenario:false});
  assert.equal(added.name,'Таблица');
  assert.equal((await ui.success({action:'cards_list'})).cards_total,1);
  assert.equal((await ui.success({action:'cards_list', output_port:'Output_Data-1'})).cards_total,3);
});

test('rename, clone and delete on a mixed port preserve foreign cards', async () => {
  const ui = fixture({otherCard:true});
  await ui.refuse({action:'card_clone', view_guid:other},'VISUALIZER_CARD_NOT_FOUND');
  await ui.success({action:'card_rename', name:'Renamed'});
  const {cloned_view_guid} = await ui.success({action:'card_clone', view_guid:first});
  await ui.refuse({action:'card_rename', name:'Ambiguous'},'VISUALIZER_CARD_REQUIRED');
  await ui.success({action:'card_delete', view_guids:[first,cloned_view_guid]});
  assert.deepEqual((await ui.success({action:'cards_list'})).cards.map(row => row.kind),['Chart']);
});

test('delete all uses the requested port and preserves Tables on other ports', async () => {
  const ui = fixture({otherPort:true});
  await ui.success({action:'card_create'});
  assert.equal((await ui.success({action:'card_delete_all'})).deleted_total,2);
  assert.deepEqual((await ui.success({action:'cards_list',output_port:'Output_Data-1'})).cards
    .map(row => row.view_guid),[other]);
  assert.equal((await ui.success({action:'card_delete_all',output_port:'Output_Data-1'})).deleted_total,1);
});

test('copy and paste confirm all Table copies after the clipboard workflow has warmed', async () => {
  const ui = fixture({staggerPaste:true,clipboardGetter:true});
  const {cloned_view_guid} = await ui.success({action:'card_clone'});
  const ids = [first,cloned_view_guid];
  assert.deepEqual((await ui.success({action:'card_copy',view_guids:ids})).view_guids,ids);
  assert.deepEqual(ui.warmed,['clipboard','scenario']);
  const pasted = await ui.success({action:'card_paste'});
  assert.equal(pasted.pasted_view_guids.length,2);
  assert.ok(pasted.pasted_view_guids.every(id => !ids.includes(id)));
  assert.equal(pasted.target_output_port,'Output_Data-0');
  assert.equal(pasted.target_node_id,'source');
  assert.deepEqual(ui.warmed,['clipboard','scenario','clipboard','scenario']);
});

test('Cut probes restore the native buffer and paste moves the Table to its target', async () => {
  const ui = fixture({delayedCut:true});
  await ui.success({action:'card_cut'});
  assert.deepEqual(ui.cutClipboard(),[first]);
  assert.deepEqual(ui.warmed,['clipboard','scenario']);
  const result = await ui.success({action:'card_paste',target_node_id:'target',target_output_port:'Output_Data-1'});
  assert.deepEqual(result.pasted_view_guids,[first]);
  assert.equal(ui.cutClipboard(),null);
  assert.equal((await ui.success({action:'cards_list'})).cards_total,0);
  assert.deepEqual((await ui.success({action:'cards_list',node_id:'target',output_port:'Output_Data-1'}))
    .cards.map(row => row.view_guid),[first]);
});

test('paste back onto the Cut source waits for the buffer to be consumed', async () => {
  const ui = fixture({delayedPaste:true});
  await ui.success({action:'card_cut'});
  assert.deepEqual((await ui.success({action:'card_paste'})).pasted_view_guids,[first]);
  assert.equal(ui.cutClipboard(),null);
});

for (const warmup of ['missing selectAsyncValue', 'missing objectId', 'throws', 'rejects', 'times out']) {
  test(`copy, cut and paste succeed when clipboard warmup ${warmup}`, async () => {
    const ui = fixture({warmup});
    await ui.success({action:'card_copy'});
    assert.equal((await ui.success({action:'card_paste'})).pasted_view_guids.length,1);
    await ui.success({action:'card_cut',view_guid:first});
    assert.deepEqual((await ui.success({action:'card_paste'})).pasted_view_guids,[first]);
    assert.equal(ui.cutClipboard(),null);
  });
}

test('clipboard warmup reads both clipboard workflows and the native scenario workflow', async () => {
  const ui = fixture({nativeWorkflow:true});
  await ui.success({action:'card_copy'});
  assert.deepEqual(ui.warmed,['clipboard','clipboard getter','native scenario']);
});

test('paste refuses an empty buffer, foreign vendor and incompatible port', async () => {
  const ui = fixture();
  await ui.refuse({action:'card_paste'},'TABLE_CLIPBOARD_EMPTY');
  assert.equal(ui.pasteActivations(),0);
  await ui.success({action:'card_copy'});
  await ui.refuse({action:'card_paste',target_output_port:'Output_DataTree-2'},'VISUALIZER_INCOMPATIBLE_OUTPUT');
  assert.ok(ui.atGraph());
  const foreign = fixture({otherCard:true,cutClipboard:[other]});
  await foreign.refuse({action:'card_paste'},'VISUALIZER_INCOMPATIBLE_OUTPUT');
  assert.equal(foreign.pasteActivations(),0);
  assert.deepEqual(foreign.cutClipboard(),[other]);
});

test('nested report add clears intermediate placements and report commands preserve the source card', async () => {
  const ui = fixture();
  const group_path = ['Ops','Daily','Sales'];
  await ui.success({action:'report_add',group_path});
  await ui.refuse({action:'report_show',group_path:['Ops']},'TABLE_REPORT_NOT_FOUND');
  await ui.refuse({action:'report_show',group_path:['Ops','Daily']},'TABLE_REPORT_NOT_FOUND');
  const view = await ui.success({action:'report_show',group_path});
  assert.equal(view.reports[0].kind,'Table');
  assert.equal(view.reports_total,1);
  await ui.success({action:'report_rename',group_path,name:'Daily sales'});
  assert.equal((await ui.success({action:'cards_list'})).cards[0].name,'Daily sales');
  assert.equal((await ui.success({action:'report_reload',group_path})).reloaded,true);
  assert.equal((await ui.success({action:'report_delete',group_path})).source_card_retained,true);
  await ui.refuse({action:'report_show',group_path},'TABLE_REPORT_NOT_FOUND');
  assert.equal((await ui.success({action:'cards_list'})).cards_total,1);
});

test('report groups support the root, preexisting groups and clean refusals', async () => {
  const ui = fixture();
  await ui.refuse({action:'report_add',group_path:['Absent'],create_groups:false},'TABLE_REPORT_GROUP_NOT_FOUND');
  await ui.refuse({action:'report_add',group_path:['Conflict']},'TABLE_REPORT_GROUP_CONFLICT');
  assert.deepEqual((await ui.success({action:'report_add'})).group_path,[]);
  assert.equal((await ui.success({action:'report_add'})).already_in_group,true);
  assert.deepEqual((await ui.success({action:'report_show',group_path:[],return_to_scenario:false})).group_path,[]);
  assert.equal((await ui.success({action:'cards_list'})).cards_total,1);
});

test('disabled report reload closes the menu and refuses before the confirmation', async () => {
  const ui = fixture({reloadDisabled:true});
  await ui.success({action:'report_add'});
  await ui.refuse({action:'report_reload'},'VISUALIZER_PREFLIGHT');
  assert.equal(ui.hasOpenMenu(),false);
  assert.equal(ui.atGraph(),true);
  assert.equal((await ui.success({action:'report_show'})).reports_total,1);
});

test('blank names and group segments refuse before Studio is called', async () => {
  const ui = fixture();
  await assert.rejects(ui.run({action:'card_create',name:'  '}),/TABLE_CARD_NAME_INVALID/);
  await assert.rejects(ui.run({action:'card_rename'}),/TABLE_CARD_NAME_INVALID/);
  await assert.rejects(ui.run({action:'report_add',group_path:[' ']}),/TABLE_REPORT_GROUP_INVALID/);
  assert.equal(ui.browserCalls(),0);
});

function fixture(options={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,pkg,components,workspaceContext}=ui;
  const metadata=workspaceContext.studioWorkspace.metadata;
  const body=document.body, prefix='MF;TF-1';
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
  let seq=0, operation=0, menuIds=0, browserCalls=0;
  let viewsRoot, reportRoot, currentReport, dialog, editor, edit, selected=[], control=false;
  let clipboard;
  const warmed = [];
  const clipboardFlow = {}, clipboardGetterFlow = {};
  if (options.nativeWorkflow) workflow.FWorkFlow = {};
  const flowIds = new Map([
    [workflow,'scenario'],[clipboardFlow,'clipboard'],[clipboardGetterFlow,'clipboard getter'],
    [workflow.FWorkFlow,'native scenario'],
  ]);
  globals.setTimeout = setTimeout;
  globals.clearTimeout = clearTimeout;
  globals.bg.objectId = flow => flowIds.get(flow);
  globals.bg.selectAsyncValue = (flow, select, done) => {
    if (flow === clipboardFlow) {
      if (options.warmup === 'throws') throw Error('Clipboard workflow unavailable');
      if (options.warmup === 'rejects') return Promise.reject(Error('Clipboard workflow unavailable'));
      if (options.warmup === 'times out') return;
    }
    warmed.push(...select(flow));
    done();
  };
  if (options.warmup === 'missing selectAsyncValue') delete globals.bg.selectAsyncValue;
  if (options.warmup === 'missing objectId') delete globals.bg.objectId;
  const pendingStudioUpdates=[];
  let pasteActivations=0;
  let lastStep;
  const menus=[];
  const dismiss=()=>{ for (const menu of menus.splice(0)) menu.el.dom.remove(); };
  globals.Ext.menu={Manager:{hideAll:dismiss}};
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
  const outputs=['Output_Data-0','Output_Data-1','Output_DataTree-2'];
  let node, ports, activeViews, selectedCell;
  const nodes=['source','target'].map(id=>{
    const tid=prefix+';Graph;'+id;
    const value={FGuid:id,FCell:{},data:{}};
    const drawing=el(graph,tid,()=>{selectedCell=value.FCell;});
    value.FCell.drawing=drawing;
    const available=outputs.map((name,index)=>({
      FGuid:'port-'+index,FType:1,parent:value,FCell:{parent:value.FCell,tid:tid+';'+name},
    }));
    value.FPorts=[{FCollection:available}];
    el(graph,tid+';Visualizers',()=>{
      node=value;
      ports=available;
      activeViews={FGuid:id,FModelNode:value.data,ParentNode:workflow};
      openViews();
    });
    return value;
  });
  scenario.FDiagram={FNodes:{FCollection:nodes},TestIdentifier:{GetId:cell=>cell.tid},
    FmxGraph:{container:graph,getSelectionCells:()=>selectedCell?[selectedCell]:[],
      view:{getState:cell=>({shape:{node:cell.drawing}})}}};
  class ViewsForm {}
  class ReportsForm {}
  class ReportsTreeNode {}
  class ReportsGroupTreeNode {}
  const browseVendorInterface=Symbol('IBGBrowseViewVendor');
  globals.bg.IBGBrowseViewVendor=browseVendorInterface;
  class BrowseViewVendor {
    async QueryInterface(iid) { return iid===browseVendorInterface?this:null; }
  }
  class ChartViewVendor {
    async QueryInterface() { return null; }
  }
  const sourceRows=new Map([[first,{name:'Sales',port:0,node:'source'}]]);
  if (options.otherCard) sourceRows.set(other,{name:'Chart',port:0,node:'source',chart:true});
  if (options.otherPort) sourceRows.set(other,{name:'Other port',port:1,node:'source'});
  const clipboardBuffer=(ids,Cut)=>({Cut,Nodes:ids.map(id=>({
    id,
    get_Guid:async()=>id,
    get_Vendor:async()=>sourceRows.get(id).chart?new ChartViewVendor():new BrowseViewVendor(),
  }))});
  if (options.cutClipboard) clipboard=clipboardBuffer(options.cutClipboard,true);
  globals.bg.viewers={common:{ModelViewsClipboard:{
    ...(options.clipboardGetter ? {GetWorkflow:()=>clipboardFlow} : {WorkFlow:clipboardFlow}),
    ...(options.nativeWorkflow ? {GetWorkflow:async()=>clipboardGetterFlow} : {}),
    IsPastable:()=>Boolean(clipboard && !clipboard.Cut),
    GetBuffer:()=>{
      const buffer=clipboard;
      if (buffer?.Cut) clipboard=null;
      return buffer;
    },
    SetBuffer:buffer=>{clipboard=buffer;},
  }}};
  const reportsTree=Object.assign(new ReportsTreeNode(),{ParentNode:pkg,entries:new Set(),children:new Map()});
  const nextId=()=>other.slice(0,-5)+String(++seq).padStart(5,'0');
  for (let i=0; i<(options.extraTables??0); i++)
    sourceRows.set(nextId(),{name:'Table '+i,port:0,node:'source'});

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

  function drawCards(root,model,rows) {
    model.FViewDescList={};
    for (const [id,row] of rows) {
      if (row.node!==node.FGuid) continue;
      const panel=model.FPortList?.[ports[row.port].FGuid]?.Panel;
      const card=el(panel.el.dom,root.getAttribute('data-tid')+';ViewerCard-'+seq);
      const desc={Vendor:row.chart?new ChartViewVendor():new BrowseViewVendor(),PortPanel:panel,ViewerCard:{FView:dom(card),FGuid:id}};
      model.FViewDescList[id]=desc;
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        selected=control?[...selected,id]:[id];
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
    dialog=el(body,'dialog',undefined,{className:'x-window x-message-box',text});
    let input;
    if (withInput) {
      const holder=el(dialog,'msgbox;cnt;cnt;txt');
      input=el(holder,null,()=>input.focus(),{tag:'input'});
    }
    el(dialog,'msgbox;tlb;'+button,()=>{
      dialog.remove();
      dialog=null;
      root.className='x-panel';
      invoke(input?.value);
    });
  }
  function openViews() {
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    graph.style.display='none';
    viewsRoot=el(body,viewsTid);
    controller.Node.data.node=activeViews;
    selected=[];
    const model=Object.assign(new ViewsForm(),{
      FView:dom(viewsRoot),FModelNode:node.data,FCardsContextMenu:{hide:dismiss},Items:{},FPortList:{},
      FReports:reportsTree,
      async DoShowNode(group) {
        assert.equal(group,reportsTree);
        assert.equal(menus.length,0);
        openReport(group);
      },
    });
    controller.FController=model;
    let selection = [];
    model.Items.pnlVendors = {getSelectionModel:()=>({getSelection:()=>selection})};
    el(viewsRoot,viewsTid+';colVendors_Визуализаторы>Табличное_представление>Таблица;TreeText',()=>{
      selection = [{data:{text:'Таблица',vendor:new BrowseViewVendor()}}];
    });
    for (const [index,port] of ports.entries()) {
      const panel=el(viewsRoot,viewsTid+';cntPorts;'+port.FGuid);
      model.FPortList[port.FGuid]={Panel:{...dom(panel),title:'Port '+index}};
      el(panel,panel.getAttribute('data-tid')+';ViewerAddCard-'+seq,()=>{
        assert.equal(selection.length,1);
        sourceRows.set(nextId(),{name:'Таблица',port:index,node:node.FGuid});
        openViews();
      });
    }
    const addToReports=cmp(el(viewsRoot,viewsTid+';btnAddToReports',undefined,{ext:{disabled:true}}));
    // Groups created in this ViewsForm are missing from its Add to Reports menu.
    const newGroups=new Set();
    addToReports.showMenu=()=>{
      addToReports.menu=menu(addGroups(selected[0],reportsTree,newGroups));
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
      btnDelete:()=>removeCards([...selected]),btnDeleteAll:()=>removeCards(Object.keys(model.FViewDescList)),
    });
    function setClipboard(cut) {
      const ids=[...selected];
      const update=()=>{
        clipboard=clipboardBuffer(ids,cut);
        paste.disabled=false;
        paste.menu={};
      };
      if (options.delayedCut && cut) pendingStudioUpdates.push(update);
      else update();
    }
    function removeCards(ids) {
      modal('Удалить карточки?','yes',()=>{
        for (const id of ids) sourceRows.delete(id);
        openViews();
      });
    }
    function pasteInto(port) {
      dismiss();
      if (options.delayedPaste) pendingStudioUpdates.push(()=>applyPaste(port));
      else applyPaste(port);
    }
    function applyPaste(port) {
      if (port===2) {
        modal('Выбран не совместимый с портом визуализатор','ok',()=>{});
        return;
      }
      for (const [index,{id}] of clipboard.Nodes.entries()) {
        const row=sourceRows.get(id);
        if (clipboard.Cut) Object.assign(row,{port,node:node.FGuid});
        else if (options.staggerPaste && index>0) pendingStudioUpdates.push(()=>{
          sourceRows.set(nextId(),{...row,port,node:node.FGuid});
          openViews();
        });
        else sourceRows.set(nextId(),{...row,port,node:node.FGuid});
      }
      if (clipboard.Cut) clipboard=null;
      openViews();
    }
    const paste=cmp(el(viewsRoot,viewsTid+';btnPaste',()=>{
      pasteActivations++;
      pasteInto(0);
    },{ext:{disabled:!clipboard,menu:clipboard?{}:null}}));
    paste.showMenu=()=>{
      pasteActivations++;
      paste.menu=menu(outputs.map((_,i)=>({label:'Port '+i,invoke:()=>pasteInto(i)})));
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

  function addGroups(id,parent,newGroups) {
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
        if (name==='Conflict') {
          modal('Группа уже существует','ok',()=>{});
          return;
        }
        const group=Object.assign(new ReportsGroupTreeNode(),{FDisplayName:name,ParentNode:parent,entries:new Set(),children:new Map()});
        newGroups.add(group);
        parent.children.set(name,group);
        addHere(group);
      },true)},
    ...[...parent.children].filter(([,group])=>!newGroups.has(group))
      .map(([label,group])=>({label,children:()=>addGroups(id,group,newGroups)})),
    ];
  }

  function sourceContext(id) {
    dismiss();
    // FindReportsByView in Studio 7.4.2 sees only root and first-level placements.
    const matches=[reportsTree,...reportsTree.children.values()].filter(group=>group.entries.has(id));
    const choices=matches.map(group=>({
      label:group.FDisplayName??'Без группы',invoke:()=>openReport(group,id),
    }));
    const hasMenu=matches.some(group=>group!==reportsTree);
    const controls=menu([
      {label:'Показать в Отчетах',suffix:'ShowInReportsItemId',disabled:!matches.length,
        invoke:()=>openReport(matches[0],id),children:hasMenu?()=>choices:undefined},
    ]);
    controls.items.items[0].hasMenu=hasMenu;
  }
  function reportContext() {
    dismiss();
    controller.FController.FViewersContextMenu=menu([
      {label:'Перейти к исходному визуализатору',suffix:'mn.i',invoke:openViews},
      ...options.reloadMissing ? [] : [{label:'Перечитать данные',suffix:'btnReloadViewData',disabled:options.reloadDisabled,invoke:()=>{
        assert.ok(!options.reloadDisabled);
        modal('Перевыполнение расчетов может занять продолжительное время. Продолжить?','yes',()=>{});
      }}],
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
    async waitForTimeout() {
      if (pendingStudioUpdates.length) {
        pendingStudioUpdates.shift()();
        return;
      }
      throw Error('Fixture unexpectedly waited at '+lastStep);
    },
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
  const execute=async code=>{
    browserCalls++;
    return structuredClone(await runInNewContext(code)(page));
  };
  const runtime=createActionRuntime({...workspaceContext,execute,pinned:{actions:new Map(),selectors:new Map()}});
  const run=(patch,settings)=>runtime.runStudioOp(op(),{operation_id:'table-'+(++operation),document_id:'doc-1',
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch},settings);
  const success=async patch=>{
    const result=await run(patch);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.returned_to_scenario,patch.return_to_scenario??true);
    return result.output;
  };
  const refuse=async (patch,code)=>{
    const result=await run(patch);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error?.code,code,JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
  };
  return {run,success,refuse,browserCalls:()=>browserCalls,atGraph:()=>controller.FController===scenario,
    hasOpenMenu:()=>menus.length>0, pasteActivations:()=>pasteActivations,
    cutClipboard:()=>clipboard?.Cut?clipboard.Nodes.map(node=>node.id):null, warmed};
}
