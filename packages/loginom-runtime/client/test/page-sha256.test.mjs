import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash, webcrypto} from 'node:crypto';
import {pageSha256Script} from '../lib/page-sha256.mjs';

const page = (origin, crypto) => vm.createContext({location: {origin}, crypto});
const hash = (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex');

test('a Loginom page without crypto.subtle hashes as Node does, across every padding length', async () => {
  const context = page('http://loginom.invalid:8080', {});
  vm.runInContext(pageSha256Script('http://loginom.invalid:8080/app/'), context);
  const digest = async bytes => Buffer.from(await context.__loginomDockSha256(bytes)).toString('hex');
  assert.equal(await digest(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  for (let length = 0; length <= 130; length++) {
    const bytes = Buffer.from(Array.from({length}, (_, i) => i * 37 + length & 255));
    assert.equal(await digest(bytes), hash('sha256', bytes), String(length));
  }
  const large = Buffer.alloc(2 * 1024 * 1024 + 3, 0xf7);
  assert.equal(await digest(large.subarray(3)), hash('sha256', large.subarray(3)));
});

test('a secure page keeps its own hashing, and other addresses get nothing', () => {
  for (const [origin, crypto] of [['https://loginom.invalid', webcrypto], ['http://other.invalid', {}]]) {
    const context = page(origin, crypto);
    vm.runInContext(pageSha256Script('https://loginom.invalid/app/'), context);
    assert.equal(context.__loginomDockSha256, undefined, origin);
  }
});
