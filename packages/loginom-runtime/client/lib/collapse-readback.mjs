import {sourcesWithoutColumn} from './mapping-coverage.mjs';
const need=(v,m)=>{if(!v)throw Error('Collapse readback: '+m);};
const pick=(v,keys)=>Object.fromEntries(keys.map(k=>[k,v[k]]));
export function collapseConfigurationReadback({node,phases,operation_id}){
 const owner=c=>c?.verified===true&&['document_id','workflow_id','node_id'].every(k=>c[k]===node[k]);
 const receipt=name=>{const xs=phases.filter(p=>p.phase===name),p=xs[0];need(xs.length===1&&p.status==='verified'&&p.receipt_id===operation_id+':'+name&&p.value?.verified===true&&p.value.cleanup_complete===true,'verified '+name);return p;};
 const input=receipt('input_mapping'),configured=receipt('configure'),saved=receipt('node_finish'),mapped=receipt('output_mapping'),finished=receipt('finish');
 const c=configured.value.configuration,m=mapped.value.native_mapping,im=input.value.native_mapping;
 need(c?.verified&&c.inventory_complete&&owner(c.node_context)&&c.transposed?.length,'collapse configuration owner');
 need(configured.value.validation?.status==='accepted_by_loginom_next'&&owner(configured.value.validation.node_context),'collapse validation');
 need(saved.value.settings_applied===true&&saved.value.mode==='done'&&owner(saved.value.node_context)
  &&finished.value.settings_applied===true&&['done','execute'].includes(finished.value.mode)&&owner(finished.value.node_context),'collapse finish');
 need(m?.verified&&m.inventory_complete&&m.source_identity_verified
  &&owner(m.node_context)&&m.node_context.output_port?.port===0&&mapped.value.finish?.settings_applied===true&&owner(mapped.value.finish.node_context),'derived output owner');
 need(im?.verified&&im.inventory_complete&&owner(im.node_context)&&im.node_context.input_port?.port===0&&input.value.finish?.settings_applied===true&&owner(input.value.finish.node_context),'input owner');
 const inputFields=im.target_fields.map(f=>{const source=f.source;need(source&&im.source_fields.some(s=>s.record_id===source.record_id&&s.name===source.name),'input source');return {...pick(f,['index','name','label','type','data_kind']),source_name:source.name};});
 need(JSON.stringify(inputFields.map(f=>pick(f,['name','label','type'])))===JSON.stringify(c.input_fields.map(f=>pick(f,['name','label','type']))),'input schema differs');
 const linked=new Set();
 const output=m.target_fields.map((f,i)=>{
  const source=f.source??f.exclusion_source;
  need(f.index===i&&typeof f.excluded==='boolean'&&source
   &&m.source_fields.some(s=>JSON.stringify(s)===JSON.stringify(source))&&!linked.has(source.record_id),'derived source identity');
  linked.add(source.record_id);
  return {...pick(f,['index','name','label','type','data_kind','excluded']),source_name:source.name};
 });
 const uncovered=sourcesWithoutColumn(m,linked);need(uncovered,'derived source coverage');
 return {kind:'collapse',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:structuredClone(node),receipt_ids:[input,configured,saved,mapped,finished].map(p=>p.receipt_id),mode:'unpivot',
  information:c.information.map(f=>pick(f,['name','label','type','order'])),transposed:c.transposed.map(f=>pick(f,['name','label','type','order'])),ignore_empty:c.skip_null.value,input_mapping:{port:0,autosync:im.autosync,fields:inputFields},output_mapping:{port:0,autosync:m.autosync,fields:output,...uncovered},package_persistence_verified:false};
}
