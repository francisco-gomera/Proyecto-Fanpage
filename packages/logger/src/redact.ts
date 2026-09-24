const SENSITIVE_EXACT_KEYS = new Set([
  'oauthcode',
  'oauth_code',
  'authcode',
  'auth_code',
  'state',
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'password',
  'pass',
  'secret',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'pagetoken',
  'page_token',
  'pagetokenciphertext',
  'pagetokeniv',
  'pagetokenauthtag',
  'metaappsecret',
  'meta_app_secret',
  'signedrequest',
  'signed_request',
  'encryptionkey',
  'encryption_key',
  'encryption_key_v1',
  'encryption_key_v2',
  'r2secretaccesskey',
  'r2_secret_access_key',
  'aws_secret_access_key',
]);

const SAFE_KEYS = new Set([
  'code',
  'lastErrorCode',
  'keyversion',
  'encryptionkeyversion',
  'storagekey',
  'rawstoragekey',
  'processedstoragekey',
  'thumbnailstoragekey',
  'tokentype',
]);

const SENSITIVE_SUBSTRINGS = ['password', 'secret', 'token', 'credential'];

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase().replace(/[-_]/g, '');
  if (SAFE_KEYS.has(lower)) return false;
  if (SENSITIVE_EXACT_KEYS.has(lower)) return true;
  return SENSITIVE_SUBSTRINGS.some((sub) => lower.includes(sub));
}

function sanitizeString(val: string): string {
  if (/^bearer\s+[a-zA-Z0-9._~+/-]+=*/i.test(val)) {
    return 'Bearer [REDACTED]';
  }
  if (/^[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+\.[a-zA-Z0-9-_]+$/.test(val) && val.length > 30) {
    return '[REDACTED_JWT]';
  }
  if (val.includes('?')) {
    return val.replace(
      /([?&](?:code|state|access_token|token|client_secret|appsecret_proof|signed_request)=)[^&]+/gi,
      '$1[REDACTED]',
    );
  }
  return val;
}

export function redactSensitiveData(data: unknown, seen = new WeakSet()): unknown {
  if (data === null || data === undefined) return data;
  if (typeof data === 'string') return sanitizeString(data);
  if (typeof data === 'number' || typeof data === 'boolean' || typeof data === 'bigint')
    return data;
  if (typeof data === 'function') return '[Function]';

  if (typeof data === 'object') {
    if (seen.has(data as object)) {
      return '[Circular]';
    }
    seen.add(data as object);

    if (Array.isArray(data)) {
      return data.map((item) => redactSensitiveData(item, seen));
    }

    if (data instanceof Date) {
      return data.toISOString();
    }

    if (data instanceof Error) {
      const errObj: {
        name: string;
        message: string;
        stack?: string | undefined;
        code?: string | number | undefined;
      } = {
        name: data.name,
        message: sanitizeString(data.message),
      };
      if (data.stack !== undefined) errObj.stack = data.stack;
      if ('code' in data && (data as any).code !== undefined) {
        errObj.code = (data as any).code;
      }
      return errObj;
    }

    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (isSensitiveKey(key)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = redactSensitiveData(value, seen);
      }
    }
    return output;
  }

  return String(data);
}
