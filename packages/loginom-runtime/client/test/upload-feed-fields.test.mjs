import test from 'node:test';
import assert from 'node:assert/strict';
import {withUploadFeedFields} from '../lib/loginom-feed-metadata.mjs';

const destination=`/user/data/${'a'.repeat(64)}-0-sales_2025.csv`;
const proof={status:'SUCCEEDED',upload_operation_id:'transfer:upload',destination,source_name:'sales#2025.csv',
 upload_completion_verified:true,cleanup_complete:true};
const delivery=output=>({structuredContent:{state:'settled',status:'SUCCEEDED',output}});
const fields={upload:{operationId:'transfer:upload',name:'sales#2025.csv',folder:'/user/data',destination}};

test('a verified transfer contributes the same feed fields on start, status and resume',()=>{
 for(const name of ['dock_artifact_deliver','dock_artifact_delivery_status','dock_artifact_delivery_resume']){
  const reply={...delivery(proof),_meta:{other:'retained',loginomFields:{kind:'read',verificationStale:false}}};
  const result=withUploadFeedFields(name,reply);
  assert.deepEqual(result,{...reply,_meta:{other:'retained',loginomFields:{kind:'read',verificationStale:false,...fields}}});
 }
});

test('a bad or unverified delivery never contributes an upload fact',()=>{
 for(const reply of [
  {structuredContent:{state:'running',status:'SUCCEEDED',output:proof}},
  delivery({...proof,upload_completion_verified:false}),
  delivery({...proof,cleanup_complete:false}),
  delivery({...proof,reused:true}),
  delivery({...proof,destination:'/user/'+'я'.repeat(5000)}),
  {content:[{type:'text',text:JSON.stringify(delivery(proof).structuredContent)}]},
 ])assert.equal(withUploadFeedFields('dock_artifact_delivery_status',reply),reply);
});

test('a local package supplies structured transfer facts even when the response text was refused',()=>{
 const reply={isError:true,content:[{type:'text',text:'USER_RESPONSE_BUDGET'}],
  structuredContent:{local_package_upload:{...proof,destination:'/user/Демо.lgp',source_name:'Демо.lgp'}}};
 assert.deepEqual(withUploadFeedFields('dock_prepare',reply),{
  ...reply,_meta:{loginomFields:{upload:{
   operationId:'transfer:upload',name:'Демо.lgp',folder:'/user',destination:'/user/Демо.lgp',
  }}},
 });
});

test('a budget refusal identifies response delivery without erasing a confirmed transfer',()=>{
 const reply={...delivery(proof),isError:true};
 reply.structuredContent.result_delivery='refused';
 assert.deepEqual(withUploadFeedFields('dock_artifact_delivery_status',reply)._meta.loginomFields.upload,{
  ...fields.upload,issue:'response_budget',
 });
});
