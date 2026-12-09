import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {configureSoapConnection} from '../lib/soap-connection.mjs';

// Snapshot from the Countries wizard: the disabled request-auth textbox is
// still readable, and the auth reuse toggle is not an authentication method.
function observedConnection({wsdlAuth='Не требуется',requestAuth='Не требуется',backup=false,xslt=false,ignoreCertificate=false,
 wsdlUrl='https://example.com/service?wsdl',testSource=false}={}){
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
 const source=field('pedWSDLSource;ValueControl',{text:wsdlUrl});
 field('fldLabel',{text:'Countries'});
 field('txtWSDLAuth',{text:wsdlAuth,fieldLabel:'Аутентификация для получения WSDL-файла'});
 field('txtServiceAuthentication',{text:requestAuth,fieldLabel:'Тип аутентификации'});
 field('pedUseWSDLAuth;ValueControl',{text:'false',auxiliary:true,checked:false});
 field('pedReserveWSDLSourceOn;ValueControl',{checked:backup});
 field('pedXSLTOn;ValueControl',{checked:xslt});
 field('pedIgnoreCertificateErrors;ValueControl',{checked:ignoreCertificate});
 const root={contains:e=>controls.includes(e),querySelectorAll:()=>controls};
 const FController={FView:{el:{dom:root}}};
 const state={Ext:{getCmp:id=>components.get(id)},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController}})}}}}}}}};
 const find=tid=>({
  async evaluate(fn,arg){return vm.runInNewContext('('+fn.toString()+')',state)(source,arg);},
  locator(){return {inputValue:async()=>inputs.get(tid).value};}
 });
 const task={connection:{name:'Countries'}};
 const options={fields,find,task,existing:true,readOnly:!testSource,guard:async()=>{},
  page:{evaluate:(fn,value)=>vm.runInNewContext('('+fn.toString()+')',{URL})(value)},
  click:async tid=>{assert.equal(tid,fields+'btnSourceTest');throw Error('reached native source test');}};
 // The serialized automation callback has no URL global. Its page.evaluate
 // callback runs in Chromium, where web platform globals are available.
 return vm.runInNewContext('('+configureSoapConnection.toString()+')')(options);
}

test('SOAP accepts the observed credential-free WSDL and request settings',async()=>{
 assert.deepEqual(structuredClone(await observedConnection()),{name:'Countries',wsdl_url:'https://example.com/service?wsdl'});
});

test('SOAP refuses credential modes and enabled later-stage connection options',async()=>{
 for(const draft of [{wsdlAuth:'Basic'},{requestAuth:'Basic'},{backup:true},{xslt:true},{ignoreCertificate:true}])
  await assert.rejects(observedConnection(draft),/stage 1 requires no credentials, primary WSDL and certificate verification/);
});

test('SOAP validates a saved WSDL in the browser before testing the native source',async()=>{
 await assert.rejects(observedConnection({testSource:true}),/reached native source test/);
 for(const wsdlUrl of ['http://example.com/wsdl','https://user@example.com/wsdl','https://example.com/wsdl#fragment'])
  await assert.rejects(observedConnection({testSource:true,wsdlUrl}),/saved WSDL requires an HTTPS URL without credentials or fragment/);
});
