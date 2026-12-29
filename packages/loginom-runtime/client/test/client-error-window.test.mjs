import test from 'node:test';
import assert from 'node:assert/strict';
import {makeClientErrorCode,answerClientError,clientErrorNotes,sameScheme} from '../lib/client-error-window.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

// Hunt run 12e, 2026-12-27: this window of Loginom's own client stood over the scheme. It asks nothing, but every step, inspection
// and release was refused under it, and the person was asked to close it.
const text="Cannot read properties of null (reading 'parentElement')";
const three=['Технические подробности','Сообщить об ошибке','OK'];
const browserTest={skip:!process.env.LOGINOM_DOCK_TEST_BROWSER&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:20000};
let browser;
test.after(()=>browser?.close());
async function shown({said=text,buttons=three,title='Loginom 7.4.2',box='error',again=0,extra='',build='7.4.2',tlb={}}={}) {
 const {chromium}=await import('playwright-core');
 browser??=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox});
 const page=await browser.newPage({viewport:{width:1280,height:800}});
 await page.route('http://loginom.test/',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><body></body>'}));
 await page.goto('http://loginom.test/');
 await page.evaluate(({said,buttons,title,box,again,extra,build,tlb})=>{
  document.body.innerHTML='<div data-tid="canvas" style="width:1280px;height:700px"></div>'+extra
   +'<div id="messagebox-1" role="dialog" class="x-window x-message-box" data-tid="msgbox-1" style="position:absolute;left:400px;top:300px;width:403px;height:165px;background:white">'
   +'<div role="heading" class="x-title-text"></div><div class="said"></div></div>';
  const root=document.querySelector('#messagebox-1');
  root.querySelector('.x-title-text').textContent=title;root.querySelector('.said').textContent=said;
  const tids={'Технические подробности':'DetailPanel;btnDetais','Сообщить об ошибке':'DetailPanel;btnMailto',OK:'msgbox-1;tlb;ok','Да':'msgbox-1;tlb;yes','Нет':'msgbox-1;tlb;no',...tlb};
  globalThis.clicks=[];
  for(const label of buttons){
   const button=document.createElement('a');
   Object.assign(button,{className:'x-btn',textContent:label});button.style.cssText='display:inline-block;margin:4px';
   button.setAttribute('data-tid',tids[label]);
   button.addEventListener('click',()=>{globalThis.clicks.push(label);
    if(label==='OK'){root.style.display='none';if(again-->0)setTimeout(()=>{root.style.display='';},again%2?0:120);}});
   root.append(button);
  }
  document.querySelector('[data-tid=canvas]').addEventListener('click',()=>globalThis.clicks.push('canvas'));
  const native={el:{dom:root}},instance={FMessageBox:box==='error'?native:{el:{dom:document.createElement('div')}}};
  globalThis.Ext={getCmp:id=>id==='messagebox-1'?native:undefined};
  globalThis.bg={app:{Version:build},ext:{errormessage:{ErrorMsg:{FInstance:instance}}}};
  globalThis.__loginomDockPreparationV1={document,id:'doc'};
 },{said,buttons,title,box,again,extra,build,tlb});
 const run=code=>eval('('+code+')')(page);
 return {page,run,close:options=>run(makeClientErrorCode({origin:'http://loginom.test',build:'7.4.2',document_id:'doc',answered:[],...options})),
  state:()=>page.evaluate(()=>({clicks:globalThis.clicks,open:document.querySelector('#messagebox-1').style.display!=='none'}))};
}
for(const said of [text,"Cannot read property 'dom' of undefined","Cannot set properties of undefined (setting 'x')",'t.getEl is not a function'])
test('an uncaught error of the Loginom client is closed with one OK: '+said,browserTest,async()=>{
 const f=await shown({said});
 assert.deepEqual(await f.close(),{status:'closed',text:said});
 assert.deepEqual(await f.state(),{clicks:['OK'],open:false});
 assert.deepEqual(await f.close(),{status:'absent'});
});
for(const [name,options] of Object.entries({
 'a question':{buttons:['Да','Нет']},
 'a question among the three buttons':{buttons:[...three,'Нет']},
 'an error with OK alone':{buttons:['OK']},
 'an error without the report button':{buttons:['Технические подробности','OK']},
 'a formula error':{said:'Настройка прервана 1. Ошибка разбора выражения "Ключ" 1.1. Неизвестная функция: UPPERCASE'},
 'a data source error':{said:"Ошибка подключения к базе данных «Склад»: Cannot read properties of null (reading 'parentElement')"},
 'an error of the code in a JavaScript node':{said:'SyntaxError: Syntax error at code (:4:33)'},
 'a type error of the code in a JavaScript node':{said:"TypeError: Cannot read properties of null (reading 'x')"},
 'another title':{title:'Подтвердить'},
 'a box of another owner':{box:'shared'},
 'another build':{build:'7.5.0'},
 'a second window':{extra:'<div role="dialog" class="x-window" style="position:absolute;top:0;width:90px;height:40px">Сохранить?</div>'},
 'a loading mask':{extra:'<div class="x-mask-msg" style="position:absolute;top:0;width:90px;height:40px">Загрузка</div>'},
 'an OK that belongs to another box':{tlb:{OK:'msgbox;tlb;ok'}},
}))test('the person keeps '+name,browserTest,async()=>{
 const f=await shown(options);
 assert.equal((await f.close()).status,'other');
 assert.deepEqual(await f.state(),{clicks:[],open:true});
});
test('another prepared document keeps its window',browserTest,async()=>{
 const f=await shown();assert.equal((await f.close({document_id:'other'})).status,'other');assert.deepEqual((await f.state()).clicks,[]);
});
test('a notification beside the error does not keep it open',browserTest,async()=>{
 const f=await shown({extra:'<div role="dialog" data-tid="toast" class="x-window" style="position:absolute;top:0;width:90px;height:40px">Готово</div>'});
 assert.equal((await f.close()).status,'closed');
});
for(const again of [1,2])test('an error that comes back right after OK is not pressed again: '+again,browserTest,async()=>{
 const f=await shown({again});
 assert.deepEqual(await f.close(),{status:'returned',text});assert.deepEqual(await f.state(),{clicks:['OK'],open:true});
 assert.deepEqual(await f.close({answered:[text]}),{status:'returned',text});assert.deepEqual((await f.state()).clicks,['OK']);
});

const operationOf=()=>({id:'apply',checkpoint:{document_id:'doc'}});
const answer=(operation,run,events=[],options={})=>answerClientError(operation,{run,record:async e=>{events.push(e);return e;},origin:'o',build:'7.4.2',...options});
test('the text goes to the journal and, in one sentence, to the model',async()=>{
 const operation=operationOf(),events=[];
 assert.equal((await answer(operation,async()=>({status:'closed',text}),events,{moment:'start'})).status,'closed');
 assert.deepEqual(events,[{operation_id:'apply',phase:'client_error_window',moment:'start',status:'closed',text}]);
 operation.clientErrors.push({...operation.clientErrors[0]});
 const notes=clientErrorNotes(operation);
 assert.equal(notes.length,1);assert.ok(notes[0].includes('«'+text+'»'));assert.match(notes[0],/closed.*«OK»/);
 assert.deepEqual(clientErrorNotes({}),[]);assert.deepEqual(clientErrorNotes(undefined),[]);
});
test('an error that came back is said as such',async()=>{
 const operation=operationOf();await answer(operation,async()=>({status:'returned',text}));
 assert.match(clientErrorNotes(operation)[0],/came back/);
});
test('a lost reply is no answer and an unfinished browser call gets no click',async()=>{
 const operation=operationOf(),events=[];
 assert.equal(await answer(operation,async()=>{throw Error('lost');},events),null);
 operation.transportUncertain=true;
 assert.equal(await answer(operation,async()=>assert.fail('no click'),events),null);
 assert.deepEqual(events,[]);assert.equal(operation.clientErrors,undefined);
});
test('one step never answers more than three different errors',async()=>{
 const operation=operationOf();let n=0;const run=async()=>({status:'closed',text:'error '+(++n)});
 for(let i=0;i<3;i++)assert.equal((await answer(operation,run)).status,'closed');
 assert.equal(await answer(operation,run),null);assert.equal(n,3);
 assert.equal((await answer(operation,run,[],{fresh:true})).status,'closed');
});
test('the error found before a step is not the step\'s own answer',async()=>{
 const operation=operationOf(),run=async()=>({status:'closed',text});
 await answer(operation,run,[],{moment:'start',fresh:true});assert.deepEqual(operation.clientErrorsAnswered,[]);
 await answer(operation,run);assert.deepEqual(operation.clientErrorsAnswered,[text]);
});
test('the scheme is unchanged when its nodes and links are the same',()=>{
 const graph={complete:true,nodes:[{ref:{node_id:'a'},type:'t',label:'A',inputs:[],outputs:[0]},{ref:{node_id:'b'},type:'t',label:'B',inputs:[0],outputs:[0]}],
  links:[{source:'a',output:0,target:'b',input:0}],variable_links:[],foreign_links:[]};
 const other=change=>{const g=structuredClone(graph);change(g);return g;};
 assert.equal(sameScheme(graph,other(g=>{g.nodes.reverse();g.nodes[0].label='Имя от Loginom';g.nodes[0].outputs=[0,1];g.dom_epoch=4;})),true);
 for(const change of [g=>g.nodes.pop(),g=>g.links.pop(),g=>{g.nodes[0].type='x';},g=>{g.links[0].input=1;},g=>{g.complete=false;},
  g=>g.nodes.push({ref:{node_id:'c'},type:'t'}),g=>g.variable_links.push({source:'a',output:0,target:'b',input:0,kind:'variables'})])
  assert.equal(sameScheme(graph,other(change)),false);
 assert.equal(sameScheme(undefined,graph),false);assert.equal(sameScheme(graph,undefined),false);
});
