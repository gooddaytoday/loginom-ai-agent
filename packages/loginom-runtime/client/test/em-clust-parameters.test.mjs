import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateEmClustParameters} from '../lib/em-clust-parameters.mjs';

const request = {target:{kind:'existing'},inputs:[],mappings:[],finish:'execute',read:{ports:[0,1]}};

test('apply admits only execution of an existing node with its settings and links untouched',()=>{
 assert.doesNotThrow(()=>validateEmClustParameters({},'apply',request));
 assert.throws(()=>validateEmClustParameters({seed:42},'apply',request),/preserve saved settings/);
 assert.throws(()=>validateEmClustParameters({},'apply',{...request,target:{kind:'new'}}),/existing/);
 assert.throws(()=>validateEmClustParameters({},'apply',{...request,inputs:[{input:0}]}),/unchanged/);
 assert.throws(()=>validateEmClustParameters({},'apply',{...request,mappings:[{direction:'output'}]}),/unchanged/);
 assert.throws(()=>validateEmClustParameters({},'apply',{...request,finish:'done'}),/finish execute/);
});

test('fixed accepts the stage 1 settings and rejects stage 2 options before editing',()=>{
 const create = {...request,target:{kind:'new'},inputs:[{input:0}]};
 const parameters = {features:[{kind:'input_field',name:'X'},{kind:'input_field',name:'Y'}],clusters:2,seed:42,
  normalization:'none',independent_variables:true,median_modification:false};
 assert.doesNotThrow(()=>validateEmClustParameters(parameters,'fixed',create));
 assert.doesNotThrow(()=>validateEmClustParameters({},'fixed',request));
 assert.throws(()=>validateEmClustParameters(parameters,'auto',create),/fixed or apply/);
 assert.throws(()=>validateEmClustParameters({...parameters,min_clusters:1},'fixed',create),/unsupported parameter/);
 assert.throws(()=>validateEmClustParameters({...parameters,clusters:1},'fixed',create),/at least 2/);
 assert.throws(()=>validateEmClustParameters({...parameters,seed:0},'fixed',create),/positive integer/);
 assert.throws(()=>validateEmClustParameters({...parameters,normalization:'standardize'},'fixed',create),/normalization.*none/);
 assert.throws(()=>validateEmClustParameters({...parameters,independent_variables:false},'fixed',create),/independent variables/);
 assert.throws(()=>validateEmClustParameters({...parameters,median_modification:true},'fixed',create),/median modification/);
 assert.throws(()=>validateEmClustParameters({...parameters,features:[parameters.features[0],parameters.features[0]]},'fixed',create),/distinct input_field/);
 assert.throws(()=>validateEmClustParameters({},'fixed',create),/features and clusters/);
});
