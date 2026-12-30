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
  nativeProtectedTailCases,nativeRedactionRegressionCases,pathWidthProbes} from './support/native-error-redaction-cases.mjs';

const snapshotPath = new URL('./support/native-error-redaction-baseline.json',import.meta.url);
const exactProbes = nativeErrorRedactionCases.flatMap(([label,message,,secrets = message.match(/qz7\w+/g),visible]) =>
  secrets ? [{label,message,secrets,visible}] : []);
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
const makeProbes = names => [...Object.values(nativeErrorRedactionClasses).flat(),...exactProbes,...compositeProbes,...pathWidthProbes(),
  ...[...nativeFieldBoundaryCases,...nativeProtectedTailCases,...nativeIntervalRegressionCases]
    .map(([label,message,secrets,keep,visible])=>({label,message,secrets,keep,visible})),
  ...[...new Set([...nativeJsonKeyRegressionNames,...names])].flatMap(keyProbes)]
  .map(({label,message,secrets,keep,visible})=>({label,message,secrets:secrets.filter(secret=>message.includes(secret)),
    visible:[...(typeof keep === 'string' ? [keep] : []), ...(visible ?? [])]}));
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
  const coverage = Buffer.concat(probes.map(({message,secrets,visible}) => {
    const bitmap = trace(message);
    for (const fragment of visible) {
      // Keep the baseline at every position outside the explicit fixture exceptions.
      const [start,end] = typeof fragment === 'string'
        ? [message.indexOf(fragment),message.indexOf(fragment)+fragment.length] : fragment;
      assert.ok(start >= 0 && end <= message.length && !secrets.some(secret=>message.slice(start,end).includes(secret)));
      bitmap.fill(0,start,end);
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

  const ranges = ({nativeIntervals}, message) => nativeIntervals(message).map(({start,end})=>[start,end]);

  test('known secret case coverage is the union with existing native masks',()=>{
    const message = 'PASSWORD=qz7driver-value;UID=reader\nABcdeFG ordinary qz7driver';
    const redact = createRedactor(['password','ABCDE','cdeFG']);
    const credential = [message.indexOf('=')+1,message.indexOf(';')];
    const first = message.indexOf('ABc');
    assert.deepEqual(ranges(redact,message),[[0,8],credential,[first,first+7]]);
  });

  test('file paths consume the source separator and keep the last component when established',()=>{
    const redact = createRedactor();
    for (const [prefix, directory, leaf, after] of [
      ['Open "', 'C:\\data\\Private Folder\\', 'sales.csv', '" failed'],
      ['Open «', '/srv/Private Folder/', 'sales.csv', '» failed'],
      ['Open ', '/', 'sales.csv', ''],
      ['Open ', String.raw`\\server\share\folder`+'\\', 'sales.csv', ''],
      ['Open ', 'file:///C:/data/Private/', 'sales.csv', ''],
      ['Open ', 'file:///', 'sales.csv', ''],
    ]) {
      const message = prefix + directory + leaf + after;
      assert.deepEqual(ranges(redact,message),[[prefix.length,prefix.length + directory.length]]);
      const expected = prefix+'[путь скрыт]'+directory.at(-1)+leaf+after;
      assert.equal(redact.nativeText(message),expected);
      assert.equal(redact.nativeText(expected),expected);
    }
    assert.equal(redact.nativeText('Open file://fixture.example'),'Open [путь скрыт]');
  });

  test('native URLs keep the scheme, host and port and mask source ranges on both sides',()=>{
    const redact = createRedactor();
    for (const [scheme, userInfo, host, rest] of [
      ['https://','reader:synthetic@','report.test:8443','/private?view=full#details'],
      ['postgres://','reader@','[2001:db8::17]:5432','/private'],
      ['https://','','report.test.:8443','/private'],
      [String.raw`https:\/\/`,'','report.test',String.raw`\/private?view=full#details`],
      ['https://','','report.test','?view=full#details'],
      ['https://','','report.test','#details'],
      ['https://','','report.test',''],
    ]) {
      const prefix = 'Request "' + scheme;
      const authorityEnd = prefix.length + userInfo.length + host.length;
      const message = prefix+userInfo+host+rest+'" refused';
      const expectedRanges = [...userInfo ? [[prefix.length,prefix.length + userInfo.length]] : [],
        ...rest ? [[authorityEnd,authorityEnd + rest.length]] : []];
      assert.deepEqual(ranges(redact,message),expectedRanges);
      const expected = prefix+host+'" refused';
      assert.equal(redact.nativeText(message),expected);
      assert.equal(redact.nativeText(expected),expected);
    }
  });

  test('a simple unquoted path keeps only the filename from the base masked span',()=>{
    const redact = createRedactor();
    const prefix = 'Open ', directory = '/srv/private/';
    for (const next of [' failed with EACCES', ',EACCES', ';errno=13', '|EACCES', ': EACCES', ') failed']) {
      const nameStart = prefix.length + directory.length;
      const message = prefix+directory+'sales.csv'+next;
      assert.deepEqual(ranges(redact,message),[[prefix.length,nameStart],[nameStart+'sales.csv'.length,message.length]]);
      assert.equal(redact.nativeText(message),prefix+'[путь скрыт]/sales.csv');
    }
  });

  test('ambiguous unquoted paths keep the full base mask and quoted directories keep the basename',()=>{
    const redact = createRedactor();
    for (const directory of [String.raw`C:\Program Files (x86)\Private`,
      String.raw`C:\Data\Jane.Doe (Finance (West))\Private`,
      String.raw`C:\Data\Jane.Doe (Finance (West\Private`,
      String.raw`C:\Data\Q1 [Archive [2026]]\Private`, '/srv/Архив.Запад [Год]/private']) {
      const separator = directory.startsWith('/') ? '/' : '\\';
      const path = directory+separator+'sales.csv';
      assert.deepEqual(ranges(redact,'Open '+path),[[5,5+path.length]]);
      assert.equal(redact.nativeText('Open '+path),'Open [путь скрыт]');
      assert.equal(redact.nativeText('Open "'+path+'" failed'),'Open "[путь скрыт]'+separator+'sales.csv" failed');
    }
    assert.equal(redact.nativeText('Open /srv/private/sales.csv access/denied'),'Open [путь скрыт]');
  });

  test('a file URI protects the complete query and fragment with any filename punctuation',()=>{
    const redact = createRedactor();
    for (const [head, leaf, after] of [
      ['Open file:///srv/private','sales.csv',' failed'],
      ['Open file:///srv/private','sales(2026).csv',' failed'],
      ['Open "file:///srv/private','сводка[год].csv','" failed'],
    ]) for (const suffix of ['?view=quarterly#internal-notes','#internal-notes',
      '?token=fixture:value/subdir#internal-notes','?target=/private/inside.csv#internal-notes']) {
      const path = head+'/'+leaf;
      const message = path+suffix+after;
      const quoted = head.startsWith('Open "');
      const prefix = quoted ? 'Open "' : 'Open ';
      const expected = prefix+'[путь скрыт]/'+leaf+(quoted ? after : '');
      assert.deepEqual(ranges(redact,message),[[prefix.length,head.length+1],[path.length,quoted ? path.length+suffix.length : message.length]]);
      assert.equal(redact.nativeText(message),expected);
      assert.equal(redact.nativeText(expected),expected);
    }
    assert.equal(redact.nativeText('Open /srv/private/sales#2026.csv failed'),'Open [путь скрыт]/sales#2026.csv');
    assert.equal(redact.nativeText('Open file:///srv/private/sales%232026.csv failed'),'Open [путь скрыт]/sales%232026.csv');
  });

  test('checking for another directory component stays bounded on a long diagnostic separator',()=>{
    const redact = createRedactor();
    const message = 'Open /srv/cache' + ' '.repeat(100 * 1024) + '/sales.csv failed';
    const start = performance.now();
    assert.equal(redact.nativeText(message),'Open [путь скрыт]');
    assert.ok(performance.now()-start < 1_000);
  });

  test('a connection UID following a masked URL survives another native pass',()=>{
    const {nativeText} = createRedactor();
    const expected = 'Server=postgres://fixture.example.test ;UID=reader';
    assert.equal(nativeText('Server=postgres://fixture.example.test;UID=reader'),'Server=postgres://fixture.example.test');
    assert.equal(nativeText('Server=postgres://reader:fixture@fixture.example.test;Password=two words;UID=reader'),expected);
    assert.equal(nativeText(expected),expected);
  });

  test('mixed hex case in a percent-encoded known value cannot expose a filename',()=>{
    const redact = createRedactor(['fixture+é']);
    const prefix = 'Open file:///srv/private';
    for (const name of ['fixture%2B%C3%A9','fixture%2b%c3%a9','fixture%2b%C3%a9']) {
      const message = prefix + '/' + name;
      assert.deepEqual(ranges(redact,message),[[5,prefix.length+1],[prefix.length+1,message.length]]);
      assert.equal(redact.nativeText(message),'Open [путь скрыт]/[redacted]');
    }
    assert.equal(redact.nativeText(prefix + '/Fixture%2b%c3%a9'),'Open [путь скрыт]/[redacted]');
    assert.equal(createRedactor(['a+']).nativeText(prefix + '/a%2b'),'[сообщение скрыто]');
  });

  test('URI encoding of ordinary letters still masks the exact known value',()=>{
    const redact = createRedactor(['fixture+key','éclair','plain']);
    const prefix = 'Open file:///srv/private';
    for (const name of ['%66ixture%2Bkey','f%69xture+%6Bey','%66%69%78%74%75%72%65%2b%6b%65%79',
      '%c3%A9%63lair','p%6cain']) {
      const message = prefix+'/'+name;
      assert.deepEqual(ranges(redact,message),[[5,prefix.length+1],[prefix.length+1,message.length]]);
      assert.equal(redact.nativeText(message),'Open [путь скрыт]/[redacted]');
    }
    assert.equal(redact.nativeText(prefix+'/%46ixture%2Bkey'),'Open [путь скрыт]/[redacted]');
    assert.equal(createRedactor(['a+']).nativeText(prefix+'/%61%2b'),'[сообщение скрыто]');
  });

  test('an encoded URL tail cannot supply the host, while encoded raw userinfo can precede it',()=>{
    const redact = createRedactor();
    for (const delimiter of ['%2F','%3f','%23']) {
      const authority = 'https%3A%2F%2Ffixture.test';
      const message = authority+delimiter+'private@example.test';
      assert.deepEqual(ranges(redact,message),[[authority.length,message.length]]);
      assert.equal(redact.nativeText(message),authority);
    }
    assert.equal(redact.nativeText('https://reader:fixture%2Fkey@example.test/private'),'https://example.test');
  });

  test('filename and host visibility never displaces a known secret or a base credential mask',()=>{
    const secret = 'fixture-secret';
    const redact = createRedactor([secret]);
    const file = 'Open /private/folder/'+secret;
    assert.deepEqual(ranges(redact,file),[[5,21],[21,file.length]]);
    assert.equal(redact.nativeText(file),'Open [путь скрыт]/[redacted]');
    const url = 'Get https://user:pass@'+secret+'/private';
    assert.deepEqual(ranges(redact,url),[[12,url.length]]);
    assert.equal(redact.nativeText(url),'Get https://[redacted]');
    assert.equal(redact.nativeText(redact.nativeText(url)),'Get https://[redacted]');
    const providerKey = 'sk-' + 'syntheticvalueabcdef';
    for (const message of ['Open /private/folder/'+providerKey, 'Get https://'+providerKey+'.test/private'])
      assert.doesNotMatch(redact.nativeText(message),new RegExp(providerKey));
    const field = 'Password="/private/'+secret+'"';
    assert.deepEqual(ranges(redact,field),[[9,field.length]]);
    assert.equal(redact.nativeText(field),'Password= [redacted]');
    const short = createRedactor(['db']);
    const shortUrl = 'Get https://db/private';
    assert.deepEqual(ranges(short,shortUrl),[[0,shortUrl.length]]);
    assert.equal(short.nativeText(shortUrl),'[сообщение скрыто]');
  });

  test('compact JSON keeps the base mask and adds auth coverage in either field order',()=>{
    const redact = createRedactor();
    const [,authLast,,visible] = nativeJsonAuthLastCase;
    const [,authFirst] = nativeJsonAuthFirstCase;
    // Outside the visible identifier pair, the base masks from that pair through the closing brace.
    assert.deepEqual(ranges(redact,authLast),[[authLast.indexOf(visible) + visible.length,authLast.length]]);
    assert.deepEqual(ranges(redact,authFirst),[[authFirst.indexOf(':') + 1,authFirst.indexOf(',')],[authFirst.length - 1,authFirst.length]]);
  });

  test('compact JSON masks the closing brace outside a nested relational object',()=>{
    const message = JSON.stringify({auth:'qz7intervalauth',meta:{PrimaryKey:'ID'}});
    assert.deepEqual(ranges(createRedactor(),message),[[8,25],[52,53]]);
  });
}
