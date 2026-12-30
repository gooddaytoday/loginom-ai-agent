import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Finding 108: the browser library compiles every call as a program of its own. V8 kept the text and the code of each, the process of
// a conversation grew to 3 GB in an hour and died after two and a half with «Ineffective mark-compacts near heap limit».
test('the process of a conversation does not keep the programs of finished browser calls', () => {
  const entry = new URL('../src/managed-entry.mjs', import.meta.url).href
  const program = `
    import vm from 'node:vm'
    await import(${JSON.stringify(entry)})
    const text = 'const filler = () => {' + Array.from({ length: 6000 }, (_, i) => 'const v' + i + ' = [' + i + ', "' + 'x'.repeat(40) + '"];').join('') + '};'
    const call = i => vm.runInContext('(() => {' + text + 'return ' + i + '})()', vm.createContext({}))
    const heap = () => { globalThis.gc(); globalThis.gc(); return process.memoryUsage().heapUsed / 1048576 }
    for (let i = 0; i < 5; i++) call(i)
    const before = heap()
    for (let i = 5; i < 65; i++) call(i)
    console.log(JSON.stringify({ grown: heap() - before, text: text.length }))
    process.exit(0)`
  const run = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', program], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 40000 })
  assert.equal(run.status, 0, run.stderr)
  const { grown, text } = JSON.parse(run.stdout.trim().split('\n').at(-1))
  assert.ok(text > 300000)
  // With the cache each call stays: 60 of them take about 20 MB.
  assert.ok(grown < 5, `heap grew by ${grown.toFixed(1)} MB in 60 calls`)
})
