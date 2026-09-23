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
  it('detects when rotation is needed and re-encrypts with active key version', () => {
    const v = new TokenVault();
    const tokenV1 = v.encrypt('rotate-me');
    expect(tokenV1.keyVersion).toBe(1);
    expect(v.needsRotation(tokenV1)).toBe(false);

    // Simulate key rotation to V2
    process.env.TOKEN_ENCRYPTION_KEY_V2 = Buffer.alloc(32, 9).toString('base64url');
    process.env.TOKEN_ENCRYPTION_ACTIVE_VERSION = '2';

    expect(v.needsRotation(tokenV1)).toBe(true);
    const tokenV2 = v.rotate(tokenV1);
    expect(tokenV2.keyVersion).toBe(2);
    expect(v.needsRotation(tokenV2)).toBe(false);
    expect(v.decrypt(tokenV2)).toBe('rotate-me');
  });
  it('redacts nested secrets', () =>
    expect(redactSecrets({ access_token: 'x', safe: { cookie: 'y', id: 'z' } })).toEqual({
      access_token: '[REDACTED]',
      safe: { cookie: '[REDACTED]', id: 'z' },
    }));
});
