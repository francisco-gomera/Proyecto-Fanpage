import zlib from 'node:zlib';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  classifyMetaError,
  formatFacebookPagePostId,
  normalizeFacebookPermalink,
} from '@fanpage/contracts';
import { getReelsGraphApiVersion } from '@fanpage/config';
import { StructuredLogger } from '@fanpage/logger';

const log = new StructuredLogger({ context: 'MetaFacebookPublisher' });

export type PublishedObject = {
  objectId: string;
  postId?: string;
  providerRequestId?: string;
  processingRequired: boolean;
};

export type VideoProcessingStatus = 'PROCESSING' | 'READY' | 'ERROR';

export type ReelUploadSessionStatus = {
  uploadingStatus: string | undefined;
  bytesTransfered: number | undefined;
  processingStatus: string | undefined;
  publishingStatus: string | undefined;
};

export type PublishReelInput = {
  pageId: string;
  token: string;
  mediaUrl: string;
  message: string;
  isAiGenerated: boolean;
  thumbUrl?: string;
  existingUploadVideoId?: string | null;
  existingUploadPhase?: string | null;
  openMediaStream?: (
    offset?: number,
  ) => Promise<{ stream: Readable | ReadableStream<Uint8Array>; sizeBytes: number }>;
  onUploadSessionStarted?: (session: {
    videoId: string;
    phase: 'START' | 'TRANSFER' | 'FINISH';
  }) => Promise<void>;
  onUploadPhaseReached?: (phase: 'TRANSFER' | 'FINISH') => Promise<void>;
};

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
  publishReel(input: PublishReelInput): Promise<PublishedObject>;
  getVideoStatus(input: { objectId: string; token: string }): Promise<VideoProcessingStatus>;
  getReelUploadStatus?(input: { videoId: string; token: string }): Promise<ReelUploadSessionStatus>;
  getReelIdentifiers?(input: {
    videoId: string;
    pageId?: string;
    token: string;
  }): Promise<{ permalink: string | null; postId?: string }>;
  getVideoIdentifiers?(input: {
    videoId: string;
    pageId?: string;
    token: string;
  }): Promise<{ permalink: string | null; postId?: string }>;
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
    isAiGenerated?: boolean;
    persistedVideoId?: string | null;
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
    return `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION || 'v26.0'}`;
  }

  private get reelsBase() {
    return `https://graph.facebook.com/${getReelsGraphApiVersion()}`;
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
    return this.callWithBase<T>(this.base, path, token, method, body);
  }

  private async callWithBase<T>(
    baseUrl: string,
    path: string,
    token: string,
    method = 'GET',
    body?: Record<string, string>,
    options?: { treatPostFailureAsAmbiguous?: boolean; timeoutMs?: number },
  ): Promise<T> {
    const url = new URL(`${baseUrl}/${path}`);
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
    const treatPostFailureAsAmbiguous = options?.treatPostFailureAsAmbiguous ?? true;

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
        const timeoutMs = options?.timeoutMs ?? Number(process.env.META_READ_TIMEOUT_MS || 20000);
        response = await fetch(url, {
          method,
          headers: {
            accept: 'application/json',
            'accept-encoding': 'identity',
            ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          },
          body: body ? new URLSearchParams(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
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
        cause && typeof cause === 'object' && 'code' in cause
          ? cause.code
          : lastNetworkError instanceof Error && lastNetworkError.name === 'TimeoutError'
            ? 'ETIMEDOUT'
            : undefined;
      const code =
        typeof rawCode === 'string' && /^[A-Z0-9_]+$/.test(rawCode)
          ? rawCode
          : 'META_NETWORK_ERROR';

      if (isPost && treatPostFailureAsAmbiguous) {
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
      if (isPost && treatPostFailureAsAmbiguous) {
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

      // 5xx on POST is treated as ambiguous write to prevent double-posting (when publishing)
      if (isPost && response.status >= 500) {
        if (treatPostFailureAsAmbiguous) {
          err.category = 'AMBIGUOUS_WRITE';
          err.code = 'AMBIGUOUS_WRITE';
          err.retryable = false;
        } else {
          err.category = 'TRANSIENT';
          err.retryable = true;
        }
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
    const normalizedPostId = formatFacebookPagePostId(i.pageId, r.post_id) ?? undefined;
    return { objectId: r.id, postId: normalizedPostId, processingRequired: false };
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

  private buildRuploadError(params: {
    status?: number;
    code?: number | string;
    subcode?: number | string;
    debugType?: string;
    message?: string;
    isTransient?: boolean;
    providerRequestId?: string;
  }) {
    const debugType = params.debugType;
    const isResumableUploadError =
      debugType === 'OffsetInvalidError' || debugType === 'PartialRequestError';
    const isProcessingError = debugType === 'ProcessingFailedError';

    // TRANSFER never publishes; treat network/5xx/offset/partial as retryable (not AMBIGUOUS_WRITE)
    const classified = classifyMetaError({
      status: params.status,
      code: params.code,
      subcode: params.subcode,
      isTransient: Boolean(
        params.isTransient || isResumableUploadError || (params.status ?? 0) >= 500,
      ),
      method: 'GET',
      message: params.message,
      providerRequestId: params.providerRequestId,
    });

    const err = new Error(
      isProcessingError
        ? params.message || 'Meta no pudo procesar la carga del Reel.'
        : classified.userMessage,
    ) as Error & {
      code: string;
      category: string;
      retryable: boolean;
      debugType?: string;
      meta: unknown;
    };
    err.code =
      classified.code && classified.code !== '0'
        ? classified.code
        : debugType || String(params.status ?? 'META_RUPLOAD_ERROR');
    err.category = isProcessingError ? 'VALIDATION' : classified.category;
    err.retryable = isProcessingError ? false : classified.isTransient;
    if (debugType) {
      err.debugType = debugType;
    }
    err.meta = {
      code: params.code,
      subcode: params.subcode,
      debugType,
      requestId: params.providerRequestId,
    };
    return err;
  }

  private async uploadToRupload(params: {
    uploadUrl: string;
    videoId: string;
    token: string;
    mediaUrl: string;
    initialOffset?: number;
    openMediaStream?: PublishReelInput['openMediaStream'];
  }): Promise<void> {
    type RuploadResponse = {
      success?: boolean;
      debug_info?: {
        type?: string;
        message?: string;
        retriable?: boolean;
      };
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
        is_transient?: boolean;
        fbtrace_id?: string;
      };
    };

    const timeoutMs = Number(process.env.META_RUPLOAD_TIMEOUT_MS || 180_000);
    const maxAttempts = 3;
    let offset = params.initialOffset ?? 0;
    let mode: 'file_url' | 'binary' = offset > 0 ? 'binary' : 'file_url';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let response: Response | undefined;
      let body: RuploadResponse | undefined;
      let networkError: unknown;

      log.info('reel_rupload_transfer_attempt', {
        videoId: params.videoId,
        mode,
        offset,
        attempt,
      });

      try {
        if (mode === 'file_url') {
          response = await fetch(params.uploadUrl, {
            method: 'POST',
            headers: {
              Authorization: `OAuth ${params.token}`,
              file_url: params.mediaUrl,
              accept: 'application/json',
              'accept-encoding': 'identity',
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } else {
          if (!params.openMediaStream) {
            throw this.buildRuploadError({
              status: 400,
              message: 'No hay flujo binario disponible para reanudar la carga del Reel.',
            });
          }
          const { stream, sizeBytes } = await params.openMediaStream(offset);
          const remainingBytes = Math.max(0, sizeBytes - offset);
          const webStream =
            stream instanceof Readable
              ? (Readable.toWeb(stream) as unknown as BodyInit)
              : (stream as BodyInit);
          response = await fetch(params.uploadUrl, {
            method: 'POST',
            headers: {
              Authorization: `OAuth ${params.token}`,
              offset: String(offset),
              file_size: String(sizeBytes),
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(remainingBytes),
              accept: 'application/json',
              'accept-encoding': 'identity',
            },
            body: webStream,
            duplex: 'half',
            signal: AbortSignal.timeout(timeoutMs),
          } as RequestInit);
        }

        body = await parseJsonResponse<RuploadResponse>(response);
      } catch (err) {
        networkError = err;
      }

      if (!networkError && response && response.ok && body?.success === true && !body.error) {
        return;
      }

      const debugType = body?.debug_info?.type;
      const errMeta = body?.error;
      const traceId = errMeta?.fbtrace_id ?? response?.headers.get('x-fb-trace-id') ?? undefined;
      const canFallbackToBinary =
        mode === 'file_url' &&
        Boolean(params.openMediaStream) &&
        errMeta?.code !== 190 &&
        errMeta?.code !== 10 &&
        errMeta?.code !== 200;

      // Query session status to see if bytes were already transferred or upload finished
      if (
        attempt < maxAttempts &&
        (networkError ||
          (response && response.status >= 500) ||
          response?.status === 429 ||
          debugType === 'OffsetInvalidError' ||
          debugType === 'PartialRequestError' ||
          body?.debug_info?.retriable ||
          canFallbackToBinary)
      ) {
        try {
          const sessionStatus = await this.getReelUploadStatus({
            videoId: params.videoId,
            token: params.token,
          });
          if (sessionStatus.uploadingStatus === 'complete') {
            return;
          }
          if (
            typeof sessionStatus.bytesTransfered === 'number' &&
            sessionStatus.bytesTransfered > 0 &&
            params.openMediaStream
          ) {
            offset = sessionStatus.bytesTransfered;
            mode = 'binary';
            continue;
          }
        } catch {
          // If status check also fails on final fallback, proceed below
        }

        if (canFallbackToBinary) {
          mode = 'binary';
          offset = 0;
          continue;
        }
      }

      if (networkError) {
        const cause = networkError instanceof Error ? networkError.cause : undefined;
        const rawCode =
          cause && typeof cause === 'object' && 'code' in cause
            ? cause.code
            : networkError instanceof Error && networkError.name === 'TimeoutError'
              ? 'ETIMEDOUT'
              : undefined;
        const code =
          typeof rawCode === 'string' && /^[A-Z0-9_]+$/.test(rawCode)
            ? rawCode
            : 'META_NETWORK_ERROR';
        throw this.buildRuploadError({
          code,
          isTransient: true,
          message: `No se pudo completar la transferencia del Reel (${code}).`,
        });
      }

      throw this.buildRuploadError({
        status: response?.status,
        code: errMeta?.code,
        subcode: errMeta?.error_subcode,
        debugType,
        message: errMeta?.message ?? body?.debug_info?.message,
        isTransient: Boolean(errMeta?.is_transient || body?.debug_info?.retriable),
        providerRequestId: traceId,
      });
    }
  }

  async getReelUploadStatus(i: {
    videoId: string;
    token: string;
  }): Promise<ReelUploadSessionStatus> {
    const r = await this.callWithBase<{
      status?: {
        uploading_phase?: { status?: string; bytes_transfered?: number };
        processing_phase?: { status?: string };
        publishing_phase?: { status?: string };
      };
    }>(this.reelsBase, `${i.videoId}?fields=status`, i.token);

    return {
      uploadingStatus: r.status?.uploading_phase?.status?.toLowerCase(),
      bytesTransfered:
        typeof r.status?.uploading_phase?.bytes_transfered === 'number'
          ? r.status.uploading_phase.bytes_transfered
          : undefined,
      processingStatus: r.status?.processing_phase?.status?.toLowerCase(),
      publishingStatus: r.status?.publishing_phase?.status?.toLowerCase(),
    };
  }

  private async fetchVideoOrReelIdentifiers(
    base: string,
    i: { videoId: string; pageId?: string; token: string },
  ): Promise<{ permalink: string | null; postId?: string }> {
    try {
      const r = await this.callWithBase<{ permalink_url?: string; post_id?: string }>(
        base,
        `${i.videoId}?fields=permalink_url,post_id`,
        i.token,
      );
      const rawPostId =
        typeof r.post_id === 'string' && r.post_id.trim() ? r.post_id.trim() : undefined;
      const postId = rawPostId
        ? (formatFacebookPagePostId(i.pageId, rawPostId) ?? rawPostId)
        : undefined;
      return {
        permalink: normalizeFacebookPermalink(r.permalink_url),
        ...(postId ? { postId } : {}),
      };
    } catch {
      const permalink = await this.getPermalink({ objectId: i.videoId, token: i.token });
      return { permalink };
    }
  }

  getReelIdentifiers(i: {
    videoId: string;
    pageId?: string;
    token: string;
  }): Promise<{ permalink: string | null; postId?: string }> {
    return this.fetchVideoOrReelIdentifiers(this.reelsBase, i);
  }

  getVideoIdentifiers(i: {
    videoId: string;
    pageId?: string;
    token: string;
  }): Promise<{ permalink: string | null; postId?: string }> {
    return this.fetchVideoOrReelIdentifiers(this.base, i);
  }

  async publishReel(i: PublishReelInput): Promise<PublishedObject> {
    let videoId = i.existingUploadVideoId ?? null;
    let uploadUrl = videoId
      ? `https://rupload.facebook.com/video-upload/${getReelsGraphApiVersion()}/${videoId}`
      : null;
    let initialOffset = 0;
    let skipTransfer = i.existingUploadPhase === 'TRANSFER';

    if (videoId && !skipTransfer) {
      const sessionStatus = await this.getReelUploadStatus({ videoId, token: i.token });
      if (sessionStatus.uploadingStatus === 'complete') {
        skipTransfer = true;
      } else if (
        sessionStatus.uploadingStatus === 'error' ||
        sessionStatus.processingStatus === 'error'
      ) {
        // Previous unfinished session errored before FINISH; abandon it and start fresh
        videoId = null;
        uploadUrl = null;
      } else if (typeof sessionStatus.bytesTransfered === 'number') {
        initialOffset = sessionStatus.bytesTransfered;
      }
    }

    if (!videoId || !uploadUrl) {
      const startRes = await this.callWithBase<{ video_id?: string; upload_url?: string }>(
        this.reelsBase,
        `${i.pageId}/video_reels`,
        i.token,
        'POST',
        { upload_phase: 'start' },
        { treatPostFailureAsAmbiguous: false },
      );
      if (!startRes.video_id || !startRes.upload_url) {
        throw Object.assign(new Error('Meta no devolvió video_id ni upload_url en START.'), {
          code: 'META_REEL_START_INVALID',
          category: 'VALIDATION',
          retryable: false,
        });
      }
      videoId = startRes.video_id;
      uploadUrl = startRes.upload_url;
      await i.onUploadSessionStarted?.({ videoId, phase: 'START' });
    }

    if (!skipTransfer) {
      await this.uploadToRupload({
        uploadUrl,
        videoId,
        token: i.token,
        mediaUrl: i.mediaUrl,
        initialOffset,
        openMediaStream: i.openMediaStream,
      });
      await i.onUploadPhaseReached?.('TRANSFER');
    }

    // Persist FINISH phase intention before executing mutating FINISH POST
    await i.onUploadPhaseReached?.('FINISH');

    // Note: thumbUrl is intentionally NOT sent on /video_reels (unsupported by Meta's Reels API)
    const finishBody: Record<string, string> = {
      upload_phase: 'finish',
      video_id: videoId,
      video_state: 'PUBLISHED',
      description: i.message,
    };
    if (i.isAiGenerated === true) {
      finishBody.is_ai_generated = 'true';
    }

    const finishRes = await this.callWithBase<{ success?: boolean }>(
      this.reelsBase,
      `${i.pageId}/video_reels`,
      i.token,
      'POST',
      finishBody,
      { treatPostFailureAsAmbiguous: true },
    );

    if (!finishRes.success) {
      throw Object.assign(new Error('Meta no confirmó el éxito en la fase FINISH del Reel.'), {
        code: 'META_REEL_FINISH_FAILED',
        category: 'VALIDATION',
        retryable: false,
      });
    }

    return {
      objectId: videoId,
      processingRequired: true,
    };
  }

  async getVideoStatus(i: { objectId: string; token: string }) {
    const r = await this.call<{
      status?: {
        video_status?: string;
        processing_progress?: number;
        uploading_phase?: { status?: string };
        processing_phase?: { status?: string };
        publishing_phase?: { status?: string };
      };
    }>(`${i.objectId}?fields=status`, i.token);

    const videoStatus = r.status?.video_status?.toLowerCase();
    if (videoStatus === 'ready') return 'READY';
    if (videoStatus === 'error') return 'ERROR';

    const publishingStatus = r.status?.publishing_phase?.status?.toLowerCase();
    const processingStatus = r.status?.processing_phase?.status?.toLowerCase();
    const uploadingStatus = r.status?.uploading_phase?.status?.toLowerCase();

    if (
      uploadingStatus === 'error' ||
      processingStatus === 'error' ||
      publishingStatus === 'error'
    ) {
      return 'ERROR';
    }
    if (publishingStatus === 'complete') {
      return 'READY';
    }
    return 'PROCESSING';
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
    isAiGenerated?: boolean;
    persistedVideoId?: string | null;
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
      } else if (i.isAiGenerated) {
        const reels = await this.callWithBase<{
          data?: Array<{
            id: string;
            description?: string;
            updated_time?: string;
          }>;
        }>(
          this.reelsBase,
          `${i.pageId}/video_reels?fields=id,description,updated_time&limit=25`,
          i.token,
        );

        // Prefer persisted video_id from START over message matching (avoids duplicate-caption ambiguity)
        if (i.persistedVideoId) {
          const idMatch = reels.data?.find((r) => r.id === i.persistedVideoId);
          if (idMatch) {
            const status = await this.getVideoStatus({
              objectId: idMatch.id,
              token: i.token,
            }).catch(() => 'PROCESSING' as const);
            return {
              objectId: idMatch.id,
              processingRequired: status !== 'READY',
            };
          }

          const sessionStatus = await this.getReelUploadStatus({
            videoId: i.persistedVideoId,
            token: i.token,
          }).catch(() => null);
          if (sessionStatus?.publishingStatus === 'complete') {
            return {
              objectId: i.persistedVideoId,
              processingRequired: false,
            };
          }
          if (
            sessionStatus?.publishingStatus === 'in_progress' ||
            (sessionStatus?.uploadingStatus === 'complete' &&
              sessionStatus?.processingStatus === 'complete')
          ) {
            return {
              objectId: i.persistedVideoId,
              processingRequired: true,
            };
          }
        }

        if (reels.data?.length) {
          const matches = reels.data.filter(
            (r) =>
              (r.description ?? '').trim() === trimmedTarget &&
              trimmedTarget.length > 0 &&
              isWithinWindow(r.updated_time),
          );
          if (matches.length > 1) {
            return { ambiguous: true };
          }
          const first = matches[0];
          if (matches.length === 1 && first) {
            const status = await this.getVideoStatus({
              objectId: first.id,
              token: i.token,
            }).catch(() => 'PROCESSING' as const);
            return {
              objectId: first.id,
              processingRequired: status !== 'READY',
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
