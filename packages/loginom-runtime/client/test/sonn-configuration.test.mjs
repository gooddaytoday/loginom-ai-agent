import test from 'node:test';
import assert from 'node:assert/strict';
import {configureSonnSettings} from '../lib/sonn-procedure.mjs';

test('SONN changes only the requested X size on the owned 1D Kohonen page', async () => {
  const root_tid = 'MF;TF-1;WizrdMCF';
  const base = root_tid+';SONNWizard;';
  let size = '3';
  const actions = [];
  const observed = () => ({
    wizard:{stage:'sonn', root_tid},
    prepared_node_context:{verified:true, surface:'wizard', document_id:'doc', workflow_id:'wf', node_id:'sonn'},
    ui:{elements:[
      {label:'Сеть Кохонена', ref:'ui-network', tid:base+'network', check_state:{checked:true}},
      {role:'combobox', ref:'ui-topology', tid:base+'topology', signature:{value:'1D'}},
      {label:'X', ref:'ui-x', tid:base+'size', signature:{tag:'input', value:size}, allowed_actions:['fill','press']},
      {label:'Random seed', ref:'ui-seed', tid:base+'seed', signature:{tag:'input', value:'42'}, allowed_actions:['fill','press']},
      {label:'X', ref:'ui-foreign', tid:root_tid+';OtherWizard;x', signature:{tag:'input', value:'50'}, allowed_actions:['fill','press']},
    ]},
  });
  const channel = {
    observe:async ({ready})=>{const state=observed(); assert.ok(ready(state)); return state;},
    perform:async ({resolve})=>{
      const action=resolve(observed());
      actions.push(action);
      if(action.verb==='fill')size=action.text;
    },
  };
  assert.deepEqual(await configureSonnSettings(channel,{size_x:4}), {size_x:4,seed:42});
  assert.deepEqual(actions, [{verb:'fill',ref:'ui-x',text:'4'},{verb:'press',ref:'ui-x',key:'Tab'}]);
});
