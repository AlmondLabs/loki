import { messageOf } from "../core/errors.ts";

export const OUTSIDE_FILE_MAX_BYTES = 25 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export function parseRetryAfterMs(header: string | null, fallbackMs = 60_000): number {
  const seconds = Number(header);
  return header !== null && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : fallbackMs;
}

export async function readLimitedBytes(res: Response, maxBytes: number, label: string): Promise<Buffer> {
  const lenHeader = res.headers.get("content-length");
  if (lenHeader) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`${label} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error(`${label} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`${label} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB`);
      }
      chunks.push(value);
    }
  } catch (err) {
    throw err instanceof Error ? err : new Error(messageOf(err));
  }
  return Buffer.concat(chunks, total);
}

export async function fetchHttpsWithRedirects(opts: {
  url: string;
  fetchFn?: typeof fetch;
  headersFor: (url: string, hop: number) => Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  label: string;
}): Promise<{ data: Buffer; contentType: string }> {
  const doFetch = opts.fetchFn ?? fetch;
  let current = opts.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!current.startsWith("https://")) throw new Error(`${opts.label} refused a non-HTTPS address`);
    const res = await doFetch(current, {
      method: "GET",
      headers: opts.headersFor(current, hop),
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location) throw new Error(`${opts.label} redirected with no destination`);
      current = new URL(location, current).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`${opts.label} download failed (HTTP ${String(res.status)})`);
    }
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const data = await readLimitedBytes(res, opts.maxBytes, opts.label);
    return { data, contentType };
  }
  throw new Error(`${opts.label} redirected too many times`);
}
