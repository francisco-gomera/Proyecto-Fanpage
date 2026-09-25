import { describe, expect, it } from 'vitest';
import { runProcess } from './video-optimizer';

describe('video-optimizer runProcess supervision (FASE 10, FASE 22)', () => {
  it('successfully executes a quick command returning stdout', async () => {
    // node -e "console.log('ffmpeg mock ok')"
    const { stdout } = await runProcess(process.execPath, ['-e', 'console.log("ffmpeg mock ok")'], {
      timeoutMs: 5000,
    });
    expect(stdout.trim()).toBe('ffmpeg mock ok');
  });

  it('FASE 22: enforces application timeout, kills process and rejects with FFMPEG_TIMEOUT', async () => {
    // Run a script that sleeps longer than timeoutMs
    const startTime = Date.now();
    await expect(
      runProcess(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 30000)'], // sleeps 30 seconds
        { timeoutMs: 250 }, // times out in 250ms
      ),
    ).rejects.toMatchObject({
      code: 'FFMPEG_TIMEOUT',
      category: 'TIMEOUT',
    });
    const elapsed = Date.now() - startTime;
    // Should terminate around 250ms, well below 5 seconds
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
    // Generate 128KB of stderr with maxStderrBytes set to 1024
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
