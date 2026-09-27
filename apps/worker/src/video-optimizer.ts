import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StructuredLogger } from '@fanpage/logger';

const log = new StructuredLogger({ context: 'VideoOptimizer' });

export type VideoMetadata = {
  valid: boolean;
  durationSec: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  pixelFormat?: string;
  videoProfile?: string;
  videoLevel?: number;
  fps?: number;
  formatName?: string;
  hasAudio: boolean;
  audioSampleRate?: number;
  audioChannels?: number;
  rotation?: number;
  error?: string;
};

export type VideoProcessingStrategy = 'REMUX' | 'COPY_VIDEO_TRANSCODE_AUDIO' | 'FULL_TRANSCODE';

export type ProcessVideoResult = {
  strategy: VideoProcessingStrategy;
  metadata: VideoMetadata;
  fallbackUsed: boolean;
};

export type RunProcessOptions = {
  timeoutMs?: number;
  maxStderrBytes?: number;
};

export async function runProcess(
  executable: string,
  args: string[],
  options: RunProcessOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? Number(process.env.FFMPEG_TIMEOUT_MS ?? 900000);
  const maxStderrBytes = options.maxStderrBytes ?? 64 * 1024; // 64KB max buffered stderr

  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stderrTotal = 0;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore error if child already exited
        }
      }, 5000);
      killTimer.unref();
    }, timeoutMs);
    timeoutTimer.unref();

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrTotal < maxStderrBytes) {
        const allowed = maxStderrBytes - stderrTotal;
        const toPush = chunk.length <= allowed ? chunk : chunk.subarray(0, allowed);
        stderrChunks.push(toPush);
        stderrTotal += toPush.length;
      }
    });

    child.on('error', (err) => {
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      reject(err);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');

      if (timedOut) {
        const timeoutError = Object.assign(
          new Error(`Process timed out after ${timeoutMs}ms (${executable})`),
          { code: 'FFMPEG_TIMEOUT', category: 'TIMEOUT' },
        );
        return reject(timeoutError);
      }

      if (code !== 0) {
        const exitError = Object.assign(
          new Error(`Process exited with code ${code} (${signal ?? 'none'}): ${stderr}`),
          { code: 'PROCESS_FAILED', exitCode: code, signal, stderr },
        );
        return reject(exitError);
      }

      resolve({ stdout, stderr });
    });
  });
}

export function findFfmpeg(): string {
  const possiblePaths = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    path.join(
      process.env.LOCALAPPDATA || '',
      'Microsoft',
      'WinGet',
      'Packages',
      'Gyan.FFmpeg.Essentials_Microsoft.Winget.Source_8wekyb3d8bbwe',
      'ffmpeg-9.0.1-essentials_build',
      'bin',
      'ffmpeg.exe',
    ),
  ].filter(Boolean);

  for (const p of possiblePaths) {
    if (p === 'ffmpeg') continue;
    if (fs.existsSync(p!)) return p!;
  }
  return 'ffmpeg';
}

export function findFfprobe(): string {
  const ffmpeg = findFfmpeg();
  if (ffmpeg !== 'ffmpeg' && fs.existsSync(ffmpeg)) {
    const probePath = path.join(path.dirname(ffmpeg), 'ffprobe.exe');
    if (fs.existsSync(probePath)) return probePath;
  }
  return 'ffprobe';
}

export function parseFps(value?: string): number | undefined {
  if (!value || typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '0/0') return undefined;
  if (trimmed.includes('/')) {
    const [numStr, denStr] = trimmed.split('/');
    if (!numStr || !denStr) return undefined;
    const num = parseFloat(numStr);
    const den = parseFloat(denStr);
    if (!isNaN(num) && !isNaN(den) && den > 0) {
      const result = num / den;
      return isFinite(result) && result > 0 ? Math.round(result * 100) / 100 : undefined;
    }
    return undefined;
  }
  const val = parseFloat(trimmed);
  return !isNaN(val) && isFinite(val) && val > 0 ? Math.round(val * 100) / 100 : undefined;
}

export function parseRotation(stream: any): number | undefined {
  const tagRotate = stream?.tags?.rotate;
  if (tagRotate !== undefined) {
    const parsed = parseInt(String(tagRotate), 10);
    if (!isNaN(parsed)) return parsed;
  }
  if (Array.isArray(stream?.side_data_list)) {
    const displayMatrix = stream.side_data_list.find(
      (sd: any) => sd.side_data_type === 'Display Matrix' || sd.rotation !== undefined,
    );
    if (displayMatrix && displayMatrix.rotation !== undefined) {
      const parsed = parseInt(String(displayMatrix.rotation), 10);
      if (!isNaN(parsed)) return parsed;
    }
  }
  return undefined;
}

export async function validateAndExtractMetadata(inputPath: string): Promise<VideoMetadata> {
  const ffprobe = findFfprobe();
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', inputPath];

  try {
    const { stdout } = await runProcess(ffprobe, args, { timeoutMs: 30000 });
    const data = JSON.parse(stdout);
    const durationSec = parseFloat(data.format?.duration || '0');
    const videoStream = data.streams?.find((s: any) => s.codec_type === 'video');
    const audioStream = data.streams?.find((s: any) => s.codec_type === 'audio');

    if (!videoStream) {
      return {
        valid: false,
        durationSec: 0,
        hasAudio: false,
        error: 'El archivo no contiene un stream de vídeo válido.',
      };
    }

    if (isNaN(durationSec) || durationSec <= 0) {
      return {
        valid: false,
        durationSec: 0,
        hasAudio: false,
        error: 'La duración del vídeo no es válida.',
      };
    }

    const fps = parseFps(videoStream.avg_frame_rate) ?? parseFps(videoStream.r_frame_rate);
    const rotation = parseRotation(videoStream);
    const sampleRate = audioStream?.sample_rate
      ? parseInt(String(audioStream.sample_rate), 10)
      : undefined;
    const channels = audioStream?.channels ? parseInt(String(audioStream.channels), 10) : undefined;

    return {
      valid: true,
      durationSec,
      width: videoStream.width,
      height: videoStream.height,
      videoCodec: videoStream.codec_name ? String(videoStream.codec_name).toLowerCase() : undefined,
      audioCodec: audioStream?.codec_name
        ? String(audioStream.codec_name).toLowerCase()
        : undefined,
      pixelFormat: videoStream.pix_fmt ? String(videoStream.pix_fmt).toLowerCase() : undefined,
      videoProfile: videoStream.profile ? String(videoStream.profile).toLowerCase() : undefined,
      videoLevel: typeof videoStream.level === 'number' ? videoStream.level : undefined,
      fps,
      formatName: data.format?.format_name
        ? String(data.format.format_name).toLowerCase()
        : undefined,
      hasAudio: !!audioStream,
      audioSampleRate: sampleRate !== undefined && !isNaN(sampleRate) ? sampleRate : undefined,
      audioChannels: channels !== undefined && !isNaN(channels) ? channels : undefined,
      rotation,
    };
  } catch (err: any) {
    return {
      valid: false,
      durationSec: 0,
      hasAudio: false,
      error: `Error al inspeccionar vídeo con ffprobe: ${err.message}`,
    };
  }
}

export function selectVideoProcessingStrategy(meta: VideoMetadata): VideoProcessingStrategy {
  const smartProcessingEnabled = process.env.VIDEO_SMART_PROCESSING_ENABLED !== 'false';
  if (!smartProcessingEnabled) {
    return 'FULL_TRANSCODE';
  }

  if (!meta.valid) {
    return 'FULL_TRANSCODE';
  }

  // Critical metadata required for fast path:
  if (
    meta.videoCodec !== 'h264' ||
    !meta.width ||
    meta.width > 1920 ||
    meta.pixelFormat !== 'yuv420p'
  ) {
    return 'FULL_TRANSCODE';
  }

  // If fps is detected, must be <= 60
  if (meta.fps !== undefined && meta.fps > 60) {
    return 'FULL_TRANSCODE';
  }

  // Check format/container compatibility:
  if (meta.formatName) {
    const isMp4Mov =
      meta.formatName.includes('mp4') ||
      meta.formatName.includes('mov') ||
      meta.formatName.includes('m4a');
    if (!isMp4Mov) {
      return 'FULL_TRANSCODE';
    }
  }

  // If audio is present:
  if (meta.hasAudio) {
    if (!meta.audioCodec) {
      // Audio stream exists but codec is unknown
      return 'FULL_TRANSCODE';
    }
    if (meta.audioCodec === 'aac') {
      return 'REMUX';
    }
    // Audio exists and is not AAC (e.g. mp3, opus, vorbis)
    return 'COPY_VIDEO_TRANSCODE_AUDIO';
  }

  // No audio + compatible video
  return 'REMUX';
}

export function buildRemuxArgs(inputPath: string, outputPath: string): string[] {
  return [
    '-y',
    '-loglevel',
    'error',
    '-nostats',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-map_metadata',
    '-1',
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

export function buildAudioTranscodeArgs(inputPath: string, outputPath: string): string[] {
  return [
    '-y',
    '-loglevel',
    'error',
    '-nostats',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-map_metadata',
    '-1',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

export function buildFullTranscodeArgs(
  inputPath: string,
  outputPath: string,
  meta?: { width?: number },
): string[] {
  const preset = process.env.FFMPEG_PRESET ?? 'veryfast';
  const crf = process.env.FFMPEG_CRF ?? '23';
  const threads = String(process.env.FFMPEG_THREADS ?? '1');

  const args = ['-y', '-loglevel', 'error', '-nostats', '-i', inputPath];

  if ((meta?.width ?? 0) > 1920) {
    args.push('-vf', "scale='min(1920,iw)':-2");
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    crf,
    '-threads',
    threads,
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputPath,
  );

  return args;
}

export async function extractWebpThumbnail(
  inputPath: string,
  outputWebpPath: string,
  targetSeconds: number,
): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = [
    '-y',
    '-loglevel',
    'error',
    '-nostats',
    '-ss',
    targetSeconds.toFixed(2),
    '-i',
    inputPath,
    '-vframes',
    '1',
    '-vf',
    "scale='min(640,iw)':-2",
    '-c:v',
    'libwebp',
    '-quality',
    '80',
    outputWebpPath,
  ];

  await runProcess(ffmpeg, args, { timeoutMs: 60000 });
}

export async function remuxVideo(inputPath: string, outputPath: string): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = buildRemuxArgs(inputPath, outputPath);
  await runProcess(ffmpeg, args);
}

export async function remuxVideoWithAudioTranscode(
  inputPath: string,
  outputPath: string,
): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = buildAudioTranscodeArgs(inputPath, outputPath);
  await runProcess(ffmpeg, args);
}

export async function transcodeVideo(
  inputPath: string,
  outputPath: string,
  meta?: { width?: number },
): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = buildFullTranscodeArgs(inputPath, outputPath, meta);
  await runProcess(ffmpeg, args);
}

export async function optimizeVideo(inputPath: string, outputPath: string): Promise<void> {
  return transcodeVideo(inputPath, outputPath);
}

export type VideoProcessingExecutors = {
  remuxVideo?: (inputPath: string, outputPath: string) => Promise<void>;
  remuxVideoWithAudioTranscode?: (inputPath: string, outputPath: string) => Promise<void>;
  transcodeVideo?: (
    inputPath: string,
    outputPath: string,
    meta?: { width?: number },
  ) => Promise<void>;
  validateAndExtractMetadata?: (path: string) => Promise<VideoMetadata>;
};

export async function processVideoForPublication(
  inputPath: string,
  outputPath: string,
  inputMeta: VideoMetadata,
  mediaAssetId?: string,
  executors: VideoProcessingExecutors = {},
): Promise<ProcessVideoResult> {
  const doRemux = executors.remuxVideo ?? remuxVideo;
  const doRemuxAudio = executors.remuxVideoWithAudioTranscode ?? remuxVideoWithAudioTranscode;
  const doTranscode = executors.transcodeVideo ?? transcodeVideo;
  const doValidate = executors.validateAndExtractMetadata ?? validateAndExtractMetadata;

  const strategy = selectVideoProcessingStrategy(inputMeta);
  let fallbackUsed = false;
  let finalStrategy = strategy;

  if (strategy === 'REMUX') {
    try {
      await doRemux(inputPath, outputPath);
    } catch (error: any) {
      log.warn('media_fast_path_failed_falling_back', {
        mediaAssetId,
        requestedStrategy: 'REMUX',
        videoCodec: inputMeta.videoCodec,
        audioCodec: inputMeta.audioCodec,
        formatName: inputMeta.formatName,
        error: error instanceof Error ? error.message : String(error),
      });
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      await doTranscode(inputPath, outputPath, inputMeta);
      fallbackUsed = true;
      finalStrategy = 'FULL_TRANSCODE';
    }
  } else if (strategy === 'COPY_VIDEO_TRANSCODE_AUDIO') {
    try {
      await doRemuxAudio(inputPath, outputPath);
    } catch (error: any) {
      log.warn('media_fast_path_failed_falling_back', {
        mediaAssetId,
        requestedStrategy: 'COPY_VIDEO_TRANSCODE_AUDIO',
        videoCodec: inputMeta.videoCodec,
        audioCodec: inputMeta.audioCodec,
        formatName: inputMeta.formatName,
        error: error instanceof Error ? error.message : String(error),
      });
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      await doTranscode(inputPath, outputPath, inputMeta);
      fallbackUsed = true;
      finalStrategy = 'FULL_TRANSCODE';
    }
  } else {
    await doTranscode(inputPath, outputPath, inputMeta);
  }

  // Validate output
  let outputMeta = await doValidate(outputPath);

  // If fast path produced invalid output, fallback to full transcode
  if (
    (!outputMeta.valid || outputMeta.videoCodec !== 'h264') &&
    strategy !== 'FULL_TRANSCODE' &&
    !fallbackUsed
  ) {
    log.warn('media_fast_path_invalid_output_falling_back', {
      mediaAssetId,
      requestedStrategy: strategy,
      error: outputMeta.error ?? 'Invalid output metadata from fast path',
    });
    await fs.promises.rm(outputPath, { force: true }).catch(() => {});
    await doTranscode(inputPath, outputPath, inputMeta);
    fallbackUsed = true;
    finalStrategy = 'FULL_TRANSCODE';
    outputMeta = await doValidate(outputPath);
  }

  if (!outputMeta.valid) {
    throw new Error(outputMeta.error || 'El archivo procesado no es un vídeo válido.');
  }
  if (!outputMeta.durationSec || outputMeta.durationSec <= 0) {
    throw new Error('La duración del archivo procesado no es válida.');
  }
  if (outputMeta.videoCodec !== 'h264') {
    throw new Error(
      `El códec de vídeo procesado (${outputMeta.videoCodec}) no es compatible (se requiere H.264).`,
    );
  }

  if (finalStrategy !== 'REMUX' && outputMeta.hasAudio && outputMeta.audioCodec !== 'aac') {
    throw new Error(
      `El códec de audio procesado (${outputMeta.audioCodec}) no es compatible (se requiere AAC).`,
    );
  }

  if (inputMeta.durationSec > 0) {
    const durationDrift = Math.abs(outputMeta.durationSec - inputMeta.durationSec);
    const allowedDrift = Math.max(1, inputMeta.durationSec * 0.05);
    if (durationDrift > allowedDrift) {
      throw new Error(
        `Discrepancia severa en la duración del vídeo procesado: original ${inputMeta.durationSec}s vs salida ${outputMeta.durationSec}s.`,
      );
    }
  }

  return {
    strategy: finalStrategy,
    metadata: outputMeta,
    fallbackUsed,
  };
}
