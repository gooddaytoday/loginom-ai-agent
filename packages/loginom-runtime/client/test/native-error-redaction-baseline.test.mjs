import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {createRedactor} from '../lib/redact.mjs';
import {nativeErrorKnownValue,nativeErrorRedactionCases,nativeErrorRedactionClasses,
  nativeRedactionRegressionCases} from './support/native-error-redaction-cases.mjs';

const snapshotPath = new URL('./support/native-error-redaction-baseline.json',import.meta.url);
const exactProbes = nativeErrorRedactionCases.flatMap(([label,message,,secrets = message.match(/qz7\w+/g)]) =>
  secrets ? [{label,message,secrets}] : []);
const driverAddresses = ['', 'Server=tcp:fixture.test,1433;', 'Host=one.test:5432,two.test:6432;', 'Host=[2001:db8::17]:5432;'];
const driverKeys = ['PWD:', 'pwd: ', 'PWD=', 'Password='];
const compositeProbes = driverAddresses.flatMap(address => driverKeys.flatMap(key =>
  ['qz7left:middle@fixture.test qz7right','"qz7left:middle@fixture.test qz7right"','{qz7left:middle@fixture.test qz7right}']
    .map((value,index) => ({label:`driver combination ${address}${key} (${index})`,
      message:address+key+value+';UID=reader', secrets:['qz7left','qz7right']}))));
const probes = [...Object.values(nativeErrorRedactionClasses).flat(),...exactProbes,...compositeProbes]
  .map(({label,message,secrets})=>({label,message,secrets:secrets.filter(secret=>message.includes(secret))}));
const corpusSha256 = createHash('sha256').update(JSON.stringify(probes)).digest('hex');
const leaked = (probe,result) => probe.secrets.filter(secret=>result.includes(secret));

// From client/, use node test/native-error-redaction-baseline.test.mjs --snapshot <base-commit>
// to print the replacement fixture. Ordinary runs work from a shallow checkout.
if (process.argv[2] === '--snapshot') {
  const revision = process.argv[3] ?? '';
  assert.match(revision,/^[a-f0-9]{7,40}$/i);
  const git = (...args) => execFileSync('git',args,{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  const base = git('rev-parse','--verify',revision+'^{commit}').trim();
  const source = git('show',base+':packages/loginom-runtime/client/lib/redact.mjs');
  const upstream = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
  const redact = upstream.createRedactor([nativeErrorKnownValue]).nativeText;
  const protectedProbes = Buffer.from(probes.map(probe=>Number(probe.secrets.length>0 && !leaked(probe,redact(probe.message)).length)));
  const snapshot = {base,corpusSha256,protected: deflateRawSync(protectedProbes).toString('base64')};
  process.stdout.write(JSON.stringify(snapshot,null,2)+'\n');
} else {
  test('native diagnostics retain all protection provided by the migration base',()=>{
    const snapshot = JSON.parse(readFileSync(snapshotPath,'utf8'));
    assert.equal(snapshot.corpusSha256,corpusSha256,'Regenerate the oracle from the base when the probe corpus changes');
    const protectedProbes = inflateRawSync(Buffer.from(snapshot.protected,'base64'));
    assert.equal(protectedProbes.length,probes.length);
    for (const [label] of nativeRedactionRegressionCases) {
      assert.equal(protectedProbes[probes.findIndex(probe=>probe.label===label)],1,`Baseline must cover ${label}`);
    }
    const redact = createRedactor([nativeErrorKnownValue]).nativeText;
    const failures = probes.flatMap((probe,index)=>{
      if (!protectedProbes[index]) return [];
      const secrets = leaked(probe,redact(probe.message));
      return secrets.length ? [{label:probe.label,leaked:secrets}] : [];
    });
    const count = protectedProbes.reduce((sum,value)=>sum+value,0);
    assert.deepEqual(failures.slice(0,8),[],`${failures.length} of ${count} probes protected by ${snapshot.base} leaked`);
  });
}
