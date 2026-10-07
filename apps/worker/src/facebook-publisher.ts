import zlib from 'node:zlib';
import { createHmac } from 'node:crypto';
import { classifyMetaError, normalizeFacebookPermalink } from '@fanpage/contracts';

export type PublishedObject = {
  objectId: string;
  postId?: string;
  providerRequestId?: string;
  processingRequired: boolean;
};

export type VideoProcessingStatus = 'PROCESSING' | 'READY' | 'ERROR';

export interface FacebookPublisher {
  publishPhoto(input: {
    pageId: string;
    token: string;
    mediaUrl: string;
    message: string;
  }): Promise<PublishedObject>;
  publishVideo(input: {
    pageId: string;
    token: string;
    mediaUrl: string;
    message: string;
    thumbUrl?: string;
  }): Promise<PublishedObject>;
  getVideoStatus(input: { objectId: string; token: string }): Promise<VideoProcessingStatus>;
  publishPageComment(input: {
    objectId: string;
    token: string;
    message: string;
  }): Promise<{ commentId: string }>;
  getPermalink(input: { objectId: string; token: string }): Promise<string | null>;
  reconcilePublishedPost(input: {
    pageId: string;
    token: string;
    type: 'IMAGE' | 'VIDEO';
    message: string;
    attemptStartedAt?: Date;
  }): Promise<(PublishedObject & { ambiguous?: false }) | { ambiguous: true } | null>;
}

function decodeBody(buffer: Buffer, encodingHeader: string | null): Buffer {
  const encoding = encodingHeader?.toLowerCase().trim();

  switch (encoding) {
    case undefined:
    case null:
    case '':
    case 'identity':
      if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
        return zlib.gunzipSync(buffer);
      }
      return buffer;

    case 'gzip':
    case 'x-gzip':
      return zlib.gunzipSync(buffer);

    case 'deflate':
      try {
        return zlib.inflateSync(buffer);
      } catch {
        return zlib.inflateRawSync(buffer);
      }

    case 'br':
      return zlib.brotliDecompressSync(buffer);

    case 'zstd':
      if ('zstdDecompressSync' in zlib && typeof (zlib as any).zstdDecompressSync === 'function') {
        return (zlib as any).zstdDecompressSync(buffer);
      }
      throw new Error('Zstd response received but current Node runtime cannot decode it');

    default:
      if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
        return zlib.gunzipSync(buffer);
      }
      throw new Error(`Unsupported Content-Encoding from Meta: ${encoding}`);
  }
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const arrayBuffer = await response.arrayBuffer();
  const rawBuffer = Buffer.from(arrayBuffer);

  try {
    return JSON.parse(rawBuffer.toString('utf8')) as T;
  } catch {
    // fallback defensivo si proxy/CDN ignoró identity o si venía comprimido
  }

  const encoding = response.headers.get('content-encoding');
  const decodedBuffer = decodeBody(rawBuffer, encoding);

  return JSON.parse(decodedBuffer.toString('utf8')) as T;
}

export class MetaFacebookPublisher implements FacebookPublisher {
  private get base() {
    return `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION}`;
  }

  private proof(t: string) {
    return createHmac('sha256', process.env.META_APP_SECRET!).update(t).digest('hex');
  }

  private async call<T>(
    path: string,
    token: string,
    method = 'GET',
    body?: Record<string, string>,
  ): Promise<T> {
    const url = new URL(`${this.base}/${path}`);
    url.searchParams.set('access_token', token);
    url.searchParams.set('appsecret_proof', this.proof(token));

    type GraphResult = T & {
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
        is_transient?: boolean;
        fbtrace_id?: string;
      };
    };

    const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    const isPost = method.toUpperCase() === 'POST';

    // Micro-pacing with jitter on live environment
    if (!isTest) {
      const initialJitter = Math.floor(Math.random() * 80) + 20;
      await new Promise((resolve) => setTimeout(resolve, initialJitter));
    }

    // Retries: GET (idempotent reads) up to 3 attempts with backoff.
    // POST (mutating write): strictly 1 attempt; if connection breaks mid-flight,
    // classify as AMBIGUOUS_WRITE to trigger reconciliation rather than blind duplicate posts.
    const maxAttempts = isPost ? 1 : 3;
    let response: Response | undefined;
    let result: GraphResult | undefined;
    let lastNetworkError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        response = await fetch(url, {
          method,
          headers: {
            accept: 'application/json',
            'accept-encoding': 'identity',
            ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          },
          body: body ? new URLSearchParams(body) : undefined,
        });
        result = await parseJsonResponse<GraphResult>(response);

        // If Meta returned a transient rate limit (429) or transient 5xx on a GET request
        if (
          !isPost &&
          (result?.error?.is_transient || response.status === 429 || response.status >= 500)
        ) {
          if (attempt < maxAttempts - 1 && !isTest) {
            const delay =
              Math.floor(300 * Math.pow(1.8, attempt)) + Math.floor(Math.random() * 200);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
        }

        lastNetworkError = undefined;
        break;
      } catch (failure) {
        lastNetworkError = failure;
        if (!isPost && attempt < maxAttempts - 1) {
          const delay = isTest
            ? 0
            : Math.floor(250 * Math.pow(1.8, attempt)) + Math.floor(Math.random() * 200);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
      }
    }

    // Network timeout or socket disconnection
    if (lastNetworkError) {
      const cause = lastNetworkError instanceof Error ? lastNetworkError.cause : undefined;
      const rawCode =
        cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
      const code =
        typeof rawCode === 'string' && /^[A-Z0-9_]+$/.test(rawCode)
          ? rawCode
          : 'META_NETWORK_ERROR';

      if (isPost) {
        // Network severed during POST: result is unknown and could have created a post on Meta
        const classified = classifyMetaError({ isTimeout: true, method: 'POST', code });
        throw Object.assign(new Error(classified.userMessage), {
          code: 'AMBIGUOUS_WRITE',
          category: 'AMBIGUOUS_WRITE',
          retryable: false,
          originalCode: code,
        });
      }

      throw Object.assign(new Error(`No se pudo completar la conexión con Meta (${code}).`), {
        code,
        category: 'TRANSIENT',
        retryable: true,
      });
    }

    if (!response || !result) {
      if (isPost) {
        throw Object.assign(new Error('Respuesta ambigua al enviar publicación a Meta.'), {
          code: 'AMBIGUOUS_WRITE',
          category: 'AMBIGUOUS_WRITE',
          retryable: false,
        });
      }
      throw Object.assign(new Error('No se pudo completar la conexión con Meta.'), {
        code: 'META_NETWORK_ERROR',
        category: 'TRANSIENT',
        retryable: true,
      });
    }

    if (!response.ok || result.error) {
      const errorMeta = result.error;
      const classified = classifyMetaError({
        status: response.status,
        code: errorMeta?.code,
        subcode: errorMeta?.error_subcode,
        isTransient: Boolean(errorMeta?.is_transient),
        method,
        message: errorMeta?.message,
        providerRequestId: errorMeta?.fbtrace_id,
      });

      const err = new Error(classified.userMessage) as Error & {
        code: string;
        category: string;
        retryable: boolean;
        meta: unknown;
      };
      err.code = classified.code ?? String(response.status);
      err.category = classified.category;
      err.retryable = classified.isTransient;
      err.meta = {
        code: errorMeta?.code,
        subcode: errorMeta?.error_subcode,
        requestId: errorMeta?.fbtrace_id,
      };

      // 5xx on POST is treated as ambiguous write to prevent double-posting
      if (isPost && response.status >= 500) {
        err.category = 'AMBIGUOUS_WRITE';
        err.code = 'AMBIGUOUS_WRITE';
        err.retryable = false;
      }

      throw err;
    }

    return result as T;
  }

  async publishPhoto(i: { pageId: string; token: string; mediaUrl: string; message: string }) {
    const r = await this.call<{ id: string; post_id?: string }>(
      `${i.pageId}/photos`,
      i.token,
      'POST',
      { url: i.mediaUrl, message: i.message, published: 'true' },
    );
    return { objectId: r.id, postId: r.post_id, processingRequired: false };
  }

  async publishVideo(i: {
    pageId: string;
    token: string;
    mediaUrl: string;
    message: string;
    thumbUrl?: string;
  }) {
    const body: Record<string, string> = {
      file_url: i.mediaUrl,
      description: i.message,
    };
    if (i.thumbUrl) {
      body.thumb_url = i.thumbUrl;
    }
    const r = await this.call<{ id: string }>(`${i.pageId}/videos`, i.token, 'POST', body);
    return { objectId: r.id, processingRequired: true };
  }

  async getVideoStatus(i: { objectId: string; token: string }) {
    const r = await this.call<{ status?: { video_status?: string; processing_progress?: number } }>(
      `${i.objectId}?fields=status`,
      i.token,
    );
    const s = r.status?.video_status?.toLowerCase();
    return s === 'ready' ? 'READY' : s === 'error' ? 'ERROR' : 'PROCESSING';
  }

  async publishPageComment(i: { objectId: string; token: string; message: string }) {
    const r = await this.call<{ id: string }>(`${i.objectId}/comments`, i.token, 'POST', {
      message: i.message,
    });
    return { commentId: r.id };
  }

  async getPermalink(i: { objectId: string; token: string }) {
    const r = await this.call<{ permalink_url?: string }>(
      `${i.objectId}?fields=permalink_url`,
      i.token,
    );
    return normalizeFacebookPermalink(r.permalink_url);
  }

  async reconcilePublishedPost(i: {
    pageId: string;
    token: string;
    type: 'IMAGE' | 'VIDEO';
    message: string;
    attemptStartedAt?: Date;
  }): Promise<(PublishedObject & { ambiguous?: false }) | { ambiguous: true } | null> {
    try {
      const trimmedTarget = i.message.trim();
      const attemptTime = i.attemptStartedAt ? i.attemptStartedAt.getTime() : Date.now();
      const minTime = attemptTime - 60_000;
      const maxTime = attemptTime + 5 * 60_000;

      const isWithinWindow = (createdTimeStr?: string) => {
        if (!createdTimeStr || !i.attemptStartedAt) return true;
        const t = new Date(createdTimeStr).getTime();
        return !isNaN(t) && t >= minTime && t <= maxTime;
      };

      if (i.type === 'IMAGE') {
        const feed = await this.call<{
          data?: Array<{ id: string; message?: string; created_time?: string }>;
        }>(`${i.pageId}/feed?fields=id,message,created_time&limit=25`, i.token);

        if (feed.data?.length) {
          const matches = feed.data.filter(
            (p) =>
              (p.message ?? '').trim() === trimmedTarget &&
              trimmedTarget.length > 0 &&
              isWithinWindow(p.created_time),
          );
          if (matches.length > 1) {
            return { ambiguous: true };
          }
          const first = matches[0];
          if (matches.length === 1 && first) {
            return {
              objectId: first.id,
              postId: first.id,
              processingRequired: false,
            };
          }
        }
      } else {
        const videos = await this.call<{
          data?: Array<{
            id: string;
            description?: string;
            status?: { video_status?: string };
            created_time?: string;
          }>;
        }>(`${i.pageId}/videos?fields=id,description,status,created_time&limit=25`, i.token);

        if (videos.data?.length) {
          const matches = videos.data.filter(
            (v) =>
              (v.description ?? '').trim() === trimmedTarget &&
              trimmedTarget.length > 0 &&
              isWithinWindow(v.created_time),
          );
          if (matches.length > 1) {
            return { ambiguous: true };
          }
          const first = matches[0];
          if (matches.length === 1 && first) {
            const isReady = first.status?.video_status?.toLowerCase() === 'ready';
            return {
              objectId: first.id,
              processingRequired: !isReady,
            };
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }
}
