import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {configureSoapConnection} from '../lib/soap-connection.mjs';

// Snapshot from the Countries wizard: the disabled request-auth textbox is
// still readable, and the auth reuse toggle is not an authentication method.
function observedConnection({wsdlAuth='Не требуется',requestAuth='Не требуется',backup=false,xslt=false,ignoreCertificate=false,
 readOnly=true,connection={name:'Countries'},sourceValue='https://example.com/service?wsdl',actions=[]}={}){
 const fields='MF;TF-1;WizardModelConnectionForm;ConnectionWizard;';
 const inputs=new Map(),components=new Map(),controls=[];
 const field=(part,{text,fieldLabel,checked,auxiliary}={})=>{
  const tid=fields+part;
  const input={value:text,type:auxiliary?'hidden':'text',checkVisibility:()=>true};
  const element={id:part,checkVisibility:()=>true,getAttribute:()=>tid,querySelector:()=>text===undefined?null:input,
   querySelectorAll:()=>text===undefined?[]:[input],contains:e=>e===input};
  controls.push(element);
  components.set(part,{el:{dom:element},fieldLabel,checked,inputEl:{dom:input}});
  if(text!==undefined)inputs.set(tid,input);
  return element;
 };
 const source=field('pedWSDLSource;ValueControl',{text:sourceValue});
 field('fldLabel',{text:'Countries'});
 field('cbxConnectionTitleMode',{text:'Пользовательская метка'});
 field('fldDescription',{text:''});
 field('txtWSDLAuth',{text:wsdlAuth,fieldLabel:'Аутентификация для получения WSDL-файла'});
 field('txtServiceAuthentication',{text:requestAuth,fieldLabel:'Тип аутентификации'});
 field('pedUseWSDLAuth;ValueControl',{text:'false',auxiliary:true,checked:false});
 field('pedReserveWSDLSourceOn;ValueControl',{checked:backup});
 field('pedReserveWSDLSource;ValueControl',{text:'https://example.org/reserve?wsdl'});
 field('pedXSLTOn;ValueControl',{checked:xslt});
 field('pedXSLT;ValueControl',{text:'/test-2/sheet.xslt'});
 field('pedIgnoreCertificateErrors;ValueControl',{checked:ignoreCertificate});
 const root={contains:e=>controls.includes(e),querySelectorAll:()=>controls};
 const FController={FView:{el:{dom:root}}};
 const state={Ext:{getCmp:id=>components.get(id)},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController}})}}}}}}}};
 const find=tid=>({
  async evaluate(fn,arg){return vm.runInNewContext('('+fn.toString()+')',state)(source,arg);},
  locator(){return {inputValue:async()=>inputs.get(tid).value};}
 });
 const options={fields,find,task:{connection},existing:true,readOnly,guard:async()=>{},
  page:{evaluate:(fn,value)=>vm.runInNewContext('('+fn.toString()+')',{URL})(value)},
  click:async tid=>{
   const part=tid.slice(fields.length);
   if(part==='btnSourceTest')throw Error('reached native source test');
   actions.push(part);
   const control=components.get(part.replace(/;DisplayEl$/,''));
   assert.equal(typeof control?.checked,'boolean','only native checkbox toggles expected');
   control.checked=!control.checked;
  },
  fill:async(tid,value)=>{actions.push(tid.slice(fields.length));inputs.get(tid).value=value;},
  committed:async()=>{},wait:async(label,check)=>assert.ok(await check(),label),
 };
 // The serialized automation callback has no URL global. Its page.evaluate
 // callback runs in Chromium, where web platform globals are available.
 return vm.runInNewContext('('+configureSoapConnection.toString()+')')(options).then(value=>structuredClone(value));
}

test('SOAP accepts the observed credential-free WSDL and request settings',async()=>{
 const read=await observedConnection();
 assert.equal(read.name,'Countries');
 assert.equal(read.wsdl_url,'https://example.com/service?wsdl');
});

test('SOAP refuses credential modes or disabled certificate validation',async()=>{
 for(const draft of [{wsdlAuth:'Basic'},{requestAuth:'Basic'},{ignoreCertificate:true},{ignoreCertificate:null}])
  await assert.rejects(observedConnection(draft),/no credentials.*certificate verification/);
});

test('SOAP applies reserve and XSLT, reads the committed values, and leaves fallback to native Connect',async()=>{
 const actions=[];
 const read=await observedConnection({readOnly:false,sourceValue:'/test-2/service.wsdl',actions,connection:{name:'Countries',
  wsdl:{kind:'file',path:'/test-2/service.wsdl'},
  reserve_wsdl:{mode:'on',source:{kind:'url',url:'https://example.org/new-reserve?wsdl'}},
  wsdl_xslt:{mode:'on',source:{kind:'file',path:'/test-2/new-sheet.xslt'}},
  label:{mode:'custom',text:'Renamed'},comment:'Service note'
 }});
 assert.deepEqual(read,{name:'Renamed',wsdl:{kind:'file',path:'/test-2/service.wsdl'},
  reserve_wsdl:{mode:'on',source:{kind:'url',url:'https://example.org/new-reserve?wsdl'}},
  wsdl_xslt:{mode:'on',source:{kind:'file',path:'/test-2/new-sheet.xslt'}},
  label:{mode:'custom',text:'Renamed'},comment:'Service note'});
 assert.ok(actions.indexOf('pedReserveWSDLSourceOn;ValueControl;DisplayEl')<actions.indexOf('pedReserveWSDLSource;ValueControl'));
 assert.ok(actions.indexOf('pedXSLTOn;ValueControl;DisplayEl')<actions.indexOf('pedXSLT;ValueControl'));
 assert.equal(actions.includes('btnSourceTest'),false);
});

test('SOAP observes saved reserve, XSLT and both source kinds on reopen',async()=>{
 const read=await observedConnection({backup:true,xslt:true,sourceValue:'service.wsdl'});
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
