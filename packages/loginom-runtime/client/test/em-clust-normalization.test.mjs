import {test} from 'node:test';
import assert from 'node:assert/strict';
import {configureEmClustNormalization} from '../lib/em-clust-procedure.mjs';

const root='MF;TF-1;WizrdMCF';
const grid=root+';NormTuneWizard;';
const editorRoot=root+';ColumnsEditForm';
const node={verified:true,document_id:'document',workflow_id:'workflow',node_id:'em'};
const roles={verified:true,source_identity_verified:true,node_context:node,fields:[
 {name:'RowID',type:'integer',usage_type:0},
 {name:'X',type:'real',usage_type:3},
 {name:'Y',type:'real',usage_type:3},
]};

test('fixed without a normalization override writes Нет to X and Y in the owned draft',async()=>{
 const fields=roles.fields.slice(1).map(field=>({name:field.name,type:field.type,record_id:field.name,norm_type:5,importance:1}));
 const edits=[];
 let selected=[],editor=null,optionsOpen=false;
 const observe=()=>{
  const control=(ref,tid,label)=>({ref,tid,label,allowed_actions:['click']});
  return structuredClone({
   wizard:{root_tid:root,stage:'normalization'},prepared_node_context:node,
   node_clustering:{kind:'normalization',verified:true,inventory_complete:true,node_context:node,fields,selected,editor},
   ui:{elements:editor?[
    control('picker',editorRoot+';cbxNormType;trg_picker'),
    control('apply',editorRoot+';btnApply'),
    ...(optionsOpen?[control('none',editorRoot+';cbxNormType;boundlist;Нет','Нет')]:[]),
   ]:[
    ...fields.map(field=>control(field.record_id,grid+'colDisplayName_'+field.name)),
    control('edit',grid+'btnEdit'),
   ]},
  });
 };
 const channel={
  async observe({ready}) {
   const state=observe();
   assert.ok(ready(state));
   return state;
  },
  async perform({ready,resolve}) {
   const state=observe();
   assert.ok(ready(state));
   const action=resolve(state);
   assert.equal(action.verb,'click');
   switch(action.ref){
    case 'X':
    case 'Y': selected=[action.ref]; break;
    case 'edit': editor={root_tid:editorRoot,record_ids:selected,norm_type:5}; break;
    case 'picker': optionsOpen=true; break;
    case 'none': editor.norm_type=0; optionsOpen=false; break;
    case 'apply':
     fields.find(field=>field.record_id===selected[0]).norm_type=editor.norm_type;
     edits.push(selected[0]);
     editor=null;
     break;
    default: assert.fail('Unexpected action '+action.ref);
   }
  },
 };
 const actual=await configureEmClustNormalization(channel,roles);
 assert.deepEqual(edits,['X','Y']);
 assert.deepEqual(actual.map(({name,norm_type})=>[name,norm_type]),[['X',0],['Y',0]]);
 assert.deepEqual(fields.map(({name,norm_type})=>[name,norm_type]),[['X',0],['Y',0]]);
});
