import { beforeEach, describe, expect, it } from 'vitest';
import { TokenVaultService } from './token-vault.service';
describe('TokenVaultService', () => {
  beforeEach(() => {
    process.env.TOKEN_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 7).toString('base64url');
    process.env.TOKEN_ENCRYPTION_ACTIVE_VERSION = '1';
  });
  it('round trips without storing plaintext', () => {
    const vault = new TokenVaultService();
    const encrypted = vault.encrypt('secret-token');
    expect(encrypted.ciphertext).not.toContain('secret-token');
    expect(vault.decrypt(encrypted)).toBe('secret-token');
  });
  it('rejects a forged auth tag', () => {
    const vault = new TokenVaultService();
    const encrypted = vault.encrypt('secret');
    encrypted.authTag = Buffer.alloc(16).toString('base64url');
    expect(() => vault.decrypt(encrypted)).toThrow();
  });
});
