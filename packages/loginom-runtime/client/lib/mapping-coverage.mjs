// With autosync Loginom gives every source field a column. Without it a field that came to the source later has none, and that is how
// the node is set: name such fields. Returns null when a column is missing although autosync promises it.
export function sourcesWithoutColumn({autosync,source_fields},linked) {
  const rest=source_fields.filter(source=>!linked.has(source.record_id));
  if(!rest.length)return {};
  return autosync===false?{sources_without_column:rest.map(({name,label,type})=>({name,label,type}))}:null;
}
// The reply of an ordinary step names these fields and gives the mapping that adds one: nothing else in it shows that they are missing.
export function columnlessNotices(readback){
  const field=name=>({source:{kind:'configured_field',name}});
  return ['input','output'].flatMap(direction=>[readback?.[direction+'_mapping'],readback?.[direction+'_mappings']].flat().filter(m=>m?.sources_without_column?.length).map(({port,fields,sources_without_column:rest})=>{
    // An input takes only its complete list of fields.
    const ready=direction==='output'?{changes:[{...field(rest[0].name),excluded:false}]}:fields.length<=20&&{fields:[...fields.map(f=>f.source_name),rest[0].name].map(field)};
    return (direction==='output'?'Output ':'Input ')+port+' has no column for '+rest.slice(0,8).map(f=>f.name+' («'+f.label+'»)').join(', ')+(rest.length>8?' and '+(rest.length-8)+' more source fields':'')
      +': automatic synchronisation is off, so Loginom gives a new field none by itself. If the task needs it, send a NEW request for this node with '
      +(ready?'mappings:'+JSON.stringify([{direction,port,...ready}]):'an input mapping whose fields list every field that this input has now and then the new one')+'. The other columns stay as they are.';}));
}
