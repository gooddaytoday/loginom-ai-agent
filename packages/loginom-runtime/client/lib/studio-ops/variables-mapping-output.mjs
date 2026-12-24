// The output wizard has no value editor fields. Its proof is the complete
// source/target stores, including the group, provenance and linked source.
export function checkDerivedVariableOutput(change,before,after,old,need) {
  const same = (left,right)=>JSON.stringify(left)===JSON.stringify(right);
  const target = after.rows.find(row=>row.name===old?.name);
  const withoutTarget = rows=>rows.filter(row=>row.name!==old?.name);
  need(same(before.sources,after.sources),'The output sources changed');
  if (change==='sync') {
    const existing = new Map(before.rows.map(row=>[row.name,row]));
    for (const row of after.rows) {
      const prior = existing.get(row.name);
      if (prior) {
        const {source,...definition} = row;
        const {source:previous,...priorDefinition} = prior;
        const sourceType = before.sources.find(item=>item.name===source)?.type;
        const compatible = sourceType===row.type || previous && sourceType!==undefined &&
          (row.type===6 || sourceType===4 && row.type===3);
        need(same(definition,priorDefinition) && (!previous || source===previous)
          && (!source || compatible),
        'Synchronization changed an existing output definition or link');
        existing.delete(row.name);
      } else {
        need(row.group==='' && row.origin===0 && row.required===false &&
          before.sources.some(item=>item.name===row.source && item.type===row.type),
        'Synchronization added an output without a compatible source');
      }
    }
    const linkedSources = new Set(before.rows.map(row=>row.source));
    const obsolete = row=>row.origin===0 && row.derived===false && row.required===false && row.group==='' &&
      (!row.source || row.broken===true && !before.sources.some(source=>source.name===row.source)) &&
      !before.sources.some(source=>!linkedSources.has(source.name) &&
        source.type===row.type && source.name.toUpperCase()===row.name.toUpperCase());
    need([...existing.values()].every(obsolete) && before.autosync===after.autosync,
      'Synchronization removed a protected output or changed its mode');
    return;
  }
  need(same(withoutTarget(before.rows),withoutTarget(after.rows)),'Another output row changed');
  if (change==='remove') {
    need(!target && after.autosync===false,'The output deletion or autosync was not verified');
  } else if (change==='exclude') {
    need(target?.group==='Исключенные' && target.source===null && target.origin===0 &&
      target.type===old.type && target.label===old.label && before.autosync===after.autosync,
    'The requested output is not in the excluded group');
  } else {
    need(target?.group==='' && target.origin===0 && target.required===false && target.type===old.type &&
      before.sources.some(item=>item.name===target.source && item.name.toUpperCase()===old.name.toUpperCase()
        && item.type===old.type) && (before.autosync || !after.autosync),'The requested output did not return from its source');
  }
}
