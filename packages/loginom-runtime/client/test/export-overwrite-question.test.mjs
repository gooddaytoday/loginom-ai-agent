import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {excelExportNext} from '../lib/exports-excel-procedure.mjs';
import {lgdExportNext} from '../lib/lgd-export-procedure.mjs';
import {exportNext as textExportNext} from '../lib/text-export-procedure.mjs';

// D48b: the overwrite question is the shared Ext.MessageBox. After Loginom's native error box took the plain tid
// it is msgbox-1 (msgbox-1;cnt;cnt;cmp, msgbox-1;p.h;p.t, msgbox-1;tlb;yes|no). The real in-page reader runs on this
// small DOM; the host click selector is observed on the page mock.
const el=(tid,textContent='')=>({getAttribute:k=>k==='data-tid'?tid:null,textContent});
const win=(items)=>({checkVisibility:()=>true,
 querySelectorAll:selector=>items.filter(e=>selector==='[data-tid^="msgbox"]'&&e.getAttribute('data-tid').startsWith('msgbox')),
 querySelector:selector=>items.find(e=>selector==='[data-tid='+JSON.stringify(e.getAttribute('data-tid'))+']')??null});
const question=(destination,{box='msgbox',titleBox=box,title='Loginom 7.4.2',text='Файл с именем '+destination+' существует. Записать поверх?',extraText=false}={})=>win([
 el(box+';cnt;cnt;cmp',text),el(titleBox+';p.h;p.t',title),...(extraText?[el(box+';cnt;cnt;cmp','Другое')]:[]),el(box+';tlb;yes','Да'),el(box+';tlb;no','Нет')]);
const node={verified:true,surface:'wizard',node_id:'sink'};
const kinds={
 excel:{run:excelExportNext,stage:'excel_export',after:'done',destination:'/test-2/existing.xls'},
 lgd:{run:lgdExportNext,stage:'lgd_export',after:'done',destination:'/test-2/out.lgd'},
 text:{run:textExportNext,stage:'text_export_params',after:'text_export_format',destination:'/test-2/a.csv'},
};
async function run(kind,windows){
 const k=kinds[kind];let shown=false,done=false;const gestures=[];
 const before={verified:true,stage:k.stage,values:{destination:{value:k.destination}},node_context:node};
 const document={querySelectorAll:selector=>selector==='.x-window'&&shown?windows:[]};
 const page={evaluate:async(fn,arg)=>/location\.origin|new URL/.test(fn.toString())?true:vm.runInNewContext('('+fn+')(arg)',{document,arg}),
  locator:selector=>({count:async()=>1,elementHandle:async()=>({evaluate:async()=>true,dispose:async()=>{},
   click:async()=>{gestures.push(selector);if(gestures.length===1)shown=true;else{shown=false;done=true;}}})}),waitForTimeout:async()=>{}};
 const task={operation_id:'overwrite',origin:'https://example.test',deadline:Date.now()+5000,overwrite:'replace',destination:k.destination,before,
  binding:{document_id:'doc',node:{document_id:'doc',workflow_id:'wf',node_id:'sink'},workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1'}}};
 const read=async()=>done?{verified:true,stage:k.after,node_context:node}:structuredClone(before);
 const result=await k.run(page,task,async()=>({...node}),read,()=>{},{});
 return {result,gestures,destination:k.destination};
}
for(const kind of Object.keys(kinds))for(const box of ['msgbox','msgbox-1'])
test('D48b '+kind+' export answers its exact overwrite question in '+box,async()=>{
 const d=kinds[kind].destination,{result,gestures}=await run(kind,[question(d,{box})]);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(gestures.length,2);
 assert.equal(gestures[1],'[data-tid='+JSON.stringify(box+';tlb;yes')+']');
});
for(const kind of Object.keys(kinds))
for(const [name,options] of [['foreign text',{text:'Удалить пакет?'}],['foreign title',{title:'Подтвердить'}],['title from another box',{titleBox:'msgbox'}],['two messages',{extraText:true}]])
test('D48b '+kind+' export refuses a numbered overwrite question with '+name,async()=>{
 const d=kinds[kind].destination,{result,gestures}=await run(kind,[question(d,{box:'msgbox-1',...options})]);
 assert.equal(result.status,'AMBIGUOUS');assert.equal(gestures.length,1);
});
for(const kind of Object.keys(kinds))
test('D48b '+kind+' export refuses two visible windows even when one is numbered',async()=>{
 const d=kinds[kind].destination,{result,gestures}=await run(kind,[question(d,{box:'msgbox'}),question(d,{box:'msgbox-1'})]);
 assert.equal(result.status,'AMBIGUOUS');assert.equal(gestures.length,1);
});
