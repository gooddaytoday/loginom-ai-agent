import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSmoothingParameters,resolveSmoothingParameters} from '../lib/smoothing-parameters.mjs';
import {smoothingColumnsOfLastRun,verifySmoothingSourceFetch,smoothingOutputOrigins} from '../lib/smoothing-output.mjs';
const request={target:{kind:'new'},mappings:[]};
const parameters={smoothing:[{field:'X',lambda:1},{field:'R',period:6}]};
const fields=[{name:'RowID',type:'integer',data_kind:'Непрерывный'},{name:'X',type:'integer',data_kind:'Непрерывный'},{name:'R',type:'real',data_kind:'Непрерывный'},{name:'Tag',type:'string',data_kind:'Дискретный'}];
test('HP requires explicit unique rules and refuses ambiguous strength before UI',()=>{
 validateSmoothingParameters(parameters,'hodrick_prescott',request);
 validateSmoothingParameters({smoothing:[]},'hodrick_prescott',request);
 validateSmoothingParameters({},'hodrick_prescott',{...request,target:{kind:'existing'}});
 for(const p of [{},{smoothing:[{field:'X'}]},{smoothing:[{field:'X',lambda:1,period:6}]},{smoothing:[{field:'X',lambda:0.01}]},{smoothing:[{field:'X',period:20001}]},{smoothing:[{field:'X',lambda:NaN}]},{smoothing:[{field:'X',lambda:1},{field:'X',lambda:2}]},{...parameters,bindings:{}}])assert.throws(()=>validateSmoothingParameters(p,'hodrick_prescott',request));
 assert.throws(()=>validateSmoothingParameters(parameters,'wavelet',request));
});
test('HP resolves continuous numeric fields, omission, replacement and output collisions',()=>{
 const resolved=resolveSmoothingParameters(parameters,fields);
 assert.deepEqual(resolved.filter(f=>f.used).map(f=>f.name),['X','R']);
 assert.throws(()=>resolveSmoothingParameters({smoothing:[{field:'Tag',lambda:1}]},fields),/continuous/);
 assert.throws(()=>resolveSmoothingParameters({smoothing:[{field:'Z',lambda:1}]},fields),/unknown/);
 assert.throws(()=>resolveSmoothingParameters(parameters,[...fields,{name:'X_S',type:'real'}]),/collision/);
 assert.equal(resolveSmoothingParameters({smoothing:[]},resolved).some(f=>f.used),false);
 assert.deepEqual(resolveSmoothingParameters({},resolved),resolved);
 const sources=[...fields,...['X','R'].map(name=>({name:name+'_S',type:'real'}))].map((f,index)=>({...f,record_id:String(index)}));
 const origins=smoothingOutputOrigins({input_fields:fields,fields:resolved.filter(f=>f.type!=='string')},sources);
 assert.deepEqual(origins.map(f=>[f.name,f.type,f.smoothed]),[['RowID','integer',false],['X','integer',false],['R','real',false],['Tag','string',false],['X_S','real',true],['R_S','real',true]]);
 assert.throws(()=>smoothingOutputOrigins({input_fields:fields,fields:resolved},sources.slice(0,-1)));
 sources.at(-1).type='integer';assert.throws(()=>smoothingOutputOrigins({input_fields:fields,fields:resolved},sources));
});

test('published HP rules pass production structural validation before handler preflight',async()=>{
 const {smoothingParametersSchema}=await import('../lib/node-api.mjs');
 const {validateActionParameters}=await import('../lib/action-catalog.mjs');
 for(const p of [parameters,{smoothing:[]},{smoothing:[{field:'X',lambda:0.0625}]},{smoothing:[{field:'R',period:20000}]}])assert.doesNotThrow(()=>validateActionParameters(smoothingParametersSchema,p));
 for(const p of [{smoothing:[{field:'X'}]},{smoothing:[{field:'X',lambda:1,period:6}]},{smoothing:[{field:'X',lambda:0.01}]},{smoothing:[{field:'X',period:20001}]}])assert.throws(()=>validateActionParameters(smoothingParametersSchema,p));
});

test('HP production preflight accepts Preview metadata while input mapping still requires continuous kind',async()=>{
 const {createSmoothingNodeSupport}=await import('../lib/smoothing-node.mjs');
 const parameterModule=await import('../lib/smoothing-parameters.mjs');
 const {runInNewContext}=await import('node:vm');
 const preview=fields.map(({data_kind,...field})=>field);
 const context={...parameterModule,createTabularTransformNodeSupport:(_,implementation)=>implementation,smoothingParametersSchema:{},
  configureSmoothing:()=>{},configureSmoothingOutput:()=>{},smoothingConfigurationReadback:()=>{},
  preflightTabularSource:(options,ctx,config,policy)=>{assert.equal(policy.label,'smoothing');return policy.resolve(parameters,preview);}};
 const implementation=runInNewContext('('+createSmoothingNodeSupport.toString()+')',context)({});
 assert.doesNotThrow(()=>implementation.preflight({operation:{parameters:{parameters}}},{},{}));
 assert.throws(()=>parameterModule.validateSmoothingInputParameters(parameters,{fields:preview},{}),/continuous/);
 assert.doesNotThrow(()=>parameterModule.validateSmoothingInputParameters(parameters,{fields},{}));
 assert.throws(()=>parameterModule.validateSmoothingInputParameters(parameters,{fields:fields.map(f=>f.name==='X'?{...f,data_kind:'Дискретный'}:f)},{}),/continuous/);
});

test('Haar wavelet validates exact mode-specific rules before touching UI',async()=>{
 const {smoothingParametersSchema}=await import('../lib/node-api.mjs');
 const {validateActionParameters}=await import('../lib/action-catalog.mjs');
 for(const depth of [1,2]){
  const p={smoothing:[{field:'X',family:'daubechies',order:1,depth,boundary:'symmetric'}]};
  validateActionParameters(smoothingParametersSchema,p);
  validateSmoothingParameters(p,'wavelet',request);
  assert.equal(resolveSmoothingParameters(p,fields).find(f=>f.name==='X').depth,depth);
  assert.throws(()=>validateSmoothingParameters(p,'hodrick_prescott',request));
  for(const patch of [{family:'unknown'},{order:3},{depth:3},{depth:1.5},{boundary:'periodic'},{lambda:1}])
   assert.throws(()=>validateSmoothingParameters({smoothing:[{...p.smoothing[0],...patch}]},'wavelet',request));
 }
});

test('db2, coif1 and CDF rules pass published schema and production preflight',async()=>{
 const {smoothingParametersSchema}=await import('../lib/node-api.mjs');
 const {validateActionParameters}=await import('../lib/action-catalog.mjs');
 for(const family of ['daubechies','coiflet','cdf_9_7'])for(const boundary of ['symmetric','zero','reflect'])for(const depth of [1,2]){
  const rule={field:'X',family,...(family==='cdf_9_7'?{}:{order:family==='daubechies'?2:1}),depth,boundary},p={smoothing:[rule]};
  validateActionParameters(smoothingParametersSchema,p);validateSmoothingParameters(p,'wavelet',request);
  assert.equal(resolveSmoothingParameters(p,fields).find(f=>f.name==='X').family,family);
  for(const patch of [family==='cdf_9_7'?{order:1}:{order:3},{boundary:'constant'},{depth:0},{depth:3}]){
   assert.throws(()=>validateSmoothingParameters({smoothing:[{...rule,...patch}]},'wavelet',request));
   assert.throws(()=>validateActionParameters(smoothingParametersSchema,{smoothing:[{...rule,...patch}]}));
  }
 }
});

test('smoothing semantics say omission keeps rules while a provided list replaces them',async()=>{
 const {NODE_TYPES}=await import('../lib/node-contracts.mjs');
 const semantics=NODE_TYPES['preprocessing.smoothing'].semantics;
 assert.doesNotMatch(semantics,/omitted rules persist/i);
 assert.match(semantics,/omit smoothing to keep (its )?rules/i);
 assert.match(semantics,/list replaces/i);
 assert.match(semantics,/\[\] disables/);
});
// Live 2026-12-24: once the node has run in the session, the page inside its wizard keeps the columns of that run; the port
// of the saved node then lists the new ones, and autosync adds and drops the outputs on the way.
const smoothed=(names,{active=names,form='DerivedDataSourceOutputSocketWizard',autosync=true}={})=>{
 const source=(name,index)=>({record_id:'s'+index,field_id:'field-'+name,index,name,label:name,type:'real',required:false}),source_fields=names.map(source);
 return {verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:form,autosync,node_context:{node_id:'node'},source_fields,
  target_fields:active.map((name,index)=>({...source(name,index),record_id:'t'+index,source:source_fields.find(f=>f.name===name)??null,exclusion_source:null,excluded:false,inherited:false,data_kind:'Непрерывный'}))};
};
const rules=(...used)=>({input_fields:['X','Y'].map((name,index)=>({name,label:name,type:'real',index})),fields:['X','Y'].map((name,index)=>({name,label:name,type:'real',index,used:used.includes(name)}))});
test('a wizard page with the columns of the last run is left as it is, a foreign column is not',()=>{
 for(const [used,names,stale] of [[['X','Y'],['X','X_S','Y'],true],[['Y'],['X','X_S','Y'],true],[['Y'],['X','X_S','Y','Y_S'],true],[['X','Y'],['X','X_S','Y','Y_S'],false],[['X'],['X','X_S','Y','Other'],false],[['X','Y'],['X_S','Y'],false]])
  assert.equal(smoothingColumnsOfLastRun(rules(...used),smoothed(names)),stale,JSON.stringify([used,names]));
 assert.equal(smoothingColumnsOfLastRun(rules('X','Y'),smoothed([],{active:['X','X_S','Y']})),false,'sources that were not read say nothing');
 assert.equal(smoothingColumnsOfLastRun(rules('X','Y'),smoothed(['X','X_S','Y'],{active:['X','X_S','Lost']})),false,'an output without a source is settled here');
});
test('reading the sources of the saved smoothing changes only the outputs of its own fields',()=>{
 const before=(active,autosync=true)=>({...smoothed([],{active,autosync})});
 assert.equal(verifySmoothingSourceFetch(rules('X','Y'),before(['X','X_S','Y']),smoothed(['X','X_S','Y','Y_S'])),true);
 assert.equal(verifySmoothingSourceFetch(rules('Y'),before(['X','X_S','Y']),smoothed(['X','Y','Y_S'])),true);
 // Autosync is off after a rename: the output of the removed field stays without a source until it is taken away.
 const kept=smoothed(['X','Y','Y_S'],{active:['X','Smooth','Y'],autosync:false});
 assert.equal(verifySmoothingSourceFetch(rules('Y'),before(['X','Smooth','Y'],false),kept),true);
 assert.throws(()=>verifySmoothingSourceFetch(rules('X','Y'),before(['X','X_S','Y'],false),smoothed(['X','X_S','Y','Y_S'],{autosync:false})),/foreign output/);
 assert.throws(()=>verifySmoothingSourceFetch(rules('X'),before(['X','X_S','Y']),smoothed(['X','X_S','Y','Other'])),/foreign output/);
 assert.throws(()=>verifySmoothingSourceFetch(rules('X'),before(['X','X_S','Y']),smoothed(['X','X_S'])),/foreign output/);
});
