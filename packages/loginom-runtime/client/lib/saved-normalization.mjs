// The method of a saved model belongs to the fields that were its features
// before this edit: Loginom gives a newly added feature its own default.
// Returns undefined when those fields do not share one method.
export function keptNormType(rows,before,after){
 const old=rows.filter(r=>before.includes(r.name)),kept=old.filter(r=>after.includes(r.name));
 const types=new Set((kept.length?kept:old).map(r=>r.norm_type));
 return types.size===1?[...types][0]:undefined;
}
