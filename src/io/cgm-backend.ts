import type { IllustrationDocument } from "../model/types";
import { importCgm } from "./cgm";

export async function importCgmPreferred(buffer: ArrayBuffer | Uint8Array): Promise<{
  doc: IllustrationDocument;
  source: "python" | "browser";
}> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  try {
    const res = await fetch("/api/cgm/parse", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    });
    if (res.ok) {
      const doc = (await res.json()) as IllustrationDocument;
      if (doc?.layers?.length) return { doc, source: "python" };
    }
  } catch {
    /* backend is optional when the page is opened without the Python service */
  }
  return { doc: await importCgm(bytes), source: "browser" };
}
