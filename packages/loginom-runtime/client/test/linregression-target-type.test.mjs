import test from 'node:test';
import assert from 'node:assert/strict';
import {requireRealLinRegressionTarget,resolveLinRegressionRoles} from '../lib/linregression-parameters.mjs';

// D23 live B05 №1 (ses_d84758131ffe2rQ42KiTVtNSmx): the integer response consumption was requested as target_field.
// Loginom 7.4.2 lists only «Не задано»/«Входное» for integer fields (hour, consumption) and adds «Выходное» only for
// real ones (temperature), so the role step waited 15 s for an option that never exists and ended AMBIGUOUS.
const fields=[{name:'ts',label:'ts',type:'datetime',data_kind:'Непрерывный'},{name:'hour',label:'hour',type:'integer',data_kind:'Непрерывный'},
 {name:'temperature',label:'temperature',type:'real',data_kind:'Непрерывный'},{name:'consumption',label:'consumption',type:'integer',data_kind:'Непрерывный'}];
test('D23 an integer regression response is refused before any Loginom change with a conversion route',()=>{
 for(const check of [p=>requireRealLinRegressionTarget(p,fields.map(({data_kind,...f})=>f)),p=>resolveLinRegressionRoles(p,fields)])
  assert.throws(()=>check({input_fields:['temperature','hour'],target_field:'consumption'}),
   /target_field consumption is integer; Loginom offers the output role only to real fields\. Refused before any Loginom change\. Convert the response first, e\.g\. transform\.calculator/);
});
test('D23 a real response and integer predictors keep their roles',()=>{
 const p={input_fields:['hour'],target_field:'temperature'};
 assert.equal(requireRealLinRegressionTarget(p,fields),p);
 assert.deepEqual(resolveLinRegressionRoles(p,fields).map(f=>f.usage_type),[0,3,4,0]);
});

// D23 release: on HEAD the stopped role step left the role list and the output column editor over the wizard, so
// recover refused «The prepared wizard Close control is unavailable or ambiguous». The step now dismisses both first.
import {dismissRegressionRoleEditor} from '../lib/linregression-procedure.mjs';
function roleEditor({escapeClosesEditor=false,listRoot=false}={}){
 let stage='list';const gestures=[];
 const editorTid='EditTuneColumnDefForm',root='wizard';
 const state=()=>stage==='closed'?{wizard:{status:'observed',root_ref:root,column_parameters:{status:'absent'}},ui:{elements:[{ref:'close',tid:'MF;TF-1;WizrdMCF;btnClose',allowed_actions:['click']}]}}
  :{wizard:{status:'observed',root_ref:root,column_parameters:{status:'observed',portal_bound:true,root_tid:editorTid,selected_column:{name:'consumption'}}},
   ui:{elements:stage==='list'&&listRoot?['Не задано','Входное'].map((label,i)=>({ref:'opt'+i,tid:editorTid+';cbxUsageType;boundlist;'+label,label,
    wizard_combo:{kind:'option',field:{name:'usage',scope:'output_column'},label},allowed_actions:['click','double_click','press','select_wizard_option']})):[{ref:'picker',tid:editorTid+';cbxUsageType;trg_picker',wizard_combo:{kind:'picker',field:{name:'usage',scope:'output_column',input_ref:'usage-input'}},allowed_actions:['click','press']},
    {ref:'usage-input',tid:null,allowed_actions:['click','press','fill']},
    {ref:'cancel',tid:editorTid+';btnCancel',column_close:{scope:'output',mode:'cancel'},allowed_actions:['click',...(stage==='list'?[]:['cancel_output_column'])]}]}};
 const gestureRefs=[];
 const channel={observe:async o=>{const s=state();assert.ok(o.ready(s),o.condition);return s;},
  perform:async o=>{const s=o.initialObservation??state();assert.ok(o.ready(s),o.condition);const a=o.resolve(s);gestures.push([a.verb,a.key??null]);gestureRefs.push(a.ref);
   stage=a.verb==='press'?(escapeClosesEditor?'closed':'editor'):'closed';}};
 const editor=s=>s.wizard?.root_ref===root&&s.wizard.column_parameters?.status==='observed'&&s.wizard.column_parameters.portal_bound===true&&s.wizard.column_parameters.selected_column?.name==='consumption';
 return {run:()=>dismissRegressionRoleEditor(channel,editor),gestures,gestureRefs};
}
test('D23 a stopped role step closes its role list without a choice and cancels the unchanged editor',async()=>{
 const f=roleEditor();const s=await f.run();
 assert.deepEqual(f.gestures,[['press','Escape'],['cancel_output_column',null]]);assert.notEqual(s.wizard.column_parameters.status,'observed');
 assert.equal(f.gestureRefs[0],'usage-input');
 const g=roleEditor({escapeClosesEditor:true});await g.run();assert.deepEqual(g.gestures,[['press','Escape']]);
 // Stand d23-release-4: while the list is open only its options are observed.
 const h=roleEditor({listRoot:true});await h.run();
 assert.deepEqual(h.gestures,[['press','Escape'],['cancel_output_column',null]]);assert.equal(h.gestureRefs[0],'opt0');
});
