import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {configureSoapConnection} from '../lib/soap-connection.mjs';

const fields='MF;TF-1;WizardModelConnectionForm;ConnectionWizard;',form='MF;TF-1;WizardModelConnectionForm;';
const captions={none:'Не требуется',username_password:'Имя пользователя и пароль',basic:'Basic',oauth_token:'Токен OAuth',
 client_certificate_files:'Файлы сертификата клиента'};
const MASK='\x1b'.repeat(8);

// Snapshot of the SOAP-service wizard from discovery-access.md: one-page
// wizard, two authentication windows whose root suffix follows the order of
// first opening, a disabled txtAuth that keeps its own value while
// pedClientUsesWSDLAuth is on, and passwords shown as an 8 x U+001B mask.
function observedConnection({backup=false,xslt=false,ignoreCertificate=false,same=true,timeout='60000',
 saved={wsdl_auth:{mode:'none'},operation_auth:{mode:'none'}},emptyReads=0,
 readOnly=true,existing=true,connection={name:'Countries'},secrets,sourceValue='https://example.com/service?wsdl',actions=[],
 failFill,stored={},sourceTest=false}={}){
 const inputs=new Map(),components=new Map(),controls=[],handlers=new Map(),visible=new Map();
 const control=(tid,{text,fieldLabel,checked,getValue,hidden}={})=>{
  const input={value:text,type:'text',checkVisibility:()=>true};
  const element={id:tid,checkVisibility:()=>!hidden,getAttribute:()=>tid,contains:e=>e===input};
  components.set(tid,{el:{dom:element},fieldLabel,checked,inputEl:{dom:input},getValue:getValue??(()=>input.value)});
  if(text!==undefined)inputs.set(tid,input);
  if(tid.startsWith(fields))controls.push(element);
  return element;
 };
 const field=(part,options)=>control(fields+part,options);
 const source=field('pedWSDLSource;ValueControl',{text:sourceValue});
 field('fldLabel',{text:'Countries'});
 field('cbxConnectionTitleMode',{text:'Пользовательская метка'});
 field('fldDescription',{text:''});
 const access={...structuredClone(saved),secrets:{}};
 let reads=0;
 field('txtWSDLAuth',{text:captions[access.wsdl_auth.mode],fieldLabel:'Аутентификация для получения WSDL-файла'});
 field('txtAuth',{text:captions[access.operation_auth.mode],fieldLabel:'Тип аутентификации'});
 field('pedTimeOut;ValueControl',{text:timeout,getValue:()=>Number(inputs.get(fields+'pedTimeOut;ValueControl').value)});
 field('pedClientUsesWSDLAuth;ValueControl',{checked:same,fieldLabel:'Аутентификация, как и для получения WSDL'});
 field('pedReserveWSDLSourceOn;ValueControl',{checked:backup});
 field('pedReserveWSDLSource;ValueControl',{text:'https://example.org/reserve?wsdl'});
 field('pedXSLTOn;ValueControl',{checked:xslt});
 field('pedXSLT;ValueControl',{text:'/test-2/sheet.xslt'});
 field('pedIgnoreCertificateErrors;ValueControl',{checked:ignoreCertificate});
 // Ext numbers the authentication windows in the order they are first opened.
 const roots={};
 const authFields=['pedAuthMode','pedUserName','pedPassword','pedToken','pedSSLCert','pedSSLKey','pedSSLKeyPassword'];
 const openWindow=key=>{
  const root=roots[key]??=form+'AuthModalWindow'+(Object.keys(roots).length?'-1':'');
  const value=access[key],f=name=>root+';AuthenticationForm;'+name+';ValueControl';
  if(!components.has(f('pedAuthMode'))){
   for(const name of authFields)control(f(name),{text:''});
   handlers.set(f('pedAuthMode')+';trg_picker',()=>{});
   for(const [mode,caption] of Object.entries(captions))
    handlers.set(f('pedAuthMode')+';boundlist;'+caption.replaceAll(' ','_'),()=>{inputs.get(f('pedAuthMode')).value=caption;});
   handlers.set(root+';btnOK',()=>{
    const mode=Object.keys(captions).find(mode=>captions[mode]===inputs.get(f('pedAuthMode')).value);
    access[key]={mode,...(['username_password','basic'].includes(mode)?{username:inputs.get(f('pedUserName')).value}:{}),
     ...(mode==='client_certificate_files'?{certificate_path:inputs.get(f('pedSSLCert')).value,key_path:inputs.get(f('pedSSLKey')).value}:{})};
    const secret=[f('pedPassword'),f('pedToken'),f('pedSSLKeyPassword')].map(tid=>inputs.get(tid).value).find(value=>value!==MASK&&value!=='');
    if(secret!==undefined)access.secrets[key]=secret;
    inputs.get(authUi[key]).value=captions[mode];visible.set(root,false);
   });
   handlers.set(root+';btnCancel',()=>visible.set(root,false));
  }
  inputs.get(f('pedAuthMode')).value=captions[value.mode];
  inputs.get(f('pedUserName')).value=value.username??'';
  inputs.get(f('pedSSLCert')).value=value.certificate_path??'';
  inputs.get(f('pedSSLKey')).value=value.key_path??'';
  for(const name of ['pedPassword','pedSSLKeyPassword'])inputs.get(f(name)).value=MASK;
  inputs.get(f('pedToken')).value=value.mode==='oauth_token'?stored.token??'':'';
  visible.set(root,true);
 };
 const authUi={wsdl_auth:fields+'txtWSDLAuth',operation_auth:fields+'txtAuth'};
 handlers.set(fields+'txtWSDLAuth;trg_triggerWSDLAuthSettings',()=>openWindow('wsdl_auth'));
 handlers.set(fields+'txtAuth;trg_triggerAuthSettings',()=>{
  assert.equal(components.get(fields+'pedClientUsesWSDLAuth;ValueControl').checked,false,'txtAuth is disabled while the WSDL flag is on');
  openWindow('operation_auth');
 });
 const root={contains:e=>controls.includes(e),querySelectorAll:()=>controls};
 const FController={FView:{el:{dom:root}}};
 const state={Ext:{getCmp:id=>components.get(id)},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController}})}}}}}}}};
 const press=tid=>{
  const part=tid.startsWith(fields)?tid.slice(fields.length):tid;
  if(part==='btnSourceTest'&&!sourceTest)throw Error('reached native source test');
  actions.push(part);
  if(handlers.has(tid))return handlers.get(tid)();
  if(part==='btnSourceTest')return;
  const flag=components.get(tid.replace(/;DisplayEl$/,''));
  assert.equal(typeof flag?.checked,'boolean','unexpected control '+part);
  flag.checked=!flag.checked;
 };
 const find=tid=>({
  async evaluate(fn,arg){return vm.runInNewContext('('+fn.toString()+')',state)(tid===fields+'pedWSDLSource;ValueControl'?source:components.get(tid).el.dom,arg);},
  async isVisible(){return visible.get(tid)===true;},
  async click(){press(tid);},
  locator(){return {
   inputValue:async()=>{
    if((tid===authUi.wsdl_auth||tid===authUi.operation_auth||tid===fields+'pedTimeOut;ValueControl')&&reads<emptyReads){reads++;return '';}
    return inputs.get(tid).value;
   },
   fill:async value=>{
    if(failFill)throw Error('locator.fill: Timeout exceeded. Call log: fill("'+value+'")');
    actions.push(tid.slice(tid.lastIndexOf(';',tid.length-15)+1));inputs.get(tid).value=value;
   },
   press:async()=>{}};}
 });
 const options={fields,find,task:{connection,deadline:Date.now()+5000,...(secrets?{secrets}:{})},existing,readOnly,guard:async()=>{},
  // A passing native WSDL test closes its message box with msgbox;tlb;ok.
  page:{evaluate:(fn,value)=>fn.toString().includes('SOAP WSDL test dialog')?{tid:'msgbox;tlb;ok',passed:true}
   :vm.runInNewContext('('+fn.toString()+')',{URL})(value),mouse:{click:async()=>actions.push('msgbox;tlb;ok')}},
  point:async()=>({x:1,y:1}),quiet:async()=>{},
  click:async tid=>press(tid),
  fill:async(tid,value)=>{actions.push(tid.slice(fields.length));inputs.get(tid).value=value;},
  committed:async()=>{},wait:async(label,check)=>{for(let i=0;i<10;i++){const v=await check();if(v)return v;}assert.fail(label);},
 };
 // The serialized automation callback has no URL global. Its page.evaluate
 // callback runs in Chromium, where web platform globals are available.
 return vm.runInNewContext('('+configureSoapConnection.toString()+')')(options)
  .then(value=>({value:structuredClone(value),access,actions,visible}));
}
const readConnection=async options=>(await observedConnection(options)).value;

test('SOAP reads the default credential-free access settings of a new wizard',async()=>{
 const read=await readConnection();
 assert.equal(read.name,'Countries');
 assert.equal(read.wsdl_url,'https://example.com/service?wsdl');
 assert.deepEqual([read.wsdl_auth,read.operation_auth,read.verify_server_certificate,read.connect_timeout_ms],
  [{mode:'none'},{mode:'same_as_wsdl'},true,60000]);
});

test('SOAP refuses an unobserved certificate verification setting',async()=>{
 await assert.rejects(observedConnection({ignoreCertificate:null}),/certificate verification is unavailable/);
});

test('SOAP reads saved credential modes without passwords or tokens',async()=>{
 const token='lab-saved-token-value';
 const {value,visible}=await observedConnection({same:false,ignoreCertificate:true,timeout:'15000',stored:{token},
  saved:{wsdl_auth:{mode:'basic',username:'lab-user'},operation_auth:{mode:'oauth_token'}}});
 assert.deepEqual(value.wsdl_auth,{mode:'basic',username:'lab-user'});
 assert.deepEqual(value.operation_auth,{mode:'oauth_token'});
 assert.equal(value.verify_server_certificate,false);
 assert.equal(value.connect_timeout_ms,15000);
 assert.doesNotMatch(JSON.stringify(value),new RegExp(token+'|\x1b'));
 assert.ok([...visible.values()].every(open=>!open),'readback closes the authentication window');
});

test('SOAP waits for access fields that a reopened wizard fills late',async()=>{
 const read=await readConnection({emptyReads:3,same:false,saved:{wsdl_auth:{mode:'client_certificate_files',certificate_path:'/u/client.pem',key_path:'/u/client.key'},operation_auth:{mode:'username_password',username:'op-user'}}});
 assert.deepEqual(read.wsdl_auth,{mode:'client_certificate_files',certificate_path:'/u/client.pem',key_path:'/u/client.key'});
 assert.deepEqual(read.operation_auth,{mode:'username_password',username:'op-user'});
});

test('SOAP writes separate WSDL and operation access with write-only secrets',async()=>{
 const secrets={wsdl_auth:'lab-wsdl-password',operation_auth:'lab-operation-token'};
 const {value,access,actions,visible}=await observedConnection({readOnly:false,sourceTest:true,secrets,connection:{name:'Countries',
  wsdl_auth:{mode:'basic',username:'lab-user'},operation_auth:{mode:'oauth_token'},verify_server_certificate:false,connect_timeout_ms:30000}});
 assert.deepEqual(access.wsdl_auth,{mode:'basic',username:'lab-user'});
 assert.deepEqual(access.operation_auth,{mode:'oauth_token'});
 assert.deepEqual(access.secrets,secrets);
 assert.deepEqual([value.wsdl_auth,value.operation_auth,value.verify_server_certificate,value.connect_timeout_ms],
  [{mode:'basic',username:'lab-user'},{mode:'oauth_token'},false,30000]);
 assert.doesNotMatch(JSON.stringify(value),/lab-wsdl-password|lab-operation-token/);
 assert.ok(actions.indexOf('pedClientUsesWSDLAuth;ValueControl;DisplayEl')<actions.indexOf('txtAuth;trg_triggerAuthSettings'));
 assert.ok(actions.includes(form+'AuthModalWindow;btnOK')&&actions.includes(form+'AuthModalWindow-1;btnOK'));
 assert.ok([...visible.values()].every(open=>!open));
});

test('SOAP turns operation access back to the WSDL settings and keeps an omitted secret',async()=>{
 const {value,access,actions}=await observedConnection({readOnly:false,sourceTest:true,same:false,
  saved:{wsdl_auth:{mode:'basic',username:'lab-user'},operation_auth:{mode:'oauth_token'}},
  connection:{name:'Countries',operation_auth:{mode:'same_as_wsdl'}}});
 assert.deepEqual(value.operation_auth,{mode:'same_as_wsdl'});
 assert.deepEqual(access.secrets,{});
 assert.deepEqual(actions.filter(a=>a.includes('Auth')),['pedClientUsesWSDLAuth;ValueControl;DisplayEl','txtWSDLAuth;trg_triggerWSDLAuthSettings',form+'AuthModalWindow;btnCancel']);
});

test('SOAP writes client certificate files and an optional key password',async()=>{
 const {value,access}=await observedConnection({readOnly:false,sourceTest:true,secrets:{wsdl_auth:'lab-key-password'},connection:{name:'Countries',
  wsdl_auth:{mode:'client_certificate_files',certificate_path:'/u/client.pem',key_path:'/u/client.key'}}});
 assert.deepEqual(value.wsdl_auth,{mode:'client_certificate_files',certificate_path:'/u/client.pem',key_path:'/u/client.key'});
 assert.deepEqual(access.secrets,{wsdl_auth:'lab-key-password'});
});

test('SOAP never repeats a secret from a failed browser fill',async()=>{
 await assert.rejects(observedConnection({readOnly:false,failFill:true,secrets:{wsdl_auth:'lab-hidden-password'},
  connection:{name:'Countries',wsdl_auth:{mode:'username_password',username:'lab-user'}}}),error=>{
  assert.match(error.message,/authentication field did not accept input: pedUserName/);
  assert.doesNotMatch(error.message+error.stack,/lab-hidden-password|lab-user/);
  return true;
 });
});

test('SOAP applies reserve and XSLT, reads the committed values, and leaves fallback to native Connect',async()=>{
 const {value,actions}=await observedConnection({readOnly:false,sourceValue:'/test-2/service.wsdl',connection:{name:'Countries',
  wsdl:{kind:'file',path:'/test-2/service.wsdl'},
  reserve_wsdl:{mode:'on',source:{kind:'url',url:'https://example.org/new-reserve?wsdl'}},
  wsdl_xslt:{mode:'on',source:{kind:'file',path:'/test-2/new-sheet.xslt'}},
  label:{mode:'custom',text:'Renamed'},comment:'Service note'
 }});
 assert.deepEqual(value,{name:'Renamed',wsdl:{kind:'file',path:'/test-2/service.wsdl'},
  reserve_wsdl:{mode:'on',source:{kind:'url',url:'https://example.org/new-reserve?wsdl'}},
  wsdl_xslt:{mode:'on',source:{kind:'file',path:'/test-2/new-sheet.xslt'}},
  label:{mode:'custom',text:'Renamed'},comment:'Service note',
  wsdl_auth:{mode:'none'},operation_auth:{mode:'same_as_wsdl'},verify_server_certificate:true,connect_timeout_ms:60000});
 assert.ok(actions.indexOf('pedReserveWSDLSourceOn;ValueControl;DisplayEl')<actions.indexOf('pedReserveWSDLSource;ValueControl'));
 assert.ok(actions.indexOf('pedXSLTOn;ValueControl;DisplayEl')<actions.indexOf('pedXSLT;ValueControl'));
 assert.equal(actions.includes('btnSourceTest'),false);
});

test('SOAP observes saved reserve, XSLT and both source kinds on reopen',async()=>{
 const read=await readConnection({backup:true,xslt:true,sourceValue:'service.wsdl'});
 assert.deepEqual(read.wsdl,{kind:'file',path:'service.wsdl'});
 assert.deepEqual(read.reserve_wsdl,{mode:'on',source:{kind:'url',url:'https://example.org/reserve?wsdl'}});
 assert.deepEqual(read.wsdl_xslt,{mode:'on',source:{kind:'file',path:'/test-2/sheet.xslt'}});
});

test('SOAP validates a saved WSDL in the browser before testing the native source',async()=>{
 for(const sourceValue of ['https://example.com/wsdl','http://example.com/wsdl','/test-2/service.wsdl'])
  await assert.rejects(observedConnection({readOnly:false,sourceValue}),/reached native source test/);
 for(const sourceValue of ['https://user@example.com/wsdl','https://example.com/wsdl#fragment'])
  await assert.rejects(observedConnection({readOnly:false,sourceValue}),/HTTP\(S\) without credentials or fragment/);
});

test('SOAP refuses a different main WSDL on a saved connection before editing',async()=>{
 for(const requested of [{wsdl:{kind:'url',url:'http://example.org/new.wsdl'}},
  {wsdl:{kind:'file',path:'/test-2/replacement.wsdl'}},{wsdl_url:'http://example.org/new.wsdl'}]){
  const actions=[];
  await assert.rejects(observedConnection({readOnly:false,actions,connection:{name:'Countries',...requested,
   reserve_wsdl:{mode:'on',source:{kind:'url',url:'http://example.org/reserve.wsdl'}}}}),/saved connection.*WSDL differs/);
  assert.deepEqual(actions,[]);
 }
});

test('SOAP sets WSDL authentication before it enters the WSDL source',async()=>{
 // Stage-3 access kit, split case: a GET without credentials (401) preceded
 // the native test when the URL was committed before wsdl_auth.
 const {actions}=await observedConnection({readOnly:false,existing:false,sourceTest:true,secrets:{wsdl_auth:'lab-wsdl-password'},
  connection:{name:'Countries',wsdl:{kind:'url',url:'https://example.com/other?wsdl'},wsdl_auth:{mode:'basic',username:'lab-user'}}});
 const ok=actions.indexOf(form+'AuthModalWindow;btnOK'),source=actions.indexOf('pedWSDLSource;ValueControl');
 assert.ok(ok>=0&&source>=0,'both the authentication window and the WSDL source were written');
 assert.ok(ok<source,'wsdl_auth must be committed before the WSDL source');
});
