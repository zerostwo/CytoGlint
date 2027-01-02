// Internal, gzip-wrapped library versions share the engine's autosave frame.
// Keep large event arrays out of both JSON strings and parsed JS objects.
// The signed project and portable JSON formats are unchanged.
const marker = new TextEncoder().encode("FFREV001");
const footer = 4 + marker.length;
const maximum = 1024 ** 3;

export function libraryFrame(text: string, events: Uint8Array<ArrayBuffer>) {
  const meta = new Blob([text]);
  if (
    !meta.size ||
    !events.byteLength ||
    events.byteLength % 4 ||
    events.byteLength + meta.size + footer > maximum
  )
    throw Error("Invalid or oversized library revision.");
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, meta.size, true);
  return new Blob([events, meta, size, marker]);
}

export async function revisionParts(frame: Blob): Promise<{ meta: Blob; events?: Blob }> {
  const tail = new Uint8Array(await frame.slice(-footer).arrayBuffer());
  if (tail.length < footer || !marker.every((value, i) => tail[i + 4] === value))
    return { meta: frame };
  const end = frame.size - footer;
  const length = new DataView(tail.buffer).getUint32(0, true);
  const start = end - length;
  if (frame.size > maximum || !length || start <= 0 || start % 4)
    throw Error("Invalid event frame in library revision.");
  return { meta: frame.slice(start, end), events: frame.slice(0, start) };
}
