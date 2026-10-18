// CRC-32 (IEEE 802.3, the ZIP checksum), eight bytes per step ("slicing-by-8") so a few hundred MB take about a
// second in the browser.

const table = new Int32Array(256 * 8);
for (let byte = 0; byte < 256; byte += 1) {
  let crc = byte;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  table[byte] = crc;
}
for (let byte = 0; byte < 256; byte += 1) {
  for (let slice = 1; slice < 8; slice += 1) {
    const previous = table[(slice - 1) * 256 + byte];
    table[slice * 256 + byte] = (previous >>> 8) ^ table[previous & 0xff];
  }
}

/**
 * Continues a CRC-32 over more bytes. Start with 0.
 * @param {Uint8Array} data
 * @param {number} [crc]
 * @returns {number} an unsigned 32-bit value
 */
export function crc32(data, crc = 0) {
  let value = ~crc;
  const length = data.length;
  let index = 0;

  for (; index + 8 <= length; index += 8) {
    value ^= data[index] | (data[index + 1] << 8) | (data[index + 2] << 16) | (data[index + 3] << 24);
    value =
      table[1792 + (value & 0xff)] ^
      table[1536 + ((value >>> 8) & 0xff)] ^
      table[1280 + ((value >>> 16) & 0xff)] ^
      table[1024 + (value >>> 24)] ^
      table[768 + data[index + 4]] ^
      table[512 + data[index + 5]] ^
      table[256 + data[index + 6]] ^
      table[data[index + 7]];
  }
  for (; index < length; index += 1) {
    value = table[(value ^ data[index]) & 0xff] ^ (value >>> 8);
  }

  return ~value >>> 0;
}

/**
 * The CRC-32 of a Blob or File, read as a stream so the file is never held in memory.
 * @param {Blob} blob
 * @param {{ onBytes?: (count: number) => void, signal?: AbortSignal }} [options]
 */
export async function blobCrc32(blob, { onBytes, signal } = {}) {
  const reader = blob.stream().getReader();
  let crc = 0;

  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        return crc;
      }
      crc = crc32(value, crc);
      onBytes?.(value.length);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}
