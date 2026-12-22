import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {FILTER_OPERATORS} from '../lib/filter-parameters.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Duplicates rejects a search restricted to an unspecified column', () => {
  const op = findStudioOp('dock_visualizer_duplicates');
  const f = createStudioFixture();
  const request = {operation_id:'op-1', document_id:'doc-1', workflow_id:'wf-1', node_id:'node-1',
    action:'search',search:{query:'apple',scope:'in_column',column:'Word'}};
  assert.equal(op?.prepare(request, f.workspaceContext).parameters.search.column,'Word');
  assert.throws(()=>op.prepare({...request,search:{query:'apple',scope:'in_column'}},f.workspaceContext),/SEARCH_COLUMN_REQUIRED/);
});

const exportFixtures = [
  ['xlsx',Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from('[Content_Types].xml')])],
  ['html',Buffer.from('<!DOCTYPE html><html></html>')],
];
for (const [format, bytes] of exportFixtures) {
  test('Duplicates publishes only a verified '+format+' export and cleans staging', async t=>{
    const {mkdtemp,readFile,readdir,rm,writeFile} = await import('node:fs/promises');
    const {createHash} = await import('node:crypto');
    const {tmpdir} = await import('node:os');
    const {join} = await import('node:path');
    const op = findStudioOp('dock_visualizer_duplicates');
    const f = createStudioFixture();
    const artifacts = await mkdtemp(join(tmpdir(),'duplicates-fixture-'));
    t.after(()=>rm(artifacts,{recursive:true,force:true}));
    f.workspaceContext.studioWorkspace.metadata.artifacts = artifacts;
    const binding = {document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1'};
    const admitted = op.prepare({operation_id:'export-1',...binding,action:'export',format},f.workspaceContext);
    const operation = {id:'export-1',action:op.action,...admitted};
    op.beforeExecute(operation);
    const browser = {operation_id:operation.id,action_key:op.action.action_key,action_revision:'1',
      status:'SUCCEEDED',phase:'downloaded',effect_possible:true,cleanup_complete:true,output:{
        ...binding,action:'export',returned_to_scenario:true,package_saved:false,save:0,save_as:0,wizard:0,
        data:{download:{format,file_name:admitted.exportPaths.fileName}},
      }};
    await writeFile(admitted.exportPaths.tempDownloadPath,'invalid');
    assert.throws(()=>op.finalize(operation,browser),/INVALID_SIGNATURE/);
    await writeFile(admitted.exportPaths.tempDownloadPath,bytes);
    const receipt = op.finalize(operation,browser);
    op.validateReceipt(operation,receipt);
    const proof = receipt.output.data.export;
    assert.equal(proof.sha256,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(proof.temp_cleaned,true);
    assert.deepEqual(await readFile(join(artifacts,proof.relative_path)),bytes);
    assert.deepEqual(await readdir(join(artifacts,'ml-visualizer-exports')),['duplicates.'+format]);
    assert.deepEqual(op.finalize(operation,browser),receipt);
  });
}

function duplicatesFixture() {
  const op = findStudioOp('dock_visualizer_duplicates');
  const f = createStudioFixture();
  const view_id = '11111111-1111-4111-8111-111111111111';
  const port_id = '22222222-2222-4222-8222-222222222222';
  const tid = 'MF;TF-1;ViewsForm';
  const root = f.addElement(f.document.body,'div',{tid});
  const scope = f.addElement(root,'div',{tid:tid+';DuplicatesView'});
  const port = f.addElement(root,'div',{tid:tid+';cntPorts;'+port_id});
  const node = {FGuid:'node-1',data:{}};
  const panel = {el:{dom:port}};
  const dom = el=>({el:{dom:el}});
  class ViewsForm {}
  class DuplicatesViewVendor {}
  class DuplicatesView {}
  const record = {data:{Key:'K',Dup:true,Con:false,DupGroup:3,ConGroup:null,$RowIndex:1,$RecIndex:10}};
  const grid = {getStore:()=>f.makeStore([record]),getColumns:()=>[
    {dataIndex:'Key'},{dataIndex:'Dup',hidden:true},{dataIndex:'Con'},{dataIndex:'DupGroup'},
  ]};
  const base = Object.assign(new DuplicatesView(),{FView:dom(scope),FStatus:4,
    FDuplicateColumnName:'Dup',FDuplicateIndexColumnName:'DupGroup',
    FContradictionColumnName:'Con',FContradictionIndexColumnName:'ConGroup',
    FInputColumnNames:[],FOutputColumnNames:['Key'],Items:{grdData:grid}});
  f.controller.FController = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FActiveViewGuid:view_id,
    FPortList:{[port_id]:{Type:1,Panel:panel}},
    FViewDescList:{[view_id]:{PortPanel:panel,Vendor:new DuplicatesViewVendor(),BaseView:base}},
  });
  f.prepReceipt.chartManageBinding = {node,session:{controller:f.controller}};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  f.page.waitForTimeout = async ()=>{throw Error('Fixture did not settle');};
  f.page.mouse = {click:async (x,y)=>f.document.elementFromPoint(x,y).click?.()};
  let index = 0;
  const control = (parent,tid,click,ext={},options={})=>{
    const el = f.addElement(parent,'div',{tid,ext,...options});
    el.rect = {x:20+index++*25,y:100,width:20,height:20};
    el.click = click;
    return f.components.get(el.id);
  };
  const button = (id,click,ext)=>control(scope,tid+';DuplicatesView;'+id,click,ext);
  const dialog = (name,ext)=>control(f.document.body,'MF;ModalWindow_'+name,null,{modal:true,...ext},
    {className:'x-window'}).el.dom;
  const request = {operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
    view_guid:view_id,return_to_scenario:false};
  const run = async patch=>{
    const admitted = op.prepare({...request,...patch},f.workspaceContext);
    const task = {...admitted.browserTask,operationId:request.operation_id,deadline:Date.now()+15000};
    const receipt = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page}));
    op.validateReceipt(admitted,receipt);
    return receipt;
  };
  return {op,f,base,grid,record,scope,request,run,button,control,dialog};
}

test('Duplicates reads both flags and native indices when either role list is empty', async ()=>{
  const receipt = await duplicatesFixture().run({action:'read'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.deepEqual(receipt.output.data.table.rows,[
    {row:1,duplicate:true,contradiction:false,values:{Key:'K',Con:false,DupGroup:3,$RowIndex:1,$RecIndex:10}},
  ]);
  assert.deepEqual(receipt.output.data.columns.map(c=>[c.name,c.role,c.visible]),[
    ['Key','output',true],['Dup','duplicate',false],['Con','contradiction',true],['DupGroup','duplicate',true],
  ]);
});

function lockingDuplicatesFixture() {
  const ui = duplicatesFixture();
  const badge = ui.control(ui.scope,'ContradictionHeader',null,{dataIndex:'Conflicting',
    hide() { this.hidden = true; },show() { this.hidden = false; }}, {className:'bg-duplicates-con-col'});
  const dup = {dataIndex:'Duplicate',tdCls:'bg-duplicates-dup-col',
    hide() { this.hidden = true; },show() { this.hidden = false; }};
  const group = {dataIndex:'DupGroup',cls:'bg-duplicates-dup-col'};
  ui.grid.getColumns = ()=>[];
  ui.grid.lockedGrid = {headerCt:{getGridColumns:()=>[{dataIndex:'Key',cls:'bg-duplicates-input-col'},group]}};
  ui.grid.normalGrid = {headerCt:{getGridColumns:()=>[
    {dataIndex:'Result',tdCls:'bg-duplicates-output-col'},dup,badge,
  ]}};
  delete ui.base.FDuplicateColumnName;
  delete ui.base.FContradictionColumnName;
  ui.base.FOutputColumnNames = [];
  ui.record.data = {Key:{IsNull:false,Value:'a',ValueText:'a'},
    Result:{IsNull:true,Value:'stale'},Duplicate:{Value:true,ValueText:'Да'},
    Conflicting:{ValueText:'Да'},DupGroup:{Value:3}};
  return {ui,dup,badge,group};
}

test('Duplicates reads wrapped values and class-based roles across a locking grid', async ()=>{
  const {ui} = lockingDuplicatesFixture();
  const receipt = await ui.run({action:'read'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.deepEqual(receipt.output.data.table.rows,[
    {row:1,duplicate:true,contradiction:true,values:{Key:'a',Result:null,Duplicate:true,Conflicting:'Да',DupGroup:3}},
  ]);
  assert.deepEqual(receipt.output.data.columns.map(c=>[c.name,c.role]),[
    ['Key','input'],['DupGroup','duplicate'],['Result','output'],['Duplicate','duplicate'],['Conflicting','contradiction'],
  ]);
});

test('Duplicates hides and shows the flag without changing the group column', async ()=>{
  const {ui,dup,badge,group} = lockingDuplicatesFixture();
  for (const [kind,column] of [['duplicate',dup],['contradiction',badge]]) {
    for (const visible of [false,true]) {
      const receipt = await ui.run({action:'layout',flag:{kind,visible}});
      assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
      assert.equal(!column.hidden,visible);
      assert.equal(group.hidden,undefined);
    }
  }
});

function filterFixture(ui,{interruptList=false}={}) {
  const {f,button,dialog,control,scope} = ui;
  let saved = {enabled:false,rows:[]}, pressed = 0;
  const record = data=>({data});
  const fields = [record({Value:'Key',DataType:5})];
  const operators = Object.values(FILTER_OPERATORS).map(({code})=>record({Value:code}));
  const columns = ['colRelationType','colValue'].map(itemId=>({itemId}));
  let dialogNumber = 0;
  const child = (root,key,fn,ext)=>control(root,root.getAttribute('data-tid')+';'+key,fn,ext);
  button('btnDataGridFilter',()=>{
    const draft = structuredClone(saved);
    const plugin = {
      startEdit(row,column) {
        this.editing = true;
        this.context = {record:row,column};
        if (column.itemId === 'colRelationType') {
          this.activeEditor = {field:{
            isXType:()=>true,valueField:'Value',
            getStore:()=>({findRecord:(_,code)=>operators.find(r=>r.data.Value === code)}),
            setValue:code=>{row.data.RelationType = code;},fireEvent() {},
          }};
        } else {
          const field = child(root,'field-'+ ++dialogNumber);
          addInput(field.el.dom,value=>{row.data.CompareValue = value;});
          this.activeEditor = {field};
        }
      },
      completeEdit() { this.editing = false; },
    };
    const root = dialog('BrowseFilter',{Controller:{FModalWindowContent:{
      FFilterItemsStore:dynamicStore(draft.rows),FColumnInfoStore:dynamicStore(fields),
      FCellEditing:plugin,GetEnable:()=>draft.enabled,
    }}});
    let deleting;
    const grid = child(root,'BrowseFilter',null,{getColumnManager:()=>({getColumns:()=>columns}),
      getView:()=>({getNode:row=>{ deleting = row; return grid.el.dom; }})});
    const cell = f.addElement(grid.el.dom,'td');
    cell.setAttribute('data-columnid','colDelete');
    control(cell,'delete-condition',()=>draft.rows.splice(draft.rows.indexOf(deleting),1),{}, {className:'x-action-col-icon'});
    child(root,'btnAddOR',()=>draft.rows.push(record({IsOperatorRecord:true})));
    child(root,'btnAdd',()=>draft.rows.push(record({Name:'Key',DataType:5,RelationType:4,CompareValue:'K'})));
    child(root,'chkEnableFilter;DisplayEl',()=>{draft.enabled = !draft.enabled;});
    child(root,'btnApply',()=>{saved = draft; root.remove();});
    child(root,'btnCancel',()=>root.remove());
    child(root,'PropTriggerEditor;pickerfield;trg_picker',()=>{
      const values = [];
      const list = dialog('ValueListEditor-1');
      scope.classList.add('bg-mask-message');
      const close = ()=>{ scope.classList.remove('bg-mask-message'); list.remove(); };
      let pending;
      const enter = addInput(child(list,'VariantFieldEditor;value').el.dom,value=>{pending = value;});
      child(list,'grdCheckList',null,{getStore:()=>dynamicStore(values)});
      child(list,'btnAdd',()=>{assert.equal(enter.isConnected,true);});
      f.page.keyboard = {press:async key=>{
        assert.equal(key,'Enter');
        if (interruptList) throw Error('Fixture interrupted the list edit');
        pressed++;
        values.push(record({Checked:true,Value:pending}));
      }};
      child(list,'btnApply',()=>{
        plugin.context.record.data.CompareValueList = values.map(row=>row.data.Value);
        close();
      });
      child(list,'btnCancel',close);
    });
  });
  function addInput(parent,setValue) {
    const input = f.addElement(parent,'input',{ext:{setValue}});
    input.setAttribute('componentid',input.id);
    f.components.get(input.id).inputEl = {dom:input};
    return input;
  }
  function dynamicStore(rows) {
    return {...f.makeStore(rows,{loaded:false,filtered:true}),getRange:()=>rows,getCount:()=>rows.length,
      getData:()=>({items:rows,getSource:()=>({items:rows})})};
  }
  return {pressed:()=>pressed};
}

for (const [label,condition,cancel] of [
  ['applies',{operator:'=',value:'K'},false],
  ['cancels',{operator:'=',value:'Other'},true],
  ['commits a new list value with Enter',{operator:'in',values:['New']},false],
]) {
  test('Duplicates filter '+label+' through serialized browser code', async ()=>{
    const ui = duplicatesFixture();
    const filterUI = filterFixture(ui);
    assert.match(ui.op.browserCode({}),/async function replaceFilter\(/);
    const groups = [[{field:'Key',...condition}]];
    const receipt = await ui.run({action:'filter',filter:{enabled:true,groups},cancel});
    assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
    assert.deepEqual(receipt.output.data.filter,cancel ? {enabled:false,groups:[]} :
      {enabled:true,groups:[[{...groups[0][0],case_sensitive:false}]]});
    assert.equal(filterUI.pressed(),condition.values ? 1 : 0);
  });
}

test('Duplicates applies AND/OR with a list, cancels a replacement, and resets the saved filter', async ()=>{
  const ui = duplicatesFixture();
  const filterUI = filterFixture(ui);
  const groups = [
    [{field:'Key',operator:'in',values:['New']},{field:'Key',operator:'=',value:'Other'}],
    [{field:'Key',operator:'=',value:'K'}],
  ];
  const expected = {enabled:true,groups:groups.map(group=>group.map(row=>({...row,case_sensitive:false})))};
  const applied = await ui.run({action:'filter',filter:{enabled:true,groups}});
  assert.equal(applied.status,'SUCCEEDED',JSON.stringify(applied));
  assert.deepEqual(applied.output.data.filter,expected);
  assert.equal(filterUI.pressed(),1);

  const reset = {enabled:false,groups:[]};
  const cancelled = await ui.run({action:'filter',filter:reset,cancel:true});
  assert.equal(cancelled.status,'SUCCEEDED',JSON.stringify(cancelled));
  assert.deepEqual(cancelled.output.data.filter,expected);
  const cleared = await ui.run({action:'filter',filter:reset});
  assert.equal(cleared.status,'SUCCEEDED',JSON.stringify(cleared));
  assert.deepEqual(cleared.output.data.filter,reset);
});

test('Duplicates closes the nested editor and its filter after an interrupted edit', async ()=>{
  const ui = duplicatesFixture();
  filterFixture(ui,{interruptList:true});
  const filter = {enabled:true,groups:[[{field:'Key',operator:'in',values:['New']}]]};
  const receipt = await ui.run({action:'filter',filter});
  assert.equal(receipt.error?.code,'ML_VISUALIZER_UNCONFIRMED');
  assert.equal(ui.f.document.querySelectorAll('.x-window').length,0);
});

test('Duplicates applies numeric format controls and rolls them back on cancel', async ()=>{
  const ui = duplicatesFixture();
  let width = 30, displayFormat = '';
  const applied = [];
  let ready = false;
  ui.f.page.waitForTimeout = async ()=>{
    assert.equal(ready,false);
    ready = true;
  };
  ui.button('btnDataGridFormat',()=>{
    ready = false;
    const root = ui.dialog('BrowseFormat-2');
    const field = {data:{Name:'Key',Width:width,DisplayFormat:displayFormat}};
    let selected, draftWidth = width, decimals, thousands, maskMode = true;
    ui.control(root,'grdFields',null,{getStore:()=>ui.f.makeStore([field]),
      getSelectionModel:()=>({getSelection:()=>[selected],select:row=>{selected = row;}})});
    ui.control(root,'edtWidth',null,{getValue:()=>draftWidth,setValue:value=>{draftWidth = value;}});
    const format = ui.control(root,'BrowseFormatPanel;cntFormat;cnt-1').el.dom;
    let enabled = false;
    ui.control(format,'BrowseFormatPanel;cntFormat;cnt-1;chb',null,{isDisabled:()=>!ready,setValue:value=>{enabled = value;}});
    ui.control(root,'cbFormatStr',null,{isDisabled:()=>!enabled,setValue:value=>{maskMode = value;}});
    ui.control(root,'edtDecimalDigit',null,{isDisabled:()=>!enabled || maskMode,
      getValue:()=>decimals,setValue:value=>{decimals = value;}});
    ui.control(root,'cbThousand',null,{isDisabled:()=>!enabled || maskMode,
      getValue:()=>thousands,setValue:value=>{thousands = value;}});
    const mask = ()=>decimals === undefined ? displayFormat : String(decimals)+'/'+String(thousands);
    ui.control(root,'edtFormatStr',null,{getValue:mask});
    ui.control(root,'btnApply',()=>{
      width = draftWidth;
      displayFormat = mask();
      applied.push({decimals,thousands});
      root.remove();
    });
    ui.control(root,'btnCancel',()=>root.remove());
  });
  const format_spec = {column:'Key',width:60,decimals:2,thousands_separator:true};
  const result = await ui.run({action:'format',format_spec});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.format.width,60);
  assert.deepEqual(applied,[{decimals:2,thousands:true}]);
  const cancelled = await ui.run({action:'format',format_spec:{...format_spec,width:100,decimals:3},cancel:true});
  assert.equal(cancelled.status,'SUCCEEDED',JSON.stringify(cancelled));
  assert.equal(cancelled.output.data.cancelled,true);
  assert.equal(cancelled.output.data.format.display_format,displayFormat);
  assert.equal(width,60);
  assert.equal(applied.length,1);
});

test('Duplicates reads back the sorting options applied in BrowseSorting', async ()=>{
  const ui = duplicatesFixture();
  const sorting = {FSortingStore:ui.f.makeStore([]),FLocaleAware:false,FBufferWhole:false};
  ui.base.FBrowseViewSortingController = sorting;
  ui.button('btnDataGridSort',()=>{
    const root = ui.dialog('BrowseSorting');
    let localeAware = sorting.FLocaleAware;
    ui.control(root,'grdSorting',null,{getStore:()=>sorting.FSortingStore});
    ui.control(root,'chkLocaleAware',()=>{localeAware = !localeAware;},{getValue:()=>localeAware});
    ui.control(root,'chkBufferWhole',null,{getValue:()=>sorting.FBufferWhole});
    ui.control(root,'btnApply',()=>{sorting.FLocaleAware = localeAware; root.remove();});
  });
  const result = await ui.run({action:'sort',sort:{keys:[],locale_aware:true}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.data.sort,{keys:[],locale_aware:true,buffer_whole:false});
});

test('Duplicates jumps to a row through BrowseGoToLine', async ()=>{
  const ui = duplicatesFixture();
  const focus = {FCurrentSelectedCell:[0,'Key']};
  ui.base.FBrowseViewDataGrid = focus;
  ui.grid.getStore = ()=>ui.f.makeStore([ui.record,{data:{Key:'K',$RowIndex:2}}]);
  const cell = ui.control(ui.scope,'cell',()=>{
    const menu = ui.f.addElement(ui.f.document.body,'div',{tid:'MF;mnContextData',className:'x-menu'});
    const entry = ui.control(menu,'MF;mnContextData;mniGoToLine',()=>{
      menu.remove();
      const root = ui.dialog('BrowseGoToLine');
      let row;
      ui.control(root,'BrowseGoToLine;cbbRowNo',null,{maxValue:2,setValue:value=>{row = value;}});
      ui.control(root,'btnApply',()=>{focus.FCurrentSelectedCell = [row-1,'Key']; root.remove();});
    },{},{text:'Перейти к строке',className:'x-menu-item'});
    ui.control(entry.el.dom,'MF;mnContextData;mniGoToLine;text',null,{}, {text:'Перейти к строке'});
  }).el.dom;
  ui.grid.getView = ()=>({getCell:()=>cell});
  const result = await ui.run({action:'go_to_row',row_number:2});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.focused_cell.row,2);
});

for (const [format,bytes] of exportFixtures) test('Duplicates verifies the '+format+' export from its Studio menu item', async t=>{
  const {mkdtemp,readFile,readdir,rm,writeFile} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const ui = duplicatesFixture();
  const {op,f,request,button,control} = ui;
  const artifacts = await mkdtemp(join(tmpdir(),'duplicates-inspect-'));
  t.after(()=>rm(artifacts,{recursive:true,force:true}));
  f.workspaceContext.studioWorkspace.metadata.artifacts = artifacts;
  const interrupt = format === 'html';
  let resolveDownload, downloads = 0, lost = false;
  const exportButton = button('btnExport',null,{showMenu() {
    const menu = f.addElement(f.document.body,'div',{tid:'MF;btnExport;mn',className:'x-menu'});
    const entries = exportFixtures.map(([kind],index)=>control(menu,index ? 'mn.ch-1' : 'mn.ch',()=>{
      assert.equal(kind,format);
      downloads++;
      menu.remove();
      resolveDownload({saveAs:path=>writeFile(path,bytes),failure:async()=>null,delete:async()=>{}});
    }));
    this.menu = {el:{dom:menu},hide:()=>menu.remove(),items:{items:entries}};
  }});
  exportButton.getMenu = ()=>exportButton.menu;
  f.page.waitForEvent = ()=>new Promise(resolve=>{resolveDownload = resolve;});
  const runtime = createActionRuntime({...f.workspaceContext,pinned:{actions:new Map(),selectors:new Map()},
    execute:async code=>{
      const result = await runInNewContext(code,{})(f.page);
      if (interrupt && result.phase === 'downloaded' && !lost) {
        lost = true;
        throw Error('Fixture lost the download response');
      }
      return structuredClone(result);
    }});
  const result = await runtime.runStudioOp(op,{...request,action:'export',format});
  const inspect = ()=>runtime.inspect({operationId:request.operation_id});
  let outcome = result;
  if (interrupt) {
    assert.equal(lost,true,JSON.stringify(result));
    assert.equal(result.error?.code,'ML_VISUALIZER_UNCONFIRMED');
    const {output} = await inspect();
    assert.equal(output.state,'resolved',JSON.stringify(output.outcome));
    outcome = output.outcome;
    assert.deepEqual((await inspect()).output.outcome,outcome);
  }
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.phase,'verified');
  assert.equal(outcome.output.data.export.temp_cleaned,true);
  assert.deepEqual(await readFile(join(artifacts,outcome.output.data.export.relative_path)),bytes);
  assert.deepEqual(await readdir(join(artifacts,'ml-visualizer-exports')),['duplicates.'+format]);
  assert.equal(downloads,1);
});
