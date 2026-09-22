'use client';
import { useEffect, useMemo, useState } from 'react';
import type { SafeFacebookPageDto } from '@fanpage/contracts';
import { AppShell } from '../../components/app-shell';
import { api } from '../../lib/api';

type SyncResult = {
  discovered: number;
  added: number;
  updated: number;
  accessLost: number;
  restored: number;
  pages: SafeFacebookPageDto[];
};

export default function Pages() {
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const groups = useMemo(
    () => ({
      selected: pages.filter(
        (page) => page.selectionStatus === 'SELECTED' && page.accessStatus === 'ACTIVE',
      ),
      available: pages.filter(
        (page) => page.selectionStatus !== 'SELECTED' && page.accessStatus === 'ACTIVE',
      ),
      attention: pages.filter((page) => page.accessStatus !== 'ACTIVE'),
    }),
    [pages],
  );
  const lastSync = pages
    .map((page) => page.lastSyncedAt)
    .filter(Boolean)
    .sort()
    .at(-1);

  async function load() {
    try {
      setPages(await api('/facebook/pages'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron cargar las Pages.');
    } finally {
      setLoading(false);
    }
  }

  async function sync() {
    setLoading(true);
    try {
      const result = await api<SyncResult>('/facebook/pages/sync', { method: 'POST' });
      setPages(result.pages);
      setNotice(
        `Sincronización lista: ${result.added} nuevas, ${result.restored} recuperadas y ${result.accessLost} requieren atención.`,
      );
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo resincronizar.');
    } finally {
      setLoading(false);
    }
  }

  async function reconnect() {
    try {
      const result = await api<{ url: string }>('/facebook/reconnect/start', { method: 'POST' });
      location.href = result.url;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo actualizar el acceso.');
    }
  }

  async function setSelected(page: SafeFacebookPageDto, selected: boolean) {
    try {
      const updated = await api<SafeFacebookPageDto>(`/facebook/pages/${page.id}/selection`, {
        method: 'PATCH',
        body: JSON.stringify({ selected }),
      });
      setPages((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo cambiar la selección.');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Conexiones</div>
          <h1 className="title">Facebook Pages</h1>
          <p className="subtitle">
            Última sincronización:{' '}
            {lastSync ? new Date(lastSync).toLocaleString() : 'todavía no disponible'}
          </p>
        </div>
        <div className="actions">
          <button className="btn" onClick={sync} disabled={loading}>
            {loading ? 'Sincronizando…' : 'Resincronizar Pages'}
          </button>
          <button className="btn secondary" onClick={reconnect}>
            Actualizar acceso en Facebook
          </button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      {notice && <div className="success">{notice}</div>}
      <PageGroup
        title="Seleccionadas"
        pages={groups.selected}
        empty="No hay Pages activadas para publicar."
        onSelection={setSelected}
      />
      <PageGroup
        title="Disponibles"
        pages={groups.available}
        empty="No hay Pages nuevas disponibles."
        onSelection={setSelected}
      />
      <PageGroup
        title="Requieren atención"
        pages={groups.attention}
        empty="Todas tus Pages tienen acceso vigente."
        onSelection={setSelected}
      />
    </AppShell>
  );
}

function PageGroup({
  title,
  pages,
  empty,
  onSelection,
}: {
  title: string;
  pages: SafeFacebookPageDto[];
  empty: string;
  onSelection: (page: SafeFacebookPageDto, selected: boolean) => Promise<void>;
}) {
  return (
    <section style={{ marginBottom: 30 }}>
      <h2>{title}</h2>
      {!pages.length && <p className="muted">{empty}</p>}
      <div className="grid">
        {pages.map((page) => (
          <article className="card" key={page.id}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              {page.pictureUrl && (
                <img
                  src={page.pictureUrl}
                  alt=""
                  width="48"
                  height="48"
                  style={{ borderRadius: 12 }}
                />
              )}
              <div>
                <h3 style={{ margin: 0 }}>{page.name}</h3>
                <span className={`badge ${page.accessStatus === 'ACTIVE' ? '' : 'warn'}`}>
                  {page.accessStatus}
                </span>
              </div>
            </div>
            <p className="muted">
              Última detección:{' '}
              {page.lastSeenAt ? new Date(page.lastSeenAt).toLocaleString() : 'sin datos'}
            </p>
            <p className="muted">
              {page.canPublish ? 'Lista para publicar' : 'Sin capacidad para publicar'} ·{' '}
              {page.canComment ? 'puede comentar' : 'sin capacidad para comentar'}
            </p>
            {page.accessStatus === 'ACTIVE' ? (
              <button
                className="btn secondary"
                disabled={!page.canPublish}
                onClick={() => onSelection(page, page.selectionStatus !== 'SELECTED')}
              >
                {page.selectionStatus === 'SELECTED' ? 'Desactivar' : 'Activar'}
              </button>
            ) : (
              <p className="error">Actualiza el acceso en Facebook para recuperar esta Page.</p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
