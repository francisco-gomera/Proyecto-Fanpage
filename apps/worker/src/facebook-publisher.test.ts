import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaFacebookPublisher } from './facebook-publisher';
describe('publisher contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it('exposes independent comment operation', () =>
    expect(typeof new MetaFacebookPublisher().publishPageComment).toBe('function'));
  it('preserves a safe network error code without exposing the token', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('sensitive URL'), { code: 'ECONNRESET' }),
        }),
      ),
    );
    await expect(
      new MetaFacebookPublisher().publishPageComment({
        objectId: 'video1',
        token: 'synthetic-token',
        message: 'Test',
      }),
    ).rejects.toMatchObject({
      code: 'ECONNRESET',
      message: 'No se pudo completar la conexión con Meta (ECONNRESET).',
    });
  });
  it('preserves the Meta code when Facebook rejects a request', async () => {
    vi.stubEnv('META_APP_SECRET', 'synthetic-secret');
    vi.stubEnv('META_GRAPH_API_VERSION', 'v26.0');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 190, message: 'Invalid token' },
          }),
          { status: 400 },
        ),
      ),
    );
    await expect(
      new MetaFacebookPublisher().publishPageComment({
        objectId: 'video1',
        token: 'synthetic-token',
        message: 'Test',
      }),
    ).rejects.toMatchObject({ code: '190' });
  });
});
