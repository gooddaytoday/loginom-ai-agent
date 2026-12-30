// These handlers take only continuous numbers, while Loginom usually reads whole numbers as discrete.
// Names what is wrong with each refused field and the step that fixes its data kind.
export function continuousFieldHint(names,fields) {
 if(!Array.isArray(names)||!Array.isArray(fields))return '';
 const refused=names.map(name=>({name,field:fields.find(f=>f.name===name)}))
  .filter(({field})=>!field||!['integer','real'].includes(field.type)||field.data_kind!=='Непрерывный');
 if(!refused.length)return '';
 const kinds=refused.filter(({field})=>field&&['integer','real'].includes(field.type));
 return ' ('+refused.slice(0,8).map(({name,field})=>name+': '+(!field?'no such input field':kinds.some(k=>k.name===name)?field.data_kind:field.type)).join(', ')+')'
  +(kinds.length?'. Set data_kind "Непрерывный" upstream: transform.reform_columns with changes:'
   +JSON.stringify(kinds.slice(0,8).map(({name})=>({field:{kind:'input_field',name},data_kind:'Непрерывный'})))+', then use its output here':'');
}
