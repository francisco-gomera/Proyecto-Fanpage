import { describe, expect, it, vi } from 'vitest';
import {
  runProcess,
  parseFps,
  parseRotation,
  selectVideoProcessingStrategy,
  buildRemuxArgs,
  buildAudioTranscodeArgs,
  buildFullTranscodeArgs,
  processVideoForPublication,
  VideoMetadata,
} from './video-optimizer';

describe('video-optimizer runProcess supervision (FASE 10, FASE 22)', () => {
  it('successfully executes a quick command returning stdout', async () => {
    const { stdout } = await runProcess(process.execPath, ['-e', 'console.log("ffmpeg mock ok")'], {
      timeoutMs: 5000,
    });
    expect(stdout.trim()).toBe('ffmpeg mock ok');
  });

  it('FASE 22: enforces application timeout, kills process and rejects with FFMPEG_TIMEOUT', async () => {
    const startTime = Date.now();
    await expect(
      runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 250 }),
    ).rejects.toMatchObject({
      code: 'FFMPEG_TIMEOUT',
      category: 'TIMEOUT',
    });
    const elapsed = Date.now() - startTime;
    expect(elapsed).toBeLessThan(4000);
  });

  it('captures process failure with error code when exit code is non-zero', async () => {
    await expect(
      runProcess(process.execPath, ['-e', 'console.error("test error output"); process.exit(2)'], {
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({
      code: 'PROCESS_FAILED',
      exitCode: 2,
    });
  });

  it('caps stderr buffer size to avoid unbounded memory accumulation', async () => {
    const script = `
      for (let i = 0; i < 1000; i++) {
        process.stderr.write("A".repeat(128));
      }
      process.exit(1);
    `;
    const err = await runProcess(process.execPath, ['-e', script], {
      timeoutMs: 5000,
      maxStderrBytes: 512,
    }).catch((e) => e);

    expect(err).toBeDefined();
    expect(err.code).toBe('PROCESS_FAILED');
    expect(err.stderr.length).toBeLessThanOrEqual(1024);
  });
});

describe('parseFps & parseRotation', () => {
  it('correctly parses fractions, decimals, and special cases in fps', () => {
    expect(parseFps('30000/1001')).toBeCloseTo(29.97, 2);
    expect(parseFps('30/1')).toBe(30);
    expect(parseFps('24')).toBe(24);
    expect(parseFps('0/0')).toBeUndefined();
    expect(parseFps('0')).toBeUndefined();
    expect(parseFps('')).toBeUndefined();
    expect(parseFps(undefined)).toBeUndefined();
  });

  it('correctly extracts rotation metadata from tags or side_data_list', () => {
    expect(parseRotation({ tags: { rotate: '90' } })).toBe(90);
    expect(parseRotation({ tags: { rotate: '-90' } })).toBe(-90);
    expect(
      parseRotation({
        side_data_list: [{ side_data_type: 'Display Matrix', rotation: 180 }],
      }),
    ).toBe(180);
    expect(parseRotation({})).toBeUndefined();
    expect(parseRotation(undefined)).toBeUndefined();
  });
});

describe('selectVideoProcessingStrategy (Fase 2, Fase 22)', () => {
  const baseMeta: VideoMetadata = {
    valid: true,
    durationSec: 10,
    width: 1920,
    height: 1080,
    videoCodec: 'h264',
    audioCodec: 'aac',
    pixelFormat: 'yuv420p',
    fps: 30,
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    hasAudio: true,
  };

  it('Caso 1: h264 + aac + yuv420p + 1080p + 30fps -> REMUX', () => {
    expect(selectVideoProcessingStrategy(baseMeta)).toBe('REMUX');
  });

  it('Caso 2: h264 + sin audio + yuv420p + 720p -> REMUX', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      width: 1280,
      height: 720,
      hasAudio: false,
      audioCodec: undefined,
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('REMUX');
  });

  it('Caso 3: h264 + opus (no-AAC) + yuv420p + 1080p + 30fps -> COPY_VIDEO_TRANSCODE_AUDIO', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      audioCodec: 'opus',
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('COPY_VIDEO_TRANSCODE_AUDIO');
  });

  it('Caso 4: hevc/h265 + aac -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      videoCodec: 'hevc',
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });

  it('Caso 5: h264 + aac + 4K (3840x2160) -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      width: 3840,
      height: 2160,
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });

  it('Caso 6: h264 + aac + yuv444p (pixel format incompatible) -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      pixelFormat: 'yuv444p',
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });

  it('Caso 7: h264 + aac + pixelFormat undefined -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      pixelFormat: undefined,
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });

  it('Caso 8: videoCodec undefined -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      videoCodec: undefined,
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });

  it('Caso 9: VIDEO_SMART_PROCESSING_ENABLED=false forces FULL_TRANSCODE', () => {
    const orig = process.env.VIDEO_SMART_PROCESSING_ENABLED;
    try {
      process.env.VIDEO_SMART_PROCESSING_ENABLED = 'false';
      expect(selectVideoProcessingStrategy(baseMeta)).toBe('FULL_TRANSCODE');
    } finally {
      process.env.VIDEO_SMART_PROCESSING_ENABLED = orig;
    }
  });

  it('incompatible container format (e.g. avi) -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      formatName: 'avi',
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });

  it('fps > 60 -> FULL_TRANSCODE', () => {
    const meta: VideoMetadata = {
      ...baseMeta,
      fps: 120,
    };
    expect(selectVideoProcessingStrategy(meta)).toBe('FULL_TRANSCODE');
  });
});

describe('FFmpeg Argument Builders (Fase 24)', () => {
  it('buildRemuxArgs creates stream-copy args without libx264 or scale', () => {
    const args = buildRemuxArgs('in.mp4', 'out.mp4');
    expect(args).toContain('-c');
    expect(args).toContain('copy');
    expect(args).toContain('+faststart');
    expect(args).not.toContain('libx264');
    expect(args).not.toContain('aac');
    expect(args).not.toContain('-vf');
  });

  it('buildAudioTranscodeArgs copies video stream and encodes audio with aac', () => {
    const args = buildAudioTranscodeArgs('in.mp4', 'out.mp4');
    expect(args).toContain('-c:v');
    expect(args).toContain('copy');
    expect(args).toContain('-c:a');
    expect(args).toContain('aac');
    expect(args).toContain('128k');
    expect(args).toContain('+faststart');
    expect(args).not.toContain('libx264');
  });

  it('buildFullTranscodeArgs uses configurable preset/crf and scales only when > 1920', () => {
    const args1080p = buildFullTranscodeArgs('in.mp4', 'out.mp4', { width: 1920 });
    expect(args1080p).toContain('libx264');
    expect(args1080p).toContain('-pix_fmt');
    expect(args1080p).toContain('yuv420p');
    expect(args1080p).not.toContain('-vf');

    const args4K = buildFullTranscodeArgs('in.mp4', 'out.mp4', { width: 3840 });
    expect(args4K).toContain('-vf');
    expect(args4K).toContain("scale='min(1920,iw)':-2");
  });
});

describe('processVideoForPublication & Fallback (Fase 25)', () => {
  const compatibleMeta: VideoMetadata = {
    valid: true,
    durationSec: 10,
    width: 1920,
    height: 1080,
    videoCodec: 'h264',
    audioCodec: 'aac',
    pixelFormat: 'yuv420p',
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    hasAudio: true,
  };

  it('selects REMUX and completes without fallback when fast path succeeds', async () => {
    const remuxMock = vi.fn().mockResolvedValue(undefined);
    const transcodeMock = vi.fn().mockResolvedValue(undefined);
    const validateMock = vi.fn().mockResolvedValue({
      valid: true,
      durationSec: 10,
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
    });

    const result = await processVideoForPublication(
      'in.mp4',
      'out.mp4',
      compatibleMeta,
      'media-123',
      {
        remuxVideo: remuxMock,
        transcodeVideo: transcodeMock,
        validateAndExtractMetadata: validateMock,
      },
    );

    expect(result.strategy).toBe('REMUX');
    expect(result.fallbackUsed).toBe(false);
    expect(remuxMock).toHaveBeenCalledWith('in.mp4', 'out.mp4');
    expect(transcodeMock).not.toHaveBeenCalled();
    expect(validateMock).toHaveBeenCalledWith('out.mp4');
  });

  it('falls back to FULL_TRANSCODE when REMUX fails', async () => {
    const remuxMock = vi.fn().mockRejectedValue(new Error('Remux stream error'));
    const transcodeMock = vi.fn().mockResolvedValue(undefined);
    const validateMock = vi.fn().mockResolvedValue({
      valid: true,
      durationSec: 10,
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
    });

    const result = await processVideoForPublication(
      'in.mp4',
      'out.mp4',
      compatibleMeta,
      'media-123',
      {
        remuxVideo: remuxMock,
        transcodeVideo: transcodeMock,
        validateAndExtractMetadata: validateMock,
      },
    );

    expect(result.strategy).toBe('FULL_TRANSCODE');
    expect(result.fallbackUsed).toBe(true);
    expect(remuxMock).toHaveBeenCalled();
    expect(transcodeMock).toHaveBeenCalledWith('in.mp4', 'out.mp4', compatibleMeta);
  });

  it('falls back to FULL_TRANSCODE when COPY_VIDEO_TRANSCODE_AUDIO fails', async () => {
    const opusMeta: VideoMetadata = {
      ...compatibleMeta,
      audioCodec: 'opus',
    };
    const audioTranscodeMock = vi.fn().mockRejectedValue(new Error('Audio encode error'));
    const transcodeMock = vi.fn().mockResolvedValue(undefined);
    const validateMock = vi.fn().mockResolvedValue({
      valid: true,
      durationSec: 10,
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
    });

    const result = await processVideoForPublication('in.mp4', 'out.mp4', opusMeta, 'media-opus', {
      remuxVideoWithAudioTranscode: audioTranscodeMock,
      transcodeVideo: transcodeMock,
      validateAndExtractMetadata: validateMock,
    });

    expect(result.strategy).toBe('FULL_TRANSCODE');
    expect(result.fallbackUsed).toBe(true);
    expect(audioTranscodeMock).toHaveBeenCalled();
    expect(transcodeMock).toHaveBeenCalledWith('in.mp4', 'out.mp4', opusMeta);
  });

  it('throws error when duration drift between input and output exceeds tolerance', async () => {
    const remuxMock = vi.fn().mockResolvedValue(undefined);
    const validateMock = vi.fn().mockResolvedValue({
      valid: true,
      durationSec: 2, // 2s vs 10s (severe truncation)
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
    });

    await expect(
      processVideoForPublication('in.mp4', 'out.mp4', compatibleMeta, 'media-drift', {
        remuxVideo: remuxMock,
        validateAndExtractMetadata: validateMock,
      }),
    ).rejects.toThrow('Discrepancia severa en la duración del vídeo procesado');
  });
});
