import test from 'node:test';
import assert from 'node:assert/strict';
import {excelConfigureCapability} from '../lib/imports-excel-procedure.mjs';

// D29 live P08 №2 (Beta 2, ses_d83f8aefeffeX0eITFoe2dIqiw, step excel-sample:n15): after a picker click the owned
// dropdown never opened; the step waited the whole 10-minute operation deadline and ended AMBIGUOUS
// «operation deadline exceeded [owned dropdown]». The list opening is bounded, the picker is clicked once more, and a
// list that still stays closed refuses quickly with a named UI reaction instead.
function wizard({missed=0,reaction_ms=60}={}){
 const root='MF;TF;WizrdMCF',file=root+';ImportExcelFilePreviewWizard;',defs=root+';ImportExcelColumnDefsWizard;',grid=defs+'ColumnDefsTuning;grdSettings;grd-1';
 const blank=file+'cbbActionBlankRow;ValueControl';
 let stage=0,target,open=null,misses=missed;const clicks=[];
 const values=new Map([[file+'edtFileName;ValueControl','/own/in/a.xlsx'],[file+'cbbTableNamingMethod;ValueControl','По имени'],[file+'cbbTableName;ValueContainer;cbx','Data'],
  [blank,'Пропускать'],[file+'edtTitleRowCount;ValueControl','1'],[defs+'cbbAutoDetectColumnsMode;ValueControl','Нет']]);
 const fields=['Id','Amount'].map(name=>({name,label:name,type:'Целый',data_kind:'Непрерывный',used:true}));
 const locator=tid=>({count:async()=>tid==='masks'?0:1,locator:()=>locator(tid),getByRole:(_,{name})=>locator(blank+';boundlist;'+name),
  inputValue:async()=>values.get(tid)??'',fill:async v=>{values.set(tid,String(v));},press:async()=>{},
  evaluate:async fn=>{const code=fn.toString();if(code.includes('getBoundingClientRect')){target=tid;return{x:1,y:1};}return true;},
  isVisible:async()=>tid===root+';btnError'?false:tid===file+'edtFileName;ValueControl'?stage===0:tid===file+'edtFileName;VariableControl'?false
   :tid.endsWith(';boundlist')?open===tid.slice(0,-';boundlist'.length):tid===grid?stage===1:tid.includes('ColumnsMappingEngineOutputPortWizard')?stage===2:tid===root+';DoneWizard'?stage===3:true});
 const source=()=>({source_path:values.get(file+'edtFileName;ValueControl'),sheet_method:'По имени',sheet:values.get(file+'cbbTableName;ValueContainer;cbx'),
  header_rows:Number(values.get(file+'edtTitleRowCount;ValueControl')),whole_sheet:true,blank_rows:values.get(blank)});
 const page={locator:s=>s.startsWith('.x-mask')?locator('masks'):locator(JSON.parse(s.slice('[data-tid='.length,-1))),
  mouse:{click:async()=>{clicks.push(target);if(target===root+';btnNext')stage++;
   if(target===blank+';trg_picker'){if(misses>0)misses--;else open=blank;}
   if(target?.startsWith(blank+';boundlist;')){values.set(blank,target.slice((blank+';boundlist;').length));open=null;}}},
  evaluate:async(fn,arg)=>arg?.grid?structuredClone(fields):arg?.file?source():arg?.origin?true:stage,waitForTimeout:async()=>{}};
 const t={deadline:Date.now()+8000,reaction_ms,document_id:'doc',workflow_ref:{prefix:'MF;TF'},node:{document_id:'doc',workflow_id:'wf',node_id:'excel'},
  excel:{source_path:'/own/in/a.xlsx',sheet_name:'Data',header_rows:1,columns:[{name:'Id',label:'Id',type:'integer'},{name:'Amount',label:'Amount',type:'integer'}]},origin:'https://test'};
 return {clicks,picker:blank+';trg_picker',run:()=>excelConfigureCapability(page,t,async()=>({verified:true,surface:'wizard',node_id:'excel'}))};
}

test('D29 a dropdown that missed its first picker click is opened by one more click',async()=>{
 const w=wizard({missed:1}),r=await w.run();
 assert.equal(r.verified,true,r.error);
 assert.equal(w.clicks.filter(c=>c===w.picker).length,2);
 assert.equal(r.configuration.source.blank_rows,'Импортировать');
});

test('D29 a dropdown that stays closed after two picker clicks refuses within its reaction bound',async()=>{
 const w=wizard({missed:2}),started=Date.now(),r=await w.run();
 assert.equal(r.verified,false);assert.equal(r.effect_possible,true);
 assert.match(r.error,/^LOGINOM_EXCEL_UI_UNRESPONSIVE: owned dropdown did not follow the gesture within 60 ms/);
 assert.ok(Date.now()-started<4000,'refused before the operation deadline');
 assert.equal(w.clicks.filter(c=>c===w.picker).length,2,'no third picker click');
});
