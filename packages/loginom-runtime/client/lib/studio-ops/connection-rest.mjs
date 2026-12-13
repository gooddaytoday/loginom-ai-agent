export function validateRestUrl(value) {
  if (typeof value!=='string' || !/^https?:\/\/[^/?#\s]+(?:\/[^?#\s]*)?$/u.test(value)
    || /[\\\p{Cc}]/u.test(value)) throw Error('Use an HTTP(S) URL without credentials, query or fragment');
  const parsed=URL.parse(value);
  if (!parsed || parsed.username || parsed.password || value.split('/')[2].includes('@'))
    throw Error('Use an HTTP(S) URL without credentials, query or fragment');
}

export const restVendor=';pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>REST-сервис;TreeText';

export async function configureRest({target,parameters,fill,wait,inspect,withDialog,remaining,stage}) {
  stage('rest_url');
  await fill('pedURL;ValueControl',parameters.base_url);
  if (parameters.authentication==='basic') {
    // Reserve time within the action deadline to close the dialog and restore the module.
    const deadline=Date.now()+remaining()-5_000;
    stage('rest_authentication_open');
    await withDialog('auth',async({click,confirm,verify})=>{
      stage('rest_authentication_mode');
      await click('authMode');
      stage('rest_authentication_basic');
      await click('basic');
      stage('rest_authentication_accept');
      await confirm('accept');
      stage('rest_method_authentication');
      await wait(verify);
    },{deadline});
    return;
  }
  stage('rest_method_authentication');
  await wait(()=>inspect('providerCheck',{target}));
}

export function restSurface({phase,args,field,committed,parameters,configured,native,selector,visible,exact,wizard,windows,opening}) {
  const nativeButton=element=>element && native(element)?.el?.dom===element && native(element).disabled===false
    ? selector(element):null;
  const comboValue=(element,value)=>{
    const combo=native(element);
    if (committed(element,value)) return true;
    return combo?.el?.dom===element && element?.querySelector('input')?.value===value
      && combo?.getSelection?.()?.get?.(combo.displayField)===value;
  };
  if (phase==='providerButton') {
    if (args.kind!=='auth' || parameters.authentication!=='basic' || !committed(field('txtAuth'),'Не требуется')) return null;
    const buttons=[nativeButton(field('btnAuth')), nativeButton(field('btnAuthentication'))].filter(Boolean);
    if (buttons.length) return buttons.length===1 ? buttons[0]:null;
    const auth=field('txtAuth'), control=native(auth);
    const triggers=auth && control?.el?.dom===auth && control.disabled!==true
      ? [...auth.querySelectorAll('.x-form-trigger')].filter(visible):[];
    return triggers.length===1 ? selector(triggers[0]):null;
  }
  if (phase==='providerDialog') {
    const tid=wizard.getAttribute('data-tid')+';AuthModalWindow';
    const window=exact(tid);
    const dialog=native(window);
    if (args.kind!=='auth' || !window || !opening || windows.length!==1 || windows[0]!==window || dialog?.el?.dom!==window
      || dialog.$className!=='bg.connections.webservice.view.AuthModalWindow'
      || (opening.authDialog && (opening.authDialog!==dialog || opening.authWindow!==window))) return null;
    if (args.control==='cancel') {
      const button=exact(tid+';btnCancel');
      return opening.authDialog===dialog && window.contains(button)?nativeButton(button):null;
    }
    opening.authDialog=dialog;
    opening.authWindow=window;
    const item=name=>{
      const control=exact(tid+';AuthenticationForm;'+name+';ValueControl');
      return window.contains(control)?control:null;
    };
    const mode=item('pedAuthMode'), combo=native(mode);
    if (combo?.el?.dom!==mode || !mode || combo.disabled===true) return null;
    if (args.control==='authMode') {
      const trigger=combo.getTrigger?.('picker')?.el?.dom ?? exact(mode.getAttribute('data-tid')+';trg_picker');
      return combo.isExpanded===false && mode.contains(trigger) ? selector(trigger):null;
    }
    if (args.control==='basic') {
      const option=exact(mode.getAttribute('data-tid')+';boundlist;Basic');
      return combo.isExpanded===true && option && combo.getPicker?.()?.el?.dom?.contains(option)
        && option.textContent.trim()==='Basic' ? selector(option):null;
    }
    const emptyCredential=name=>{
      const element=item(name), control=native(element), input=control?.inputEl?.dom;
      return control?.el?.dom===element && element?.contains(input) && visible(input)
        && element.querySelectorAll('input').length===1 && !input.disabled && !input.readOnly
        && control.disabled===false && input.value==='' && control.getValue?.()==='';
    };
    const ok=exact(tid+';btnOK');
    return args.control==='accept' && window.contains(ok) && ['OK','ОК'].includes(ok.textContent.trim())
      && combo.isExpanded===false && !visible(combo.getPicker?.()?.el?.dom) && comboValue(mode,'Basic')
      && emptyCredential('pedUserName') && emptyCredential('pedPassword') ? nativeButton(ok):null;
  }
  const url=field('pedURL;ValueControl');
  const method=field('pedVerb;ValueControl');
  const auth=field('txtAuth');
  if (!committed(url,parameters.base_url) || !comboValue(method,'GET')
    || !committed(auth,parameters.authentication==='basic'?'Basic':'Не требуется')
    || (configured && !committed(field('fldLabel'),parameters.label))) return null;
  return {method:'GET',authentication:parameters.authentication,url_verified:true};
}
