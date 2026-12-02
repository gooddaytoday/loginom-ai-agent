import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {createRedactor} from '../lib/redact.mjs';
import {baseCoverage} from './support/native-error-base-coverage.mjs';
import {nativeErrorKnownValue,nativeErrorRedactionCases,nativeErrorRedactionClasses,
  nativeFieldBoundaryCases,nativeIntervalRegressionCases,nativeJsonAuthFirstCase,nativeJsonAuthLastCase,nativeJsonKeyRegressionNames,
  nativeProtectedTailCases,nativeRedactionRegressionCases} from './support/native-error-redaction-cases.mjs';

const snapshotPath = new URL('./support/native-error-redaction-baseline.json',import.meta.url);
const exactProbes = nativeErrorRedactionCases.flatMap(([label,message,,secrets = message.match(/qz7\w+/g)]) =>
  secrets ? [{label,message,secrets}] : []);
const driverAddresses = ['', 'Server=tcp:fixture.test,1433;', 'Host=one.test:5432,two.test:6432;', 'Host=[2001:db8::17]:5432;'];
const driverKeys = ['PWD:', 'pwd: ', 'PWD=', 'Password='];
const compositeProbes = driverAddresses.flatMap(address => driverKeys.flatMap(key =>
  ['qz7left:middle@fixture.test qz7right','"qz7left:middle@fixture.test qz7right"','{qz7left:middle@fixture.test qz7right}']
    .map((value,index) => ({label:`driver combination ${address}${key} (${index})`,
      message:address+key+value+';UID=reader', secrets:['qz7left','qz7right']}))));
const fieldValue = 'qz9syntheticvalue';
function keyProbes(key) {
  const json = JSON.stringify({[key]:fieldValue,status:403});
  return [
    ['assignment',key+'='+fieldValue],
    ['diagnostic',key+': '+fieldValue],
    ['JSON',json],
    ['escaped JSON',JSON.stringify(json).slice(1,-1)],
    ['query','?'+encodeURIComponent(key)+'='+fieldValue+'&keep=ok'],
    ['long option','--'+key+'='+fieldValue],
    ['CRLF before separator',key+'\r\n: '+fieldValue],
    ['non-ASCII JSON prefix',JSON.stringify({['clé-'+key]:fieldValue,status:403})],
    ['control before key','é\u0000'+key+'='+fieldValue],
  ].map(([form,message])=>({label:form+' key '+key,message,secrets:[fieldValue]}));
}
const makeProbes = names => [...Object.values(nativeErrorRedactionClasses).flat(),...exactProbes,...compositeProbes,
  ...[...nativeFieldBoundaryCases,...nativeProtectedTailCases,...nativeIntervalRegressionCases]
    .map(([label,message,secrets,keep])=>({label,message,secrets,keep})),
  ...[...new Set([...nativeJsonKeyRegressionNames,...names])].flatMap(keyProbes)]
  .map(({label,message,secrets,keep})=>({label,message,secrets:secrets.filter(secret=>message.includes(secret)),
    keep:typeof keep === 'string' ? keep : undefined}));
const corpusHash = probes => createHash('sha256').update(JSON.stringify(probes)).digest('hex');
const leaked = (probe,result) => probe.secrets.filter(secret=>result.includes(secret));

function baseKeyNames(source,redact) {
  // Extract literal names and suffix atoms, including optional separators and
  // multiword labels. The base redactor decides which candidates are keys.
  const patterns = /String\.raw\x60([^\x60]+)\x60|\/((?:\\.|\[[^\]\r\n]*\]|[^/[\r\n\\])+)\/[dgimsuvy]*(?=[,;).\]\s])/g;
  const rules = Array.from(source.matchAll(patterns),([,raw,literal])=>raw??literal).join('\n')
    .replace(/\[(?:_-|-_)\]\?/g,'\0').replace(/\\(?:[pP]\{\w+\}|.)/gu,' ');
  const atoms = rules.match(/\p{L}[\p{L}\p{N}_-]*(?:\0[\p{L}\p{N}_-]+)*/gu) ?? [];
  const phrases = rules.match(/(?<=[|()])\p{L}+(?: \p{L}+)+(?=[|()])/gu) ?? [];
  const candidates = new Set();
  for (const atom of new Set([...atoms,...phrases])) {
    for (const separator of atom.includes('\0') ? ['','_','-'] : ['']) {
      const name = atom.replaceAll('\0',separator).toLowerCase();
      candidates.add(name);
      candidates.add(name.toUpperCase());
      if (!/^[a-z][a-z0-9_-]*$/.test(name)) continue;
      const suffix = name[0].toUpperCase()+name.slice(1);
      for (const candidate of ['a'+suffix,'fixture'+suffix,'qz9_'+name,'qz9-'+name,
        'qz9_'+name+'_sample','qz9-'+name+'-sample']) candidates.add(candidate);
    }
  }
  // Relational diagnostics are explicitly required to stay visible.
  return [...candidates].filter(name=>!/^(?:primary|foreign)[_-]?key$/i.test(name) &&
    keyProbes(name).some(probe=>!leaked(probe,redact(probe.message)).length)).sort();
}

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
  const names = baseKeyNames(source,redact);
  const probes = makeProbes(names);
  const protectedProbes = Buffer.from(probes.map(probe=>Number(probe.secrets.length>0 && !leaked(probe,redact(probe.message)).length)));
  const trace = await baseCoverage(source,nativeErrorKnownValue);
  const coverage = Buffer.concat(probes.map(({message,keep}) => {
    const bitmap = trace(message);
    if (keep) {
      // The review explicitly keeps the ordinary column label and identifier.
      // All following positions, including the neighbor, still use the base.
      const start = message.indexOf(keep);
      assert.ok(start >= 0);
      bitmap.fill(0,start,start + keep.length);
    }
    return bitmap;
  }));
  const snapshot = {base,names,corpusSha256:corpusHash(probes),protected:deflateRawSync(protectedProbes).toString('base64'),
    coverage:deflateRawSync(coverage).toString('base64')};
  process.stdout.write(JSON.stringify(snapshot,null,2)+'\n');
} else {
  test('native diagnostics retain all protection provided by the migration base',()=>{
    const snapshot = JSON.parse(readFileSync(snapshotPath,'utf8'));
    const probes = makeProbes(snapshot.names);
    assert.equal(snapshot.corpusSha256,corpusHash(probes),'Regenerate the oracle from the base when the probe corpus changes');
    const protectedProbes = inflateRawSync(Buffer.from(snapshot.protected,'base64'));
    assert.equal(protectedProbes.length,probes.length);
    const requiredLabels = [...[...nativeRedactionRegressionCases,...nativeFieldBoundaryCases,...nativeProtectedTailCases,
      ...nativeIntervalRegressionCases].map(([label])=>label),
      ...nativeJsonKeyRegressionNames.map(name=>'JSON key '+name)];
    for (const label of requiredLabels) {
      assert.equal(protectedProbes[probes.findIndex(probe=>probe.label===label)],1,`Baseline must cover ${label}`);
    }
    const {nativeText: redact, nativeIntervals} = createRedactor([nativeErrorKnownValue]);
    const failures = probes.flatMap((probe,index)=>{
      if (!protectedProbes[index]) return [];
      const secrets = leaked(probe,redact(probe.message));
      return secrets.length ? [{label:probe.label,leaked:secrets}] : [];
    });
    const count = protectedProbes.reduce((sum,value)=>sum+value,0);
    assert.deepEqual(failures.slice(0,8),[],`${failures.length} of ${count} probes protected by ${snapshot.base} leaked`);

    const coverage = inflateRawSync(Buffer.from(snapshot.coverage,'base64'));
    let offset = 0, uncovered = 0;
    const gaps = [];
    for (const {label,message} of probes) {
      const actual = Buffer.alloc(message.length);
      for (const {start,end} of nativeIntervals(message)) {
        assert.ok(start >= 0 && start <= end && end <= message.length);
        actual.fill(1,start,end);
      }
      for (let index = 0; index < message.length; index++) {
        if (coverage[offset + index] && !actual[index]) {
          uncovered++;
          if (gaps.length < 8) gaps.push({label,index});
        }
      }
      offset += message.length;
    }
    assert.equal(offset,coverage.length);
    assert.deepEqual(gaps,[],uncovered+' base-masked source positions became visible');
  });

  test('compact JSON keeps the base mask and adds auth coverage in either field order',()=>{
    const {nativeIntervals} = createRedactor();
    const ranges = message => nativeIntervals(message).map(({start,end})=>[start,end]);
    const [,authLast,,visible] = nativeJsonAuthLastCase;
    const [,authFirst] = nativeJsonAuthFirstCase;
    // Outside the visible identifier pair, the base masks from that pair through the closing brace.
    assert.deepEqual(ranges(authLast),[[authLast.indexOf(visible) + visible.length,authLast.length]]);
    assert.deepEqual(ranges(authFirst),[[authFirst.indexOf(':') + 1,authFirst.indexOf(',')],[authFirst.length - 1,authFirst.length]]);
  });

  test('compact JSON masks the closing brace outside a nested relational object',()=>{
    const message = JSON.stringify({auth:'qz7intervalauth',meta:{PrimaryKey:'ID'}});
    const ranges = createRedactor().nativeIntervals(message).map(({start,end})=>[start,end]);
    assert.deepEqual(ranges,[[8,25],[52,53]]);
  });
}
