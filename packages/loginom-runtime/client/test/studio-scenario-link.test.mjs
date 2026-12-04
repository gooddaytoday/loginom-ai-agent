import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const request = {
  operation_id: 'connect', document_id: 'document', workflow_id: 'workflow',
  source_node_id: 'sorting', target_node_id: 'filter',
};
const workflow_ref = {workflow_id:'workflow', prefix:'MF;TF', tab_tid:'tab', navigation_path:[]};
const edge = {source:'sorting', output:0, target:'filter', input:0};

function fixture(links = []) {
  const metadata = {
    workspaceReady:true, sessionId:'session', workflowRef:workflow_ref,
    workspacePreparation:{operation_id:'open', state:{
      status:'READY', document_id:request.document_id, workflow_ref, loginom_account:'worker',
      package_ref:{read_only:false}, target:{loginom_build:'7.4.2'},
    }},
  };
  const graph = {
    document_id:request.document_id, workflow_ref, complete:true, interaction_ready:true,
    nodes:[
      {ref:{node_id:'sorting'}, label:'Сортировка', outputs:[0]},
      {ref:{node_id:'filter'}, label:'Фильтр строк', inputs:[0]},
    ],
    native_bindings:[
      {node_id:'sorting', label:'Сортировка', outputs:[0]},
      {node_id:'filter', label:'Фильтр_строк', inputs:[0]},
    ],
    links, foreign_links:[], dom_epoch:1,
  };
  const gestures = [];
  const target = {x:200,y:40};
  const page = {
    mouse:{
      move:async()=>{},
      down:async()=>gestures.push('down'),
      up:async()=>{gestures.push('up'); graph.links = [...graph.links, {...edge,native_link_guid:'added'}];},
    },
    waitForTimeout:async()=>{},
    evaluate:async (_read,args)=>{
      if (args.types) return structuredClone(graph);
      if (args.context) return {state:'ready',point:target,target_ready:true};
      return {source:{x:50,y:40},target,
        incoming:graph.links.filter(link=>link.target===edge.target).map(link=>link.native_link_guid)};
    },
  };
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata, loginomUrl:'https://studio.example/app/'},
    execute:async code=>structuredClone(await runInNewContext(code)(page)),
  });
  return {runtime, gestures, graph};
}

test('a prepared user workflow can link existing table ports with one drag and graph readback', async ()=>{
  const op = findStudioOp('dock_scenario_link');
  assert.ok(op?.enabled({userProfile:true}), 'user profile has no link-only Studio operation');
  const {runtime,gestures,graph} = fixture();
  const result = await runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.source_node_id,request.source_node_id);
  assert.equal(result.output.target_node_id,request.target_node_id);
  assert.deepEqual(graph.links,[{...edge,native_link_guid:'added'}]);
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  assert.deepEqual(gestures,['down','up']);
  assert.equal(runtime.hasUnsettledWork(),false);
});

test('a different existing connection on table input 0 is preserved', async ()=>{
  const taken = {...edge,source:'another-node',native_link_guid:'existing'};
  const {runtime,gestures,graph} = fixture([taken]);
  const result = await runtime.runStudioOp(findStudioOp('dock_scenario_link'),request);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual(graph.links,[taken]);
  assert.deepEqual(gestures,[]);
});
