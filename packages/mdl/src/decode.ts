/**
 * Decodes the bytes of an .mdl file.
 *
 * - `{UTF-8}` header (Vensim's marker) or BOM -> UTF-8
 * - otherwise strict UTF-8, then Shift_JIS (Japanese Vensim), then windows-1252
 */
export function decodeMdlBytes(bytes: Uint8Array): string {
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const body = bytes.subarray(start);
  const head = String.fromCharCode(...body.subarray(0, 16));
  if (start === 3 || /^\s*\{UTF-8\}/i.test(head)) return new TextDecoder('utf-8').decode(body);
  for (const enc of ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(body);
    } catch {
      // try next encoding
    }
  }
  try {
    return new TextDecoder('windows-1252').decode(body);
  } catch {
    return new TextDecoder('latin1').decode(body);
  }
}
