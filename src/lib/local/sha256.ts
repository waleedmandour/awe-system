/**
 * ─── AWE System — Pure SHA-256 (Arm L model integrity) ──────────────────────
 *
 * Why hand-rolled: model downloads are streamed into IndexedDB in 8 MB chunks
 * and the integrity hash must be computed incrementally AS the chunks arrive
 * (a second full pass over 0.5–1.6 GB would double I/O on phones).
 * `crypto.subtle.digest` only hashes a complete buffer, so the downloader
 * needs an incremental implementation. This is the standard FIPS 180-4
 * algorithm, dependency-free, and unit-tested against Node's crypto in
 * src/__tests__/local-pipeline.test.ts.
 *
 * Batch-style usage (downloader):
 *   const h = createSha256();
 *   for (const chunk of chunks) h.update(chunk);
 *   const hex = h.hex();
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export interface IncrementalSha256 {
  update(data: Uint8Array): void;
  hex(): string;
}

export function createSha256(): IncrementalSha256 {
  // Initial hash values (first 32 bits of the fractional parts of the
  // square roots of the first 8 primes).
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  let pending = new Uint8Array(0);
  let lengthBits = 0;
  const w = new Uint32Array(64);

  function processBlock(block: Uint8Array, offset: number): void {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] = (block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3];
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  function processFinal(): Uint8Array {
    // Build the final padded buffer: pending + 0x80 + zeros + 64-bit length.
    const paddingLength = (pending.length < 56 ? 56 : 64 + 56) - pending.length;
    const final = new Uint8Array(pending.length + paddingLength + 8);
    final.set(pending);
    final[pending.length] = 0x80;
    const bits = lengthBits;
    // Big-endian 64-bit length (high word will be 0 for any realistic model).
    const dv = new DataView(final.buffer);
    dv.setUint32(final.length - 8, Math.floor(bits / 4294967296));
    dv.setUint32(final.length - 4, bits >>> 0);
    for (let offset = 0; offset < final.length; offset += 64) processBlock(final, offset);
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, H[i]);
    return out;
  }

  return {
    update(data: Uint8Array): void {
      lengthBits += data.byteLength * 8;
      const combined = new Uint8Array(pending.length + data.byteLength);
      combined.set(pending);
      combined.set(data, pending.length);
      const fullBlocks = Math.floor(combined.length / 64) * 64;
      for (let offset = 0; offset + 64 <= fullBlocks; offset += 64) processBlock(combined, offset);
      pending = combined.slice(fullBlocks);
    },
    hex(): string {
      const digest = processFinal();
      return Array.from(digest)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    },
  };
}

/** One-shot helper (tests, small files). */
export function sha256Hex(data: Uint8Array): string {
  const h = createSha256();
  h.update(data);
  return h.hex();
}
