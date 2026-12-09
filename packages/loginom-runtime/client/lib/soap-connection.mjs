import {makeRestConnectionCode} from './rest-connection.mjs';

export const makeSoapConnectionCode=task=>makeRestConnectionCode(task,configureSoapConnection);

export async function configureSoapConnection({page,task,fields,find,click,fill,committed,wait,point,guard,quiet,existing,readOnly}){
 const need=(condition,message)=>{if(!condition)throw Error('SOAP connection: '+message);};
 const urlTid=fields+'pedWSDLSource;ValueControl',labelTid=fields+'fldLabel',titleTid=fields+'cbxConnectionTitleMode';
 const descriptionTid=fields+'fldDescription',timeoutTid=fields+'pedTimeOut;ValueControl';
 const form=fields.slice(0,fields.lastIndexOf('ConnectionWizard;'));
 const left=()=>Math.max(1,task.deadline-Date.now());
 const captions={none:'Не требуется',username_password:'Имя пользователя и пароль',basic:'Basic',oauth_token:'Токен OAuth',
  client_certificate_store:'Клиентский сертификат из хранилища',client_certificate_files:'Файлы сертификата клиента'};
 const modeOf=caption=>Object.keys(captions).find(mode=>captions[mode]===caption);
 const authUi={wsdl_auth:{text:fields+'txtWSDLAuth',open:fields+'txtWSDLAuth;trg_triggerWSDLAuthSettings'},
  operation_auth:{text:fields+'txtAuth',open:fields+'txtAuth;trg_triggerAuthSettings'}};
 const flags={same:'pedClientUsesWSDLAuth;ValueControl',ignore:'pedIgnoreCertificateErrors;ValueControl'};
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
  // A reopened wizard fills these fields about 2 s after it opens; read
  // the flags after them.
  const access=await wait('SOAP access settings',async()=>{
   const wsdl=modeOf(await text(authUi.wsdl_auth.text)),operation=modeOf(await text(authUi.operation_auth.text));
   const raw=(await text(timeoutTid)).replace(/\s/g,''),timeout=/^\d+$/.test(raw)?Number(raw):null;
   return wsdl&&operation&&timeout!==null?{wsdl,operation,timeout}:null;
  });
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
   const check=(field,caption)=>{
    const matches=controls.filter(e=>typeof native(e)?.checked==='boolean'&&(key(e)===field||label(e).includes(caption)));
    if(matches.length>1)throw Error('SOAP connection checkbox is ambiguous');
    return matches[0]?native(matches[0]).checked:null;
   };
   return {backup:check('pedReserveWSDLSourceOn;ValueControl','Включить резервный источник WSDL'),
    same:check('pedClientUsesWSDLAuth;ValueControl','Аутентификация, как и для получения WSDL'),
    xslt:check('pedXSLTOn;ValueControl','Преобразовать WSDL-описание с помощью XSLT'),
    ignore_certificate:check('pedIgnoreCertificateErrors;ValueControl','Не проверять сертификат сервера')};
  },fields);
  need(typeof safety.same==='boolean','native operation authentication option is unavailable');
  need(typeof safety.ignore_certificate==='boolean','native SOAP certificate verification is unavailable');
  const name=await text(labelTid),wsdl=await sourceOf(await text(urlTid)),modeCaption=await text(titleTid);
  const mode=Object.keys(titleModes).find(mode=>titleModes[mode]===modeCaption);
  need(mode,'native connection label mode is unavailable');
  return {name,...(wsdl?.kind==='url'?{wsdl_url:wsdl.url}:{}),wsdl,
   reserve_wsdl:await readSwitch(safety.backup,reserve),wsdl_xslt:await readSwitch(safety.xslt,transform),
   label:mode==='custom'?{mode,text:name}:{mode},comment:await text(descriptionTid,'input,textarea'),
   wsdl_auth:{mode:access.wsdl},operation_auth:{mode:safety.same?'same_as_wsdl':access.operation},
   verify_server_certificate:!safety.ignore_certificate,connect_timeout_ms:access.timeout};
 };
 // The authentication window is an Ext window, so the wizard helpers that wait
 // for no visible window are not used inside it.
 const press=async tid=>{await guard();await find(tid).click({timeout:left()});};
 const openAuth=async key=>{
  await click(authUi[key].open);
  const roots=[form+'AuthModalWindow',form+'AuthModalWindow-1'];
  return wait('SOAP authentication window',async()=>{
   const visible=[];for(const root of roots)if(await find(root).isVisible())visible.push(root);
   return visible.length===1?visible[0]:null;
  });
 };
 const closeAuth=async(root,button)=>{
  await press(root+';'+button);
  await wait('SOAP authentication window closed',async()=>!await find(root).isVisible());
 };
 const authField=(root,name)=>root+';AuthenticationForm;'+name+';ValueControl';
 const authMode=root=>text(authField(root,'pedAuthMode'));
 // Usernames and certificate paths are visible only in the authentication
 // window. Passwords, tokens and key passwords are never read from the page.
 const details=async(key,mode)=>{
  if(!['username_password','basic','client_certificate_files'].includes(mode))return {mode};
  const root=await openAuth(key);
  await wait('SOAP authentication mode',async()=>await authMode(root)===captions[mode]);
  const result=mode==='client_certificate_files'
   ?{mode,certificate_path:await text(authField(root,'pedSSLCert')),key_path:await text(authField(root,'pedSSLKey'))}
   :{mode,username:await text(authField(root,'pedUserName'))};
  await closeAuth(root,'btnCancel');
  return result;
 };
 const withDetails=async value=>{
  const result={...value,wsdl_auth:await details('wsdl_auth',value.wsdl_auth.mode)};
  result.operation_auth=await details('operation_auth',value.operation_auth.mode);
  return result;
 };
 let observed=await read();
 if(readOnly)return withDetails(observed);
 const requested=task.connection;
 const main=requested.wsdl??(requested.wsdl_url?{kind:'url',url:requested.wsdl_url}:undefined);
 const same=(a,b)=>a?.kind===b?.kind&&sourceValue(a)===sourceValue(b);
 if(existing)need(observed.name.trim()===requested.name&&(!main||same(observed.wsdl,main)),'saved connection label or WSDL differs');
 const enter=async(tid,wanted,selector='input')=>{
  await guard();
  if(await text(tid,selector)===wanted)return;
  await fill(tid,wanted,'Tab',selector);await committed(tid,wanted);
 };
 const secrets=task.secrets??{};
 const put=async(tid,value)=>{
  await guard();
  const input=find(tid).locator('input');
  // Playwright errors may repeat the filled value; keep only the field name.
  try{await input.fill(value,{timeout:left()});await input.press('Tab',{timeout:left()});}
  catch{throw Error('SOAP connection: authentication field did not accept input: '+tid.slice(tid.lastIndexOf('AuthenticationForm;')+19));}
  await wait('committed authentication field',()=>find(tid).evaluate((e,value)=>{const c=Ext.getCmp(e.id);return c?.el?.dom===e&&c.getValue()===value;},value));
 };
 const writeAuth=async key=>{
  const wanted=requested[key];
  if(!wanted)return;
  if(key==='operation_auth'&&observed.operation_auth.mode==='same_as_wsdl'!==(wanted.mode==='same_as_wsdl')){
   await click(fields+flags.same+';DisplayEl');
   await wait('SOAP operation authentication toggle',async()=>(await read()).operation_auth.mode==='same_as_wsdl'===(wanted.mode==='same_as_wsdl'));
  }
  if(wanted.mode==='same_as_wsdl'||wanted.mode==='none'&&(await read())[key].mode==='none')return;
  const root=await openAuth(key),modeTid=authField(root,'pedAuthMode'),caption=captions[wanted.mode];
  await wait('SOAP authentication mode',async()=>Boolean(modeOf(await authMode(root))));
  if(await authMode(root)!==caption){
   await press(modeTid+';trg_picker');await press(modeTid+';boundlist;'+caption.replaceAll(' ','_'));
   await wait('SOAP authentication mode selected',async()=>await authMode(root)===caption);
  }
  const secret=secrets[key];
  if(wanted.username!==undefined)await put(authField(root,'pedUserName'),wanted.username);
  if(wanted.certificate_path!==undefined)await put(authField(root,'pedSSLCert'),wanted.certificate_path);
  if(wanted.key_path!==undefined)await put(authField(root,'pedSSLKey'),wanted.key_path);
  if(secret!==undefined)await put(authField(root,{username_password:'pedPassword',basic:'pedPassword',oauth_token:'pedToken',client_certificate_files:'pedSSLKeyPassword'}[wanted.mode]),secret);
  await closeAuth(root,'btnOK');
  await wait('SOAP authentication mode committed',async()=>(await read())[key].mode===wanted.mode);
 };
 // Commit WSDL access first: Loginom may load the WSDL as soon as its source is set.
 await writeAuth('wsdl_auth');
 if(main&&!existing)await enter(urlTid,sourceValue(main));
 for(const [key,control] of [['reserve_wsdl',reserve],['wsdl_xslt',transform]]){
  const wanted=requested[key];
  if(!wanted)continue;
  if(observed[key].mode!==wanted.mode){
   await click(fields+control.flag+';DisplayEl');
   await wait('SOAP '+key+' toggle',async()=>(await read())[key].mode===wanted.mode);
  }
  if(wanted.mode==='on')await enter(fields+control.value,sourceValue(wanted.source));
 }
 await writeAuth('operation_auth');
 if(requested.verify_server_certificate!==undefined&&observed.verify_server_certificate!==requested.verify_server_certificate){
  await click(fields+flags.ignore+';DisplayEl');
  await wait('SOAP certificate verification toggle',async()=>(await read()).verify_server_certificate===requested.verify_server_certificate);
 }
 const timeout=requested.connect_timeout_ms;
 if(timeout!==undefined&&observed.connect_timeout_ms!==timeout){
  await guard();await fill(timeoutTid,String(timeout));
  await wait('committed SOAP connection timeout',()=>find(timeoutTid).evaluate((e,value)=>{const c=Ext.getCmp(e.id);return c?.el?.dom===e&&Number(c.getValue())===value;},timeout));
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
 need(observed.wsdl&&(!main||same(observed.wsdl,main)),'main WSDL is missing or differs');
 for(const key of ['reserve_wsdl','wsdl_xslt']){
  const wanted=requested[key],actual=observed[key];
  if(wanted)need(wanted.mode===actual.mode&&(wanted.mode==='off'||same(wanted.source,actual.source)),key+' did not settle');
 }
 if(label)need(observed.label.mode===label.mode&&(label.mode!=='custom'||observed.name===label.text),'connection label did not settle');
 if(comment!==undefined)need(observed.comment===comment,'connection comment did not settle');
 for(const key of ['verify_server_certificate','connect_timeout_ms'])
  if(requested[key]!==undefined)need(observed[key]===requested[key],key+' did not settle');
 observed=await withDetails(observed);
 for(const key of ['wsdl_auth','operation_auth']){
  const wanted=requested[key],actual=observed[key];
  if(wanted)need(['mode','username','certificate_path','key_path'].every(field=>wanted[field]===undefined||wanted[field]===actual[field]),key+' did not settle');
 }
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
