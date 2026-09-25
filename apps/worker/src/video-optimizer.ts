import { execFile } from 'node:child_process';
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
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', inputPath];

  return new Promise((resolve) => {
    execFile(ffprobe, args, (err, stdout) => {
      if (err) {
        return resolve({
          valid: false,
          durationSec: 0,
          error: `Error al inspeccionar vídeo con ffprobe: ${err.message}`,
        });
      }
      try {
        const data = JSON.parse(stdout);
        const durationSec = parseFloat(data.format?.duration || '0');
        const videoStream = data.streams?.find((s: any) => s.codec_type === 'video');
        const audioStream = data.streams?.find((s: any) => s.codec_type === 'audio');

        if (!videoStream) {
          return resolve({
            valid: false,
            durationSec: 0,
            error: 'El archivo no contiene un stream de vídeo válido.',
          });
        }

        if (isNaN(durationSec) || durationSec <= 0) {
          return resolve({
            valid: false,
            durationSec: 0,
            error: 'La duración del vídeo no es válida.',
          });
        }

        resolve({
          valid: true,
          durationSec,
          width: videoStream.width,
          height: videoStream.height,
          videoCodec: videoStream.codec_name,
          audioCodec: audioStream?.codec_name,
        });
      } catch (e: any) {
        resolve({
          valid: false,
          durationSec: 0,
          error: `Metadatos de vídeo ilegibles: ${e.message}`,
        });
      }
    });
  });
}

export async function extractWebpThumbnail(
  inputPath: string,
  outputWebpPath: string,
  targetSeconds: number,
): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = [
    '-y',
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

  return new Promise((resolve, reject) => {
    execFile(ffmpeg, args, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`Failed to extract WebP thumbnail: ${err.message}\n${stderr}`));
      } else {
        resolve();
      }
    });
  });
}

export async function optimizeVideo(inputPath: string, outputPath: string): Promise<void> {
  const ffmpeg = findFfmpeg();
  const args = [
    '-y',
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

  await new Promise<void>((resolve, reject) => {
    execFile(ffmpeg, args, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`FFmpeg optimization failed: ${err.message}\n${stderr}`));
      } else {
        resolve();
      }
    });
  });
}
