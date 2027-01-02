import test from 'node:test';
import assert from 'node:assert/strict';
import { Page } from './support/workspace-ui-fixture.mjs';
import { createCandidateNodeSupport } from '../lib/node-support.mjs';
import { dispatchNodeApi, nodeApiTools } from '../lib/node-api.mjs';
import { createActionRuntime } from '../lib/executor.mjs';
import { validateNodeApplyRequest } from '../lib/node-apply.mjs';
import { buildNodeReadRequest } from '../lib/node-read-contract.mjs';

const workflow = {workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
const ref = node_id => ({document_id:'doc',workflow_id:'wf',node_id});
const xmlRequest = () => ({
  operation_id:'xml',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'exports.xml',ref:ref('export')},inputs:[],mappings:[],
  mode:'xsd',parameters:{xsd_source_node_id:'schema'},finish:'close',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},
  budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000},
});

const observedGraph = value=>({status:'SUCCEEDED',output:{value}});

function inspectionRuntime(observeXsd=observedGraph) {
  const config = {targetOrigin:'https://loginom.test',targetBuild:'7.4.2'};
  const request = xmlRequest();
  const graph = {
    complete:true,document_id:request.document_id,workflow_ref:workflow,foreign_links:[],
    nodes:[
      {ref:request.target.ref,type:'exports.xml',label:'XML',position:{x:80,y:80},inputs:[0],outputs:[]},
      {ref:ref('table'),type:'imports.text',label:'Table',position:{x:80,y:240},inputs:[],outputs:[0]},
    ],
    links:[{source:'table',target:'export',input:0,output:0}],
    xsd_connection_link:{
      source:'schema',target:'export',input:'Input_Connection-3',output:'Output_Connection-0',
      native_link_guid:'xsd-edge',source_port_guid:'xsd-out',target_port_guid:'xsd-in',
    },
  };
  const mutations = [];
  const runtime = createActionRuntime({
    ...config,...createCandidateNodeSupport(config),allowCandidate:true,
    pinned:{actions:new Map(),selectors:new Map()},
    onRecord:async record=>record,
    nodeTargetAdapterFactory:()=>({
      preflight:async()=>{},
      observe:async()=>structuredClone(graph),
      verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,
        document_id:request.document_id,workflow_ref:workflow}),
      positionMatches:(node,position)=>node.position.x===position.x&&node.position.y===position.y,
      mutate:async ({kind})=>{
        mutations.push(kind);
        throw Error('Unexpected XML graph mutation');
      },
    }),
    // The branch under test predates the native XSD edge observer in PR #2351.
    execute:async code=>{
      assert.match(code,/node\.apply\.transport/);
      assert.match(code,/function readGraph/);
      return observeXsd(structuredClone(graph));
    },
  });
  return {runtime,request,mutations};
}

async function applyInspection(runtime,request) {
  await dispatchNodeApi(runtime,'dock_node_apply',request);
  return dispatchNodeApi(runtime,'dock_node_wait',{operation_id:request.operation_id,timeout_ms:1000});
}

test('XML Close inspection refuses graph edits before any mutation', async t=>{
  for(const [field,value] of [['position',{x:160,y:160}],['label','Renamed XML']]){
    await t.test(field,async()=>{
      const {runtime,request,mutations} = inspectionRuntime();
      await assert.rejects(applyInspection(runtime,{
        ...request,target:{...request.target,[field]:value},
      }),/XML export inspection.*position or label/)
        .finally(()=>assert.deepEqual(mutations,[]));
    });
  }
});

test('unconfirmed XML observation keeps the target phase pending', async t=>{
  for(const [name,observeXsd,reason] of [
    ['lost transport',()=>{throw Error('XSD transport interrupted');},/XSD transport interrupted/],
    ['failed browser wrapper',()=>({status:'FAILED',cleanup_complete:false,
      error:{message:'XSD browser read failed'}}),/XSD browser read failed/],
    ['incomplete graph',graph=>observedGraph({...graph,complete:false}),/verified native XSD edge/],
    ['missing edge observation',graph=>observedGraph({...graph,xsd_connection_link:undefined}),/verified native XSD edge/],
    ['unverified edge identity',graph=>observedGraph({...graph,
      xsd_connection_link:{...graph.xsd_connection_link,native_link_guid:undefined}}),/verified native XSD edge/],
    ['missing table observation',graph=>observedGraph({...graph,links:undefined}),/verified table source/],
  ]){
    await t.test(name,async()=>{
      const {runtime,request,mutations} = inspectionRuntime(observeXsd);
      const {state,outcome} = await applyInspection(runtime,request);
      assert.equal(state,'settled');
      assert.match(outcome.error.message,reason);
      assert.equal(outcome.status,'AMBIGUOUS');
      assert.equal(outcome.effect_possible,true);
      assert.equal(outcome.cleanup_complete,false);
      assert.equal(outcome.output.pending_phase,'target');
      assert.equal(runtime.hasUnsettledWork(),true);
      assert.throws(()=>runtime.assertPreparationAllowed(),/effect remains uncertain/);
      assert.deepEqual(mutations,[]);
    });
  }
});

test('a proved XML binding refusal settles the target phase and releases the session', async t=>{
  for(const [name,observeXsd,reason] of [
    ['foreign link',graph=>observedGraph({...graph,foreign_links:['foreign-edge'],xsd_connection_link:undefined}),
      /verified native XSD edge/],
    ['wrong XSD source',graph=>observedGraph({...graph,xsd_connection_link:{...graph.xsd_connection_link,source:'other'}}),
      /verified native XSD edge/],
    ['no table link',graph=>observedGraph({...graph,links:[]}),/verified table source/],
  ]){
    await t.test(name,async()=>{
      const {runtime,request,mutations} = inspectionRuntime(observeXsd);
      for(const operation_id of [request.operation_id,'xml-next']){
        const {state,outcome} = await applyInspection(runtime,{...request,operation_id});
        assert.equal(state,'settled');
        assert.match(outcome.error.message,reason);
        assert.equal(outcome.status,'NOT_APPLIED');
        assert.equal(outcome.effect_possible,false);
        assert.equal(outcome.cleanup_complete,true);
        assert.equal(outcome.output.pending_phase,null);
        assert.equal(runtime.hasUnsettledWork(),false);
      }
      assert.deepEqual(mutations,[]);
    });
  }
});


test('workspace observation identifies a saved XML export by its native icon and GUID', async () => {
  const page = new Page();
  const tid = 'MF;TF-1;Graph;ConfiguredExport';
  const body = page.add('g', tid);
  const native = page.graphModels.get(body.parentElement).byTid.get(tid);
  const nodeId = 'c0c6b7b0-6a62-413b-8a11-26c21659b736';
  native.FGuid = nodeId;
  native.FIconCls = 'bg-vendor-icon-exportxml';

  const snapshot = await page.observe();
  assert.equal(snapshot.nodes.find(node => node.node_id === nodeId)?.type, 'exports.xml');
  assert.deepEqual(page.events, []);
});

test('the public node API admits XSD inspection of an existing XML exporter', async () => {
  const support = createCandidateNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'});
  const request = xmlRequest();
  const runtime = {tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers,{fresh:true})};
  const admitted = await dispatchNodeApi(runtime,'dock_node_apply',request);
  assert.equal(admitted.graph.target.type,'exports.xml');
  assert.ok(admitted.handler.modes.includes('xsd'));
});

test('XSD inspection refuses an edge reported only as foreign before opening the wizard', async () => {
  const request = xmlRequest();
  const graph = {
    complete:true,document_id:request.document_id,workflow_ref:workflow,
    foreign_links:['MF;TF-1;Graph;Schema|Output_Connection-0|Export|Input_Connection-3'],
    links:[{source:'table',target:'export',input:0,output:0}],
  };
  const support = createCandidateNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'});
  const reads = [];
  const driver = support.nodeApplyDriverFactory({
    operation:{parameters:request},
    execute:async code=>{reads.push(code);return graph;},
  });
  await assert.rejects(driver.beforeTarget({deadline:Date.now()+1000}),/verified native XSD edge/);
  assert.equal(reads.length,1);
});

test('the native XML file page is recognized only inside the active wizard', async () => {
  const page = new Page();
  const base = 'MF;TF-1;WizrdMCF';
  const form = page.add('div',base);
  const marker = ';ExportXmlParamsWizard;edtFileName;ValueControl';
  page.add('input','MF;TF-2;WizrdMCF'+marker);
  assert.equal((await page.observe()).wizard.stage_status,'unrecognized');
  page.add('div',base+marker,'',undefined,form);
  assert.equal((await page.observe()).wizard.stage,'xml_export_params');
});

test('the XML mapping page is recognized without treating a mixed card as ready', async () => {
  const page = new Page();
  const base = 'MF;TF-1;WizrdMCF';
  const form = page.add('div',base);
  page.add('div',base+';ExportXmlRequestWizard;cbxRootElement','',undefined,form);
  assert.equal((await page.observe()).wizard.stage,'xml_export_mapping');

  page.add('div',base+';ExportXmlParamsWizard;edtFileName;ValueControl','',undefined,form);
  const mixed = await page.observe();
  assert.equal(mixed.wizard.stage,null);
  assert.equal(mixed.wizard.stage_status,'ambiguous');
});

test('Next from the XML input card observes the owned XML file page after one click', async () => {
  const page = new Page();
  const base = 'MF;TF-1;WizrdMCF';
  const form = page.add('div',base);
  const input = page.add('div',base+';TuneDataSourceInputPortWizard;grdTargetColumns','',undefined,form);
  const next = page.add('button',base+';btnNext','Далее',{x:750,y:650,width:100,height:25},form);
  const snapshot = await page.observe();
  const control = snapshot.ui.elements.find(element=>element.tid===next.getAttribute('data-tid'));
  page.waitForTimeout = async ms=>page.clock.advance(ms);
  const click = page.mouse.click;
  page.mouse.click = async (...args)=>{
    await click(...args);
    input.remove();
    page.add('div',base+';ExportXmlParamsWizard;edtFileName;ValueControl','',undefined,form);
  };
  const result = await page.act({verb:'wizard_step',ref:control.ref,expected_stage:'xml_export_params'},snapshot);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.wizard.stage,'xml_export_params');
  assert.deepEqual(page.events,['click']);
});

test('a recovery receipt cannot route an XML export through table Execute', () => {
  const request = xmlRequest();
  const receipt = {
    kind:'browser_recovery',status:'continuable',facts:['node_released_on_quiet_graph'],
    request,node:request.target.ref,
  };
  assert.throws(()=>buildNodeReadRequest({operation_id:'read',source_operation_id:'xml',execution:'execute'},receipt),
    /no readable table node/);
});

test('the PR 2351 native edge proof must still match when the XML wizard is opened', async () => {
  const request = xmlRequest();
  const proof = {
    source:'schema',target:'export',input:'Input_Connection-3',output:'Output_Connection-0',
    native_link_guid:'xsd-edge',source_port_guid:'xsd-out',target_port_guid:'xsd-in',
  };
  const graph = {
    complete:true,document_id:request.document_id,workflow_ref:workflow,foreign_links:[],
    links:[{source:'table',target:'export',input:0,output:0}],xsd_connection_link:proof,
  };
  const support = createCandidateNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'});
  const reads = [];
  const driver = support.nodeApplyDriverFactory({
    operation:{parameters:request},
    execute:async code=>{reads.push(code);return structuredClone(graph);},
  });
  const ctx = {deadline:Date.now()+1000,node:request.target.ref};
  assert.deepEqual((await driver.beforeTarget(ctx)).binding.xsd,proof);
  graph.xsd_connection_link = {...proof,native_link_guid:'replacement-edge'};
  await assert.rejects(driver.openWizard(ctx),/verified XML inputs changed/);
  assert.equal(reads.length,2);
});

test('XML Done and Execute are refused at admission while settings lack native verification', async () => {
  const support = createCandidateNodeSupport({targetOrigin:'https://loginom.test',targetBuild:'7.4.2'});
  const runtime = {tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers,{fresh:true})};
  for(const finish of ['done','execute'])
    await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...xmlRequest(),finish}),/native root and mapping verification/);
});
