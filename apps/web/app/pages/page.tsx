'use client';
import { useEffect, useState } from 'react';
import { AppShell } from '../../components/app-shell';
import { api } from '../../lib/api';
type Page = {
  id: string;
  name: string;
  pictureUrl?: string;
  status: string;
  grantedTasks: string[];
  lastSyncedAt?: string;
};
export default function Pages() {
  const [pages, setPages] = useState<Page[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  async function load() {
    try {
      setPages(await api('/facebook/pages'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error');
    } finally {
      setLoading(false);
    }
  }
  async function sync() {
    setLoading(true);
    try {
      setPages(await api('/facebook/pages/sync', { method: 'POST' }));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error');
    } finally {
      setLoading(false);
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
          <p className="subtitle">Pages persistidas y disponibles para publicar.</p>
        </div>
        <button className="btn" onClick={sync} disabled={loading}>
          {loading ? 'Sincronizando…' : 'Sincronizar Pages'}
        </button>
      </div>
      {error && (
        <div className="error">
          {error}{' '}
          <a href="/login">
            <b>Reconectar</b>
          </a>
        </div>
      )}
      <div className="grid">
        {pages.map((p) => (
          <article className="card" key={p.id}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              {p.pictureUrl && (
                <img
                  src={p.pictureUrl}
                  alt=""
                  width="48"
                  height="48"
                  style={{ borderRadius: 12 }}
                />
              )}
              <div>
                <h3 style={{ margin: 0 }}>{p.name}</h3>
                <span className={`badge ${p.status === 'ACTIVE' ? '' : 'warn'}`}>{p.status}</span>
              </div>
            </div>
            <p className="muted">
              {p.grantedTasks.length ? p.grantedTasks.join(' · ') : 'Sin capacidades informadas'}
            </p>
          </article>
        ))}
      </div>
      {!loading && !pages.length && !error && (
        <div className="card">No hay Pages guardadas. Sincroniza después de conectar Facebook.</div>
      )}
    </AppShell>
  );
}
