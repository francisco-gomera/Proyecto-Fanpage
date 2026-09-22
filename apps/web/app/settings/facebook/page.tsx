'use client';
import { useEffect, useState } from 'react';
import { AppShell } from '../../../components/app-shell';
import { api } from '../../../lib/api';
export default function Settings() {
  const [data, setData] = useState<any>();
  const [error, setError] = useState('');
  useEffect(() => {
    api('/meta/connection')
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);
  async function disconnect() {
    if (!confirm('¿Desconectar Facebook? El historial se conservará.')) return;
    await api('/facebook/connection', { method: 'DELETE' });
    location.href = '/login';
  }
  async function reconnect() {
    const result = await api<{ url: string }>('/facebook/reconnect/start', { method: 'POST' });
    location.href = result.url;
  }
  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Seguridad</div>
          <h1 className="title">Conexión de Facebook</h1>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="card" style={{ maxWidth: 700 }}>
        <h3>
          Estado <span className="badge">{data?.connection?.status ?? 'SIN CONEXIÓN'}</span>
        </h3>
        <p className="muted">Permisos: {data?.connection?.grantedScopes?.join(', ') ?? '—'}</p>
        <p className="muted">
          Última validación:{' '}
          {data?.connection?.lastValidatedAt
            ? new Date(data.connection.lastValidatedAt).toLocaleString()
            : '—'}
        </p>
        <div className="actions" style={{ marginTop: 22 }}>
          <button className="btn" onClick={reconnect}>
            Actualizar acceso en Facebook
          </button>
          {data?.connection && (
            <button className="btn danger" onClick={disconnect}>
              Desconectar
            </button>
          )}
        </div>
      </div>
    </AppShell>
  );
}
