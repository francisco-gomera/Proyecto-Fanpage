import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
export type EncryptedToken = {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
};
export class TokenVault {
  private key(version: number) {
    const raw = process.env[`TOKEN_ENCRYPTION_KEY_V${version}`];
    if (!raw) throw new Error(`Missing token key version ${version}`);
    const key = Buffer.from(raw, 'base64url');
    if (key.length !== 32) throw new Error('Token encryption key must be 32 bytes (base64url)');
    return key;
  }
  encrypt(value: string): EncryptedToken {
    const keyVersion = Number(process.env.TOKEN_ENCRYPTION_ACTIVE_VERSION ?? '1');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(keyVersion), iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return {
      ciphertext: ciphertext.toString('base64url'),
      iv: iv.toString('base64url'),
      authTag: cipher.getAuthTag().toString('base64url'),
      keyVersion,
    };
  }
  getActiveVersion(): number {
    return Number(process.env.TOKEN_ENCRYPTION_ACTIVE_VERSION ?? '1');
  }
  needsRotation(value: EncryptedToken): boolean {
    return value.keyVersion !== this.getActiveVersion();
  }
  rotate(value: EncryptedToken): EncryptedToken {
    if (!this.needsRotation(value)) {
      return value;
    }
    const plaintext = this.decrypt(value);
    return this.encrypt(plaintext);
  }
  decrypt(value: EncryptedToken) {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key(value.keyVersion),
      Buffer.from(value.iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(value.authTag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }
}
const sensitive = /access[_-]?token|authorization|cookie|secret|signed[_-]?url/i;
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        sensitive.test(key) ? '[REDACTED]' : redactSecrets(item),
      ]),
    );
  return value;
}
