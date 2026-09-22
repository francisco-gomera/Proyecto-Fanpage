import { beforeEach, describe, expect, it } from 'vitest';
import { redactSecrets, TokenVault } from './index.js';
describe('security', () => {
  beforeEach(() => {
    process.env.TOKEN_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 8).toString('base64url');
    process.env.TOKEN_ENCRYPTION_ACTIVE_VERSION = '1';
  });
  it('authenticates ciphertext', () => {
    const v = new TokenVault();
    const e = v.encrypt('top-secret');
    expect(v.decrypt(e)).toBe('top-secret');
    expect(() => v.decrypt({ ...e, authTag: Buffer.alloc(16).toString('base64url') })).toThrow();
  });
  it('redacts nested secrets', () =>
    expect(redactSecrets({ access_token: 'x', safe: { cookie: 'y', id: 'z' } })).toEqual({
      access_token: '[REDACTED]',
      safe: { cookie: '[REDACTED]', id: 'z' },
    }));
});
