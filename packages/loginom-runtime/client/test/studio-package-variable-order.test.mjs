import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_package_variable_order';

function gridFixture(options = {}) {
  const ui = createStudioFixture(options);
  const now = options.now ?? Date.now;
  const {controller, globals, document, pkg, workflow, addElement, prep} = ui;
  const {prefix} = ui.workspaceContext.studioWorkspace.metadata.workflowRef;
  const tid = suffix => prefix+';PackageVariablesForm;'+suffix;
  const records = (options.names ?? ['Zulu','Echo','Delta','Alpha','Beta','Gamma','Omega']).map((Name,Index) => ({
    data:{Index,Name,DisplayName:Index===1?'match':Name,Description:'demo',DataType:4,DataValue:BigInt(Index),Hidden:false,Readonly:false},
  }));
  const detail = [];
  let store;
  let selected = [];
  let query = '';
  const sorter = (property,direction) => ({
    getProperty:()=>property,getDirection:()=>direction,
    sort:(a,b)=>(direction==='ASC'?1:-1)*(property==='Index'
      ? a.data.Index-b.data.Index : a.data.Name.localeCompare(b.data.Name)),
  });
  const createComparator = sorters => (a,b) => {
    for (const sorter of sorters) {
      const order = sorter.sort(a,b);
      if (order) return order;
    }
    return 0;
  };
  globals.Ext.util = {Sorter:{createComparator}};
  const initialSorters = options.noInitialSorters ? [] : [sorter('Index','ASC')];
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
    setValue(value) { query = value; store.refresh(); },
  }});
  const clear = addElement(search,'div',{tid:tid('edtFilter;trg_ClearFilterTrigger')});
  clear.click = () => { query = ''; store.refresh(); };
  const filter = {getProperty:()=> 'DisplayName',getDisabled:()=>query===''};
  const selection = {
    getSelection:()=>selected,
    select(rows) { selected = [...rows]; },
  };
  function createStore() {
    const sourceRows = store && options.reopenOutOfOrder ? records.toReversed() : records;
    let visibleRows = [];
    let sorters = initialSorters.slice();
    return {
      loadCount:1,
      getTotalCount:()=>records.length+(options.previousLoadExtra??0),
      isLoading:()=>false, isLoaded:()=>true, getRemoteFilter:()=>false, getRemoteSort:()=>false,
      getProxy:()=>proxy, getCount:()=>visibleRows.length,
      getRange:()=>visibleRows.slice(),
      getData:()=>({items:visibleRows,getSource:()=>({items:records})}),
      getFilters:()=>({items:[filter]}),
      getSorters:()=>({items:sorters}),
      // Studio 7.4.2 appends Index after the active Name sorter here.
      setSorters(value) { sorters = [...sorters,...value]; this.refresh(); },
      sort(property,direction,mode) {
        detail.push('sort:'+property+':'+direction);
        if (mode==='replace') sorters = [];
        this.setSorters([sorter(property,direction)]);
        options.afterSort?.(records);
      },
      refresh() {
        visibleRows = sourceRows.filter(record => record.data.DisplayName.toLowerCase().includes(query.toLowerCase()));
        if (sorters.length) visibleRows.sort(createComparator(sorters));
      },
    };
  }
  const grid = ui.components.get(gridElement.id);
  Object.assign(grid,{getStore:()=>store,getView:()=>ui.components.get(table.id),getSelectionModel:()=>selection});
  function show(node) {
    detail.push(node===pkg?'package':node===workflow?'scenario':'variables');
    controller.Node.data.node = node;
    if (node===variables) {
      store = createStore();
      store.refresh();
    }
    controller.FController = node===pkg ? Object.assign(new PackageListForm(),{FView:{el:{dom:tiles}}})
      : node===workflow ? scenarioForm : Object.assign(new PackageVariablesForm(),{
        FView:{el:{dom:root}},FRestricted:false,FVariablesStore:store,
      });
    root.style.display = node===variables?'block':'none';
    tiles.style.display = node===pkg?'block':'none';
    diagram.style.display = node===workflow?'block':'none';
    if (node!==variables) selected = [];
  }
  controller.FMapStore = {GetNodeByRef:node=>({data:{node}})};
  controller.DoShowNode = record => show(record.data.node);
  tile.click = () => {};
  tile.ondblclick = () => show(variables);
  tile.dispatchEvent = event => {
    if (event.type==='dblclick' && event.detail===2 && event.bubbles) tile.ondblclick();
  };

  for (const [command,step] of [['MoveUp',-1],['MoveDown',1]]) {
    const button = addElement(root,'button',{tid:tid('btn'+command),ext:{
      isDisabled:()=>selected.includes(store.getRange().at(step<0?0:-1)),
    }});
    const applyMove = () => {
      const positions = store.getRange();
      for (const row of step<0?selected:[...selected].reverse()) {
        const neighbor = positions[positions.indexOf(row)+step];
        [row.data.Index,neighbor.data.Index] = [neighbor.data.Index,row.data.Index];
        const from = positions.indexOf(row);
        [positions[from],positions[from+step]] = [neighbor,row];
      }
      store.refresh();
      options.afterMove?.(records);
    };
    button.click = () => {
      detail.push(command);
      if (options.deferMove) options.deferMove(applyMove);
      else applyMove();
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
  Object.assign(globals,{Date:class extends Date {static now() { return now(); }},setTimeout,MouseEvent:class extends Event {
    constructor(type,options) {
      super(type,options);
      this.detail = options.detail;
    }
  }});
  const page = {evaluate:(fn,args)=>runInNewContext(typeof fn==='string'?fn:`(${fn})(${JSON.stringify(args)})`,globals)};
  let dropReplyStatus = options.dropReplyStatus;
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:ui.workspaceContext.studioWorkspace,
    now,
    execute:async code=>{
      if (code.includes('function workspaceUiCapability(')) {
        return {status:'SUCCEEDED',action_key:'workspace.observe',action_revision:'1',
          phase:'observed',effect_possible:false,error:null,trace:[],output:{
            authenticated:true,origin:globals.location.origin,loginom_build:globals.bg.app.Version,
            workflow_ref:ui.workspaceContext.studioWorkspace.metadata.workflowRef,ui:{elements:[]},
          }};
      }
      const result = await runInNewContext(code)(page);
      if (dropReplyStatus && result.action_key==='package.variable.order' && result.status===dropReplyStatus) {
        dropReplyStatus = undefined;
        throw Error('Transport lost the Studio operation reply');
      }
      return result;
    },
  });
  const run = (fields,operation_id='order-1') => {
    const op = findStudioOp(tool);
    assert.ok(op, 'The package variable order tool is registered');
    return runtime.runStudioOp(op,{operation_id,document_id:'doc-1',workflow_id:'wf-1',...fields});
  };
  const recover = async () => {
    const observed = await runtime.observe({scope:'all'});
    return runtime.recover('order-1',{strategy:'accept_observed_state',
      recoveryOperationId:'recover-order',observationId:observed.output.observation_id});
  };
  return {run,recover,runtime,detail,records,get store() {return store;},controller,workflow,initialSorters,prep,
    filter:()=>query,setFilter(value) {query = value; store?.refresh();}};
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

test('VARS-44 restores the Index view by reopening Variables after native Name sorting', async () => {
  const f = gridFixture();
  const outcome = await f.run({mode:'sort'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.after.map(row=>row.name),['Alpha','Beta','Delta','Echo','Gamma','Omega','Zulu']);
  assert.deepEqual([...outcome.output.after].sort((a,b)=>a.index-b.index),outcome.output.before);
  assert.deepEqual(outcome.output.sortable_columns,['DisplayName','Name','Value','Description','Hidden','Readonly']);
  assert.deepEqual(outcome.output.reopened,outcome.output.before);
  assert.deepEqual(outcome.output.reopened_selection,[]);
  assert.equal(outcome.output.package_saved,false);
  assert.equal(f.controller.Node.data.node,f.workflow);
  assert.deepEqual(f.detail,['package','variables','sort:Name:ASC','scenario','package','variables','scenario']);
  assert.deepEqual(f.store.getSorters().items,f.initialSorters);
});

test('VARS-44 refuses an unproved reopened order and still returns to the scenario', async () => {
  const f = gridFixture({noInitialSorters:true,reopenOutOfOrder:true});
  const outcome = await f.run({mode:'sort'});
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'PACKAGE_VARIABLE_ORDER_UNCONFIRMED');
  assert.match(outcome.error.message,/expected variable order.*reopen/);
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(f.controller.Node.data.node,f.workflow);
  assert.deepEqual(f.detail,['package','variables','sort:Name:ASC','scenario','package','variables','scenario']);
});

test('VARS-44 stops on changed data even if the native sort throws', async () => {
  const f = gridFixture({afterSort:rows=>{
    rows[0].data.DataValue = 99n;
    throw Error('Native sort failed');
  }});
  const outcome = await f.run({mode:'sort'});
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'PACKAGE_VARIABLE_INTEGRITY_LOST');
  assert.equal(outcome.cleanup_complete,false);
  assert.deepEqual(f.detail,['package','variables','sort:Name:ASC']);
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

test('recovers the exact group order after an unacknowledged native move without repeating it', async () => {
  const f = gridFixture({afterMove:()=>{ throw Error('Native move acknowledgement lost'); }});
  const outcome = await f.run({mode:'move',names:['Echo','Alpha'],direction:'up'});
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.notEqual(f.controller.Node.data.node,f.workflow);
  const inspected = await f.runtime.inspect({operationId:'order-1'});
  assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
  const recovered = await f.recover();
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.deepEqual(recovered.output.after.map(row=>row.name),['Echo','Zulu','Alpha','Delta','Beta','Gamma','Omega']);
  assert.deepEqual(recovered.output.reopened,recovered.output.after);
  assert.deepEqual(recovered.output.reopened_selection,[]);
  assert.equal(recovered.output.package_saved,false);
  assert.equal(f.controller.Node.data.node,f.workflow);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(f.detail.filter(event=>/^(Move|Save)/.test(event)),['MoveUp']);
});

test('recovers a late move from Variables after the original deadline and a lost reply', async () => {
  let clock = Date.now();
  let applyMove;
  const f = gridFixture({now:()=>clock,dropReplyStatus:'AMBIGUOUS',deferMove:apply=>{
    applyMove = apply;
    clock += 30_001;
  }});
  const outcome = await f.run({mode:'move',names:['Echo','Alpha'],direction:'up'});
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.notEqual(f.controller.Node.data.node,f.workflow);
  assert.deepEqual(f.detail,['package','variables','MoveUp']);
  applyMove();
  const inspected = await f.runtime.inspect({operationId:'order-1'});
  assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
  assert.match(inspected.output.outcome.error.message,/Verification did not settle/);
  const recovered = await f.recover();
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.deepEqual(recovered.output.reopened.map(row=>row.name),['Echo','Zulu','Alpha','Delta','Beta','Gamma','Omega']);
  assert.deepEqual(recovered.output.reopened_selection,[]);
  assert.equal(recovered.output.package_saved,false);
  assert.equal(f.controller.Node.data.node,f.workflow);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(f.detail,['package','variables','MoveUp','scenario','package','variables','scenario']);
});

test('inspection verifies the original output after a lost transport reply in each mode', async () => {
  for (const [request,commands] of [
    [{mode:'move',names:['Echo','Alpha'],direction:'up'},['MoveUp']],
    [{mode:'move',names:['Echo','Alpha'],direction:'up',restore:true},['MoveUp','MoveDown']],
    [{mode:'move',names:['Zulu','Delta'],direction:'up'},[]],
    [{mode:'selection',names:['Echo','Alpha'],filter:'MATCH'},[]],
    [{mode:'sort'},['sort:Name:ASC']],
  ]) {
    const expected = await gridFixture().run(request);
    assert.equal(expected.status,'SUCCEEDED',JSON.stringify(expected));
    const f = gridFixture({dropReplyStatus:'SUCCEEDED'});
    const outcome = await f.run(request);
    assert.equal(outcome.error.code,'PACKAGE_VARIABLE_ORDER_UNCONFIRMED');
    assert.equal(f.runtime.hasUnsettledWork(),true);
    const inspected = await f.runtime.inspect({operationId:'order-1'});
    assert.equal(inspected.output.state,'resolved',JSON.stringify(inspected));
    assert.deepEqual(structuredClone(inspected.output.outcome),expected);
    assert.equal(f.controller.Node.data.node,f.workflow);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    assert.deepEqual(f.detail.filter(event=>/^(Move|Save|sort:)/.test(event)),commands);
  }
});

test('inspection keeps a lost success reply pending when its order no longer matches', async () => {
  const f = gridFixture({dropReplyStatus:'SUCCEEDED'});
  const outcome = await f.run({mode:'move',names:['Echo','Alpha'],direction:'up'});
  assert.equal(outcome.error.code,'PACKAGE_VARIABLE_ORDER_UNCONFIRMED');
  f.records.forEach((row,index)=>{ row.data.Index = index; });
  const inspected = await f.runtime.inspect({operationId:'order-1'});
  assert.equal(inspected.output.state,'pending');
  assert.equal(f.controller.Node.data.node,f.workflow);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(f.detail.filter(event=>/^(Move|Save)/.test(event)),['MoveUp']);
});

for (const [name,change] of [
  ['different document',f=>{ f.prep.id = 'other-doc'; }],
  ['different variables page',f=>{
    f.controller.Node.data.node = {ParentNode:f.controller.Node.data.node.ParentNode};
  }],
  ['missing proof',f=>{
    for (const receipt of f.prep.receipts.values()) delete receipt.packageVariableOrderProof;
  }],
  ['changed inventory',f=>f.records.pop()],
  ['changed variable data',f=>{ f.records[0].data.DataValue = 99n; }],
  ['unproved order',f=>f.records.forEach((row,index)=>{ row.data.Index = index; })],
]) {
  test('keeps recovery pending with '+name, async () => {
    const f = gridFixture({afterMove:()=>{ throw Error('Native move acknowledgement lost'); }});
    const outcome = await f.run({mode:'move',names:['Echo','Alpha'],direction:'up'});
    assert.equal(outcome.status,'AMBIGUOUS');
    change(f);
    await assert.rejects(f.recover(),/does not prove/);
    assert.equal(f.runtime.hasUnsettledWork(),true);
    assert.deepEqual(f.detail,['package','variables','MoveUp']);
  });
}

test('an original-looking order cannot prove a restore without its completed reverse evidence', async () => {
  let dispatched = 0;
  const f = gridFixture({afterMove:()=>{
    if (++dispatched===2) throw Error('Native reverse acknowledgement lost');
  }});
  const outcome = await f.run({mode:'move',names:['Echo','Alpha'],direction:'up',restore:true});
  assert.equal(outcome.status,'AMBIGUOUS');
  assert.deepEqual(f.records.toSorted((a,b)=>a.data.Index-b.data.Index).map(row=>row.data.Name),
    ['Zulu','Echo','Delta','Alpha','Beta','Gamma','Omega']);
  await assert.rejects(f.recover(),/does not prove/);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(f.detail,['package','variables','MoveUp','MoveDown']);
});

for (const noInitialSorters of [false,true]) {
  test('uses descending Name order when already alphabetical '+(noInitialSorters?'without sorters':'in Index order'), async () => {
    const f = gridFixture({names:['Alpha','Beta','Echo'],noInitialSorters});
    const outcome = await f.run({mode:'sort'});
    assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
    assert.equal(outcome.output.sort_direction,'DESC');
    assert.deepEqual(outcome.output.after.map(row=>row.name),['Echo','Beta','Alpha']);
    assert.deepEqual(outcome.output.reopened,outcome.output.before);
    assert.deepEqual(f.store.getSorters().items,f.initialSorters);
    assert.deepEqual(f.detail,[
      'package','variables','sort:Name:ASC','sort:Name:DESC','scenario','package','variables','scenario',
    ]);
  });
}
