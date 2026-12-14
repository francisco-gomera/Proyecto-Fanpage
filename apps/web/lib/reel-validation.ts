import { validateReelVideoMetadata, type ReelValidationResult } from '@fanpage/contracts';

export type ClientReelInspection = {
  eligible: boolean;
  reason: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  fps: number | null;
};

type MoovFpsResult = {
  fps: number | null;
};

function readUint32BE(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function findBoxOffset(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  target: string,
): {
  start: number;
  end: number;
  headerSize: number;
} | null {
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = readUint32BE(view, offset);
    const type = readAscii(bytes, offset + 4, offset + 8);
    let size = size32;
    let headerSize = 8;
    if (size32 === 1 && offset + 16 <= end) {
      size = readUint32BE(view, offset + 8) * 0x100000000 + readUint32BE(view, offset + 12);
      headerSize = 16;
    } else if (size32 === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) break;
    if (type === target) {
      return { start: offset, end: offset + size, headerSize };
    }
    offset += size;
  }
  return null;
}

export function extractFpsFromMoovBytes(moovBytes: Uint8Array): MoovFpsResult {
  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
  const root = findBoxOffset(moovBytes, view, 0, moovBytes.length, 'moov') ?? {
    start: 0,
    end: moovBytes.length,
    headerSize: 0,
  };

  let offset = root.start + root.headerSize;
  while (offset + 8 <= root.end) {
    const size32 = readUint32BE(view, offset);
    const type = readAscii(moovBytes, offset + 4, offset + 8);
    const size = size32 === 0 ? root.end - offset : size32;
    if (size < 8 || offset + size > root.end) break;

    if (type === 'trak') {
      const trakStart = offset + 8;
      const trakEnd = offset + size;
      const mdia = findBoxOffset(moovBytes, view, trakStart, trakEnd, 'mdia');
      if (mdia) {
        const mdiaStart = mdia.start + mdia.headerSize;
        const hdlr = findBoxOffset(moovBytes, view, mdiaStart, mdia.end, 'hdlr');
        const handlerType =
          hdlr && hdlr.start + hdlr.headerSize + 12 <= hdlr.end
            ? readAscii(
                moovBytes,
                hdlr.start + hdlr.headerSize + 8,
                hdlr.start + hdlr.headerSize + 12,
              )
            : '';

        if (handlerType === 'vide') {
          const mdhd = findBoxOffset(moovBytes, view, mdiaStart, mdia.end, 'mdhd');
          const minf = findBoxOffset(moovBytes, view, mdiaStart, mdia.end, 'minf');
          let timescale = 0;
          let duration = 0;
          if (mdhd) {
            const p = mdhd.start + mdhd.headerSize;
            const version = moovBytes[p] ?? 0;
            if (version === 0 && p + 20 <= mdhd.end) {
              timescale = readUint32BE(view, p + 12);
              duration = readUint32BE(view, p + 16);
            } else if (version === 1 && p + 32 <= mdhd.end) {
              timescale = readUint32BE(view, p + 20);
              duration = readUint32BE(view, p + 24) * 0x100000000 + readUint32BE(view, p + 28);
            }
          }

          if (minf && timescale > 0) {
            const stbl = findBoxOffset(
              moovBytes,
              view,
              minf.start + minf.headerSize,
              minf.end,
              'stbl',
            );
            const stts = stbl
              ? findBoxOffset(moovBytes, view, stbl.start + stbl.headerSize, stbl.end, 'stts')
              : null;
            if (stts) {
              const p = stts.start + stts.headerSize;
              if (p + 8 <= stts.end) {
                const entryCount = readUint32BE(view, p + 4);
                let totalSamples = 0;
                let totalTicks = 0;
                for (let i = 0; i < entryCount && p + 8 + (i + 1) * 8 <= stts.end; i++) {
                  const sampleCount = readUint32BE(view, p + 8 + i * 8);
                  const sampleDelta = readUint32BE(view, p + 12 + i * 8);
                  totalSamples += sampleCount;
                  totalTicks += sampleCount * sampleDelta;
                }
                const effectiveTicks = totalTicks > 0 ? totalTicks : duration;
                if (totalSamples > 0 && effectiveTicks > 0) {
                  return {
                    fps: Math.round(((totalSamples * timescale) / effectiveTicks) * 100) / 100,
                  };
                }
              }
            }
          }
        }
      }
    }
    offset += size;
  }

  return { fps: null };
}

export async function inspectFileFps(file: File): Promise<number | null> {
  try {
    const headLen = Math.min(file.size, 512 * 1024);
    const headBytes = new Uint8Array(await file.slice(0, headLen).arrayBuffer());
    const headView = new DataView(headBytes.buffer);
    const moovHead = findBoxOffset(headBytes, headView, 0, headBytes.length, 'moov');
    if (moovHead) {
      return extractFpsFromMoovBytes(headBytes.subarray(moovHead.start, moovHead.end)).fps;
    }

    if (file.size > headLen) {
      const tailStart = Math.max(0, file.size - 1024 * 1024);
      const tailBytes = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
      const marker = [0x6d, 0x6f, 0x6f, 0x76]; // 'moov'
      for (let i = 4; i <= tailBytes.length - 4; i++) {
        if (
          tailBytes[i] === marker[0] &&
          tailBytes[i + 1] === marker[1] &&
          tailBytes[i + 2] === marker[2] &&
          tailBytes[i + 3] === marker[3]
        ) {
          const view = new DataView(tailBytes.buffer);
          const size = readUint32BE(view, i - 4);
          if (size >= 8 && i - 4 + size <= tailBytes.length) {
            return extractFpsFromMoovBytes(tailBytes.subarray(i - 4, i - 4 + size)).fps;
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function evaluateClientReelCompatibility(params: {
  isVideo: boolean;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  fps: number | null;
}): ClientReelInspection {
  if (!params.isVideo) {
    return {
      eligible: false,
      reason:
        'La declaración de IA mediante esta función está disponible para publicaciones compatibles de vídeo/Reels.',
      width: null,
      height: null,
      durationSec: null,
      fps: null,
    };
  }

  // If browser has width/height/duration, validate them immediately; if fps could not be parsed client-side,
  // validate the remaining fields with a placeholder 30fps so backend still validates exact fps.
  const effectiveFps = params.fps ?? 30;
  const result: ReelValidationResult = validateReelVideoMetadata({
    type: 'VIDEO',
    width: params.width,
    height: params.height,
    durationSec: params.durationSec,
    fps: effectiveFps,
  });

  if (!result.valid) {
    return {
      eligible: false,
      reason: result.reason,
      width: params.width,
      height: params.height,
      durationSec: params.durationSec,
      fps: params.fps,
    };
  }

  return {
    eligible: true,
    reason: null,
    width: params.width,
    height: params.height,
    durationSec: params.durationSec,
    fps: params.fps,
  };
}
