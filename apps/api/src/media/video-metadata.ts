import { spawn } from 'node:child_process';

export type ExtractedVideoMetadata = {
  width: number | null;
  height: number | null;
  durationMs: number | null;
  fps: number | null;
};

function parseFractionFps(value?: string): number | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === '0/0') return null;
  if (trimmed.includes('/')) {
    const [numStr, denStr] = trimmed.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : null;
}

function parseRotationFromStream(stream: any): number {
  const tagRotate = stream?.tags?.rotate;
  if (tagRotate !== undefined) {
    const parsed = Number.parseInt(String(tagRotate), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (Array.isArray(stream?.side_data_list)) {
    const displayMatrix = stream.side_data_list.find(
      (sd: any) => sd?.side_data_type === 'Display Matrix' || sd?.rotation !== undefined,
    );
    if (displayMatrix && displayMatrix.rotation !== undefined) {
      const parsed = Number.parseInt(String(displayMatrix.rotation), 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}

export function normalizeOrientedDimensions(
  width: number | null,
  height: number | null,
  rotation: number,
): { width: number | null; height: number | null } {
  if (!width || !height) return { width, height };
  const normalized = ((rotation % 360) + 360) % 360;
  if (normalized === 90 || normalized === 270) {
    return { width: height, height: width };
  }
  return { width, height };
}

async function probeWithFfprobe(url: string): Promise<ExtractedVideoMetadata | null> {
  return new Promise((resolve) => {
    const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', url];
    const child = spawn('ffprobe', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(null);
    }, 15_000);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(null);
      try {
        const parsed = JSON.parse(Buffer.concat(stdoutChunks).toString('utf8'));
        const videoStream = parsed?.streams?.find((s: any) => s?.codec_type === 'video');
        if (!videoStream) return resolve(null);
        const durationSec = Number(parsed?.format?.duration ?? videoStream.duration ?? 0);
        const rawWidth = typeof videoStream.width === 'number' ? videoStream.width : null;
        const rawHeight = typeof videoStream.height === 'number' ? videoStream.height : null;
        const rotation = parseRotationFromStream(videoStream);
        const { width, height } = normalizeOrientedDimensions(rawWidth, rawHeight, rotation);
        const fps =
          parseFractionFps(videoStream.avg_frame_rate) ??
          parseFractionFps(videoStream.r_frame_rate);
        resolve({
          width,
          height,
          durationMs:
            Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) : null,
          fps,
        });
      } catch {
        resolve(null);
      }
    });
  });
}

type Box = { type: string; start: number; end: number; headerSize: number };

function readBoxes(buf: Buffer, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    let size = size32;
    let headerSize = 8;
    if (size32 === 1) {
      if (offset + 16 > end) break;
      const hi = buf.readUInt32BE(offset + 8);
      const lo = buf.readUInt32BE(offset + 12);
      size = hi * 0x100000000 + lo;
      headerSize = 16;
    } else if (size32 === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) break;
    boxes.push({ type, start: offset, end: offset + size, headerSize });
    offset += size;
  }
  return boxes;
}

function findBoxesRecursive(buf: Buffer, start: number, end: number, target: string): Box[] {
  const result: Box[] = [];
  for (const box of readBoxes(buf, start, end)) {
    if (box.type === target) {
      result.push(box);
    }
    if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(box.type)) {
      result.push(...findBoxesRecursive(buf, box.start + box.headerSize, box.end, target));
    }
  }
  return result;
}

export function parseMp4MoovMetadata(moovBuffer: Buffer): ExtractedVideoMetadata | null {
  const boxes = readBoxes(moovBuffer, 0, moovBuffer.length);
  const moov = boxes.find((b) => b.type === 'moov') ?? {
    type: 'moov',
    start: 0,
    end: moovBuffer.length,
    headerSize: 0,
  };

  let durationMs: number | null = null;
  const mvhd = findBoxesRecursive(moovBuffer, moov.start + moov.headerSize, moov.end, 'mvhd')[0];
  if (mvhd && mvhd.end - (mvhd.start + mvhd.headerSize) >= 20) {
    const p = mvhd.start + mvhd.headerSize;
    const version = moovBuffer.readUInt8(p);
    if (version === 0 && p + 20 <= mvhd.end) {
      const timescale = moovBuffer.readUInt32BE(p + 12);
      const duration = moovBuffer.readUInt32BE(p + 16);
      if (timescale > 0 && duration > 0) {
        durationMs = Math.round((duration / timescale) * 1000);
      }
    } else if (version === 1 && p + 32 <= mvhd.end) {
      const timescale = moovBuffer.readUInt32BE(p + 20);
      const hi = moovBuffer.readUInt32BE(p + 24);
      const lo = moovBuffer.readUInt32BE(p + 28);
      const duration = hi * 0x100000000 + lo;
      if (timescale > 0 && duration > 0) {
        durationMs = Math.round((duration / timescale) * 1000);
      }
    }
  }

  const traks = findBoxesRecursive(moovBuffer, moov.start + moov.headerSize, moov.end, 'trak');
  for (const trak of traks) {
    const hdlr = findBoxesRecursive(moovBuffer, trak.start + trak.headerSize, trak.end, 'hdlr')[0];
    if (!hdlr || hdlr.start + hdlr.headerSize + 12 > hdlr.end) continue;
    const handlerType = moovBuffer.toString(
      'ascii',
      hdlr.start + hdlr.headerSize + 8,
      hdlr.start + hdlr.headerSize + 12,
    );
    if (handlerType !== 'vide') continue;

    let width: number | null = null;
    let height: number | null = null;
    let rotation = 0;

    const tkhd = findBoxesRecursive(moovBuffer, trak.start + trak.headerSize, trak.end, 'tkhd')[0];
    if (tkhd) {
      const p = tkhd.start + tkhd.headerSize;
      const version = moovBuffer.readUInt8(p);
      const matrixOffset = version === 1 ? p + 52 : p + 40;
      const dimsOffset = version === 1 ? p + 88 : p + 76;
      if (matrixOffset + 16 <= tkhd.end) {
        const a = moovBuffer.readInt32BE(matrixOffset) / 65536;
        const b = moovBuffer.readInt32BE(matrixOffset + 4) / 65536;
        const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI);
        rotation = ((angle % 360) + 360) % 360;
      }
      if (dimsOffset + 8 <= tkhd.end) {
        const rawW = Math.round(moovBuffer.readUInt32BE(dimsOffset) / 65536);
        const rawH = Math.round(moovBuffer.readUInt32BE(dimsOffset + 4) / 65536);
        if (rawW > 0 && rawH > 0) {
          const oriented = normalizeOrientedDimensions(rawW, rawH, rotation);
          width = oriented.width;
          height = oriented.height;
        }
      }
    }

    let mdhdTimescale = 0;
    let mdhdDuration = 0;
    const mdhd = findBoxesRecursive(moovBuffer, trak.start + trak.headerSize, trak.end, 'mdhd')[0];
    if (mdhd) {
      const p = mdhd.start + mdhd.headerSize;
      const version = moovBuffer.readUInt8(p);
      if (version === 0 && p + 20 <= mdhd.end) {
        mdhdTimescale = moovBuffer.readUInt32BE(p + 12);
        mdhdDuration = moovBuffer.readUInt32BE(p + 16);
      } else if (version === 1 && p + 32 <= mdhd.end) {
        mdhdTimescale = moovBuffer.readUInt32BE(p + 20);
        const hi = moovBuffer.readUInt32BE(p + 24);
        const lo = moovBuffer.readUInt32BE(p + 28);
        mdhdDuration = hi * 0x100000000 + lo;
      }
    }

    let fps: number | null = null;
    const stts = findBoxesRecursive(moovBuffer, trak.start + trak.headerSize, trak.end, 'stts')[0];
    if (stts && mdhdTimescale > 0) {
      const p = stts.start + stts.headerSize;
      if (p + 8 <= stts.end) {
        const entryCount = moovBuffer.readUInt32BE(p + 4);
        let totalSamples = 0;
        let totalTicks = 0;
        for (let i = 0; i < entryCount && p + 8 + (i + 1) * 8 <= stts.end; i++) {
          const sampleCount = moovBuffer.readUInt32BE(p + 8 + i * 8);
          const sampleDelta = moovBuffer.readUInt32BE(p + 12 + i * 8);
          totalSamples += sampleCount;
          totalTicks += sampleCount * sampleDelta;
        }
        const effectiveTicks = totalTicks > 0 ? totalTicks : mdhdDuration;
        if (totalSamples > 0 && effectiveTicks > 0) {
          fps = Math.round(((totalSamples * mdhdTimescale) / effectiveTicks) * 100) / 100;
        }
      }
    }

    if (durationMs === null && mdhdTimescale > 0 && mdhdDuration > 0) {
      durationMs = Math.round((mdhdDuration / mdhdTimescale) * 1000);
    }

    return { width, height, durationMs, fps };
  }

  return null;
}

async function fetchRange(
  url: string,
  start: number,
  end: number,
): Promise<{ buffer: Buffer; totalSize: number | null } | null> {
  try {
    const res = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 206) return null;
    const contentRange = res.headers.get('content-range');
    let totalSize: number | null = null;
    if (contentRange) {
      const match = contentRange.match(/\/(\d+)$/);
      if (match?.[1]) totalSize = Number(match[1]);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, totalSize };
  } catch {
    return null;
  }
}

async function probeMp4ByRange(url: string): Promise<ExtractedVideoMetadata | null> {
  const head = await fetchRange(url, 0, 524_287);
  if (!head) return null;

  const headBoxes = readBoxes(head.buffer, 0, head.buffer.length);
  const moovInHead = headBoxes.find((b) => b.type === 'moov');
  if (moovInHead) {
    return parseMp4MoovMetadata(head.buffer.subarray(moovInHead.start, moovInHead.end));
  }

  // Locate moov box if file header shows its offset or check tail
  let offset = 0;
  while (offset + 8 <= head.buffer.length) {
    const size32 = head.buffer.readUInt32BE(offset);
    const type = head.buffer.toString('ascii', offset + 4, offset + 8);
    let size = size32;
    if (size32 === 1 && offset + 16 <= head.buffer.length) {
      size =
        head.buffer.readUInt32BE(offset + 8) * 0x100000000 + head.buffer.readUInt32BE(offset + 12);
    }
    if (type === 'moov' && size > 0 && size <= 4 * 1024 * 1024) {
      const exact = await fetchRange(url, offset, offset + size - 1);
      return exact ? parseMp4MoovMetadata(exact.buffer) : null;
    }
    if (size < 8) break;
    offset += size;
  }

  if (head.totalSize && head.totalSize > head.buffer.length) {
    const tailStart = Math.max(0, head.totalSize - 1_048_576);
    const tail = await fetchRange(url, tailStart, head.totalSize - 1);
    if (tail) {
      const moovOffset = tail.buffer.indexOf(Buffer.from('moov', 'ascii'));
      if (moovOffset >= 4) {
        const start = moovOffset - 4;
        const size = tail.buffer.readUInt32BE(start);
        if (size >= 8 && start + size <= tail.buffer.length) {
          return parseMp4MoovMetadata(tail.buffer.subarray(start, start + size));
        }
      }
    }
  }

  return null;
}

export async function extractVideoMetadataFromUrl(
  url: string,
): Promise<ExtractedVideoMetadata | null> {
  const fromFfprobe = await probeWithFfprobe(url);
  if (fromFfprobe && fromFfprobe.width && fromFfprobe.height && fromFfprobe.durationMs) {
    return fromFfprobe;
  }
  return probeMp4ByRange(url);
}
