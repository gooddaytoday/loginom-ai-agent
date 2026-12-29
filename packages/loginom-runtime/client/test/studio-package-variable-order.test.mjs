import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_package_variable_order';

function gridFixture(options = {}) {
  const ui = createStudioFixture(options);
  const {controller, globals, document, pkg, workflow, addElement} = ui;
  const {prefix} = ui.workspaceContext.studioWorkspace.metadata.workflowRef;
  const tid = suffix => prefix+';PackageVariablesForm;'+suffix;
  const records = (options.names ?? ['Zulu','Echo','Delta','Alpha','Beta','Gamma','Omega']).map((Name,Index) => ({
    data:{Index,Name,DisplayName:Index===1?'match':Name,Description:'demo',DataType:4,DataValue:BigInt(Index),Hidden:false,Readonly:false},
  }));
  const detail = [];
  let visibleRows = [];
  let selected = [];
  let query = '';
  const sorter = (property,direction) => ({
    getProperty:()=>property,getDirection:()=>direction,
    sort:(a,b)=>(direction==='ASC'?1:-1)*String(a.data[property]).localeCompare(String(b.data[property])),
  });
  globals.Ext.util = {Sorter:{createComparator:sorters=>sorters[0].sort}};
  let sorters = [sorter('Index','ASC')];
  const initialSorters = sorters;
  const variables = {ParentNode:pkg};

  class PackageVariablesForm {}
  class PackageListForm {}
  class CollectionProxy {
    enablePaging = false;
  }
  globals.bg.ext = {CollectionProxy};
  const proxy = new CollectionProxy();
  Object.assign(globals.bg.app,{PackageVariablesForm,PackageListForm});
  const body = document.body;
  const scenarioForm = controller.FController;
  const diagram = addElement(body,'div',{tid:prefix+';ModelForm;cmpDiagram'});
  scenarioForm.FDiagram = {FmxGraph:{container:diagram}};
  const tiles = addElement(body,'div');
  const tile = addElement(tiles,'div',{tid:prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Переменные',text:'Переменные'});
  const root = addElement(body,'div');
  const gridElement = addElement(root,'div',{tid:tid('grdPackageVariables'),ext:{}});
  const table = addElement(gridElement,'div',{tid:tid('grdPackageVariables;tbl'),ext:{getStore:()=>store}});
  const search = addElement(root,'div',{tid:tid('edtFilter'),ext:{
    getValue:()=>query,
    setValue(value) { query = value; refresh(); },
  }});
  const clear = addElement(search,'div',{tid:tid('edtFilter;trg_ClearFilterTrigger')});
  clear.click = () => { query = ''; refresh(); };
  const filter = {getProperty:()=> 'DisplayName',getDisabled:()=>query===''};
  const selection = {
    getSelection:()=>selected,
    select(rows) { selected = [...rows]; },
  };
  const store = {
    loadCount:1,
    getTotalCount:()=>records.length+(options.previousLoadExtra??0),
    isLoading:()=>false, isLoaded:()=>true, getRemoteFilter:()=>false, getRemoteSort:()=>false,
    getProxy:()=>proxy, getCount:()=>visibleRows.length,
    getRange:()=>visibleRows.slice(),
    getData:()=>({items:visibleRows,getSource:()=>({items:records})}),
    getFilters:()=>({items:[filter]}),
    getSorters:()=>({items:sorters}),
    setSorters(value) { sorters = [...value]; refresh(); },
    sort(property,direction) {
      detail.push('sort:'+property+':'+direction);
      this.setSorters([sorter(property,direction)]);
    },
  };
  const grid = ui.components.get(gridElement.id);
  Object.assign(grid,{getStore:()=>store,getView:()=>ui.components.get(table.id),getSelectionModel:()=>selection});
  const form = Object.assign(new PackageVariablesForm(),{FView:{el:{dom:root}},FRestricted:false,FVariablesStore:store});

  function refresh() {
    visibleRows = records.filter(record => record.data.DisplayName.toLowerCase().includes(query.toLowerCase()));
    if (sorters[0]?.getProperty()==='Name') visibleRows.sort(sorters[0].sort);
    else visibleRows.sort((a,b)=>a.data.Index-b.data.Index);
  }
  function show(node) {
    detail.push(node===pkg?'package':node===workflow?'scenario':'variables');
    controller.Node.data.node = node;
    controller.FController = node===pkg ? Object.assign(new PackageListForm(),{FView:{el:{dom:tiles}}})
      : node===workflow ? scenarioForm : form;
    root.style.display = node===variables?'block':'none';
    tiles.style.display = node===pkg?'block':'none';
    diagram.style.display = node===workflow?'block':'none';
    if (node!==variables) selected = [];
    if (node===variables) refresh();
  }
  controller.FMapStore = {GetNodeByRef:node=>({data:{node}})};
  controller.DoShowNode = record => show(record.data.node);
  tile.click = () => show(variables);

  for (const [command,step] of [['MoveUp',-1],['MoveDown',1]]) {
    const button = addElement(root,'button',{tid:tid('btn'+command),ext:{
      isDisabled:()=>selected.includes(visibleRows.at(step<0?0:-1)),
    }});
    button.click = () => {
      detail.push(command);
      const positions = [...visibleRows];
      for (const row of step<0?selected:[...selected].reverse()) {
        const neighbor = positions[positions.indexOf(row)+step];
        [row.data.Index,neighbor.data.Index] = [neighbor.data.Index,row.data.Index];
        const from = positions.indexOf(row);
        [positions[from],positions[from+step]] = [neighbor,row];
      }
      options.afterMove?.(records);
      refresh();
    };
  }
  for (const column of ['DisplayName','Name','Value','Description','Hidden','Readonly','Delete']) {
    addElement(gridElement,'div',{tid:tid('col'+column),ext:{
      isSortable:()=>column!=='Delete',
      getSortParam:()=>column,
    }});
  }
  show(workflow);
  detail.length = 0;
  Object.assign(globals,{Date,setTimeout});
  const page = {evaluate:(fn,args)=>runInNewContext(typeof fn==='string'?fn:`(${fn})(${JSON.stringify(args)})`,globals)};
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:ui.workspaceContext.studioWorkspace,
    execute:code=>runInNewContext(code)(page),
  });
  const run = (fields,operation_id='order-1') => {
    const op = findStudioOp(tool);
    assert.ok(op, 'The package variable order tool is registered');
    return runtime.runStudioOp(op,{operation_id,document_id:'doc-1',workflow_id:'wf-1',...fields});
  };
  return {run,runtime,detail,records,store,controller,workflow,initialSorters,
    selection:()=>selected,filter:()=>query,
    setFilter(value) {query = value; refresh();}, setSorters:value=>store.setSorters(value)};
}

test('VARS-43 moves a group by one native command and proves the full order and data', async () => {
  const f = gridFixture({previousLoadExtra:1});
  const outcome = await f.run({mode:'move',names:['Alpha','Echo','Beta'],direction:'up'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.before.map(row=>row.name),['Zulu','Echo','Delta','Alpha','Beta','Gamma','Omega']);
  assert.deepEqual(outcome.output.after.map(row=>row.name),['Echo','Zulu','Alpha','Beta','Delta','Gamma','Omega']);
  assert.deepEqual(outcome.output.selected,['Echo','Alpha','Beta']);
  assert.equal(outcome.output.package_saved,false);
  assert.equal(f.detail.filter(event=>event==='MoveUp').length,1);
  assert.equal(f.controller.Node.data.node,f.workflow);
  assert.equal(JSON.stringify(outcome.output).includes('DataValue'),false);
});

test('VARS-43 verifies a stopped boundary and restores the original order with the opposite command', async () => {
  const edge = gridFixture();
  const stopped = await edge.run({mode:'move',names:['Zulu','Delta'],direction:'up',restore:true});
  assert.equal(stopped.status,'SUCCEEDED',JSON.stringify(stopped));
  assert.equal(stopped.output.boundary,true);
  assert.deepEqual(stopped.output.after,stopped.output.before);
  assert.ok(!edge.detail.includes('MoveUp') && !edge.detail.includes('MoveDown'));
  const f = gridFixture();
  const outcome = await f.run({mode:'move',names:['Echo','Alpha','Beta'],direction:'down',restore:true});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.after.map(row=>row.name),['Zulu','Delta','Echo','Gamma','Alpha','Beta','Omega']);
  assert.deepEqual(outcome.output.restored,outcome.output.before);
  assert.deepEqual(f.detail.filter(event=>event.startsWith('Move')),['MoveDown','MoveUp']);
});

test('VARS-02 five shifted rows retain their Index order and lose selection after a real scenario round trip', async () => {
  const f = gridFixture();
  const outcome = await f.run({mode:'move',names:['Zulu','Echo','Delta','Alpha','Beta'],direction:'down'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.after.map(row=>row.name),['Gamma','Zulu','Echo','Delta','Alpha','Beta','Omega']);
  assert.deepEqual(outcome.output.reopened,outcome.output.after);
  assert.deepEqual(outcome.output.reopened_selection,[]);
  assert.deepEqual(f.detail,['package','variables','MoveDown','scenario','package','variables','scenario']);
});

test('VARS-42 reports the hidden selected row independently of move, clears the owned label search and verifies deselection', async () => {
  const f = gridFixture();
  const outcome = await f.run({mode:'selection',names:['Echo','Alpha'],filter:'MATCH'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.filtered_selection,['Echo','Alpha']);
  assert.deepEqual(outcome.output.visible_selection,['Echo']);
  assert.deepEqual(outcome.output.visible_names,['Echo']);
  assert.deepEqual(outcome.output.reopened_selection,[]);
  assert.deepEqual(outcome.output.reopened,outcome.output.before);
  assert.deepEqual(f.detail,['package','variables','scenario','package','variables','scenario']);
});

test('VARS-44 sorts the native view by Name, preserves every Index and restores the original sorter', async () => {
  const f = gridFixture();
  const outcome = await f.run({mode:'sort'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.after.map(row=>row.name),['Alpha','Beta','Delta','Echo','Gamma','Omega','Zulu']);
  assert.deepEqual([...outcome.output.after].sort((a,b)=>a.index-b.index),outcome.output.before);
  assert.deepEqual(outcome.output.sortable_columns,['DisplayName','Name','Value','Description','Hidden','Readonly']);
  assert.deepEqual(outcome.output.reopened,outcome.output.before);
  assert.deepEqual(f.store.getSorters().items,f.initialSorters);
  assert.deepEqual(f.detail.filter(event=>event.startsWith('sort')),['sort:Name:ASC']);
});

test('rejects ambiguous targets and an active view filter before any move', async () => {
  const request = {mode:'move',names:['Echo','Alpha'],direction:'up'};
  const filtered = gridFixture();
  filtered.setFilter('match');
  const filterRefusal = await filtered.run(request);
  assert.equal(filterRefusal.status,'NOT_APPLIED',JSON.stringify(filterRefusal));
  assert.equal(filterRefusal.effect_possible,false);
  assert.equal(filtered.filter(),'match');
  const duplicate = gridFixture({names:['Zulu','Echo','ECHO','Alpha']});
  assert.equal((await duplicate.run(request)).status,'NOT_APPLIED');
  const wrongCase = gridFixture();
  assert.equal((await wrongCase.run({...request,names:['echo','Alpha']})).status,'NOT_APPLIED');
  for (const f of [filtered,duplicate,wrongCase]) {
    assert.ok(!f.detail.includes('MoveUp'));
    assert.equal(f.controller.Node.data.node,f.workflow);
    assert.equal(f.runtime.hasUnsettledWork(),false);
  }
});

test('reports data corruption and stops before dispatching a reverse move', async () => {
  const f = gridFixture({afterMove:rows=>{ rows[0].data.Description = 'modified'; }});
  const outcome = await f.run({mode:'move',names:['Echo','Alpha'],direction:'up',restore:true});
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'PACKAGE_VARIABLE_INTEGRITY_LOST');
  assert.equal(outcome.effect_possible,true);
  assert.equal(outcome.cleanup_complete,false);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(f.detail,['package','variables','MoveUp']);
});

test('uses descending Name order when the Index view is already alphabetical', async () => {
  const f = gridFixture({names:['Alpha','Beta','Echo']});
  const outcome = await f.run({mode:'sort'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.sort_direction,'DESC');
  assert.deepEqual(outcome.output.after.map(row=>row.name),['Echo','Beta','Alpha']);
  assert.deepEqual(outcome.output.reopened,outcome.output.before);
  assert.deepEqual(f.store.getSorters().items,f.initialSorters);
});
