import {makeRestConnectionCode} from './rest-connection.mjs';

export const makeSoapConnectionCode=task=>makeRestConnectionCode(task,configureSoapConnection);

async function configureSoapConnection({page,task,fields,find,click,fill,committed,wait,point,guard,quiet,existing,readOnly}){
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
   const check=(pattern,labelPattern)=>{
    const matches=controls.filter(e=>{
     const n=native(e);return typeof n?.checked==='boolean'&&(pattern.test(e.getAttribute('data-tid').slice(fields.length))||labelPattern.test(n.boxLabel??''));
    });
    if(matches.length>1)throw Error('SOAP connection checkbox is ambiguous');
    return matches[0]?native(matches[0]).checked:null;
   };
   const authentication=controls.filter(e=>/^(?:txt|ped|edt)\w*Auth\w*(?:;ValueControl)?$/i.test(e.getAttribute('data-tid').slice(fields.length)))
    .flatMap(e=>[...e.querySelectorAll('input')]).filter((e,i,a)=>a.indexOf(e)===i&&e.checkVisibility({checkVisibilityCSS:true})&&e.type!=='checkbox');
   return {authentication:authentication.length>0&&authentication.every(e=>e.value.trim()==='Не требуется'),
    backup:check(/WSDL.*(?:Reserve|Backup|Second|Alternative)|(?:Reserve|Backup|Second|Alternative).*WSDL/i,/резервн.*WSDL/i),
    xslt:check(/XSLT/i,/XSLT/i),ignore_certificate:check(/IgnoreCertificate/i,/Не проверять сертификат/i),
    tids:controls.filter(e=>{const c=native(e);return c&&(typeof c.checked==='boolean'||e.querySelector('input'));}).map(e=>e.getAttribute('data-tid').slice(fields.length)).slice(0,30)};
  },fields);
  need(safety.authentication&&safety.backup!==true&&safety.xslt!==true&&safety.ignore_certificate!==true,
   'stage 1 requires no credentials, primary WSDL and certificate verification ('+safety.tids.join(', ')+')');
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
 const url=URL.parse(observed.wsdl_url);
 need(url?.protocol==='https:'&&!url.username&&!url.password&&!url.hash,'saved WSDL requires an HTTPS URL without credentials or fragment');
 await guard();await click(fields+'btnSourceTest');
 const result=await wait('SOAP WSDL test result',()=>page.evaluate(()=>{
  const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
  const dialogs=[...document.querySelectorAll('.x-window')].filter(visible);
  if(!dialogs.length)return null;
  const dialog=dialogs[0],native=Ext.getCmp(dialog.id),message=native?.msg?.el?.dom,button=native?.msgButtons?.ok,control=button?.el?.dom;
  const tid=control?.getAttribute('data-tid');
  if(dialogs.length!==1||native?.el?.dom!==dialog||!message||!dialog.contains(message)||!control||!dialog.contains(control)||Ext.getCmp(control.id)!==button||!/^(?:msgbox)(?:-\d+)?;tlb;ok$/.test(tid??'')||!visible(control)||button.disabled===true)throw Error('SOAP WSDL test dialog owner is unavailable');
  const text=message.textContent.trim();
  const resultPattern=/^(?:Тестирование (?:соединения|источника)(?: WSDL)? прошло успешно|(?:WSDL(?:-описание)?|Описание (?:веб-сервиса|сервиса)) успешно загружен[оа]?)[.!]?$/iu;
  return {tid,passed:resultPattern.test(text)};
 }));
 await guard();
 const control=await point(find(result.tid));
 await guard();await page.mouse.click(control.x,control.y);await quiet();
 need(result.passed,'native WSDL test did not confirm successful loading');
 return observed;
}
