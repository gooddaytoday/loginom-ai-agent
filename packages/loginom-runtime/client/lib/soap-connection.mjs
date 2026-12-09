import {makeRestConnectionCode} from './rest-connection.mjs';

export const makeSoapConnectionCode=task=>makeRestConnectionCode(task,configureSoapConnection);

export async function configureSoapConnection({page,task,fields,find,click,fill,committed,wait,point,guard,quiet,existing,readOnly}){
 const need=(condition,message)=>{if(!condition)throw Error('SOAP connection: '+message);};
 const urlTid=fields+'pedWSDLSource;ValueControl',labelTid=fields+'fldLabel';
 const read=async()=>{
  await guard();
  const safety=await find(urlTid).evaluate((url,fields)=>{
   const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
   const root=controller.FView?.el?.dom;
   if(!root?.contains(url))throw Error('SOAP connection settings belong to a different wizard');
   const controls=[...root.querySelectorAll('[data-tid^='+JSON.stringify(fields)+']')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
   const native=e=>{const c=e?.id&&Ext.getCmp(e.id);return c?.el?.dom===e?c:null;};
   const key=e=>e.getAttribute('data-tid').slice(fields.length);
   const label=e=>{
    const c=native(e),input=c?.inputEl?.dom;
    return [c?.fieldLabel,c?.boxLabel,...Array.from(input?.labels??[],label=>label.textContent)]
     .filter(value=>typeof value==='string').map(value=>value.trim().replace(/:$/,''));
   };
   const authValue=matches=>{
    if(matches.length!==1)return null;
    const e=matches[0],input=native(e)?.inputEl?.dom;
    return input&&e.contains(input)&&input.type!=='hidden'&&input.checkVisibility({checkVisibilityCSS:true})?input.value.trim():null;
   };
   const check=(field,caption)=>{
    const matches=controls.filter(e=>typeof native(e)?.checked==='boolean'&&(key(e)===field||label(e).includes(caption)));
    if(matches.length>1)throw Error('SOAP connection checkbox is ambiguous');
    return matches[0]?native(matches[0]).checked:null;
   };
   const wsdlAuth=authValue(controls.filter(e=>key(e)==='txtWSDLAuth'));
   const requestAuth=authValue(controls.filter(e=>['txtAuth','txtRequestAuth','txtServiceAuth'].includes(key(e))||label(e).includes('Тип аутентификации')));
   return {authentication:wsdlAuth==='Не требуется'&&requestAuth==='Не требуется',
    backup:check('pedReserveWSDLSourceOn;ValueControl','Включить резервный источник WSDL'),
    xslt:check('pedXSLTOn;ValueControl','Преобразовать WSDL-описание с помощью XSLT'),
    ignore_certificate:check('pedIgnoreCertificateErrors;ValueControl','Не проверять сертификат сервера')};
  },fields);
  need(safety.authentication&&safety.backup===false&&safety.xslt===false&&safety.ignore_certificate===false,
   'stage 1 requires no credentials, primary WSDL and certificate verification');
  const name=await find(labelTid).locator('input').inputValue(),wsdl_url=await find(urlTid).locator('input').inputValue();
  return {name,wsdl_url};
 };
 let observed=await read();
 if(existing||readOnly)need(observed.name===task.connection.name&&(!task.connection.wsdl_url||observed.wsdl_url===task.connection.wsdl_url),'saved connection label or WSDL differs');
 if(readOnly)return observed;
 if(!existing){
  await guard();await fill(urlTid,task.connection.wsdl_url);await committed(urlTid,task.connection.wsdl_url);
  await guard();await fill(labelTid,task.connection.name);await committed(labelTid,task.connection.name);
  observed=await read();
  need(observed.name===task.connection.name&&observed.wsdl_url===task.connection.wsdl_url,'WSDL URL or label did not settle');
 }
 await guard();
 const allowedUrl=await page.evaluate(value=>{
  const url=URL.parse(value);
  return url?.protocol==='https:'&&!url.username&&!url.password&&!url.hash;
 },observed.wsdl_url);
 need(allowedUrl,'saved WSDL requires an HTTPS URL without credentials or fragment');
 await guard();await click(fields+'btnSourceTest');
 const result=await wait('SOAP WSDL test result',()=>page.evaluate(()=>{
  const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
  const dialogs=[...document.querySelectorAll('.x-window')].filter(visible);
  if(!dialogs.length)return null;
  const dialog=dialogs[0],native=Ext.getCmp(dialog.id),message=native?.msg?.el?.dom,button=native?.msgButtons?.ok,control=button?.el?.dom;
  const tid=control?.getAttribute('data-tid');
  if(dialogs.length!==1||native?.el?.dom!==dialog||!control||!dialog.contains(control)||Ext.getCmp(control.id)!==button||!/^(?:msgbox)(?:-\d+)?;tlb;ok$/.test(tid??'')||!visible(control)||button.disabled===true)throw Error('SOAP WSDL test dialog owner is unavailable');
  const details=dialog.querySelector('[data-tid$=";MessagesView"]');
  const text=(message&&dialog.contains(message)?message.textContent:'').trim();
  const resultPattern=/^(?:Тестирование (?:соединения|источника)(?: WSDL)? прошло успешно|(?:WSDL(?:-описание)?|Описание (?:веб-сервиса|сервиса)) успешно загружен[оа]?)[.!]?$/iu;
  return {tid,passed:resultPattern.test(text),reason:(details?.textContent?.trim()||text).slice(0,350)};
 }));
 await guard();
 const control=await point(find(result.tid));
 await guard();await page.mouse.click(control.x,control.y);await quiet();
 need(result.passed,'native WSDL test did not confirm successful loading'+(result.reason?': '+result.reason:''));
 return observed;
}
