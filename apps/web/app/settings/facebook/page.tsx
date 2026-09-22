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
    await api('/meta/connection', { method: 'DELETE' });
    location.href = '/login';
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
          <a className="btn" href="/login">
            Reconectar
          </a>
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
