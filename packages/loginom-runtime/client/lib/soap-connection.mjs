import {makeRestConnectionCode} from './rest-connection.mjs';

export const makeSoapConnectionCode=task=>makeRestConnectionCode(task,configureSoapConnection);

export async function configureSoapConnection({page,task,fields,find,click,fill,committed,wait,point,guard,quiet,existing,readOnly}){
 const need=(condition,message)=>{if(!condition)throw Error('SOAP connection: '+message);};
 const urlTid=fields+'pedWSDLSource;ValueControl',labelTid=fields+'fldLabel',titleTid=fields+'cbxConnectionTitleMode';
 const descriptionTid=fields+'fldDescription';
 const titleModes={automatic:'Автоматическая метка',custom:'Пользовательская метка'};
 const reserve={flag:'pedReserveWSDLSourceOn;ValueControl',value:'pedReserveWSDLSource;ValueControl'};
 const transform={flag:'pedXSLTOn;ValueControl',value:'pedXSLT;ValueControl'};
 const text=(tid,selector='input')=>find(tid).locator(selector).inputValue();
 const sourceValue=source=>source?.kind==='file'?source.path:source?.url;
 const sourceOf=value=>page.evaluate(raw=>{
  if(!raw)return null;
  const url=URL.parse(raw);
  if(url){
   if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)
    throw Error('SOAP connection: WSDL and XSLT URLs require HTTP(S) without credentials or fragment');
   return {kind:'url',url:raw};
  }
  if(raw.startsWith('//')||/[\\:*?%#\x00-\x1f\x7f]/.test(raw)||raw.split('/').includes('..'))
   throw Error('SOAP connection: invalid saved Loginom file path');
  return {kind:'file',path:raw};
 },value);
 const readSwitch=async(enabled,control)=>{
  need(typeof enabled==='boolean','native WSDL option is unavailable: '+control.flag);
  if(!enabled)return {mode:'off'};
  const source=await sourceOf(await text(fields+control.value));
  return {mode:'on',...(source?{source}:{})};
 };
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
  need(safety.authentication&&safety.ignore_certificate!==true,'requires no credentials and certificate verification');
  const name=await text(labelTid),wsdl=await sourceOf(await text(urlTid)),modeCaption=await text(titleTid);
  const mode=Object.keys(titleModes).find(mode=>titleModes[mode]===modeCaption);
  need(mode,'native connection label mode is unavailable');
  return {name,...(wsdl?.kind==='url'?{wsdl_url:wsdl.url}:{}),wsdl,
   reserve_wsdl:await readSwitch(safety.backup,reserve),wsdl_xslt:await readSwitch(safety.xslt,transform),
   label:mode==='custom'?{mode,text:name}:{mode},comment:await text(descriptionTid,'input,textarea')};
 };
 let observed=await read();
 if(readOnly)return observed;
 const requested=task.connection;
 if(existing)need(observed.name.trim()===requested.name&&(!requested.wsdl_url||observed.wsdl_url===requested.wsdl_url),'saved connection label or WSDL differs');
 const main=requested.wsdl??(requested.wsdl_url?{kind:'url',url:requested.wsdl_url}:undefined);
 const enter=async(tid,wanted,selector='input')=>{
  await guard();
  if(await text(tid,selector)===wanted)return;
  await fill(tid,wanted,'Tab',selector);await committed(tid,wanted);
 };
 if(main)await enter(urlTid,sourceValue(main));
 for(const [key,control] of [['reserve_wsdl',reserve],['wsdl_xslt',transform]]){
  const wanted=requested[key];
  if(!wanted)continue;
  if(observed[key].mode!==wanted.mode){
   await click(fields+control.flag+';DisplayEl');
   await wait('SOAP '+key+' toggle',async()=>(await read())[key].mode===wanted.mode);
  }
  if(wanted.mode==='on')await enter(fields+control.value,sourceValue(wanted.source));
 }
 const label=requested.label??(!existing?{mode:'custom',text:requested.name}:undefined);
 if(label){
  if(await text(titleTid)!==titleModes[label.mode]){
   await click(titleTid+';trg_picker');
   await click(titleTid+';boundlist;'+titleModes[label.mode].replaceAll(' ','_'));
   await wait('SOAP connection title mode',async()=>await text(titleTid)===titleModes[label.mode]);
  }
  if(label.mode==='custom')await enter(labelTid,label.text);
 }
 const comment=requested.comment?.replace(/\r\n?/g,'\n');
 if(comment!==undefined)await enter(descriptionTid,comment,'input,textarea');
 observed=await read();
 const same=(a,b)=>a?.kind===b?.kind&&sourceValue(a)===sourceValue(b);
 need(observed.wsdl&&(!main||same(observed.wsdl,main)),'main WSDL is missing or differs');
 for(const key of ['reserve_wsdl','wsdl_xslt']){
  const wanted=requested[key],actual=observed[key];
  if(wanted)need(wanted.mode===actual.mode&&(wanted.mode==='off'||same(wanted.source,actual.source)),key+' did not settle');
 }
 if(label)need(observed.label.mode===label.mode&&(label.mode!=='custom'||observed.name===label.text),'connection label did not settle');
 if(comment!==undefined)need(observed.comment===comment,'connection comment did not settle');
 // On Loginom 7.4.2 the Test buttons report the main WSDL error even
 // with a valid reserve. The node's native Connect performs the fallback.
 if(observed.reserve_wsdl.mode==='on')return observed;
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
