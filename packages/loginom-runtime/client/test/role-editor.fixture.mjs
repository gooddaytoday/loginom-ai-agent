// Native column-role editor of a role wizard: double click a row, pick the
// usage, apply. It edits the given fields in place.
export function roleEditor(fields,labels){
 let editor=null,usage='',picker=false;
 return {
  wizard:()=>({output_columns:{fields:fields.map(f=>({...f,status:'observed',name_ref:'row:'+f.name})),
    page:{status:'complete_definition_page',schema_id:'definition',offset:0,limit:8,total_columns:fields.length,returned:fields.length,next_offset:null}},
   ...(editor?{column_parameters:{status:'observed',portal_bound:true,selected_column:{name:editor.name},fields:{usage:{value:usage}}}}:{})}),
  elements:()=>[...fields.map(f=>({ref:'row:'+f.name,allowed_actions:['double_click']})),
   ...(editor?[{ref:'usage-picker',allowed_actions:['click'],wizard_combo:{kind:'picker',field:{scope:'output_column',name:'usage'}}},
    ...(picker?Object.values(labels).map(label=>({ref:'usage:'+label,allowed_actions:['select_wizard_option'],wizard_combo:{kind:'option',field:{scope:'output_column',name:'usage'},label}})):[]),
    {ref:'usage-apply',allowed_actions:['apply_output_column'],column_close:{scope:'output'}}]:[])],
  perform(a){
   if(a.verb==='double_click'){editor=fields.find(f=>a.ref==='row:'+f.name);usage=labels[editor.usage_type];return true;}
   if(a.ref==='usage-picker'){picker=true;return true;}
   if(a.verb==='select_wizard_option'){usage=a.ref.slice(6);picker=false;return true;}
   if(a.verb==='apply_output_column'){editor.usage_type=Number(Object.keys(labels).find(k=>labels[k]===usage));editor=null;return true;}
   return false;
  },
 };
}
