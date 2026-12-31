// ---------------------------------------------------------------------------
// What a PNG or JPEG says beside its pixels: which way up it is (a phone notes
// how it was held), a color space of its own, and pixels finer or in other inks
// than usual. A browser minds all of it. Unreal and other programs show the
// bare pixels, so a picture that needs more is drawn once more for them
// (ledModels.ts). Pure; loaded with a package export, never at boot.
// ---------------------------------------------------------------------------

/** Whether the bare pixels are the picture as a browser shows it: upright, 8 bits a color, sRGB. A file that ends too early counts as such. */
export function isBarePicture(file: Uint8Array): boolean {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const text = (at: number, length: number) => String.fromCharCode(...file.subarray(at, at + length));
  /** An Exif block's note of how the picture lies: 1 is upright. */
  const turned = (at: number, end: number): boolean => {
    const little = text(at, 2) === 'II';
    const list = at + v.getUint32(at + 4, little);
    for (let i = 0, n = v.getUint16(list, little); i < n && list + 14 + 12 * i <= end; i++) {
      if (v.getUint16(list + 2 + 12 * i, little) === 0x0112) return v.getUint16(list + 10 + 12 * i, little) !== 1;
    }
    return false;
  };
  /** Whether a color profile has sRGB's red and green. Its name says little: "Display P3 Gamut with sRGB Transfer" is not sRGB. */
  const usualColors = (at: number): boolean => {
    let same = 0;
    for (let i = 0, n = v.getUint32(at + 128); i < n; i++) {
      const tag = at + 132 + 12 * i, x = { rXYZ: 0.4361, gXYZ: 0.3851 }[text(tag, 4)];
      if (x && Math.abs(v.getInt32(at + v.getUint32(tag + 4) + 8) / 65536 - x) < 0.005) same++;
    }
    return same === 2;
  };
  try {
    if (text(1, 3) === 'PNG') {
      if (file[24] > 8) return false;
      for (let at = 8; ; at += 12 + v.getUint32(at)) {
        const what = text(at + 4, 4), data = at + 8;
        if (what === 'IDAT') return true;
        // The profile is packed. A PNG that is drawn once more for nothing loses nothing.
        if (what === 'cICP' || what === 'iCCP' || (what === 'eXIf' && turned(data, data + v.getUint32(at)))) return false;
      }
    }
    for (let at = 2; file[at] === 0xff; ) {
      const what = file[at + 1], data = at + 4;
      if (what === 0xff) {
        at++; // padding
        continue;
      }
      if (what === 0xda) return true; // the pixels
      const end = at + 2 + v.getUint16(at + 2);
      const inks = what >= 0xc0 && what <= 0xcf && what !== 0xc4 && what !== 0xc8 && what !== 0xcc ? file[data + 5] : 0;
      if (inks > 3 || (what === 0xe1 && text(data, 6) === 'Exif\0\0' && turned(data + 6, end))) return false;
      if (what === 0xe2 && text(data, 12) === 'ICC_PROFILE\0' && file[data + 12] === 1 && !usualColors(data + 14)) return false;
      at = end;
    }
  } catch {
    // It ends in the middle of a note.
  }
  return true;
}
