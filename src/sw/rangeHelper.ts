/**
 * Pure HTTP 206 Partial Content Range response synthesizer used by Service Worker
 * and verified directly in unit tests to guarantee iOS Safari offline MP3 playback (A23).
 */
export interface ParsedByteRange {
  start: number;
  end: number;
}

export function parseByteRangeHeader(
  rangeHeader: string,
  totalSize: number,
): ParsedByteRange | null {
  if (totalSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  if (!rawStart && rawEnd) {
    // Suffix range: bytes=-500
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), totalSize - 1) : totalSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || start >= totalSize || end < start) return null;
  return { start, end };
}

export async function synthesizeRangeResponse(
  cachedResponse: Response,
  rangeHeader: string,
): Promise<Response> {
  const buf = await cachedResponse.arrayBuffer();
  const total = buf.byteLength;
  const parsed = parseByteRangeHeader(rangeHeader, total);

  if (!parsed) {
    return new Response(null, {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: {
        "Content-Range": `bytes */${total}`,
        "Accept-Ranges": "bytes",
      },
    });
  }

  const sliced = buf.slice(parsed.start, parsed.end + 1);
  const contentType = cachedResponse.headers.get("Content-Type") || "audio/mpeg";
  return new Response(sliced, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": contentType,
      "Content-Range": `bytes ${parsed.start}-${parsed.end}/${total}`,
      "Content-Length": String(sliced.byteLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
