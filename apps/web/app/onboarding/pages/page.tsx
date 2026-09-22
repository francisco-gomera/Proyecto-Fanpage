'use client';
import { useEffect, useMemo, useState } from 'react';
import type { SafeFacebookPageDto } from '@fanpage/contracts';
import { api } from '../../../lib/api';

export default function PageOnboarding() {
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [help, setHelp] = useState(false);
  const [loading, setLoading] = useState(true);
  const available = useMemo(() => pages.filter((page) => page.accessStatus === 'ACTIVE'), [pages]);

  async function load() {
    try {
      const result = await api<SafeFacebookPageDto[]>('/onboarding/pages');
      setPages(result);
      setSelected(
        new Set(
          result.filter((page) => page.selectionStatus === 'SELECTED').map((page) => page.id),
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudieron cargar las Pages.');
    } finally {
      setLoading(false);
    }
  }

  async function sync() {
    setLoading(true);
    try {
      const result = await api<{ pages: SafeFacebookPageDto[] }>('/facebook/pages/sync', {
        method: 'POST',
      });
      setPages(result.pages);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo resincronizar.');
    } finally {
      setLoading(false);
    }
  }

  async function reconnect() {
    const result = await api<{ url: string }>('/facebook/reconnect/start', { method: 'POST' });
    location.href = result.url;
  }

  async function continueToDashboard() {
    try {
      await api('/onboarding/pages/select', {
        method: 'POST',
        body: JSON.stringify({ pageIds: [...selected] }),
      });
      const result = await api<{ nextPath: string }>('/onboarding/complete', { method: 'POST' });
      location.href = result.nextPath;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo completar el onboarding.');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <main style={{ maxWidth: 1050, margin: '55px auto', padding: 24 }}>
      <div className="eyebrow">Configura tu espacio</div>
      <h1 className="title">Elige las Pages que quieres activar</h1>
      <p className="subtitle">Guardamos todas las Pages disponibles; tú decides cuáles usar.</p>
      {error && <div className="error">{error}</div>}
      <div className="actions" style={{ margin: '24px 0' }}>
        <button
          className="btn secondary"
          onClick={() => setSelected(new Set(available.map((page) => page.id)))}
        >
          Seleccionar todas
        </button>
        <button className="btn secondary" onClick={sync} disabled={loading}>
          {loading ? 'Sincronizando…' : 'Resincronizar'}
        </button>
        <button className="btn secondary" onClick={() => setHelp((value) => !value)}>
          No veo una Page
        </button>
      </div>
      {help && (
        <div className="card" style={{ marginBottom: 20 }}>
          <ol>
            <li>Confirma que administras la Page desde tu perfil.</li>
            <li>Pulsa Resincronizar.</li>
            <li>
              Si todavía no aparece,{' '}
              <button className="btn secondary" onClick={reconnect}>
                Actualizar acceso en Facebook
              </button>
            </li>
          </ol>
        </div>
      )}
      <div className="grid">
        {available.map((page) => {
          const checked = selected.has(page.id);
          return (
            <button
              key={page.id}
              className="card"
              style={{ textAlign: 'left', cursor: page.canPublish ? 'pointer' : 'not-allowed' }}
              disabled={!page.canPublish}
              onClick={() =>
                setSelected((current) => {
                  const next = new Set(current);
                  if (checked) next.delete(page.id);
                  else next.add(page.id);
                  return next;
                })
              }
            >
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                {page.pictureUrl && (
                  <img
                    src={page.pictureUrl}
                    alt=""
                    width="50"
                    height="50"
                    style={{ borderRadius: 12 }}
                  />
                )}
                <div style={{ flex: 1 }}>
                  <b>{page.name}</b>
                  <p className="muted" style={{ margin: '5px 0 0' }}>
                    {page.canPublish ? 'Lista para publicar' : 'Falta capacidad para publicar'}
                  </p>
                </div>
                <span className="badge">{checked ? '✓' : '○'}</span>
              </div>
            </button>
          );
        })}
      </div>
      <button
        className="btn"
        style={{ marginTop: 28 }}
        disabled={!selected.size}
        onClick={continueToDashboard}
      >
        Continuar con {selected.size} {selected.size === 1 ? 'Page' : 'Pages'}
      </button>
    </main>
  );
}
