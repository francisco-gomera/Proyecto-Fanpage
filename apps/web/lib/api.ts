const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export type ApiError = Error & {
  status?: number;
  code?: string;
  category?: string;
  metaCode?: string;
  metaSubcode?: string;
};

export function isAuthOrPermissionApiError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as ApiError;
  return (
    err.status === 401 ||
    err.status === 403 ||
    err.code === 'META_AUTH_REQUIRED' ||
    err.code === 'META_PERMISSION_REQUIRED' ||
    err.category === 'AUTH' ||
    err.category === 'PERMISSION'
  );
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}/v1${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const err = new Error(body.message ?? `Request failed (${response.status})`) as ApiError;
    err.status = response.status;
    if (typeof body.code === 'string') err.code = body.code;
    if (typeof body.category === 'string') err.category = body.category;
    if (typeof body.metaCode === 'string') err.metaCode = body.metaCode;
    if (typeof body.metaSubcode === 'string') err.metaSubcode = body.metaSubcode;
    throw err;
  }
  return response.json();
}
export async function uploadDirect(
  url: string,
  file: File,
  headers: Record<string, string>,
  onProgress: (value: number) => void,
) {
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) =>
      e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error('Upload failed')));
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.send(file);
  });
}
