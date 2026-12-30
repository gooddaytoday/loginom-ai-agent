import test from 'node:test';
import assert from 'node:assert/strict';
import {selectCoarseClassesField} from '../lib/coarse-classes-procedure.mjs';

// D22 live A08 №3 (ses_d84dab544ffejxSLpTeFUyNOp7, events 1019–1021): in the 1512×862 Desktop window the roles grid of
// «Конечные классы» showed six of seven fields (scroll top 8 of 33). The last row «success» was covered by the wizard
// body (interaction point_not_observed) yet still listed click, so the click ended UI_REFERENCE_OBSCURED → AMBIGUOUS.
const root='MF;TF-1;WizrdMCF',prefix=root+';CoarseClassesWizard-1;colColumnDisplayName_';
const names=['campaign_id','channel','budget','impressions','clicks','conversions','success'];
const fields=names.map((name,index)=>({name,label:name,type:index===1||index===6?'string':'integer',data_kind:'Дискретный',index,record_id:'r'+index,role:'unused',frozen:false}));
function grid({top=8}={}){
 let scrollTop=top,selected=null;const gestures=[];
 const visible=i=>{const y=238+i*24-(scrollTop-8);return y>=230&&y+23<=381;};
 const state=()=>structuredClone({wizard:{stage:'coarse_classes',root_tid:root},prepared_node_context:{verified:true},
  node_coarse_classes:{verified:true,fields,selected},
  ui:{elements:names.map((name,i)=>({tid:prefix+name,ref:'row-'+name,label:name,
   interaction:visible(i)?{state:'point_observed',point:{x:368,y:249+i*24-(scrollTop-8)}}:{state:'point_not_observed',point:null},
   scroll:{ref:'grid',top:scrollTop,max_top:33},
   allowed_actions:['click','double_click','right_click','press','drag',...(visible(i)?['scroll']:[])]}))}});
 const channel={
  observe:async o=>{const s=state();assert.ok(o.ready(s),o.condition);return s;},
  perform:async o=>{const s=state();assert.ok(o.ready(s),o.condition);const a=o.resolve(s);gestures.push(a);
   const e=s.ui.elements.find(e=>e.ref===a.ref);assert.ok(e?.allowed_actions.includes(a.verb),'action not allowed: '+a.verb);
   if(a.verb==='scroll'){scrollTop=Math.max(0,Math.min(33,scrollTop+a.delta_y));return;}
   // The browser check of the real runtime: a covered row has no verified interaction point.
   if(e.interaction.state!=='point_observed')throw Object.assign(Error('Node procedure step did not confirm completion; inspect before retry: The observed control has no verified visible interaction point'),{code:'UI_REFERENCE_OBSCURED'});
   selected=fields.find(f=>'row-'+f.name===a.ref);}};
 return {channel,gestures,get top(){return scrollTop;}};
}
const baseline={fields};

test('D22 a coarse classes field below the visible grid rows is scrolled into view before its click',async()=>{
 const g=grid();
 const s=await selectCoarseClassesField(g.channel,baseline,'success');
 assert.equal(s.node_coarse_classes.selected.name,'success');
 assert.deepEqual(g.gestures.map(a=>a.verb),['scroll','click']);
 assert.ok(g.gestures[0].delta_y>0);assert.equal(g.gestures[1].ref,'row-success');
});

test('D22 a field above the scrolled grid is revealed upwards; a visible field is clicked without scrolling',async()=>{
 const g=grid({top:33});
 await selectCoarseClassesField(g.channel,baseline,'campaign_id');
 assert.deepEqual(g.gestures.map(a=>a.verb),['scroll','click']);assert.ok(g.gestures[0].delta_y<0);
 const h=grid();
 await selectCoarseClassesField(h.channel,baseline,'clicks');
 assert.deepEqual(h.gestures.map(a=>a.verb),['click']);
});
