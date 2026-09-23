import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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

export async function getVideoMetadata(
  inputPath: string,
): Promise<{ durationSec: number; width?: number; height?: number }> {
  const ffprobe = findFfprobe();
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', inputPath];

  return new Promise((resolve) => {
    execFile(ffprobe, args, (err, stdout) => {
      if (err) {
        return resolve({ durationSec: 0 });
      }
      try {
        const data = JSON.parse(stdout);
        const durationSec = parseFloat(data.format?.duration || '0');
        const videoStream = data.streams?.find((s: any) => s.codec_type === 'video');
        resolve({
          durationSec: isNaN(durationSec) ? 0 : durationSec,
          width: videoStream?.width,
          height: videoStream?.height,
        });
      } catch {
        resolve({ durationSec: 0 });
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
  // -ss seek to timestamp (50% of duration)
  // -vframes 1 : single frame
  // -vf scale='min(640,iw)':-2 : scale max 640px width, preserve aspect ratio and even dimensions
  // -c:v libwebp -quality 80 : lightweight WebP image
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
