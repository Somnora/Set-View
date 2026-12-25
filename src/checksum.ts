// ---------------------------------------------------------------------------
// CRC-32 (IEEE 802.3, the ZIP polynomial). PURE: no three, no DOM.
// Its own module so the boot bundle (splat blob ids, gaussianSplat.ts) can use
// it without the ZIP writer and reader (bundle.ts, loaded with packages).
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * CRC-32 of `bytes`. Pass the CRC of everything before them as `prev` to
 * continue a running checksum: crc32(b, crc32(a)) === crc32(a followed by b),
 * so a large entry can be checked a slice at a time.
 */
export function crc32(bytes: Uint8Array, prev = 0): number {
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Eight lowercase hex digits. */
export function crc32Hex(crc: number): string {
  return (crc >>> 0).toString(16).padStart(8, '0');
}
