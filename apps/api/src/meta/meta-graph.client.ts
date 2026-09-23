import { logger } from '@fanpage/logger';
import { Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { MetaApiError } from '@fanpage/contracts';

type GraphError = {
  error?: { code?: number; error_subcode?: number; is_transient?: boolean; fbtrace_id?: string };
};
@Injectable()
export class MetaGraphClient {
  private get baseUrl() {
    return `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION}`;
  }
  private proof(token: string) {
    return createHmac('sha256', process.env.META_APP_SECRET!).update(token).digest('hex');
  }
  private async request<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
    const url = new URL(`${this.baseUrl}/${path.replace(/^\//, '')}`);
    const { token, ...requestInit } = init;
    if (token) {
      url.searchParams.set('access_token', token);
      url.searchParams.set('appsecret_proof', this.proof(token));
    }
    const response = await fetch(url, requestInit);
    const body = (await response.json()) as T & GraphError;
    if (!response.ok || body.error)
      throw this.normalize(
        body.error,
        response.status,
        response.headers.get('x-fb-trace-id') ?? undefined,
      );
    return body;
  }
  private normalize(error: GraphError['error'], status: number, requestId?: string): MetaApiError {
    const auth = status === 401 || error?.code === 190;
    const permission = status === 403 || error?.code === 10;
    const rate = status === 429 || error?.code === 4 || error?.code === 17;
    return {
      category: auth
        ? 'AUTH'
        : permission
          ? 'PERMISSION'
          : rate
            ? 'RATE_LIMIT'
            : status >= 500 || error?.is_transient
              ? 'TRANSIENT'
              : status < 500
                ? 'VALIDATION'
                : 'UNKNOWN',
      code: String(error?.code ?? status),
      subcode: error?.error_subcode ? String(error.error_subcode) : undefined,
      isTransient: Boolean(error?.is_transient || rate || status >= 500),
      userMessage: auth
        ? 'Reconecta Facebook para renovar el acceso.'
        : permission
          ? 'Esta Page ya no concede permiso para realizar esta acción.'
          : rate
            ? 'Meta limitó temporalmente las solicitudes; volveremos a intentarlo.'
            : 'Meta rechazó la solicitud. Revisa el contenido y vuelve a intentarlo.',
      providerRequestId: error?.fbtrace_id ?? requestId,
    };
  }
  async exchangeCode(code: string) {
    const url = new URL(`${this.baseUrl}/oauth/access_token`);
    url.searchParams.set('client_id', process.env.META_APP_ID!);
    url.searchParams.set('client_secret', process.env.META_APP_SECRET!);
    url.searchParams.set('redirect_uri', process.env.META_REDIRECT_URI!);
    url.searchParams.set('code', code);
    let response: Response;
    let body: { access_token?: string; expires_in?: number; error?: any };
    try {
      response = await fetch(url);
      body = (await response.json()) as any;
    } catch (netErr: any) {
      const errLog = `[exchangeCode Network Error] ${new Date().toISOString()}: ${netErr?.message} ${netErr?.stack}\n`;
      logger.error(errLog, undefined, { context: 'MetaGraphClient' });
      throw netErr;
    }

    if (!response.ok || !body.access_token) {
      const errLog = `[exchangeCode Response Error] ${new Date().toISOString()}: status=${response.status}, body=${JSON.stringify(body)}\n`;
      logger.error(errLog, undefined, { context: 'MetaGraphClient' });
      throw new Error(
        `Meta token exchange failed (${response.status}): ${body?.error?.message || JSON.stringify(body)}`,
      );
    }
    return { token: body.access_token, expiresIn: body.expires_in };
  }
  inspectToken(token: string) {
    return this.request<{
      data: {
        app_id: string;
        user_id: string;
        is_valid: boolean;
        expires_at: number;
        scopes: string[];
      };
    }>(`debug_token?input_token=${encodeURIComponent(token)}`, {
      token: `${process.env.META_APP_ID}|${process.env.META_APP_SECRET}`,
    });
  }
  getProfile(token: string) {
    return this.request<{
      id: string;
      name?: string;
      email?: string;
      picture?: { data?: { url?: string } };
    }>('me?fields=id,name,email,picture', { token });
  }
  async listManagedPages(token: string) {
    type Page = {
      id: string;
      name: string;
      access_token: string;
      tasks?: string[];
      picture?: { data?: { url?: string } };
    };
    type PageResponse = {
      data: Array<{
        id: Page['id'];
        name: Page['name'];
        access_token: Page['access_token'];
        tasks?: Page['tasks'];
        picture?: Page['picture'];
      }>;
      paging?: { cursors?: { after?: string }; next?: string };
    };
    const pages: Page[] = [];
    const seenCursors = new Set<string>();
    let path = 'me/accounts?fields=id,name,access_token,tasks,picture&limit=100';
    while (path) {
      const response: PageResponse = await this.request<PageResponse>(path, { token });
      pages.push(...response.data);
      const after: string | undefined = response.paging?.cursors?.after;
      if (!response.paging?.next || !after || seenCursors.has(after)) break;
      seenCursors.add(after);
      path = `me/accounts?fields=id,name,access_token,tasks,picture&limit=100&after=${encodeURIComponent(after)}`;
    }
    return pages;
  }
}
