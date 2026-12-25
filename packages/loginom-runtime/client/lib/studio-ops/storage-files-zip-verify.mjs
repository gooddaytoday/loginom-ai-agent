import {createHash} from 'node:crypto';
import {crc32, inflateRawSync} from 'node:zlib';

export function verifyStorageZip(zip, entries) {
  function need(condition) {
    if (!condition) throw Error('The ZIP does not match the selected server files');
  }
  need(zip.length >= 22);
  let end = zip.length - 22;
  const minEnd = Math.max(0, end - 65535);
  while (end >= minEnd && (zip.readUInt32LE(end) !== 0x06054b50
    || end + 22 + zip.readUInt16LE(end + 20) !== zip.length)) end--;
  need(end >= minEnd && zip.readUInt32LE(end + 4) === 0 && zip.readUInt16LE(end + 8) === entries.length
    && zip.readUInt16LE(end + 10) === entries.length);
  const start = zip.readUInt32LE(end + 16);
  need(start + zip.readUInt32LE(end + 12) === end);

  const expected = new Map(entries.map(entry => [entry.name, entry]));
  const spans = [];
  let pos = start;
  for (let index = 0; index < entries.length; index++) {
    need(pos + 46 <= end && zip.readUInt32LE(pos) === 0x02014b50 && zip.readUInt16LE(pos + 34) === 0);
    const flags = zip.readUInt16LE(pos + 8);
    const method = zip.readUInt16LE(pos + 10);
    const crc = zip.readUInt32LE(pos + 16);
    const size = zip.readUInt32LE(pos + 24);
    const compressedSize = zip.readUInt32LE(pos + 20);
    const nameSize = zip.readUInt16LE(pos + 28);
    const attrs = zip.readUInt32LE(pos + 38);
    const mode = (attrs >>> 16) & 0xf000;
    const local = zip.readUInt32LE(pos + 42);
    const next = pos + 46 + nameSize + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
    need((flags & ~0x080e) === 0 && (method === 0 || method === 8)
      && !(attrs & 0x10) && (mode === 0 || mode === 0x8000) && next <= end);

    const name = zip.subarray(pos + 46, pos + 46 + nameSize);
    const key = name.toString('utf8');
    const entry = expected.get(key);
    need(entry?.size === size && local + 30 + nameSize <= start && zip.readUInt32LE(local) === 0x04034b50
      && zip.readUInt16LE(local + 6) === flags && zip.readUInt16LE(local + 8) === method
      && zip.readUInt16LE(local + 26) === nameSize && zip.subarray(local + 30, local + 30 + nameSize).equals(name));
    const dataStart = local + 30 + nameSize + zip.readUInt16LE(local + 28);
    const dataEnd = dataStart + compressedSize;
    need(dataEnd <= start);
    const compressed = zip.subarray(dataStart, dataEnd);
    let bytes = compressed;
    if (method === 8) {
      const result = inflateRawSync(compressed, {info: true, maxOutputLength: Math.max(1, size)});
      need(result.engine.bytesWritten === compressedSize);
      bytes = result.buffer;
    }
    need(bytes.length === size && crc32(bytes) === crc && createHash('sha256').update(bytes).digest('hex') === entry.sha256);
    let recordEnd = dataEnd;
    if (flags & 8) {
      if (recordEnd + 4 <= start && zip.readUInt32LE(recordEnd) === 0x08074b50) recordEnd += 4;
      need(recordEnd + 12 <= start && zip.readUInt32LE(recordEnd) === crc
        && zip.readUInt32LE(recordEnd + 4) === compressedSize && zip.readUInt32LE(recordEnd + 8) === size);
      recordEnd += 12;
    } else {
      need(zip.readUInt32LE(local + 14) === crc && zip.readUInt32LE(local + 18) === compressedSize
        && zip.readUInt32LE(local + 22) === size);
    }
    spans.push([local, recordEnd]);
    expected.delete(key);
    pos = next;
  }
  need(pos === end && expected.size === 0);
  let offset = 0;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    need(from === offset);
    offset = to;
  }
  need(offset === start);
}
