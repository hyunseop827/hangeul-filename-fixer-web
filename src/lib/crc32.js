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
 * The CRC-32 of a Blob or File, read as a stream so the file is never held in memory. It gives the event loop a
 * turn about every 16 ms: stream reads of a local file resolve at once, and without a break the page would not
 * repaint (or show progress) until a large file is done.
 * @param {Blob} blob
 * @param {{ onBytes?: (count: number) => void, signal?: AbortSignal }} [options]
 */
export async function blobCrc32(blob, { onBytes, signal } = {}) {
  const reader = blob.stream().getReader();
  let crc = 0;
  let sliceStart = performance.now();

  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        return crc;
      }
      crc = crc32(value, crc);
      onBytes?.(value.length);
      if (performance.now() - sliceStart > 16) {
        await yieldToEventLoop();
        sliceStart = performance.now();
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

/**
 * A macrotask break that lets the browser render. A message-channel task is used rather than setTimeout, which
 * background tabs slow to once a second.
 * @returns {Promise<void>}
 */
function yieldToEventLoop() {
  const scheduler = /** @type {{ scheduler?: { yield?: () => Promise<void> } }} */ (globalThis).scheduler;
  if (typeof scheduler?.yield === "function") {
    return scheduler.yield();
  }
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}
