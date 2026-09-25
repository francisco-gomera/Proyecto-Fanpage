import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type VideoMetadata = {
  valid: boolean;
  durationSec: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  error?: string;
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
        error: 'El archivo no contiene un stream de vídeo válido.',
      };
    }

    if (isNaN(durationSec) || durationSec <= 0) {
      return {
        valid: false,
        durationSec: 0,
        error: 'La duración del vídeo no es válida.',
      };
    }

    return {
      valid: true,
      durationSec,
      width: videoStream.width,
      height: videoStream.height,
      videoCodec: videoStream.codec_name,
      audioCodec: audioStream?.codec_name,
    };
  } catch (err: any) {
    return {
      valid: false,
      durationSec: 0,
      error: `Error al inspeccionar vídeo con ffprobe: ${err.message}`,
    };
  }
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

export async function optimizeVideo(inputPath: string, outputPath: string): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = [
    '-y',
    '-loglevel',
    'error',
    '-nostats',
    '-i',
    inputPath,
    '-vf',
    "scale='min(1920,iw)':-2",
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '23',
    '-threads',
    String(process.env.FFMPEG_THREADS ?? '1'),
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputPath,
  ];

  await runProcess(ffmpeg, args);
}
