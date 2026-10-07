import { createHmac } from 'node:crypto';
import zlib from 'node:zlib';
import { classifyMetaError } from '@fanpage/contracts';
import { StructuredLogger } from '@fanpage/logger';

const logger = new StructuredLogger({ context: 'MetaAnalyticsClient' });

export type PageAnalyticsProfile = {
  id: string;
  followersCount: number | null;
};

export type PublishedPostMetric = {
  providerPostId: string;
  createdAt: Date;
  likeCount: number;
  commentCount: number;
};

export type DailyPageView = {
  date: Date;
  views: bigint;
};

type GraphError = {
  error?: {
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
    fbtrace_id?: string;
    message?: string;
  };
};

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
    // fallback if compression header was omitted or custom
  }

  const encoding = response.headers.get('content-encoding');
  let decodedBuffer: Buffer;

  try {
    decodedBuffer = decodeBody(rawBuffer, encoding);
  } catch (decodeError) {
    logger.error('Meta response body decompression failed', decodeError, {
      status: response.status,
      contentType: response.headers.get('content-type'),
      contentEncoding: encoding,
      bodyLength: rawBuffer.length,
    });
    throw decodeError;
  }

  return JSON.parse(decodedBuffer.toString('utf8')) as T;
}

export class MetaAnalyticsClient {
  private get baseUrl() {
    return `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION || 'v26.0'}`;
  }

  private proof(token: string): string {
    const secret = process.env.META_APP_SECRET;
    if (!secret || secret === 'none') {
      return '';
    }
    return createHmac('sha256', secret).update(token).digest('hex');
  }

  private async request<T>(
    path: string,
    init: RequestInit & { token?: string; retries?: number; timeoutMs?: number } = {},
  ): Promise<T> {
    const maxRetries = init.retries ?? 3;
    const timeoutMs = init.timeoutMs ?? Number(process.env.META_READ_TIMEOUT_MS || 20000);
    let attempt = 0;

    while (true) {
      try {
        const url = new URL(`${this.baseUrl}/${path.replace(/^\//, '')}`);
        const token = init.token;
        const requestInit: RequestInit = { ...init };
        delete (requestInit as { token?: string }).token;
        delete (requestInit as { retries?: number }).retries;
        delete (requestInit as { timeoutMs?: number }).timeoutMs;

        if (token) {
          url.searchParams.set('access_token', token);
          const proof = this.proof(token);
          if (proof) {
            url.searchParams.set('appsecret_proof', proof);
          }
        }

        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = requestInit.signal
          ? AbortSignal.any([requestInit.signal, timeoutSignal])
          : timeoutSignal;

        const response = await fetch(url, {
          ...requestInit,
          signal,
          headers: {
            accept: 'application/json',
            'accept-encoding': 'identity',
            ...requestInit.headers,
          },
        });

        const body = await parseJsonResponse<T & GraphError>(response);

        if (!response.ok || body.error) {
          const fbTraceId = response.headers.get('x-fb-trace-id') ?? body.error?.fbtrace_id;
          const metaError = classifyMetaError({
            status: response.status,
            code: body.error?.code,
            subcode: body.error?.error_subcode,
            isTransient: body.error?.is_transient,
            message: body.error?.message,
            providerRequestId: fbTraceId,
          });
          throw metaError;
        }

        return body;
      } catch (error: any) {
        const isTransient =
          error &&
          typeof error === 'object' &&
          (error.isTransient ||
            error.category === 'TRANSIENT' ||
            error.category === 'RATE_LIMIT' ||
            error.name === 'TimeoutError' ||
            error.code === 'UND_ERR_CONNECT_TIMEOUT' ||
            error.code === 'ECONNRESET');

        if (attempt < maxRetries && isTransient) {
          attempt++;
          const delay = Math.min(500 * Math.pow(2, attempt), 3000);
          logger.warn(
            `Retrying Meta analytics request (attempt ${attempt}/${maxRetries}) after ${delay}ms`,
            {
              path,
              errorCategory: error.category ?? error.name,
            },
          );
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }

        throw error;
      }
    }
  }

  async getPageAnalyticsProfile(
    pageId: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<PageAnalyticsProfile> {
    const data = await this.request<{ id: string; followers_count?: number }>(
      `/${pageId}?fields=id,followers_count`,
      { token, signal },
    );

    return {
      id: data.id,
      followersCount: typeof data.followers_count === 'number' ? data.followers_count : null,
    };
  }

  async listPublishedPostMetrics(
    pageId: string,
    token: string,
    sinceDate: Date,
    signal?: AbortSignal,
  ): Promise<PublishedPostMetric[]> {
    const sinceUnix = Math.floor(sinceDate.getTime() / 1000);
    const results: PublishedPostMetric[] = [];
    let nextUrl: string | null =
      `/${pageId}/published_posts?fields=id,created_time,reactions.summary(true),comments.summary(true)&since=${sinceUnix}&limit=100`;

    let pagesFetched = 0;
    const maxPages = 10;

    while (nextUrl && pagesFetched < maxPages) {
      if (signal?.aborted) break;

      const path = nextUrl.startsWith('http')
        ? nextUrl.replace(`${this.baseUrl}/`, '').replace(/^\//, '')
        : nextUrl;

      const response: {
        data: Array<{
          id: string;
          created_time: string;
          reactions?: { summary?: { total_count?: number } };
          comments?: { summary?: { total_count?: number } };
        }>;
        paging?: { next?: string };
      } = await this.request(path, { token, signal });

      if (response.data && Array.isArray(response.data)) {
        for (const post of response.data) {
          const postDate = new Date(post.created_time);
          if (postDate >= sinceDate) {
            results.push({
              providerPostId: post.id,
              createdAt: postDate,
              likeCount: post.reactions?.summary?.total_count ?? 0,
              commentCount: post.comments?.summary?.total_count ?? 0,
            });
          }
        }
      }

      nextUrl = response.paging?.next ?? null;
      pagesFetched++;
    }

    return results;
  }

  async getDailyPageViews(
    pageId: string,
    token: string,
    sinceDate: Date,
    untilDate: Date,
    signal?: AbortSignal,
  ): Promise<DailyPageView[]> {
    const sinceUnix = Math.floor(sinceDate.getTime() / 1000);
    const untilUnix = Math.floor(untilDate.getTime() / 1000);
    const metric = process.env.META_INSIGHTS_VIEWS_METRIC || 'page_media_view';

    try {
      const response: {
        data: Array<{
          name: string;
          period: string;
          values: Array<{
            value: number;
            end_time: string;
          }>;
        }>;
      } = await this.request(
        `/${pageId}/insights?metric=${metric}&period=day&since=${sinceUnix}&until=${untilUnix}`,
        { token, signal },
      );

      const metricData = response.data?.[0]?.values ?? [];
      return metricData.map((v) => {
        // Meta end_time is UTC timestamp of next day midnight, so metric day is end_time minus 1 day
        const dateObj = new Date(v.end_time);
        dateObj.setUTCDate(dateObj.getUTCDate() - 1);
        const dayUtc = new Date(
          Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate()),
        );

        return {
          date: dayUtc,
          views: BigInt(v.value ?? 0),
        };
      });
    } catch (err: any) {
      if (
        err?.category === 'PERMISSION' ||
        err?.category === 'AUTH' ||
        err?.code === '10' ||
        err?.code === '100'
      ) {
        logger.warn(
          `Views insights permission or metric missing for Page ${pageId}: ${err.userMessage || err.message}`,
        );
        const permError = new Error('ANALYTICS_PERMISSION_REQUIRED');
        (permError as any).category = 'PERMISSION';
        throw permError;
      }
      throw err;
    }
  }
}
