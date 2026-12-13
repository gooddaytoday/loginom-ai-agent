export function validateRestUrl(value) {
  if (typeof value!=='string' || !/^https?:\/\/[^/?#\s]+(?:\/[^?#\s]*)?$/u.test(value)
    || /[\\\p{Cc}]/u.test(value)) throw Error('Use an HTTP(S) URL without credentials, query or fragment');
  const parsed=URL.parse(value);
  if (!parsed || parsed.username || parsed.password || value.split('/')[2].includes('@'))
    throw Error('Use an HTTP(S) URL without credentials, query or fragment');
}

export const restVendor=';pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>REST-сервис;TreeText';

export async function configureRest({target,parameters,fill,wait,inspect,stage}) {
  stage('rest_url');
  await fill('pedURL;ValueControl',parameters.base_url);
  stage('rest_method_authentication');
  await wait(()=>inspect('providerCheck',{target}));
}

export function restSurface({phase,field,committed,parameters,configured,native}) {
  if (phase!=='providerCheck' && phase!=='providerApply') return null;
  const comboValue=(element,value)=>{
    const combo=native(element);
    if (committed(element,value)) return true;
    return combo?.el?.dom===element && element?.querySelector('input')?.value===value
      && combo?.getSelection?.()?.get?.(combo.displayField)===value;
  };
  const url=field('pedURL;ValueControl');
  const method=field('pedVerb;ValueControl');
  const auth=field('txtAuth');
  if (parameters.authentication!=='none' || !committed(url,parameters.base_url) || !comboValue(method,'GET')
    || !committed(auth,'Не требуется')
    || (configured && !committed(field('fldLabel'),parameters.label))) return null;
  return {method:'GET',authentication:'none',url_verified:true};
}
