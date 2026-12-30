import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {calculatorConfigurationReadback} from '../lib/calculator-readback.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {assertNoticesAddOneColumn} from './support/column-notice.mjs';
function fixture(){
 const node={document_id:'d',workflow_id:'w',node_id:'n'},owner={verified:true,...node};
 const expression={index:0,name:'Result',label:'Same',type:'real',formula:'A * 2',replace:false,intermediate:false,cached:false,description:'kept'};
 const source={record_id:'s',field_id:'0',index:0,name:'Result',label:'Same',type:'real',required:true};
 const values={configure:{configuration:{verified:true,inventory_complete:true,mode:'expression',node_context:owner,expressions:[expression],input_fields:[]},syntax_validation:{status:'accepted_by_loginom_next',node_context:owner}},
 node_finish:{mode:'done',settings_applied:true,node_context:owner},output_mapping:{source_identity_verified:true,native_mapping:{verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,node_context:{...owner,output_port:{direction:'output',port:0}},source_fields:[source],target_fields:[{...source,record_id:'t',source,excluded:false,data_kind:'Непрерывный'}]}},finish:{mode:'execute',settings_applied:true,node_context:owner}};
 values.input_mapping={source_identity_verified:true,finish:{settings_applied:true,node_context:owner},native_mapping:{verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,node_context:{...owner,input_port:{direction:'input',port:0}},source_fields:[],target_fields:[]}};
 return {node,operation_id:'op',phases:Object.entries(values).map(([phase,v])=>({phase,status:'verified',receipt_id:'op:'+phase,value:{verified:true,cleanup_complete:true,...v}}))};
}
test('calculator readback projects observed expressions, preserved properties and mapping without claiming persistence',()=>{
 const r=calculatorConfigurationReadback(fixture());assert.equal(r.expressions[0].formula,'A * 2');assert.equal(r.expressions[0].description,'kept');assert.equal(r.output_mapping.fields[0].source_name,'Result');assert.equal(r.package_persistence_verified,false);
});
test('readback explicitly retains a saved empty Expr1',()=>{
 const f=fixture();f.phases[0].value.configuration.expressions.push({index:1,name:'Expr1',label:'Expr1',type:'real',formula:'',replace:false,intermediate:false,cached:false,description:''});
 assert.deepEqual(calculatorConfigurationReadback(f).expressions.map(e=>[e.name,e.formula]),[['Result','A * 2'],['Expr1','']]);
});
test('calculator readback checks separate variable names/types against owned W1 mapping without claiming cached values',()=>{
 const f=fixture(),input=f.phases.at(-1).value;
 f.phases[0].value.configuration.input_variables=[{name:'Var.Amount',label:'Scenario',type:'integer'}];
 input.variable_mappings=[{kind:'variables',direction:'input',port:0,node:f.node,source_identity_verified:true,independent_readback:true,
  count:1,store_count:1,unique_ids:1,fields:[{name:'Amount',type:4,source:{name:'Amount',type:4}}]}];
 assert.doesNotThrow(()=>calculatorConfigurationReadback(f));
 for(const mutate of [v=>v.fields[0].name='Other',v=>v.fields[0].type=5,v=>v.node.node_id='foreign',
  v=>v.count=2,v=>v.independent_readback=false,v=>v.kind='control']){
  const bad=structuredClone(f);mutate(bad.phases.at(-1).value.variable_mappings[0]);
  assert.throws(()=>calculatorConfigurationReadback(bad));
 }
});
test('calculator readback refuses foreign, missing or unverified phase evidence',()=>{
 const mutations=[f=>f.phases.pop(),f=>f.phases.push(f.phases[0]),f=>f.phases[0].receipt_id='other:configure',
 f=>f.phases[0].value.configuration.node_context.node_id='other',f=>f.phases[0].value.syntax_validation.status='unverified',
 f=>f.phases[1].value.settings_applied=false,f=>f.phases[2].value.native_mapping.target_fields[0].source={record_id:'s'},
 f=>f.phases[2].value.native_mapping.node_context.output_port.direction='input',f=>f.phases[3].value.mode='close'];
 for(const [i,mutate] of mutations.entries()){const f=fixture();mutate(f);assert.throws(()=>calculatorConfigurationReadback(f),undefined,'mutation '+i);}
});

test('calculator readback requires saved input autosync and mappings from its own phase',()=>{
 const f=fixture(),v=f.phases.at(-1).value;
 const source={record_id:'input-source',name:'A',label:'A',type:'real'};
 v.native_mapping.source_fields=[source];v.native_mapping.target_fields=[{record_id:'input-target',index:0,source,name:'Renamed',label:'Input',type:'real',data_kind:'Непрерывный'}];
 f.phases[0].value.configuration.input_fields=[{name:'Renamed',label:'Input',type:'real'}];
 assert.equal(calculatorConfigurationReadback(f).input_mapping.fields[0].source_name,'A');
 assert.equal(calculatorConfigurationReadback(f).input_mapping.autosync,false);
 for(const mutate of [v=>delete v.native_mapping.autosync,v=>v.finish.settings_applied=false,
  v=>v.native_mapping.node_context.node_id='other',v=>v.source_identity_verified=false,
  v=>v.native_mapping.node_context.input_port.direction='output',
  v=>v.native_mapping.target_fields[0].source={...source,name:'foreign'},
  v=>v.native_mapping.target_fields[0].name='Different']){
  const g=structuredClone(f);mutate(g.phases.at(-1).value);assert.throws(()=>calculatorConfigurationReadback(g));
 }
});

test('calculator readback reports the observed language and defaults to expression',()=>{
 const f=fixture();assert.equal(calculatorConfigurationReadback(f).syntax,'expression');
 f.phases[0].value.configuration.syntax='javascript';assert.equal(calculatorConfigurationReadback(f).syntax,'javascript');
});

// Hunt run 05c, 27.12.2026: with autosync off a field that came to the source later has no column, and that is how the node is set.
test('Calculator readback names the source fields without a column when autosync is off',()=>{
 for(const autosync of [false,true]){
  const f=fixture(),m=f.phases.find(p=>p.phase==='output_mapping').value.native_mapping,left=m.target_fields.pop(),source=left.source??left.exclusion_source;m.autosync=autosync;
  if(autosync)assert.throws(()=>calculatorConfigurationReadback(f));
  else assert.deepEqual(calculatorConfigurationReadback(f).output_mapping.sources_without_column,[{name:source.name,label:source.label,type:source.type}]);
 }
});

test('a calculator behind a changed source describes excluded and missing columns on both ports, and the result schema takes it',()=>{
 const f=fixture(),phase=name=>f.phases.find(p=>p.phase===name).value,field=(name,record_id)=>({record_id,name,label:name+' label',type:'real',required:false});
 const input=phase('input_mapping').native_mapping,output=phase('output_mapping').native_mapping,target=(source,index)=>({...source,record_id:'t'+source.record_id,index,source,excluded:false,inherited:false,data_kind:'Непрерывный'});
 input.source_fields=['Kept','Off','Late','Unused'].map((name,i)=>field(name,'i'+i));input.target_fields=input.source_fields.slice(0,3).map(target);
 phase('configure').configuration.input_fields=input.target_fields;
 output.source_fields=[output.source_fields[0],...['Kept','Off','Late'].map((name,i)=>field(name,'o'+i))];
 output.target_fields.push(target(output.source_fields[1],1),{...target(output.source_fields[2],2),label:'Off',source:null,exclusion_source:output.source_fields[2],excluded:true});
 const r=calculatorConfigurationReadback(f);
 assert.deepEqual(r.output_mapping.fields.map(c=>[c.source_name,c.excluded]),[['Result',false],['Kept',false],['Off',true]]);
 assert.deepEqual(r.output_mapping.sources_without_column,[{name:'Late',label:'Late label',type:'real'}]);
 assert.deepEqual(r.input_mapping.sources_without_column,[{name:'Unused',label:'Unused label',type:'real'}]);
 assertNoticesAddOneColumn(r,[input,output],['Unused','Late']);
 const check=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)({operation_id:'op',status:'SUCCEEDED',effect_possible:true,phases:[],node:f.node,
  execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},configuration:{status:'applied',readback:r},package_saved:false,cleanup_complete:true,warnings:[]});
 assert.equal(check.valid,true,check.errorMessage);
});
