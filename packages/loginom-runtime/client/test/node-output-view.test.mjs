import test from 'node:test';
import assert from 'node:assert/strict';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {sampleFromReceipt} from '../lib/node-output-view.mjs';
import {decodePortCell} from '../lib/node-port-output.mjs';
import {linkedInputReceipt,loginomFeedMetadata} from '../lib/user-results.mjs';
import {LOGINOM_METADATA_MAX_BYTES,loginomMetadataBytes,withLoginomMetadata} from '../lib/loginom-feed-metadata.mjs';
import {createRedactor} from '../lib/redact.mjs';

const makeCell=value=>({type:'string',value,is_null:value===null,precision:'source_text'});
const makeReceipt=({values,rowCount=values.length,nodeId='target',executionId='doc:root:3',portGuid='result-port'}={})=>({
 id:nodeId,operation_id:nodeId,state:'settled',outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{
  node:{document_id:'doc',workflow_id:'flow',node_id:nodeId},execution:{status:'completed',execution_id:executionId},
  configuration:{status:'applied',readback:{kind:'row_filter',conditions:['confirmed']}},
  output:{ports:[{port:0,port_guid:portGuid,fresh:true,execution_id:executionId,freshness_basis:'completed_execution_port_source',
   schema:[{index:0,name:'item',label:'Item',type:'string'}],row_count:rowCount,sample:values.map(value=>[makeCell(value)]),
   sample_rows:values.length,sample_complete:values.length===rowCount}]},
 }},
});
const options={userProfile:true,tool:'dock_node_wait'};
const project=(receipt,extra={})=>loginomFeedMetadata(nodeResultReply(receipt,options),{tool:options.tool,...extra});
const readPort=receipt=>receipt.outcome.output.output.ports[0];

test('wait publishes the final model rows and explicit sample limit without changing either MCP result copy',()=>{
 const receipt=makeReceipt({values:['a','b','я'.repeat(30000)],rowCount:120});
 const reply=nodeResultReply(receipt,options),before=structuredClone(reply);
 assert.equal(reply.structuredContent.output.ports,undefined);
 const [delivered]=JSON.parse(reply.content[0].text).output.ports;
 const node=receipt.outcome.output;
 const metadata=loginomFeedMetadata(reply,{tool:options.tool,facts:{node:{ref:node.node},configuration:node.configuration}});
 assert.deepEqual(reply,before);
 const [port]=metadata.ports;
 assert.equal(port.rowCount,120);
 assert.deepEqual(port.details,{delivered:{kind:'preview'},sampleLimitation:'more_rows_not_delivered'});
 assert.deepEqual(port.preview.sample,delivered.sample);
 assert.equal(port.preview.schema[0].name,'item');
 assert.equal(metadata.outputConfiguration.kind,'confirmed');
 assert.deepEqual(metadata.outputConfiguration.readback.conditions,['confirmed']);
});

test('zero rows and NULL in read rows are distinct; zero and empty strings are not NULL',()=>{
 for(const [values,rowCount,nullColumns] of [
  [[],0,undefined],
  [[null,null],7,[0]],
  [[null,'0',''],3,undefined],
  [[],4,undefined],
 ]){
  const [port]=project(makeReceipt({values,rowCount})).ports;
  assert.equal(port.rowCount,rowCount);
  assert.deepEqual(port.details.nullColumns,nullColumns);
 }
});

test('refused model delivery never publishes hidden rows or a claim about their NULLs',()=>{
 const receipt=makeReceipt({values:[null],rowCount:5});
 readPort(receipt).schema[0].label='x'.repeat(50000);
 const reply=nodeResultReply(receipt,options);
 assert.equal(reply.isError,true);
 assert.equal(project(receipt),undefined);
});

test('expanded columns remain available when only the delivered rows exceed the budget',()=>{
 const receipt=makeReceipt({values:['x'.repeat(20000)],rowCount:1});
 const metadata=project(receipt);
 const [port]=metadata.ports;
 assert.equal(metadata.outputConfiguration.kind,'confirmed');
 assert.deepEqual(port.details.delivered,{kind:'unavailable',reason:'projection_limit'});
 assert.deepEqual(JSON.parse(JSON.stringify(port.details.columns)),readPort(receipt).schema);
 assert.ok(Buffer.byteLength(JSON.stringify(metadata))<=16384);
});

test('detail stores one copy of all delivered rows when they fit without the ten-row preview',()=>{
 const values=Array.from({length:11},(_,index)=>'row '+index+'я'.repeat(464));
 const receipt=makeReceipt({values});
 const [delivered]=JSON.parse(nodeResultReply(receipt,options).content[0].text).output.ports;
 assert.equal(delivered.sample.length,11);
 const reply=nodeResultReply(receipt,options);
 const {outputConfiguration,...projection}=project(receipt);
 const step={outcome:'completed',retryAvailable:false,persistence:'step_unsaved',save:null};
 const withStep=withLoginomMetadata(reply,{operationId:projection.operationId,state:'settled',step,verificationStale:true});
 const metadata=withLoginomMetadata(withStep,{receipt:projection,outputConfiguration})._meta.loginom;
 const [port]=metadata.ports;
 assert.ok(!port.preview);
 assert.deepEqual(port.details.delivered,{kind:'rows',rows:delivered.sample});
 assert.equal(port.details.columns[0].name,'item');
 assert.deepEqual(metadata.step,step);
 assert.equal(metadata.verificationStale,true);
 assert.equal(metadata.outputConfiguration.kind,'confirmed');
 assert.ok(loginomMetadataBytes(metadata)<=LOGINOM_METADATA_MAX_BYTES);
});

test('all 30 delivered rows fit beside both port summaries and the application verification receipt',()=>{
 const first=makeReceipt({values:Array.from({length:30},(_,index)=>'a'+index+'я'.repeat(165))});
 const second=makeReceipt({portGuid:'second',values:Array.from({length:30},(_,index)=>'b'+index+'я'.repeat(165))});
 first.outcome.output.output.ports.push({...readPort(second),port:1});
 const reply=nodeResultReply(first,options);
 const [delivered]=JSON.parse(reply.content[0].text).output.ports;
 assert.equal(delivered.sample.length,30);
 const node=first.outcome.output.node,executionId=readPort(first).execution_id;
 const executionWindow={runtimeId:'runtime',documentId:node.document_id,startSequence:1,confirmedSequence:2};
 const metadata=withLoginomMetadata(reply,{receipt:project(first,{facts:{
  node:{ref:node},launchedExecutionId:executionId,executionWindow,
 }})})._meta.loginom;
 const [main,other]=metadata.ports;
 assert.deepEqual(main.details.delivered,{kind:'rows',rows:delivered.sample});
 assert.equal(main.preview,undefined);
 assert.equal(other.guid,'second');
 assert.equal(other.rowCount,30);
 assert.deepEqual(other.details.delivered,{kind:'unavailable',reason:'projection_limit'});
 assert.deepEqual(metadata.receiptWindow,executionWindow);
 assert.deepEqual(metadata.evidence.map(fact=>fact.kind),['executed','tableRead','tableRead']);
 assert.ok(loginomMetadataBytes(metadata)<=LOGINOM_METADATA_MAX_BYTES);
});

test('the shared budget never presents a shortened or dropped table as the original delivered rows',()=>{
 const manualEdits={edits:[{kind:'node_renamed',guid:'node',from:'Item',to:'я'.repeat(1800)}],omitted:0};
 const savedPackageGraph={saveOperationId:'save',packagePath:'я'.repeat(3200),status:'unavailable'};
 for(const length of [8,11]){
  const receipt=project(makeReceipt({values:Array.from({length},(_,index)=>index+'я'.repeat(464))}));
  assert.equal(receipt.ports[0].details.delivered.kind,length===8?'preview':'rows');
  const reply=withLoginomMetadata({content:[]},{receipt});
  const {_meta:{loginom}}=withLoginomMetadata(reply,{manualEdits,savedPackageGraph});
  assert.deepEqual(loginom.manualEdits,manualEdits);
  assert.deepEqual(loginom.savedPackageGraph,savedPackageGraph);
  assert.equal(loginom.ports[0].rowCount,length);
  assert.deepEqual(loginom.ports[0].details.delivered,{kind:'unavailable',reason:'projection_limit'});
  assert.ok(loginomMetadataBytes(loginom)<=LOGINOM_METADATA_MAX_BYTES);
 }
});

test('expanded rows and the stored preview share credential masking without changing NULL',()=>{
 for(const name of ['password','cookie','accessKey','API.Key','Ключ','Секретный ключ','REFRESHTOKEN','CLIENTSECRET','CLIENTSECRETVALUE','DBPASSWORD','OAUTH2TOKEN']){
  const receipt=makeReceipt({values:['opaque value',null]});
  const port=readPort(receipt);
  port.schema[0].name=name;
  const metadata=project(receipt);
  assert.deepEqual(metadata.ports[0].details.delivered,{kind:'unavailable',reason:'rows_redacted'},name);
  const preview=metadata.ports[0].preview.sample;
  const expanded=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output:port},createRedactor());
  assert.equal(preview[0][0].value,'[redacted]');
  assert.equal(preview[1][0].is_null,true);
  assert.deepEqual(preview.map(row=>row[0].value),expanded.rows.map(row=>row[0].value));
  assert.ok(!JSON.stringify(metadata).includes('opaque value'));
 }
});

test('ordinary personnel columns retain every delivered cell and the live sample',()=>{
 const receipt=makeReceipt({values:['staff member']});
 const port=readPort(receipt);
 port.schema[0].name='SECRETARY';
 port.schema[0].label='Executive Secretary';
 port.schema.push({index:1,name:'DEPARTMENT',type:'string'});
 port.sample[0].push(makeCell('Operations'));
 const projected=project(receipt).ports[0];
 assert.deepEqual(projected.details.delivered,{kind:'preview'});
 assert.deepEqual(projected.preview.sample,port.sample);
 const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output:port},createRedactor());
 assert.deepEqual(JSON.parse(JSON.stringify(sample)),{rows:port.sample});
});

test('a plain URL and an integer counter keep every delivered row; credentials in text stay masked',()=>{
 const integer=value=>({type:'integer',is_null:false,value,representation:'decimal_integer',precision:'exact_integer'});
 for(const [name,type,value,label=name] of [['SITE_URL','string',makeCell('https://example.com')],
  ['TOKEN_COUNT','integer',integer('42'),'Токены'],['Количество токенов','integer',integer('7')],
  ...['TOKEN_TTL','PASSWORD_ATTEMPTS','TOKENCOUNT'].map(name=>[name,'integer',integer('3')]),
  ['PASSWORD_LENGTH','real',{...integer('12'),type:'real'}],
  ...['Ключ клиента','Ключ заказа','tokenizer','SECRETARY','DEPARTMENT'].map(name=>[name,'string',makeCell('visible')])]){
  const receipt=makeReceipt({values:['visible']});
  const port=readPort(receipt);
  port.schema=[{index:0,name,label,type}];
  port.sample=[[value]];
  const projected=project(receipt).ports[0];
  assert.deepEqual(projected.details.delivered,{kind:'preview'},name);
  assert.deepEqual(projected.preview.sample,port.sample,name);
  const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output:port},createRedactor());
  assert.deepEqual(JSON.parse(JSON.stringify(sample)),{rows:port.sample},name);
 }
 for(const [name,type,value,masked] of [
  ['SITE_URL','string','https://person:pw@example.com/a?token=private#x','https://example.com/a?token=%5Bredacted%5D#x'],
  ['SITE_URL','string','https://example.com/#token=private','https://example.com/#[redacted]'],
  ['TOKEN','string','opaque value','[redacted]'],['TOKEN_COUNT','string','opaque value','[redacted]'],
  ['OTP_TOKEN','variant','opaque value','[redacted]'],
 ]){
  const receipt=makeReceipt({values:[value]});
  const port=readPort(receipt);
  port.schema=[{index:0,name,label:name,type}];
  const metadata=project(receipt);
  assert.deepEqual(metadata.ports[0].details.delivered,{kind:'unavailable',reason:'rows_redacted'},value);
  assert.equal(metadata.ports[0].preview.sample[0][0].value,masked);
  const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output:port},createRedactor());
  assert.equal(sample.rows[0][0].value,masked);
  assert.ok(!JSON.stringify(metadata).includes('private')&&!JSON.stringify(metadata).includes('opaque'));
 }
});

test('JSON text and a numeric variant subtype keep delivered rows; redaction, not reserialization, hides a row',()=>{
 const variant=(cell_type,value)=>({type:'variant',cell_type,is_null:false,value,precision:'exact_native'});
 const view=({name,type,cell,knownSecrets=[]})=>{
  const receipt=makeReceipt({values:['visible']});
  const port=readPort(receipt);
  port.schema=[{index:0,name,label:name,type}];
  port.sample=[[cell]];
  const metadata=project(receipt,{knownSecrets});
  const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output:port},createRedactor(knownSecrets));
  return {port,metadata,details:metadata.ports[0].details,preview:metadata.ports[0].preview.sample,sample:JSON.parse(JSON.stringify(sample.rows))};
 };
 for(const [name,type,cell] of [['payload','string',makeCell('{"text":"\\u0410"}')],['payload','string',makeCell('{"path":"a\\/b"}')],
  ['payload','string',makeCell('[1.50, {"url":"https://example.com"}]')],['TOKEN_COUNT','variant',variant('integer','42')]]){
  const result=view({name,type,cell});
  assert.deepEqual(result.details.delivered,{kind:'preview'},cell.value);
  assert.deepEqual(result.preview,result.port.sample,cell.value);
  assert.deepEqual(result.sample,result.port.sample,cell.value);
 }
 for(const [name,type,cell,masked,knownSecrets] of [
  ['payload','string',makeCell('{"password":"opaque"}'),'{"password":"[redacted]"}'],
  ['payload','string',makeCell('{"note":"private-known-1","note":"ok"}'),'{"note":"ok"}',['private-known-1']],
  ['TOKEN_COUNT','variant',variant('string','opaque'),'[redacted]'],
 ]){
  const result=view({name,type,cell,knownSecrets});
  assert.deepEqual(result.details.delivered,{kind:'unavailable',reason:'rows_redacted'},cell.value);
  assert.equal(result.preview[0][0].value,masked);
  assert.equal(result.sample[0][0].value,masked);
  assert.ok(!JSON.stringify(result.metadata).includes('opaque')&&!JSON.stringify(result.metadata).includes('private-known'));
 }
});

test('rereading rejects reordered columns rather than pairing values with old headers',()=>{
 const port=readPort(makeReceipt({values:['left']}));
 port.schema.push({index:1,name:'second',label:'Second',type:'string'});
 port.sample[0].push(makeCell('right'));
 const output={...port,schema:[...port.schema].reverse().map((column,index)=>({...column,index})),sample:[[...port.sample[0]].reverse()]};
 assert.equal(sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},createRedactor()),null);
 assert.deepEqual(JSON.parse(JSON.stringify(sampleFromReceipt(port,{verified:true,cleanup_complete:true,output:port},createRedactor()).rows)),port.sample);
});

test('before and after uses the confirmed linked input, not a neighbouring receipt',()=>{
 const target=makeReceipt({values:['result'],rowCount:3});
 const source=makeReceipt({values:[],rowCount:12,nodeId:'linked',executionId:'doc:root:1',portGuid:'input-source-port'});
 const unrelated=makeReceipt({values:[],rowCount:90,nodeId:'neighbour',executionId:'doc:root:2',portGuid:'neighbour-port'});
 const input={nodeId:'linked',portGuid:'input-source-port',inputPortGuid:'input-port',linkGuid:'link',executionId:'doc:root:1'};
 const resolve=(receipts,observed=input)=>()=>receipts.map(receipt=>linkedInputReceipt(observed,receipt,target.outcome.output.node,input)).find(Boolean);
 const getSignal=receipts=>project(target,{inputReceipt:resolve(receipts)}).ports[0].details.input;
 assert.deepEqual(getSignal([unrelated,source]),{operationId:'linked',executionId:input.executionId,portGuid:input.portGuid});
 assert.equal(project(source).ports[0].rowCount,12);
 assert.equal(project(target).ports[0].rowCount,3);
 readPort(source).port_guid='changed-port';
 assert.equal(getSignal([unrelated,source]),undefined);
 for(const change of [{portGuid:'changed-port'},{inputPortGuid:'different-input'},{linkGuid:'replacement-link'}]){
  const observed={...input,...change};
  readPort(source).port_guid=observed.portGuid;
  assert.equal(project(target,{inputReceipt:resolve([source],observed)}).ports[0].details.input,undefined);
 }
});

test('expanded read uses only the same execution, port, schema and confirmed cleanup',()=>{
 const port=readPort(makeReceipt({values:['a'],rowCount:107}));
 const output={...port,sample:Array.from({length:100},()=>[makeCell('fresh-data')])};
 const evidence={verified:true,cleanup_complete:true,output};
 const redactor=createRedactor(['fresh-data']);
 assert.deepEqual(JSON.parse(JSON.stringify(sampleFromReceipt(port,evidence,redactor))),{
  rows:Array.from({length:100},()=>[makeCell('[redacted]')]),
 });
 assert.equal(sampleFromReceipt(port,{...evidence,cleanup_complete:false},redactor),null);
 for(const changed of [{execution_id:'other'},{port_guid:'other'},{row_count:108},{schema:[{...port.schema[0],name:'other'}]}])
  assert.equal(sampleFromReceipt(port,{...evidence,output:{...output,...changed}},redactor),null);
 const large=Array.from({length:100},()=>[makeCell('x'.repeat(900))]);
 const bounded=sampleFromReceipt(port,{...evidence,output:{...output,sample:large}},redactor);
 assert.equal(bounded.limitation,'preview_limit');
 assert.ok(bounded.rows.length>0&&bounded.rows.length<100);
 assert.deepEqual(JSON.parse(JSON.stringify(bounded.rows)),large.slice(0,bounded.rows.length));
});

test('fresh sample masks known secrets in JSON field names beyond the stored preview',()=>{
 const firstSecret='synthetic-field-one';
 const secondSecret='synthetic-field-two';
 const preview=Array(10).fill('{"text":"\\u0410"}');
 const port=readPort(makeReceipt({values:preview,rowCount:12}));
 const rows=[...port.sample,
  [makeCell(JSON.stringify({nested:[{[`prefix-${firstSecret}`]:'first',safe:'visible'}]}))],
  [makeCell(JSON.stringify({[firstSecret]:'first',[secondSecret]:'second','[redacted]':'ordinary'}))],
 ];
 const output={...port,sample:rows,sample_rows:rows.length,sample_complete:true};
 const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},createRedactor([firstSecret,secondSecret]));
 assert.equal(sample.rows.length,12);
 assert.deepEqual(sample.rows.slice(0,10).map(row=>row[0].value),preview);
 assert.deepEqual(JSON.parse(sample.rows[10][0].value),{nested:[{'prefix-[redacted]':'first',safe:'visible'}]});
 const collision=JSON.parse(sample.rows[11][0].value);
 assert.ok(Object.keys(collision).every(key=>!key.includes(firstSecret)&&!key.includes(secondSecret)));
 assert.equal(collision['[redacted]'],'ordinary');
 assert.deepEqual(Object.values(collision).sort(),['first','ordinary','second']);
});

test('a learned secret matching a cell field keeps the fresh sample and the next sample readable',()=>{
 const values=Array(10).fill('preview');
 const port=readPort(makeReceipt({values,rowCount:11}));
 const extra=makeCell('{"password":"type","token":"value","secret":"string","note":"safe","type-label":"visible"}');
 const output={...port,sample:[...port.sample,[extra]],sample_rows:11,sample_complete:true};
 const redactor=createRedactor();
 const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},redactor);
 const next=readPort(makeReceipt({values:['next',null]}));
 const later=sampleFromReceipt(next,{verified:true,cleanup_complete:true,output:next},redactor);
 assert.deepEqual(sample.rows.map(row=>row[0].type),Array(11).fill('string'));
 assert.deepEqual(JSON.parse(sample.rows[10][0].value),{
  password:'[redacted]',token:'[redacted]',secret:'[redacted]',note:'safe','[redacted]-label':'visible',
 });
 assert.deepEqual(JSON.parse(JSON.stringify(later.rows)),next.sample);
});

test('fresh sample masks configured short secrets in JSON field names',()=>{
 const values=Array(10).fill('{"note":"unchanged"}');
 const port=readPort(makeReceipt({values,rowCount:11}));
 const known=['#','ty','qZ?','synthetic-key'];
 const extra=makeCell(JSON.stringify({
  '#':'one',nested:[{'prefix-ty':'two'},{'qZ%3F':'three'},{'synthetic-key':'long'}],note:'safe',
 }));
 const output={...port,sample:[...port.sample,[extra]],sample_rows:11,sample_complete:true};
 const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},createRedactor(known));
 assert.deepEqual(sample.rows.map(row=>row[0].type),Array(11).fill('string'));
 assert.deepEqual(sample.rows.slice(0,10).map(row=>row[0].value),values);
 assert.deepEqual(JSON.parse(sample.rows[10][0].value),{
  '[redacted]':'one',nested:[{'[redacted]':'two'},{'[redacted]':'three'},{'[redacted]':'long'}],note:'safe',
 });
});

for(const [name,secret,value,masked] of [
 ['entire cell','qZ','qZ','[redacted]'],
 ['nested JSON value','qZ?','{"note":["qZ?","qZ? suffix"]}','{"note":["[redacted]","qZ? suffix"]}'],
 ['JSON-shaped password','[]','[]','[redacted]'],
 ['URI-encoded password','#','%23','[redacted]'],
])test('fresh sample masks an exact short secret in '+name,()=>{
 const values=[null,...Array(9).fill(`before ${secret} after`)];
 const port=readPort(makeReceipt({values,rowCount:11}));
 const output={...port,sample:[...port.sample,[makeCell(value)]],sample_rows:11,sample_complete:true};
 const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},createRedactor([secret]));
 assert.equal(sample.rows.length,11);
 assert.deepEqual(sample.rows.slice(0,10),port.sample);
 assert.deepEqual(sample.rows[10],[makeCell(masked)]);
});

function numericZeros() {
 const integer=decodePortCell(0,'integer').cell;
 const real={...decodePortCell(0,'real').cell,display_text:'0'};
 const decimal={...real,type:'decimal',value:'0'};
 const variant={...integer,type:'variant',cell_type:'integer',precision:'exact_native',decimal:'0',
  native:{tag:20,encoding:'signed-int64-le',bits:64,bytes_le:'0000000000000000'}};
 return [integer,real,decimal,variant];
}

const numericColumns=cells=>cells.map((cell,index)=>({index,name:`TOKEN_COUNT_${index}`,type:cell.type}));

test('fresh sample keeps typed numeric zeros and masks the same password in text',()=>{
 const receipt=makeReceipt({values:Array(10).fill(null),rowCount:11});
 const port=readPort(receipt);
 const zeros=numericZeros();
 port.schema=[...numericColumns(zeros),{index:4,name:'text',type:'string'},{index:5,name:'json',type:'string'}];
 port.sample=port.sample.map(row=>[...zeros,...row,makeCell(null)]);
 const last=[...zeros,makeCell('0'),makeCell('{"number":0,"text":"0"}')];
 const output={...port,sample:[...port.sample,last],sample_rows:11,sample_complete:true};
 const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},createRedactor(['0']));
 assert.equal(sample.rows.length,11);
 assert.deepEqual(sample.rows.slice(0,10),port.sample);
 assert.deepEqual(sample.rows[10],[...zeros,makeCell('[redacted]'),makeCell('{"number":0,"text":"[redacted]"}')]);
});

test('delivered numeric rows stay available when their values match the password',()=>{
 const receipt=makeReceipt({values:Array(11).fill(null)});
 const port=readPort(receipt);
 const zeros=numericZeros();
 port.schema=numericColumns(zeros);
 port.sample=port.sample.map(()=>zeros);
 const reply=nodeResultReply(receipt,options);
 const [{sample:delivered}]=JSON.parse(reply.content[0].text).output.ports;
 const [projected]=loginomFeedMetadata(reply,{tool:options.tool,knownSecrets:['0']}).ports;
 assert.deepEqual(projected.details.delivered,{kind:'rows',rows:delivered});
});

for(const [name,value] of [['quoted','"0"'],['Unicode-escaped','"\\u0030"']]) {
 test(`fresh sample and stored preview mask a short password in a ${name} JSON string`,()=>{
  const knownSecrets=['0'];
  const ordinary='"\\u0031"';
  const port=readPort(makeReceipt({values:Array(10).fill(ordinary),rowCount:11}));
  const output={...port,sample:[...port.sample,[makeCell(value)]],sample_rows:11,sample_complete:true};
  const sample=sampleFromReceipt(port,{verified:true,cleanup_complete:true,output},createRedactor(knownSecrets));
  const [stored]=project(makeReceipt({values:[value,ordinary]}),{knownSecrets}).ports;
  assert.equal(sample.rows.length,11);
  assert.deepEqual([sample.rows[10],stored.preview.sample[0]],[[makeCell('[redacted]')],[makeCell('[redacted]')]]);
  assert.deepEqual(sample.rows.slice(0,10),port.sample);
  assert.deepEqual(stored.preview.sample[1],[makeCell(ordinary)]);
  assert.deepEqual(stored.details.delivered,{kind:'unavailable',reason:'rows_redacted'});
 });
}
