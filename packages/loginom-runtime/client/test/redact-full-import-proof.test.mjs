import test from 'node:test';
import assert from 'node:assert/strict';
import {createRedactor} from '../lib/redact.mjs';

// D48b: a source switch whose full-row count was not verified carries a proof with message and an object source. The
// journal redacts an output already redacted once (null-prototype objects); the native-error tag check converted that
// source object to a string, redaction failed and the switch ended AMBIGUOUS with no release proof.
test('D48b a redacted unverified full import proof redacts again unchanged',()=>{
 const proof={full_import_verification:{status:'not_verified',message:'N не сверено',reason:'Trusted exact scan receipt is absent',
  profile_id:'budget',actual_records:4,source:{kind:'verified_delivery',bytes:67,sha256:'a'.repeat(64)}}};
 const options={preserveJsonText:true,omitWorkspaceUiText:true,sanitizeNativeErrors:true};
 const once=createRedactor().redact(proof,options);
 assert.notEqual(once.type,'redaction_failure');
 assert.equal(Object.getPrototypeOf(once.full_import_verification.source),null);
 const twice=createRedactor().redact(once,options);
 assert.notEqual(twice.type,'redaction_failure');
 assert.deepEqual(JSON.parse(JSON.stringify(twice)),JSON.parse(JSON.stringify(once)));
 assert.equal(twice.full_import_verification.message,'N не сверено');
 // A tagged native error is still recognized by its string source.
 const native={error:{code:'NODE_APPLY_STOPPED',message:'Порт не настроен',source:'loginom_post_launch_error_toast'}};
 const cleaned=createRedactor().redact(createRedactor().redact(native,options),options);
 assert.notEqual(cleaned.type,'redaction_failure');assert.equal(typeof cleaned.error.message,'string');
});
