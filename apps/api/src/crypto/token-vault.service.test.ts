import { beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('rotates stored database tokens from V1 to V2', async () => {
    const vault = new TokenVaultService();
    const v1Encrypted = vault.encrypt('facebook-user-token');

    // Upgrade to V2
    process.env.TOKEN_ENCRYPTION_KEY_V2 = Buffer.alloc(32, 9).toString('base64url');
    process.env.TOKEN_ENCRYPTION_ACTIVE_VERSION = '2';

    const mockPrisma = {
      metaConnection: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'conn-1',
            userTokenCiphertext: v1Encrypted.ciphertext,
            userTokenIv: v1Encrypted.iv,
            userTokenAuthTag: v1Encrypted.authTag,
            encryptionKeyVersion: 1,
          },
        ]),
        update: vi.fn().mockResolvedValue({}),
      },
      facebookPage: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const res = await vault.rotateStoredTokens(mockPrisma as any);
    expect(res.rotatedConnections).toBe(1);
    expect(res.rotatedPages).toBe(0);
    expect(mockPrisma.metaConnection.update).toHaveBeenCalledWith({
      where: { id: 'conn-1' },
      data: expect.objectContaining({
        encryptionKeyVersion: 2,
      }),
    });
  });
});
