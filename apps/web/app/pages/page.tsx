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
  const [selectedAvailable, setSelectedAvailable] = useState<Set<string>>(new Set());
  const [savingAvailable, setSavingAvailable] = useState(false);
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

  const publishableAvailable = useMemo(
    () => groups.available.filter((page) => page.canPublish),
    [groups.available],
  );

  const allAvailableSelected =
    publishableAvailable.length > 0 &&
    publishableAvailable.every((page) => selectedAvailable.has(page.id));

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

  function toggleAvailable(pageId: string) {
    setSelectedAvailable((current) => {
      const next = new Set(current);
      if (next.has(pageId)) {
        next.delete(pageId);
      } else {
        next.add(pageId);
      }
      return next;
    });
  }

  function toggleSelectAllAvailable() {
    if (allAvailableSelected) {
      setSelectedAvailable(new Set());
    } else {
      setSelectedAvailable(new Set(publishableAvailable.map((page) => page.id)));
    }
  }

  async function saveSelectedAvailable() {
    if (selectedAvailable.size === 0) return;
    setSavingAvailable(true);
    setError('');
    try {
      const ids = Array.from(selectedAvailable);
      const results = await Promise.allSettled(
        ids.map((id) =>
          api<SafeFacebookPageDto>(`/facebook/pages/${id}/selection`, {
            method: 'PATCH',
            body: JSON.stringify({ selected: true }),
          }),
        ),
      );

      const succeeded: SafeFacebookPageDto[] = [];
      const failedIds: string[] = [];

      results.forEach((res, index) => {
        if (res.status === 'fulfilled') {
          succeeded.push(res.value);
        } else {
          const failedId = ids[index];
          if (failedId) failedIds.push(failedId);
        }
      });

      if (succeeded.length > 0) {
        const updatedMap = new Map(succeeded.map((p) => [p.id, p]));
        setPages((current) => current.map((item) => updatedMap.get(item.id) ?? item));
        setSelectedAvailable(new Set(failedIds));
        setNotice(
          `${succeeded.length} ${
            succeeded.length === 1 ? 'Page activada' : 'Pages activadas'
          } correctamente.`,
        );
      }

      if (failedIds.length > 0) {
        setError(`No se pudieron activar ${failedIds.length} de las Pages seleccionadas.`);
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'No se pudieron guardar las Pages seleccionadas.',
      );
    } finally {
      setSavingAvailable(false);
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

      <section style={{ marginBottom: 30 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div>
            <h2 style={{ margin: 0 }}>
              Disponibles {groups.available.length > 0 ? `(${groups.available.length})` : ''}
            </h2>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 14 }}>
              Pages detectadas en tu cuenta de Facebook que puedes activar para publicar.
            </p>
          </div>

          {groups.available.length > 0 && (
            <div className="actions" style={{ alignItems: 'center' }}>
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: publishableAvailable.length > 0 ? 'pointer' : 'not-allowed',
                  fontSize: 14,
                  fontWeight: 600,
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: '#f8fafc',
                  border: '1px solid var(--line)',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  style={{
                    width: 17,
                    height: 17,
                    accentColor: 'var(--primary)',
                    cursor: 'pointer',
                  }}
                  checked={allAvailableSelected}
                  disabled={publishableAvailable.length === 0}
                  onChange={toggleSelectAllAvailable}
                />
                <span>
                  {allAvailableSelected
                    ? 'Deseleccionar todas'
                    : `Seleccionar todas (${publishableAvailable.length})`}
                </span>
              </label>

              <button
                className="btn"
                disabled={selectedAvailable.size === 0 || savingAvailable}
                onClick={saveSelectedAvailable}
              >
                {savingAvailable
                  ? 'Guardando…'
                  : `Guardar seleccionadas (${selectedAvailable.size})`}
              </button>
            </div>
          )}
        </div>

        {!groups.available.length && (
          <p className="muted">No hay Pages nuevas disponibles.</p>
        )}

        <div className="grid">
          {groups.available.map((page) => {
            const isChecked = selectedAvailable.has(page.id);
            return (
              <article
                className="card"
                key={page.id}
                style={{
                  border: isChecked ? '1.5px solid var(--primary)' : '1px solid var(--line)',
                  transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
                  boxShadow: isChecked ? '0 4px 12px rgba(79, 70, 229, 0.15)' : undefined,
                }}
              >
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
                  <div style={{ flex: 1 }}>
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

                {page.canPublish ? (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      marginTop: 10,
                      padding: '9px 12px',
                      borderRadius: 8,
                      background: isChecked ? 'var(--primary-light)' : '#f8fafc',
                      border: `1px solid ${isChecked ? 'var(--primary)' : 'var(--line)'}`,
                      cursor: 'pointer',
                      userSelect: 'none',
                    }}
                  >
                    <input
                      type="checkbox"
                      style={{
                        width: 18,
                        height: 18,
                        accentColor: 'var(--primary)',
                        cursor: 'pointer',
                      }}
                      checked={isChecked}
                      onChange={() => toggleAvailable(page.id)}
                    />
                    <span
                      style={{
                        fontWeight: 650,
                        fontSize: 14,
                        color: isChecked ? 'var(--primary)' : 'var(--ink)',
                      }}
                    >
                      {isChecked ? 'Seleccionada para activar' : 'Seleccionar'}
                    </span>
                  </label>
                ) : (
                  <p className="error" style={{ margin: '10px 0 0', fontSize: 13 }}>
                    Falta capacidad para publicar en esta Page.
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </section>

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
