import assert from 'node:assert/strict';
import {columnlessNotices} from '../../lib/mapping-coverage.mjs';
import {resolveConfiguredOutputMapping} from '../../lib/port-mapping-procedure.mjs';

// The model sends the mapping of a notice back as it stands: on the same page it has to plan one new column and to leave the others.
export function assertNoticesAddOneColumn(readback,natives,added){
 const notices=columnlessNotices(readback);assert.equal(notices.length,natives.length,notices.join('\n'));
 notices.forEach((text,i)=>{
  const [mapping]=JSON.parse(text.slice(text.indexOf('mappings:')+9,text.lastIndexOf('. The other columns'))),native={...natives[i],mapping_wizard:mapping.direction==='input'?'TuneDataSourceMappingWizard':'DerivedDataSourceOutputSocketWizard'};
  const {fields}=resolveConfiguredOutputMapping(mapping,native.source_fields.map(f=>({...f,used:true})),native);
  assert.deepEqual(fields.filter(f=>f.current.record_id===null).map(f=>f.name),[added[i]]);
  assert.deepEqual(fields.filter(f=>f.current.record_id!==null).map(f=>[f.name,f.label,f.excluded]),native.target_fields.map(f=>[f.name,f.label,f.excluded===true]));
 });
}
