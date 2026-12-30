import test from 'node:test';
import assert from 'node:assert/strict';
import {preflightCollapseSource} from '../lib/collapse-preflight.mjs';
import {validateCollapseInputParameters} from '../lib/collapse-parameters.mjs';
import {resolveConfiguredOutputMapping} from '../lib/port-mapping-procedure.mjs';
const field=name=>({kind:'input_field',name});
const parameters={information:[field('EntityId')],transposed:[field('Value')]};

test('an existing collapse is not inspected natively before its input wizard, whatever the loaded build',async()=>{
 const request={document_id:'d',workflow_ref:{workflow_id:'w'},target:{kind:'existing',ref:{node_id:'n'}},inputs:[],mappings:[],parameters};
 const proof=await preflightCollapseSource({
  operation:{id:'op',parameters:request,nodeTargetAdapter:{observe:async()=>({complete:true,document_id:'d',workflow_ref:request.workflow_ref,nodes:[],links:[]})}},
  execute:async()=>{throw Error('page.evaluate: Error: Loaded native runtime: session transport not live');},
 },{deadline:Date.now()+1000},{targetOrigin:'http://loginom.invalid'});
 assert.deepEqual(proof,{verified:true,not_applicable:true,validation_deferred:'input_mapping'});
});

// The deferred check: what the normal input wizard shows, before anything is edited or committed.
const native=()=>{
 const column=(record_id,name,type)=>({record_id,field_id:record_id,name,label:name,type});
 const sources=[column(1,'Id','integer'),column(2,'V','string')];
 return {verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,mapping_wizard:'TuneDataSourceMappingWizard',source_fields:sources,
  target_fields:[column(11,'EntityId','integer'),column(12,'Value','string')].map((f,i)=>({...f,data_kind:'discrete',source:{record_id:sources[i].record_id,field_id:sources[i].field_id}}))};
};
const check=(p,mapping={direction:'input',port:0})=>{
 const state=native(),resolved=resolveConfiguredOutputMapping(mapping,state.source_fields.map(f=>({...f,used:true})),state);
 validateCollapseInputParameters(p,resolved,state);
};
test('the input wizard accepts the saved rename and refuses the upstream name or a missing field',()=>{
 check(parameters);
 assert.throws(()=>check({...parameters,information:[field('Id')]}),/missing: Id/);
 assert.throws(()=>check({...parameters,transposed:[field('Absent')]}),/missing: Absent/);
});
test('the input wizard resolves a prospective explicit rename',()=>{
 const renamed={direction:'input',port:0,fields:[{source:{kind:'configured_field',name:'Id'},name:'NextId'},{source:{kind:'configured_field',name:'V'}}]};
 check({...parameters,information:[field('NextId')]},renamed);
 assert.throws(()=>check(parameters,renamed),/missing: EntityId/);
});
