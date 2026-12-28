// With autosync Loginom gives every source field a column. Without it a field that came to the source later has none, and that is how
// the node is set: name such fields. Returns null when a column is missing although autosync promises it.
export function sourcesWithoutColumn({autosync,source_fields},linked) {
  const rest=source_fields.filter(source=>!linked.has(source.record_id));
  if(!rest.length)return {};
  return autosync===false?{sources_without_column:rest.map(({name,label,type})=>({name,label,type}))}:null;
}
