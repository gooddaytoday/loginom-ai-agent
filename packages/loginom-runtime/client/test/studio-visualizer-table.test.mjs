import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {boundTableReceipt} from '../lib/studio-ops/visualizer-table-helpers.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../lib/user-preview-budget.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('Dock registers Table and refuses an empty list before opening Studio',()=>{
  const op=findStudioOp('dock_visualizer_table');
  assert.ok(op);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,['read','sort','filter','search','unique_values']);
  assert.throws(()=>op.prepare({
    action:'filter',filter:{groups:[[{field:'City',operator:'in',values:[]}]]},
  },{}),/nonempty.*values/i);
});

test('reads locked columns and the requested page through the Dock action runtime',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'read',page:2,max_rows:1});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.paging,{page:2,page_count:2,page_size:2,row_count:3,row_offset:2,
    navigator_visible:true,can_first:true,can_prev:true,can_next:false,can_last:false});
  assert.deepEqual(result.output.table.columns,[{name:'ID',label:'ID'},{name:'City',label:'City'}]);
  assert.deepEqual(result.output.table.rows,[['3',null]]);
  assert.equal(result.output.returned_to_scenario,true);
  assert.equal(result.output.package_saved,false);
  const refused=await fixture.run({action:'read',page:3});
  assert.equal(refused.error?.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  assert.equal(refused.cleanup_complete,true);
});

test('reads an already open Table from ViewsForm without a prepared table target',async()=>{
  const fixture=tableFixture({initialView:'table'});
  assert.equal(fixture.tableTarget(),undefined);
  const result=await fixture.run({action:'read',return_to_scenario:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.created,false);
  assert.equal(result.output.returned_to_scenario,false);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(result.output.table.rows,[['1','A'],['2','B']]);
  assert.equal(fixture.scenarioReturns(),0);
  assert.equal(fixture.cardOpens(),1);
  assert.equal(fixture.tableTarget()?.output.FGuid,result.output.port_guid);

  const next={operation_id:'open-table-next',action:'read',page_action:'next',return_to_scenario:false};
  const moved=await fixture.run(next);
  assert.equal(moved.status,'SUCCEEDED',JSON.stringify(moved));
  assert.equal(moved.output.paging.page,2);
  assert.deepEqual(await fixture.verify(next),moved);

  const boundary={...next,operation_id:'open-table-boundary'};
  const refused=await fixture.run(boundary);
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  assert.equal(refused.cleanup_complete,true);
  assert.deepEqual(await fixture.verifyCleanup(boundary),refused);
  assert.equal(fixture.scenarioReturns(),0);
  assert.equal(fixture.cardOpens(),1);

  const close={operation_id:'open-table-return',action:'read',return_to_scenario:true};
  const closed=await fixture.run(close);
  assert.equal(closed.status,'SUCCEEDED',JSON.stringify(closed));
  assert.equal(closed.output.returned_to_scenario,true);
  assert.deepEqual(await fixture.verify(close),closed);
  assert.equal(fixture.scenarioReturns(),1);
  assert.equal(fixture.cardOpens(),1);
});

for (const initialView of ['other node','other port','non-table view','another table','no workflow diagram','overview']) {
  test(`returns to the graph from ViewsForm with ${initialView} before opening the requested Table`,async()=>{
    const fixture=tableFixture({initialView});
    assert.equal(fixture.tableTarget(),undefined);
    const opens=fixture.cardOpens();
    const result=await fixture.run({action:'read',return_to_scenario:false,
      ...(initialView==='another table'?{view_guid:fixture.view}:{})});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.view_guid,fixture.view);
    assert.equal(result.output.returned_to_scenario,false);
    assert.equal(fixture.scenarioReturns(),1);
    assert.equal(fixture.cardOpens(),opens+1);
  });
}

test('requires a view GUID with two Tables on the open port and no prepared table target',async()=>{
  const fixture=tableFixture({initialView:'another table'});
  const result=await fixture.run({action:'read',return_to_scenario:false});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_CARD_REQUIRED');
  assert.equal(fixture.scenarioReturns(),0);
  assert.equal(fixture.cardOpens(),1);
  assert.equal(fixture.tableTarget(),undefined);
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
  assert.equal(result.output.data_ready,true);
  assert.equal(result.output.paging.navigator_visible,false);
  for (const flag of ['can_first','can_prev','can_next','can_last']) assert.equal(result.output.paging[flag],false);
  assert.deepEqual(result.output.table.rows,[]);
  const disabled=await fixture.run({action:'filter',filter:{enabled:false}});
  assert.equal(disabled.status,'SUCCEEDED',JSON.stringify(disabled));
  assert.deepEqual(disabled.output.filter,{...result.output.filter,enabled:false});
  assert.equal(disabled.output.table.row_count,3);
  assert.equal(fixture.applies(),2);
});

test('disabling a filter waits for its saved condition to load',async()=>{
  const fixture=tableFixture({enabled:true,delayedFilter:true});
  const result=await fixture.run({action:'filter',filter:{enabled:false}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:false,condition_count:1,groups:[[{field:'ID',operator:'>',value:9}]],
  });
  assert.equal(fixture.applies(),1);
});

test('disabling a filter waits for the saved OR separator',async()=>{
  const fixture=tableFixture({enabled:true,delayedOr:true});
  const result=await fixture.run({action:'filter',filter:{enabled:false}});
  assert.equal(fixture.savedFilterDisposals(),0,'saved filter proxies are owned by Studio');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:false,condition_count:2,groups:[
      [{field:'ID',operator:'>',value:9}],
      [{field:'City',operator:'=',value:'A',case_sensitive:false}],
    ],
  });
  assert.equal(fixture.applies(),1);
});

test('a filter type error leaves the editor and saved conditions intact',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'filter',filter:{groups:[[{field:'ID',operator:'contains',value:'x'}]]}});
  assert.equal(result.error?.code,'TABLE_FILTER_OPERATOR_UNSUPPORTED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.applies(),0);
});

test('filter editors wait for pending deletions when replacing and clearing conditions',async()=>{
  const fixture=tableFixture({delayedDelete:true});
  const groups=[[{field:'City',operator:'=',value:'A',case_sensitive:true},
    {field:'ID',operator:'>',value:100}]];
  const result=await fixture.run({action:'filter',filter:{groups}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{enabled:true,condition_count:2,groups});

  const cleared=await fixture.run({action:'filter',filter:{clear:true}});
  assert.equal(cleared.status,'SUCCEEDED',JSON.stringify(cleared));
  assert.deepEqual(cleared.output.filter,{enabled:false,condition_count:0,groups:[]});
});

test('enabling a filter without conditions is refused before applying',async()=>{
  const fixture=tableFixture({emptyFilter:true});
  const result=await fixture.run({action:'filter',filter:{enabled:true}});
  assert.equal(result.error?.code,'TABLE_FILTER_VALUE_INVALID');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.applies(),0);
});

test('filter selects the row number field even when ExtJS findRecord skips empty values',async()=>{
  const fixture=tableFixture();
  const groups=[[{field:'',operator:'<',value:4}]];
  const result=await fixture.run({action:'filter',filter:{groups}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{enabled:true,condition_count:1,groups});
});

test('nested list ignores the BrowseView panel marker and keeps NULL distinct from empty text',async()=>{
  const fixture=tableFixture({panelMask:true});
  const result=await fixture.run({action:'filter',filter:{groups:[[
    {field:'City',operator:'in',values:[null,''],load_unique_values:true},
  ]]}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{
    enabled:true,condition_count:1,groups:[[{field:'City',operator:'in',case_sensitive:false,values:[null,'']}]],
  });
  assert.equal(fixture.applies(),1);
});

test('a reopened value list loads NULL and closes on apply or cleanup',async()=>{
  const fixture=tableFixture({listSelectionFailsOn:3});
  const filter=value=>fixture.run({action:'filter',return_to_scenario:false,filter:{groups:[[
    {field:'City',operator:'in',values:[value],load_unique_values:true},
  ]]}});
  const empty=await filter('');
  assert.equal(empty.status,'SUCCEEDED',JSON.stringify(empty));
  assert.deepEqual(empty.output.filter.groups[0][0].values,['']);

  const missing=await filter(null);
  assert.equal(missing.status,'SUCCEEDED',JSON.stringify(missing));
  assert.deepEqual(missing.output.filter.groups[0][0].values,[null]);
  assert.equal(fixture.openDialogs(),0);

  const failed=await filter('');
  assert.match(failed.error?.message??'',/stage=list_selected/);
  assert.equal(failed.cleanup_complete,true);
  assert.equal(fixture.openDialogs(),0);
  assert.equal(fixture.applies(),2);
});

for (const listMask of ['x-mask','x-mask-msg']) {
  test(`unique values wait for RPC records and the ${listMask} to clear`,async()=>{
    const fixture=tableFixture({panelMask:true,listMask});
    const result=await fixture.run({action:'filter',filter:{groups:[[
      {field:'City',operator:'in',values:['A'],load_unique_values:true},
    ]]}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.filter.groups,[[{field:'City',operator:'in',case_sensitive:false,values:['A']}]]);
  });
}

test('the BrowseView panel marker leaves the interval editor usable',async()=>{
  const fixture=tableFixture({panelMask:true});
  const groups=[[{field:'ID',operator:'between',lower:1,upper:2}]];
  const result=await fixture.run({action:'filter',filter:{groups}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.filter,{enabled:true,condition_count:1,groups});
});

test('ordered Table sort preserves flags, cancels identical requests, and clears all keys',async()=>{
  const fixture=tableFixture({panelMask:true});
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

test('reading saved sort keys resolves missing types from the table columns',async()=>{
  const fixture=tableFixture({reopenedSort:true});
  const result=await fixture.run({action:'read'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.sort.keys,[
    {column:'City',direction:'asc',case_sensitive:true},
    {column:'ID',direction:'desc',case_sensitive:false},
  ]);
});

test('native search retries a refused menu reopen and reports the next match',async()=>{
  const fixture=tableFixture({repeatedCity:true,panelMask:true});
  const search={query:'A',scope:'in_column',column:'City',match:'whole'};
  const first=await fixture.run({action:'search',search,return_to_scenario:false});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.deepEqual(first.output.selected_cell,{row_index:0,column:'City',value:'A',value_truncated:false});
  assert.equal(first.output.search.visible_match_count,2);
  const next=await fixture.run({action:'search',search:{...search,step:'next'}});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.equal(next.output.search.matched,true);
  assert.deepEqual(next.output.selected_cell,{row_index:1,column:'City',value:'A',value_truncated:false});
  assert.equal(next.output.returned_to_scenario,true);
});

test('case-sensitive searches in one column use the new spelling of the query',async()=>{
  const fixture=tableFixture({firstCity:'alpha',secondCity:'Alpha'});
  const search={query:'alpha',scope:'in_column',column:'City',match:'whole',case_sensitive:true};
  const first=await fixture.run({action:'search',search,return_to_scenario:false});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.output.search.selected_cell.value,'alpha');

  const changed=await fixture.run({action:'search',search:{...search,query:'Alpha'}});
  assert.equal(changed.status,'SUCCEEDED',JSON.stringify(changed));
  assert.equal(changed.output.search.selected_cell.value,'Alpha');
});

test('a search match in a long cell reports truncation in both selected cells',async()=>{
  const fixture=tableFixture({firstCity:'x'.repeat(12000)+'NEEDLE'});
  const result=await fixture.run({action:'search',search:{query:'NEEDLE'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.search.matched,true);
  assert.equal(result.output.selected_cell.value_truncated,true);
  assert.equal(result.output.search.selected_cell.value_truncated,true);
  assert.equal(result.output.selected_cell.value.length,512);
  assert.deepEqual(result.output.search.selected_cell,result.output.selected_cell);
});

test('a Studio search miss clicks the toast close button and waits for it to disappear',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'search',search:{query:'missing'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.search.matched,false);
  assert.equal(result.output.search.visible_match_count,0);
  assert.equal(result.output.search.selected_cell,null);
  assert.equal(result.output.selected_cell,null);
  assert.equal(fixture.missToastCloseClicks(),1);
  assert.equal(fixture.missToastClosed(),true);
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

test('a stale sort and filter can be repaired in sequence on the same Table card',async()=>{
  const fixture=tableFixture({brokenSchema:true});
  const read=await fixture.run({action:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  const emptyPaging={page:1,page_count:1,page_size:2,row_count:0,row_offset:0,
    navigator_visible:false,can_first:false,can_prev:false,can_next:false,can_last:false};
  assert.equal(read.output.data_ready,false);
  assert.deepEqual(read.output.paging,emptyPaging);
  assert.deepEqual(read.output.table.rows,[]);
  assert.equal(read.output.table.row_count,0);
  assert.deepEqual(read.output.fields.map(field=>field.name),['ID','City']);
  assert.deepEqual(read.output.sort.keys,[{column:'Spare',direction:'asc',case_sensitive:true}]);
  assert.deepEqual(read.output.filter.groups,[[{field:'Spare',operator:'>',value:10}]]);
  for (const args of [
    {action:'search',search:{query:'A'}},{action:'read',page:2},{action:'read',page_action:'first'},
    {action:'unique_values',unique_values:{field:'ID'}},
  ]) {
    const returned=fixture.scenarioReturns();
    const refused=await fixture.run({...args,return_to_scenario:false});
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    assert.equal(refused.error.code,'TABLE_DATA_NOT_READY');
    assert.equal(refused.effect_possible,false);
    assert.equal(fixture.scenarioReturns(),returned+1);
  }
  for (const args of [
    {action:'sort',sort:{keys:[{column:'Spare',direction:'desc'}]}},
    {action:'filter',filter:{groups:[[{field:'Spare',operator:'>',value:10}]]}},
  ]) {
    const refused=await fixture.run(args);
    assert.equal(refused.error?.code,'VISUALIZER_FIELD_UNAVAILABLE');
  }
  const sorted=await fixture.run({action:'sort',sort:{clear:true}});
  assert.equal(sorted.status,'SUCCEEDED',JSON.stringify(sorted));
  assert.equal(sorted.output.data_ready,false);
  assert.deepEqual(sorted.output.sort.keys,[]);
  assert.deepEqual(sorted.output.paging,emptyPaging);
  const filtered=await fixture.run({action:'filter',filter:{groups:[[{field:'ID',operator:'>',value:1}]]}});
  assert.equal(filtered.status,'SUCCEEDED',JSON.stringify(filtered));
  assert.equal(filtered.output.view_guid,read.output.view_guid);
  assert.equal(filtered.output.data_ready,true);
  assert.deepEqual(filtered.output.table.rows,[['2','B'],['3',null]]);
  assert.equal(filtered.output.package_saved,false);
});

test('first and prev at page one leave the same Table open',async()=>{
  const fixture=tableFixture();
  for (const page_action of ['first','prev']) {
    const result=await fixture.run({action:'read',page_action,return_to_scenario:false});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(fixture.scenarioReturns(),0);
    assert.equal(fixture.cardOpens(),1);
  }
});

test('relative paging uses enabled native buttons and refuses to cross the page boundaries',async()=>{
  const fixture=tableFixture({extraCities:['C','D']});
  const read=args=>fixture.run({action:'read',return_to_scenario:false,...args});
  const move=async(page_action,page,can_prev,can_next)=>{
    const result=await read({page_action});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.paging,{page,page_count:3,page_size:2,row_count:5,row_offset:(page-1)*2,
      navigator_visible:true,can_first:can_prev,can_prev,can_next,can_last:can_next});
    assert.equal(result.output.table.rows[0][0],String((page-1)*2+1));
  };
  const out=async page_action=>{
    const result=await read({page_action});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(fixture.scenarioReturns(),0);
  };
  await out('prev');
  await out('first');
  await move('next',2,true,true);
  await move('prev',1,false,true);
  await move('last',3,true,false);
  await move('first',1,false,true);
  await move('last',3,true,false);
  await out('last');
  await out('next');
  const result=await read({});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.paging.page,3);
  assert.equal(fixture.cardOpens(),1);
  assert.deepEqual(fixture.pagerClicks,['next','prev','last','first','last']);
});

test('absolute paging refusals leave the ready Table open before and after a no-op filter',async()=>{
  const fixture=tableFixture();
  for (const action of [{action:'read'},{action:'filter',filter:{enabled:false}}]) {
    const result=await fixture.run({...action,page:3,return_to_scenario:false});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(fixture.scenarioReturns(),0);
    assert.equal(fixture.cardOpens(),1);
  }
  assert.equal(fixture.applies(),0);
});

test('cleanup proof for an open paging refusal binds the operation, request, ready page and grid',async()=>{
  const fixture=tableFixture();
  const args={operation_id:'boundary-proof',action:'read',page_action:'first',return_to_scenario:false};
  const result=await fixture.run(args);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  assert.deepEqual(await fixture.verifyCleanup(args),result);
  await assert.rejects(fixture.verifyCleanup({...args,operation_id:'other-proof'}),/Table proof unavailable/);
  await assert.rejects(fixture.verifyCleanup({...args,page_action:'prev'}),/Table proof unavailable/);

  fixture.setPage(1);
  await assert.rejects(fixture.verifyCleanup(args),/Table cleanup unconfirmed/);
  fixture.setPage(0);
  fixture.invalidateData();
  await assert.rejects(fixture.verifyCleanup(args),/Table cleanup unconfirmed/);
  fixture.setPage(0);
  const removeDialog=fixture.blockWithDialog();
  await assert.rejects(fixture.verifyCleanup(args),/Table proof unavailable/);
  removeDialog();
  fixture.replaceGrid();
  await assert.rejects(fixture.verifyCleanup(args),/Table cleanup unconfirmed/);
  assert.equal(fixture.scenarioReturns(),0);
});

test('a refusal before the grid still returns to the graph',async()=>{
  const fixture=tableFixture();
  const args={operation_id:'missing-card',action:'read',view_guid:'33333333-3333-3333-3333-333333333333',
    page_action:'first',return_to_scenario:false};
  const result=await fixture.run(args);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_CARD_NOT_FOUND');
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.scenarioReturns(),1);
  assert.equal(fixture.cardOpens(),0);
  assert.deepEqual(await fixture.verifyCleanup(args),result);
  fixture.openCard();
  await assert.rejects(fixture.verifyCleanup(args),/Table cleanup unconfirmed/);
});

test('a changed page at proof recording falls back to a confirmed graph',async()=>{
  const fixture=tableFixture({beforeRemember:({setPage})=>setPage(1)});
  const args={operation_id:'unconfirmed-page',action:'read',page_action:'first',return_to_scenario:false};
  const result=await fixture.run(args);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_PREFLIGHT');
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.scenarioReturns(),1);
  await assert.rejects(fixture.verifyCleanup(args),/Table proof unavailable/);
});

test('a foreign dialog at proof recording leaves cleanup unconfirmed',async()=>{
  const fixture=tableFixture({beforeRemember:({blockWithDialog})=>blockWithDialog()});
  const args={operation_id:'blocked-page',action:'read',page_action:'first',return_to_scenario:false};
  const result=await fixture.run(args);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,false);
  assert.equal(fixture.scenarioReturns(),0);
  assert.equal(fixture.openDialogs(),1);
  await assert.rejects(fixture.verifyCleanup(args),/Table proof unavailable/);
});

test('explicit and default graph return close the Table after a paging refusal',async()=>{
  const fixture=tableFixture();
  for (const [index,options] of [{return_to_scenario:true},{}].entries()) {
    const args={operation_id:'graph-boundary-'+index,action:'read',page_action:'first',...options};
    const result=await fixture.run(args);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
    assert.equal(result.cleanup_complete,true);
    assert.equal(fixture.scenarioReturns(),index+1);
    assert.deepEqual(await fixture.verifyCleanup(args),result);
  }
});

test('relative paging refuses every direction on a single page and accepts absolute page 1',async()=>{
  const fixture=tableFixture();
  const filtered=await fixture.run({action:'filter',filter:{groups:[[{field:'ID',operator:'between',lower:1,upper:1}]]}});
  assert.equal(filtered.status,'SUCCEEDED',JSON.stringify(filtered));
  const result=await fixture.run({action:'read',page:1});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.paging,{page:1,page_count:1,page_size:2,row_count:1,row_offset:0,
    navigator_visible:false,can_first:false,can_prev:false,can_next:false,can_last:false});
  for (const page_action of ['first','prev','next','last']) {
    const refused=await fixture.run({action:'read',page_action});
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    assert.equal(refused.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  }
  assert.deepEqual(fixture.pagerClicks,[]);
});

test('relative paging uses the navigator after applying a filter',async()=>{
  const fixture=tableFixture({extraCities:['C','D']});
  const last=await fixture.run({action:'read',page:3,return_to_scenario:false});
  assert.equal(last.status,'SUCCEEDED',JSON.stringify(last));
  const result=await fixture.run({action:'filter',filter:{clear:true},page_action:'next'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.paging.page,2);
  assert.equal(fixture.applies(),1);
  assert.deepEqual(fixture.pagerClicks,['next']);
});

test('relative paging refuses a direction disabled by the applied filter',async()=>{
  const fixture=tableFixture();
  const result=await fixture.run({action:'filter',filter:{enabled:true},page_action:'last',return_to_scenario:false});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  assert.equal(result.effect_possible,true);
  assert.equal(result.cleanup_complete,true);
  assert.equal(fixture.scenarioReturns(),1);
  assert.equal(fixture.applies(),1);
  assert.deepEqual(fixture.pagerClicks,[]);
});

test('relative paging falls back to the controller and rejects mixed addressing',async()=>{
  const op=findStudioOp('dock_visualizer_table');
  assert.throws(()=>op.prepare({action:'read',page:1,page_action:'next'},{}),/page_action/);
  const fixture=tableFixture({disableNext:true});
  const result=await fixture.run({action:'read',page_action:'next'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.paging.page,2);
  assert.deepEqual(fixture.pagerClicks,[]);
});

test('unique values reads and searches the native list without applying either dialog',async()=>{
  const fixture=tableFixture({listMask:'x-mask',floatField:true});
  const read=(field,args={})=>fixture.run({action:'unique_values',return_to_scenario:false,
    unique_values:{field,...args}});
  for (const [field,args,expected] of [
    ['City',{}, {available:true,search:null,total_count:4,filtered_count:4,values:[null,'','Alpha','prealpha'],values_truncated:false}],
    ['City',{search:'ALPHA',max_values:1}, {available:true,search:'ALPHA',total_count:4,filtered_count:2,values:['Alpha'],values_truncated:true}],
    ['City',{search:'missing'}, {available:true,search:'missing',total_count:4,filtered_count:0,values:[],values_truncated:false}],
    ['ID',{search:'',max_values:0}, {available:true,search:'',total_count:3,filtered_count:3,values:[],values_truncated:true}],
    ['RecordedAt',{}, {available:true,search:null,total_count:1,filtered_count:1,values:['2025-01-02T03:04:05.006'],values_truncated:false}],
    ['PreciseAmount',{}, {available:false,search:null,total_count:0,filtered_count:0,values:[],values_truncated:false}],
  ]) {
    const result=await read(field,args);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.unique_values,{field,limit_reached:false,...expected});
    assert.deepEqual(result.output.filter.groups,[[{field:'ID',operator:'>',value:9}]]);
    assert.equal(result.effect_possible,false);
    assert.equal(result.output.package_saved,false);
    assert.equal(fixture.openDialogs(),0);
  }
  assert.equal((await read('Missing')).error?.code,'VISUALIZER_FIELD_UNAVAILABLE');
  assert.equal((await read('')).error?.code,'VISUALIZER_FIELD_UNAVAILABLE');
  assert.equal(fixture.applies(),0);
});

test('unique values for a logical field returns unavailable without creating a filter draft',async()=>{
  const fixture=tableFixture({flagField:true});
  const result=await fixture.run({action:'unique_values',return_to_scenario:false,
    unique_values:{field:'IsActive',search:'true'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.unique_values,{
    field:'IsActive',available:false,search:'true',total_count:0,limit_reached:false,
    filtered_count:0,values:[],values_truncated:false,
  });
  assert.deepEqual(result.output.filter.groups,[[{field:'ID',operator:'>',value:9}]]);
  assert.equal(result.effect_possible,false);
  assert.equal(result.output.package_saved,false);
  assert.equal(fixture.filterAdds(),0);
  assert.equal(fixture.applies(),0);
  assert.equal(fixture.openDialogs(),0);
});

for (const listNotice of ['toast','msgbox',null]) {
  test(`10,000 list values with ${listNotice??'no notice'} report the Studio limit accurately`,async()=>{
    const fixture=tableFixture({listNotice,uniqueCityValues:Array.from({length:10000},(_,i)=>'Distinct'+i)});
    const result=await fixture.run({action:'unique_values',unique_values:{field:'City',search:'Distinct9999'}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.unique_values,{field:'City',available:true,search:'Distinct9999',
      total_count:10000,filtered_count:1,limit_reached:Boolean(listNotice),values:['Distinct9999'],values_truncated:false});
    assert.equal(fixture.listNoticeDismissals(),listNotice?1:0);
    assert.equal(fixture.openDialogs(),0);
  });
}

test('unique values are shortened to the receipt budget',async()=>{
  const fixture=tableFixture({uniqueCityValues:['small','📊'.repeat(22000)]});
  const result=await fixture.run({action:'unique_values',unique_values:{field:'City'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.unique_values.values,['small']);
  assert.equal(result.output.unique_values.filtered_count,2);
  assert.equal(result.output.unique_values.values_truncated,true);
  assert.ok(previewWireSize(result)+Buffer.byteLength(JSON.stringify(result))<=USER_PREVIEW_WIRE_BUDGET-1000);
});

for (const [mode,excluded,wanted] of [
  ['invert',['A'],[null,'']],['invert',[],[null,'','A']],['all',undefined,[null,'','A']],
]) {
  test(`list selection ${mode} with ${JSON.stringify(excluded)} uses Studio's applied selection`,async()=>{
    const fixture=tableFixture();
    const operator=mode==='all'?'not_in':'in';
    const row={field:'City',operator,selection_mode:mode,load_unique_values:true,
      ...(excluded===undefined?{}:{values:excluded})};
    const result=await fixture.run({action:'filter',filter:{groups:[[row]]}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.filter.groups,[[{field:'City',operator,case_sensitive:false,values:wanted}]]);
    assert.deepEqual(fixture.listBulkClicks,[mode]);
    assert.equal(fixture.applies(),1);
  });
}

test('bulk list selection cancels on an empty result or unavailable list',async()=>{
  for (const [fixture,row] of [
    [tableFixture(),{field:'City',selection_mode:'invert',values:[null,'','A']}],
    [tableFixture({emptyFilter:true,emptyRows:true,uniqueCityValues:[]}),{field:'City',selection_mode:'all'}],
    [tableFixture({floatField:true}),{field:'PreciseAmount',selection_mode:'all'}],
  ]) {
    const result=await fixture.run({action:'filter',filter:{groups:[[
      {operator:'in',load_unique_values:true,...row},
    ]]}});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'TABLE_FILTER_VALUE_INVALID');
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.equal(fixture.applies(),0);
    assert.equal(fixture.openDialogs(),0);
  }
});

test('bulk list selection checks its operands and the budget can omit whole groups',async()=>{
  const op=findStudioOp('dock_visualizer_table');
  for (const row of [
    {operator:'in',selection_mode:'all',values:[],load_unique_values:true},
    {operator:'in',selection_mode:'invert',values:[]},
    {operator:'in',selection_mode:'all'},
    {operator:'>',selection_mode:'exact',value:'A'},
  ]) {
    assert.throws(()=>op.prepare({action:'filter',filter:{groups:[[{field:'City',...row}]]}},{}),
      /selection_mode|load_unique_values|values/);
  }
  const fixture=tableFixture({uniqueCityValues:['small','📊'.repeat(22000)]});
  const result=await fixture.run({action:'filter',filter:{groups:[[
    {field:'City',operator:'in',selection_mode:'all',load_unique_values:true},
  ]]}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.filter.condition_count,1);
  assert.deepEqual(result.output.filter.groups,[]);
});

for (const [lower,upper,rows] of [[100,10,[]],[7,7,[['7','A']]]]) {
  test(`between accepts ${lower} through ${upper} with Studio's result rows`,async()=>{
    const fixture=tableFixture({rowIds:[7,8,9]});
    const groups=[[{field:'ID',operator:'between',lower,upper}]];
    const result=await fixture.run({action:'filter',filter:{groups}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.filter.groups,groups);
    assert.deepEqual(result.output.table.rows,rows);
  });
}

function tableFixture({
  enabled=false,emptyFilter=false,repeatedCity=false,panelMask=false,listMask,delayedFilter=false,delayedOr=false,
  floatField=false,flagField=false,listNotice,uniqueCityValues=floatField?[null,'','Alpha','prealpha']:[null,'','A'],
  extraCities=[],rowIds,emptyRows=false,disableNext=false,delayedDelete=false,reopenedSort=false,brokenSchema=false,firstCity='A',secondCity=repeatedCity?firstCity:'B',listSelectionFailsOn,
  initialView,beforeRemember,
}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,workspaceContext,makeStore,prepReceipt}=ui;
  const scenario=controller.FController, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
  const viewsTid=prefix+';ViewsForm', port='11111111-1111-1111-1111-111111111111';
  const view='22222222-2222-2222-2222-222222222222';
  let serial=0, operation=0, applied=0, filterAdds=0, savedFilterDisposals=0, scenarioReturns=0, cardOpens=0;
  const onPoll=[];
  const add=(parent,tid,click,ext=null,className='',tag='div')=>{
    const el=ui.addElement(parent,tag,{tid,ext,className});
    el.rect={x:20+serial++*28,y:80,width:24,height:24};
    el.click=click;
    return el;
  };
  const dom=el=>({el:{dom:el}});
  const localStore=(rows,options)=>({...makeStore(rows,options),
    getRange:()=>options?.visibleRows??rows,
  });
  const graph=add(document.body,prefix+';ModelForm;cmpDiagram');
  const drawing=add(graph,nodeTid);
  const node={FGuid:'source',FCell:{},data:{Status:4}};
  const output={FGuid:port,parent:node,FCell:{parent:node.FCell},FType:1,data:{Socket:{Status:3}}};
  node.FPorts=[{FCollection:[output]}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:cell=>
    cell===node.FCell?nodeTid:cell===output.FCell?nodeTid+';Output_Data-0':null},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],
      view:{getState:()=>({shape:{node:drawing}})}}};
  workflow.FCustomForm=scenario;
  const root=add(document.body,viewsTid);
  const table=add(root,viewsTid+';BrowseView');
  table.textContent='Таблица';
  const portRoot=add(root,viewsTid+';cntPorts;'+port), panel=dom(portRoot);
  root.remove();
  table.remove();
  class ViewsForm {}
  class BrowseViewVendor {}
  class BrowseView {}
  const names=['ID','City'];
  const fields=names.map((name,i)=>({data:{Value:name,DisplayText:name,DataType:i===0?4:5}}));
  if (floatField) {
    names.push('PreciseAmount');
    fields.push(
      {data:{Value:'PreciseAmount',DisplayText:'PreciseAmount',DataType:3}},
      {data:{Value:'RecordedAt',DisplayText:'RecordedAt',DataType:2}},
    );
  }
  if (flagField) {
    names.push('IsActive');
    fields.push({data:{Value:'IsActive',DisplayText:'IsActive',DataType:1}});
  }
  fields.push({data:{Value:'',DisplayText:'Номер строки',DataType:4,RowNumberer:1}});
  let conditions=emptyFilter?[]:[{data:{Name:'ID',RelationType:2,CompareValue:9,DataType:4,RowNumberer:0}}];
  if (brokenSchema) conditions=[{data:{Name:'Spare',RelationType:2,CompareValue:10,DataType:4,RowNumberer:0}}];
  if (delayedOr) conditions.push(
    {data:{IsOperatorRecord:true}},
    {data:{Name:'City',RelationType:4,CompareValue:'A',DataType:5,RowNumberer:0}},
  );
  let draftConditions=[],draftFilterTotal=0;
  const proxy={FPageIndex:0,FPageSize:2,FRequiredPrepareViewData:false,FViewDataInvalid:false};
  const records=emptyRows?[]:[firstCity,secondCity,null,...extraCities]
    .map((city,i)=>({data:{$RowIndex:i,ID:{ValueText:String(rowIds?.[i]??i+1)},City:{ValueText:city}}}));
  let sortRecords=brokenSchema?[{data:{Name:'Spare',SortDirection:0,CaseSensitive:true,DataType:0}}]:reopenedSort?['City','ID'].map((Name,SortDirection)=>({
    data:{Name,SortDirection,CaseSensitive:true,DataType:0},
  })):[],locale=true,buffer=false;
  const renderedRows=()=>{
    if (!enabled) return sortRecords.length?[records[1],records[0],...records.slice(2)]:records;
    const interval=conditions.find(row=>row.data.RelationType===8)?.data;
    if (!interval) {
      if (!brokenSchema) return [];
      const comparison=conditions.find(row=>row.data.Name==='ID')?.data.CompareValue;
      return records.filter(row=>Number(row.data.ID.ValueText)>comparison);
    }
    return records.filter(row=>Number(row.data.ID.ValueText)>=interval.CompareValueLowerBound
      && Number(row.data.ID.ValueText)<=interval.CompareValueUpperBound);
  };
  const store={loadCount:0,isLoading:()=>false,getAt:i=>{
    const index=proxy.FPageIndex*2+i;
    const row=renderedRows()[index];
    return row?{data:{...row.data,$RowIndex:index}}:null;
  }};
  let toolbar;
  const pagerClicks=[];
  const setPage=i=>{
    proxy.FPageIndex=i;
    const staleSort=sortRecords.some(row=>row.data.Name==='Spare');
    const staleFilter=conditions.some(row=>row.data.Name==='Spare');
    proxy.FViewDataInvalid=staleSort || staleFilter;
    proxy.FRequiredPrepareViewData=!staleSort && staleFilter;
    if (proxy.FViewDataInvalid) table.classList.add('bg-mask-message');
    else if (brokenSchema) table.classList.remove('bg-mask-message');
    const count=proxy.FViewDataInvalid?0:renderedRows().length;
    if (toolbar) toolbar.hidden=count<=proxy.FPageSize;
    if (proxy.FViewDataInvalid) {
      table.textContent='Данные не готовы';
      proxy.FTotalRowCount=staleSort?0:30;
      store.totalCount=undefined;
      return;
    }
    table.textContent='Таблица';
    proxy.FTotalRowCount=count;
    store.totalCount=Math.min(2,count-i*2);
    store.loadCount++;
  };
  setPage(0);
  const columns=names.map(name=>({dataIndex:name,text:name}));
  const grid=cols=>({headerCt:{getGridColumns:()=>cols}});
  const base=Object.assign(new BrowseView(),{FStatus:4,FView:dom(table),
    FBrowseViewDataSourceController:{FDataStore:store},
    FBrowseViewDataProxyController:proxy,FBrowseViewColumnsController:{FColumnNames:names},
    FBrowseViewSortingController:{FSortingStore:makeStore(sortRecords),FLocaleAware:true,FBufferWhole:false},
    FBrowseViewFilterController:{GetEnable:()=>enabled},
    Items:{grdData:{lockedGrid:grid([columns[0]]),normalGrid:grid([columns[1]])}},
  });
  if (reopenedSort) base.ViewColumnsStore={
    findRecord:(key,value)=>fields.find(({data})=>key==='Name' && data.Value===value),
  };
  if (delayedFilter || delayedOr) Object.assign(base.FBrowseViewFilterController,{
    FFilterColumns:{get_Count:async()=>conditions.filter(row=>!row.data.IsOperatorRecord).length},
    FBrowseViewFilter:{get_Enabled:async()=>enabled},
  });
  if (delayedOr) base.FBrowseViewFilterController.FFilterColumns.getItem=async index=>({
    get_ConcatenationType:async()=>index===1?1:0,
    dispose:async()=>{savedFilterDisposals++;},
  });
  base.FBrowseViewPagingPanel={Owner:base,SetPageIndex:setPage};
  toolbar=add(table,viewsTid+';BrowseView;BrowseViewPagingPanel;tbrPaging');
  const lastIndex=()=>Math.ceil(proxy.FTotalRowCount/proxy.FPageSize)-1;
  for (const [action,button,target] of [
    ['first','btnFirstPage',()=>0],['prev','btnPrevPage',()=>proxy.FPageIndex-1],
    ['next','btnNextPage',()=>proxy.FPageIndex+1],['last','btnLastPage',lastIndex],
  ]) {
    add(toolbar,viewsTid+';BrowseView;'+button,()=>{
      pagerClicks.push(action);
      setPage(target());
    },{isDisabled:()=>action==='next' && disableNext || target()===proxy.FPageIndex
      || target()<0 || target()>lastIndex()});
  }
  setPage(0);
  const card={PortPanel:panel,Vendor:new BrowseViewVendor(),BaseView:base};
  const views=Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FPortList:{[port]:{Type:0,Panel:panel}},
    FViewDescList:{[view]:card},FCardsContextMenu:{},Items:{pnlVendors:dom(add(root,viewsTid+';vendors'))},
  });
  card.ViewerCard={FView:dom(add(portRoot,viewsTid+';ViewerCard',()=>{
    cardOpens++;
    views.FActiveViewGuid=view;
    root.appendChild(table);
    setPage(0);
  }))};
  const visualizers=add(graph,nodeTid+';Visualizers',()=>{
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:'source',FModelNode:node.data};
  });
  const crumb='MF;SourceBreadcrumb';
  add(document.body,crumb,()=>{
    scenarioReturns++;
    views.FActiveViewGuid=null;
    table.remove();
    root.remove();
    document.body.appendChild(graph);
    controller.FController=scenario;
    controller.Node.data.node=workflow;
  },{_node:{data:{node:workflow}}});
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref.navigation_path=[{tid:crumb}];
  const openCard=()=>{
    visualizers.click();
    card.ViewerCard.FView.el.dom.click();
  };
  if (initialView==='overview') visualizers.click();
  else if (initialView) openCard();
  if (initialView==='other node') {
    const otherModel={Status:4};
    controller.Node.data.node={ParentNode:workflow,FGuid:'other-source',FModelNode:otherModel};
    controller.FController=Object.assign(new ViewsForm(),views,{FModelNode:otherModel});
  }
  if (['other port','non-table view','another table'].includes(initialView)) {
    const otherView='33333333-3333-3333-3333-333333333333';
    const otherCard={...card};
    if (initialView==='other port') {
      const otherPort='44444444-4444-4444-4444-444444444444';
      otherCard.PortPanel=dom(add(root,viewsTid+';cntPorts;'+otherPort));
      views.FPortList[otherPort]={Type:0,Panel:otherCard.PortPanel};
    }
    if (initialView==='non-table view') otherCard.Vendor={};
    views.FViewDescList[otherView]=otherCard;
    views.FActiveViewGuid=otherView;
  }
  if (initialView==='no workflow diagram') workflow.FCustomForm=new globals.bg.app.ModelForm();
  let modal, draft=enabled, finishFilterLoad;
  const filterTid='MF;ModalWindow_BrowseFilter';
  const editor={FColumnInfoStore:makeStore(fields),GetEnable:()=>draft};
  const loadFilter=()=>{
    draft=enabled;
    draftConditions=conditions.map(row=>({data:structuredClone(row.data)}));
    draftFilterTotal=draftConditions.length;
  };
  const show=()=>{
    if (delayedOr) {
      loadFilter();
      const [separator]=draftConditions.splice(1,1);
      draftFilterTotal--;
      finishFilterLoad=()=>{
        draftConditions.splice(1,0,separator);
        draftFilterTotal++;
      };
    } else if (delayedFilter) {
      draft=false;
      draftConditions=[];
      draftFilterTotal=0;
      finishFilterLoad=loadFilter;
    } else loadFilter();
    document.body.appendChild(modal);
  };
  add(table,viewsTid+';BrowseView;btnDataGridFilter',show,{});
  modal=add(document.body,filterTid,null,{Controller:{FModalWindowContent:editor}},'x-window');
  add(modal,filterTid+';BrowseFilter;chkEnableFilter;DisplayEl',()=>{if (draft || draftConditions.length) draft=!draft;});
  add(modal,filterTid+';btnCancel',()=>{
    assert.equal(list.isConnected,false,'The nested editor must close first');
    modal.remove();
  },{});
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
    add(cell,null,()=>{
      const remove=()=>{
        draftConditions=draftConditions.filter(item=>item!==row);
        row.el.remove();
      };
      if (delayedDelete) onPoll.push(remove);
      else remove();
    },null,'x-action-col-icon');
    return row.el;
  };
  const filterGrid=add(modal,filterTid+';BrowseFilter',null,{
    getColumnManager:()=>({getColumns:()=>filterColumns}),getView:()=>({getNode:rowDom}),
  });
  editor.FFilterItemsStore={
    getRange:()=>draftConditions,getCount:()=>draftConditions.length,getTotalCount:()=>draftFilterTotal,
  };
  const plugin={
    startEdit(record,column){
      this.context={record,column};
      this.editing=true;
      const data=record.data;
      if (column.itemId==='colField' || column.itemId==='colRelationType') {
        const isField=column.itemId==='colField';
        const relationCodes=data.DataType===1?[6,7,22,23]:[0,1,2,3,4,8,10,11];
        const choices=isField?fields:relationCodes.map(Value=>({data:{Value}}));
        this.field={
          isXType:type=>type==='combobox',valueField:'Value',
          getStore:()=>({
            ...makeStore(choices),
            findRecord:(key,value)=>value===''?null:choices.find(choice=>choice.data[key]===value),
          }),
          setValue:()=>{},
          fireEvent:(event,combo,choice)=>{
            if (event!=='select') return;
            const {Value,DisplayText,DataType,RowNumberer=0}=choice.data;
            if (isField) Object.assign(data,{Name:Value,DisplayName:DisplayText,DataType,RowNumberer});
            else data.RelationType=Value;
          },
        };
      } else if (column.itemId==='colValue') {
        this.inputRoot=add(filterGrid,null);
        const hidden=add(this.inputRoot,null,null,null,'','input');
        hidden.type='hidden';
        const input=add(this.inputRoot,filterTid+';VariantPropEdit;ValueContainer;txt',null,{},'','input');
        const inner=globals.Ext.getCmp(input.id);
        let value;
        Object.assign(inner,{inputEl:{dom:input},setValue:v=>{value=v;},checkChange:()=>{data.CompareValue=value;}});
        input.setAttribute('componentid',input.id);
        this.field={...dom(this.inputRoot),setValue:()=>{}};
      } else {
        this.field={setValue:()=>{},down:type=>type==='checkbox'?
          {setValue:value=>{data.CaseSensitive=value;}}:null};
      }
    },
    getActiveEditor(){return {field:this.field};},
    completeEdit(){
      this.inputRoot?.remove();
      this.inputRoot=null;
      this.editing=false;
    },
  };
  editor.FCellEditing=plugin;
  add(filterGrid,filterTid+';BrowseFilter;btnAdd',()=>{
    filterAdds++;
    draftConditions.push({data:{Name:'',DisplayName:'',RowNumberer:0,DataType:0,RelationType:4,CaseSensitive:false}});
    draftFilterTotal=Math.max(draftFilterTotal,draftConditions.length);
  },{});
  const listTid='MF;ModalWindow_ValueListEditor';
  const list=add(document.body,listTid,null,{},'x-window');
  let listRows=[],listOpenings=0,listQuery='',filteredListRows=null,listDismissals=0;
  add(list,listTid+';ValueListEditor;txtFilterValue',null,{
    getValue:()=>listQuery,
    setValue:value=>{
      listQuery=value;
      onPoll.push(()=>{filteredListRows=listRows.filter(row=>
        String(row.data.Value??'').toLowerCase().includes(value.toLowerCase()));});
    },
  });
  const listGrid=add(list,listTid+';ValueListEditor;grdCheckList',null,{
    getStore:()=>({
      ...makeStore(filteredListRows??listRows),isFiltered:()=>filteredListRows!==null,
    }),getView:()=>({getNode:record=>record.el}),
  });
  const fillList=()=>{
    const field=plugin.context.record.data.Name;
    const values=field==='ID'?[1,2,3]:field==='RecordedAt'?[new Date(2025,0,2,3,4,5,6)]:uniqueCityValues;
    listRows=values.map(Value=>{
      const record={data:{Value,Checked:Boolean(listMask && Value===null),Valid:true}};
      if (values.length>200) return record;
      record.el=add(listGrid,null);
      const check=add(record.el,null,()=>{
        if (listOpenings!==listSelectionFailsOn) record.data.Checked=!record.data.Checked;
      },null,'','td');
      check.setAttribute('data-columnid','colChecked');
      return record;
    });
    if (listNotice) {
      const isToast=listNotice==='toast';
      const notice=add(document.body,listNotice,null,{},isToast?'bg-notify-msg-color-info':'x-message-box');
      notice.textContent='Показаны только первые 10 000 из 10 001 уникальных значений';
      add(notice,isToast?'toast;p.h;close':'msgbox;tlb;ok',()=>{
        listDismissals++;
        onPoll.push(()=>notice.remove());
      });
    }
  };
  add(list,listTid+';ValueListEditor;btnGetValueList',()=>{
    if (!listMask) return fillList();
    onPoll.push(()=>{
      fillList();
      const mask=add(list,null,null,null,listMask);
      onPoll.push(()=>mask.remove());
    });
  },{isDisabled:()=>plugin.context.record.data.DataType===3});
  add(list,listTid+';ValueListEditor;btnAdd',()=>assert.fail('Manual entry preceded the unique values response'),{});
  add(list,listTid+';ValueListEditor;btnUncheckAll',()=>{
    assert.equal(list.querySelectorAll('.x-mask,.x-mask-msg').length,0,'Cleared selection while loading');
    for (const row of listRows) row.data.Checked=false;
  },{});
  const listBulkClicks=[];
  for (const [name,mode] of [['btnCheckAll','all'],['btnReverseCheck','invert']]) {
    add(list,listTid+';ValueListEditor;'+name,()=>{
      listBulkClicks.push(mode);
      for (const row of listRows) row.data.Checked=mode==='all' || !row.data.Checked;
    },{});
  }
  add(list,listTid+';btnApply',()=>{
    plugin.context.record.data.CompareValueList=listRows.filter(row=>row.data.Checked).map(row=>row.data.Value);
    list.remove();
  },{});
  add(list,listTid+';btnCancel',()=>list.remove(),{});
  list.remove();
  const rangeTid='MF;ModalWindow_BetweenValuesEditor';
  const range=add(document.body,rangeTid,null,{},'x-window');
  for (const [editorName,bound] of [['edtMinValue','Lower'],['edtMaxValue','Upper']]) {
    const input=add(range,rangeTid+';'+editorName+';ValueContainer;input',null,{},'','input');
    input.setAttribute('componentid',input.id);
    Object.assign(globals.Ext.getCmp(input.id),{inputEl:dom(input).el,
      setValue:value=>{plugin.context.record.data['CompareValue'+bound+'Bound']=value;},
    });
  }
  add(range,rangeTid+';btnApply',()=>range.remove(),{});
  add(range,rangeTid+';btnCancel',()=>range.remove(),{});
  range.remove();
  add(filterGrid,filterTid+';PropTriggerEditor;pickerfield;trg_picker',()=>{
    if (panelMask) table.classList.add('bg-mask-message');
    if (plugin.context.record.data.RelationType===8) {
      document.body.appendChild(range);
      return;
    }
    for (const row of listRows) row.el?.remove();
    listRows=[];
    filteredListRows=null;
    listQuery='';
    const previous=list.getAttribute('data-tid');
    listOpenings++;
    const tid=listOpenings===1?listTid:listTid+'-'+(listOpenings-1);
    for (const control of list.querySelectorAll('[data-tid]')) {
      control.setAttribute('data-tid',tid+control.getAttribute('data-tid').slice(previous.length));
    }
    list.setAttribute('data-tid',tid);
    document.body.appendChild(list);
  });
  modal.remove();
  const sorting=base.FBrowseViewSortingController;
  const sortTid='MF;ModalWindow_BrowseSorting';
  const sortDialog=add(document.body,sortTid,null,{},'x-window');
  let selectedField;
  const sortGrid=add(sortDialog,sortTid+';grdSorting',null,{
    getStore:()=>localStore(draftKeys,{totalCount:draftSortTotal}),
    getView:()=>({getNode:row=>row.el}),
  });
  const sortFields=names.map((Name,i)=>({data:{Name,DisplayName:Name,DataType:i===0?4:5}}));
  add(sortDialog,sortTid+';grdFields',null,{
    getStore:()=>localStore(sortFields,{visibleRows:sortFields.filter(field=>
      !draftKeys.some(key=>key.data.Name===field.data.Name)),filtered:true}),
    getSelectionModel:()=>({select:row=>{selectedField=row;},getSelection:()=>[selectedField]}),
  });
  let draftKeys=[],draftSortTotal=0,draftLocale,draftBuffer;
  const addKey=data=>{
    const row={data:{...data}};
    row.el=add(sortGrid,null);
    for (const [id,change] of [
      ['colSortDirection',()=>{row.data.SortDirection=1-row.data.SortDirection;}],
      ['colCaseSensitive',()=>{row.data.CaseSensitive=!row.data.CaseSensitive;}],
      ['colActionDelete',()=>{draftKeys=draftKeys.filter(key=>key!==row);row.el.remove();}],
    ]) {
      if (id==='colCaseSensitive' && data.DataType===4) continue;
      const col=add(row.el,null,null,null,'','td');
      col.setAttribute('data-columnid',id);
      add(col,null,change,null,'x-action-col-icon');
    }
    draftKeys.push(row);
    draftSortTotal=Math.max(draftSortTotal,draftKeys.length);
  };
  add(table,viewsTid+';BrowseView;btnDataGridSort',()=>{
    if (panelMask) table.classList.add('bg-mask-message');
    for (const row of draftKeys) row.el.remove();
    draftKeys=[];
    draftSortTotal=0;
    for (const row of sortRecords) addKey(row.data);
    draftLocale=locale;
    draftBuffer=buffer;
    document.body.appendChild(sortDialog);
  },{});
  sorting.FBrowseSortingModal={};
  add(sortDialog,sortTid+';btnSortingAdd',()=>addKey({...selectedField.data,SortDirection:0,CaseSensitive:true}),{});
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
  let query,scope=0,match=0,caseSensitive=false,justClosed=false;
  add(table,viewsTid+';BrowseView;cbbHeaderSearch',null,{
    inputEl:dom(entry).el,getValue:()=>query,clearValue:()=>{query=undefined;},
    setValue:value=>{if (query?.toLowerCase()!==value.toLowerCase()) query=value;},
  });
  add(table,viewsTid+';BrowseView;btnHeaderSearch',null,{
    menu:dom(menu),showMenu:()=>{
      if (justClosed) {
        justClosed=false;
        return;
      }
      if (panelMask) table.classList.add('bg-mask-message');
      table.appendChild(menu);
    },
  });
  for (const [name,get,set] of [['rgpSearchMode',()=>scope,v=>{scope=v;}],['rgpSearchCompareType',()=>match,v=>{match=v;}]])
    add(menu,viewsTid+';'+name,null,{items:{items:[0,1,2].map(i=>({
      inputValue:String(i),getValue:()=>get()===i,setValue:()=>set(i),
    }))}});
  add(menu,viewsTid+';chbSearchCaseSensitive',null,{getValue:()=>caseSensitive,setValue:value=>{caseSensitive=value;}});
  let columnValue,selectedColumn,missToast,missToastCloseClicks=0;
  add(menu,viewsTid+';cbxSearchColumn',null,{
    valueField:'Name',
    getStore:()=>({findRecord:(key,value)=>key==='Name' && names.includes(value)?{get:()=>value}:null}),
    setValue:value=>{if (scope===2) columnValue=value;},
    getValue:()=>columnValue,
    fireEvent:(event,combo,record)=>{if (event==='select' && scope===2) selectedColumn=record.get('Name');},
  });
  const label=add(table,viewsTid+';lblSearchResult');
  base.Items.lblSearchResult=dom(label);
  base.FBrowseViewDataGrid={};
  base.FBrowseViewSearch={};
  const find=first=>{
    const rows=scope===2 && !selectedColumn?[]:records.filter(row=>{
      const city=row.data.City.ValueText;
      const value=caseSensitive?city:city?.toLowerCase();
      const needle=caseSensitive?query:query.toLowerCase();
      if (match===0) return value?.includes(needle);
      if (match===1) return value?.startsWith(needle);
      return value===needle;
    });
    const previous=base.FBrowseViewDataGrid.FCurrentSelectedCell?.[0]??-1;
    const matchRow=rows.find(row=>first || row.data.$RowIndex>previous);
    if (matchRow) {
      base.FBrowseViewSearch.FSearchParamsCached={
        SearchText:query,CaseSensitive:caseSensitive,SearchMode:scope===1?1:0,CompareType:match,
      };
      base.FBrowseViewSearch.FSearchResults=Object.fromEntries(rows.map(row=>['City%'+row.data.$RowIndex,true]));
      base.FBrowseViewDataGrid.FCurrentSelectedCell=[matchRow.data.$RowIndex,'City'];
      label.textContent=String(rows.length);
    } else {
      base.FBrowseViewSearch.FSearchResults={};
      base.FBrowseViewDataGrid.FCurrentSelectedCell=[0,'$RowIndex'];
      label.textContent='';
      missToast=add(document.body,'toast',null,{close() {}},'x-window bg-notify-msg-color-info');
      missToast.textContent='ПоискСовпадений не найдено';
      add(missToast,'toast;p.h;close',()=>{
        missToastCloseClicks++;
        onPoll.push(()=>missToast.remove());
      });
      menu.remove();
    }
  };
  add(menu,viewsTid+';btnFind',()=>find(true),{});
  add(menu,viewsTid+';btnFindAgain',()=>find(false),{});
  add(menu,viewsTid+';btnSearchCancel',()=>{
    menu.remove();
    justClosed=true;
  },{});

  // Fast-forward waits without skipping the runner's five-second cleanup budget.
  let elapsed=0;
  const blockWithDialog=()=>{
    const blocker=add(document.body,'MF;ModalWindow_Foreign',null,{},'x-window');
    return ()=>blocker.remove();
  };
  const page={
    evaluate:async code=>{
      if (beforeRemember && code.includes('"step":"remember"')) beforeRemember({setPage,blockWithDialog});
      const result=structuredClone(await runInNewContext(code,{...globals,Date}));
      finishFilterLoad?.();
      finishFilterLoad=undefined;
      return result;
    },
    mouse:{click:async(x,y)=>document.elementFromPoint(x,y).click?.()},
    waitForTimeout:async ms=>{elapsed+=ms*50;onPoll.shift()?.();},
  };
  const op=findStudioOp('dock_visualizer_table');
  const request=args=>({document_id:'doc-1',workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...args});
  const runtime=createActionRuntime({studioWorkspace:workspaceContext.studioWorkspace,
    pinned:{actions:new Map(),selectors:new Map()},execute:code=>{
      elapsed=0;
      class PollClock extends Date { static now(){return Date.now()+elapsed;} }
      return runInNewContext(code,{Date:PollClock})(page);
    }});
  const verify=async(args,verifyCleanupOnly=false)=>{
    const {browserTask}=op.prepare(request(args),workspaceContext);
    return runInNewContext(op.verifyCode({...browserTask,operationId:args.operation_id,
      deadline:Date.now()+5000,verifyCleanupOnly}))(page);
  };
  return {view,pagerClicks,listBulkClicks,listNoticeDismissals:()=>listDismissals,applies:()=>applied,savedFilterDisposals:()=>savedFilterDisposals,
    filterAdds:()=>filterAdds,scenarioReturns:()=>scenarioReturns,cardOpens:()=>cardOpens,
    tableTarget:()=>prepReceipt.tableTarget,
    setPage,blockWithDialog,openCard,invalidateData:()=>{proxy.FViewDataInvalid=true;},
    replaceGrid:()=>{base.Items.grdData={...base.Items.grdData};},
    openDialogs:()=>document.querySelectorAll('.x-window').length,
    missToastCloseClicks:()=>missToastCloseClicks,
    missToastClosed:()=>missToast?.isConnected===false,
    run:args=>runtime.runStudioOp(op,request({operation_id:'table-'+ ++operation,...args})),
    verify,verifyCleanup:args=>verify(args,true),
  };
}
