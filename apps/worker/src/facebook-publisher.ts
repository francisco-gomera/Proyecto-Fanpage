import { createHmac } from 'node:crypto';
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
  }): Promise<PublishedObject>;
  getVideoStatus(input: { objectId: string; token: string }): Promise<VideoProcessingStatus>;
  publishPageComment(input: {
    objectId: string;
    token: string;
    message: string;
  }): Promise<{ commentId: string }>;
  getPermalink(input: { objectId: string; token: string }): Promise<string | null>;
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

    // Micro-pacing with jitter to avoid simultaneous millisecond socket spikes on Windows Winsock
    if (!isTest) {
      const initialJitter = Math.floor(Math.random() * 80) + 20;
      await new Promise((resolve) => setTimeout(resolve, initialJitter));
    }

    let response: Response | undefined;
    let result: GraphResult | undefined;
    let lastFailure: unknown;

    // Retry up to 5 times with exponential backoff & jitter for transient network or Meta errors
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        response = await fetch(url, {
          method,
          headers: body ? { 'content-type': 'application/x-www-form-urlencoded' } : undefined,
          body: body ? new URLSearchParams(body) : undefined,
        });
        result = (await response.json()) as GraphResult;

        // If Meta returned a transient rate limit or 5xx server error, wait and retry
        if (result?.error?.is_transient || response.status === 429 || response.status >= 500) {
          if (attempt < 4 && !isTest) {
            const delay = Math.floor(300 * Math.pow(1.8, attempt)) + Math.floor(Math.random() * 200);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
        }

        lastFailure = undefined;
        break;
      } catch (failure) {
        lastFailure = failure;
        if (attempt < 4) {
          const delay = isTest ? 0 : Math.floor(250 * Math.pow(1.8, attempt)) + Math.floor(Math.random() * 200);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
      }
    }

    if (lastFailure) {
      const failure = lastFailure;
      const cause = failure instanceof Error ? failure.cause : undefined;
      const rawCode =
        cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
      const code =
        typeof rawCode === 'string' && /^[A-Z0-9_]+$/.test(rawCode)
          ? rawCode
          : 'META_NETWORK_ERROR';
      // Never include the request URL: it carries the Page token and appsecret_proof.
      throw Object.assign(new Error(`No se pudo completar la conexión con Meta (${code}).`), {
        code,
        retryable: true,
      });
    }
    if (!response.ok || result.error) {
      const error = new Error(result.error?.message ?? 'Meta request failed') as Error & {
        meta?: unknown;
        retryable?: boolean;
        code?: string;
      };
      error.code = String(result.error?.code ?? response.status);
      error.meta = {
        code: result.error?.code,
        subcode: result.error?.error_subcode,
        requestId: result.error?.fbtrace_id,
      };
      error.retryable = Boolean(
        result.error?.is_transient || response.status === 429 || response.status >= 500,
      );
      throw error;
    }
    return result;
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
  async publishVideo(i: { pageId: string; token: string; mediaUrl: string; message: string }) {
    const r = await this.call<{ id: string }>(`${i.pageId}/videos`, i.token, 'POST', {
      file_url: i.mediaUrl,
      description: i.message,
    });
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
    return r.permalink_url ?? null;
  }
}
