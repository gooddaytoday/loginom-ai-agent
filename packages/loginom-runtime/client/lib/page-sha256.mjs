// A browser gives crypto.subtle only to a secure page, and a company's Loginom often has a plain http:// address.
// There the page readers hash with this function instead; what is compared with the hash stays the same.
export function installPageSha256() {
  if (globalThis.crypto?.subtle || globalThis.__loginomDockSha256) return;
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every(p => n % p)) primes.push(n);
  const fraction = value => (value - Math.floor(value)) * 2 ** 32 | 0;
  const K = primes.map(p => fraction(Math.cbrt(p)));
  const rotate = (x, n) => x >>> n | x << 32 - n;
  globalThis.__loginomDockSha256 = async data => {
    const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    const message = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
    message.set(bytes);
    message[bytes.length] = 0x80;
    const view = new DataView(message.buffer);
    view.setUint32(message.length - 8, Math.floor(bytes.length / 2 ** 29));
    view.setUint32(message.length - 4, bytes.length * 8 >>> 0);
    const state = Int32Array.from(primes.slice(0, 8), p => fraction(Math.sqrt(p)));
    const w = new Int32Array(64);
    for (let block = 0; block < message.length; block += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getInt32(block + i * 4);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        w[i] = w[i - 16] + (rotate(a, 7) ^ rotate(a, 18) ^ a >>> 3) + w[i - 7] + (rotate(b, 17) ^ rotate(b, 19) ^ b >>> 10);
      }
      let [a, b, c, d, e, f, g, h] = state;
      for (let i = 0; i < 64; i++) {
        const first = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + (e & f ^ ~e & g) + K[i] + w[i] | 0;
        const second = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + (a & b ^ a & c ^ b & c) | 0;
        h = g; g = f; f = e; e = d + first | 0; d = c; c = b; b = a; a = first + second | 0;
      }
      [a, b, c, d, e, f, g, h].forEach((value, i) => { state[i] += value; });
    }
    const digest = new DataView(new ArrayBuffer(32));
    state.forEach((value, i) => digest.setInt32(i * 4, value));
    return digest.buffer;
  };
}

/** For the Loginom window alone, before its own scripts. */
export function pageSha256Script(loginomUrl) {
  const origin = loginomUrl ? new URL(loginomUrl).origin : null;
  return `if (${origin === null ? 'true' : `globalThis.location.origin === ${JSON.stringify(origin)}`}) (${installPageSha256.toString()})();`;
}
