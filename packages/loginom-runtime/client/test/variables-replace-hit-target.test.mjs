import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {chromiumSandbox} from './support/chromium-fixture.mjs';
import {configureVariablesReplace} from '../lib/variables-replace-procedure.mjs';
// Real configureVariablesReplace click/fill path against a small native-like DOM:
// one typed pair is added through the row editor while an element temporarily
// covers a control of that editor (floating RowEditor buttons / hover tooltip).
const skip=!process.env.LOGINOM_DOCK_TEST_BROWSER&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium';
const root='MF;TF;WizrdMCF',base=root+';ReplaceVariablesWizard';
const owner={verified:true,document_id:'doc',workflow_id:'wf',node_id:'replace',surface:'wizard',tid:root};
async function run(t,cover,{deadline=15000,extra}={}){
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox,args:['--no-proxy-server']});
 t.after(()=>browser.close());const page=await browser.newPage();
 await page.route('http://variables.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));await page.goto('http://variables.test/');
 await page.evaluate(({root,base,cover,extra})=>{
  const T=s=>JSON.stringify(s);
  document.body.innerHTML=`<div data-tid="${root}"><div data-tid="${base}"><div id="rules" data-tid="${base};grdReplaceItems" style="width:600px;height:300px;position:relative"><button data-tid="${base};grdReplaceItems;tbl;GroupHeader;0;AddButton">Add</button><table id="t"></table><div id="editor"></div></div></div></div>`;
  const S=globalThis.S={selected:'threshold',pairs:[],editor_open:false},C=globalThis.C={overlay:0,update:0,covered:0,added:0};
  const records=[],rows=[],grid=document.querySelector('#rules');
  globalThis.bg={app:{Version:'7.4.2'}};
  globalThis.Ext={getCmp:id=>id==='rules'?{el:{dom:grid},getStore:()=>({getData:()=>({items:records})}),getView:()=>({getNode:r=>rows[records.indexOf(r)],getRecord:n=>records[rows.indexOf(n)]})}:null};
  const cover1=el=>{
   const b=el.getBoundingClientRect(),o=document.createElement('div');o.setAttribute('data-tid',cover.tid??'tip');
   o.style.cssText=`position:fixed;z-index:9999;left:${b.left-5}px;top:${b.top-5}px;width:${b.width+10}px;height:${b.height+10}px;background:#fc0`;
   o.onclick=()=>{C.overlay++;};document.body.append(o);
   if(cover.ms)setTimeout(()=>o.remove(),cover.ms);
  };
  document.querySelector('[data-tid$="AddButton"]').onclick=()=>{
   C.added++;records.push({internalId:'r1'});
   const tr=document.createElement('tr'),td=document.createElement('td');td.dataset.tid=base+';colReplaceValue_0';td.textContent='new';td.style.cssText='width:200px;height:28px';tr.append(td);document.querySelector('#t').append(tr);rows.push(tr);
   S.pairs=[{index:0,record_id:'r1',collection_id:0,from:{value:null},to:{value:null}}];
   td.ondblclick=()=>{
    S.editor_open=true;const ed=document.querySelector('#editor');
    for(const side of ['ReplaceEditor','ReplaceEditor-1']){const d=document.createElement('div');d.dataset.tid=base+';'+side+';fldVariant;ValueContainer;Int64Field';d.innerHTML='<input>';ed.append(d);}
    const u=document.createElement('button');u.dataset.tid='roweditorbuttons;update';u.textContent='Update';ed.append(u);
    u.onclick=()=>{C.update++;const [a,b]=[...ed.querySelectorAll('input')].map(i=>Number(i.value));S.pairs[0].from={value:a};S.pairs[0].to={value:b};S.editor_open=false;ed.innerHTML='';};
    if(extra==='duplicate-update'){const d=u.cloneNode(true);d.onclick=null;ed.append(d);}
    if(extra==='dialog'){const w=document.createElement('div');w.className='x-window';w.textContent='dialog';document.body.append(w);setTimeout(()=>w.remove(),cover.ms);}
    else if(cover.target==='update')cover1(u);
    else if(cover.target==='from')cover1(ed.querySelector('input'));
   };
  };
 },{root,base,cover,extra});
 const readContext=async()=>({verified:true,inventory_complete:true,node_context:owner,
  input_fields:[{record_id:'thr',name:'threshold',label:'threshold',type:'integer',mode:'manual'}],other:{mode:'keep'},precision:0,
  ...await page.evaluate(()=>JSON.parse(JSON.stringify(globalThis.S)))});
 const rules=[{variable:{kind:'input_variable',name:'threshold'},type:'integer',pairs:[{from:0,to:100}],other:'keep',precision:0}];
 const started=Date.now();
 const result=await configureVariablesReplace(page,{binding:{workflow_ref:{prefix:'MF;TF'}},origin:'http://variables.test',build:'7.4.2',deadline:Date.now()+deadline,parameters:{rules},new_node:false,finish:'close'},async()=>owner,readContext);
 return {result,elapsed:Date.now()-started,counts:await page.evaluate(()=>({...globalThis.C})),S:await page.evaluate(()=>globalThis.S)};
}
test('baseline harness: uncovered row editor commits one typed pair',{skip,timeout:30000},async t=>{
 const {result,counts,S}=await run(t,{});
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(counts.update,1);assert.deepEqual(S.pairs[0].to,{value:100});
});
for(const target of ['update','from'])test('Update-button/input temporarily covered ('+target+') is awaited before the gesture, then clicked once',{skip,timeout:30000},async t=>{
 const {result,counts,S}=await run(t,{target,ms:600});
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(counts.update,1);assert.equal(counts.overlay,0);assert.equal(counts.added,1);
 assert.deepEqual(S.pairs[0].from,{value:0});assert.deepEqual(S.pairs[0].to,{value:100});
});
test('permanently covered Update button refuses at the ceiling with no gesture on it',{skip,timeout:30000},async t=>{
 const {result,elapsed,counts}=await run(t,{target:'update'},{deadline:2500});
 assert.notEqual(result.status,'SUCCEEDED');assert.match(result.error,/enabled hit target|original deadline expired/);
 assert.ok(elapsed<2500+1500,'refused by '+elapsed+' ms');assert.equal(counts.update,0);assert.equal(counts.overlay,0);
});
test('hit target error names the control and the covering element',{skip,timeout:30000},async t=>{
 const {result}=await run(t,{target:'update',tid:'floating;tip'},{deadline:1500});
 assert.match(result.error,/enabled hit target roweditorbuttons;update under floating;tip/);
});
test('a foreign dialog is not waited out: refused at once, no click on Update',{skip,timeout:30000},async t=>{
 const {result,elapsed,counts}=await run(t,{ms:700},{extra:'dialog'});
 assert.notEqual(result.status,'SUCCEEDED');assert.match(result.error,/foreign dialog/);
 assert.ok(elapsed<700+1500);assert.equal(counts.update,0);
});
test('a non-unique Update button is not retried',{skip,timeout:30000},async t=>{
 const {result,elapsed,counts}=await run(t,{},{extra:'duplicate-update',deadline:15000});
 assert.notEqual(result.status,'SUCCEEDED');assert.match(result.error,/unique visible roweditorbuttons;update|strict mode violation/);
 assert.ok(elapsed<3000);assert.equal(counts.update,0);
});
