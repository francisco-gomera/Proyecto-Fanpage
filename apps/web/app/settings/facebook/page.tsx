'use client';

import { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw, Unlink, Key, Calendar } from 'lucide-react';
import { AppShell } from '../../../components/app-shell';
import { api } from '../../../lib/api';

export default function Settings() {
  const [data, setData] = useState<any>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api('/meta/connection')
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);

  async function disconnect() {
    if (!confirm('¿Desconectar Facebook? El historial y publicaciones programadas se conservarán.'))
      return;
    await api('/facebook/connection', { method: 'DELETE' });
    location.href = '/login';
  }

  async function reconnect() {
    try {
      setLoading(true);
      const result = await api<{ url: string }>('/facebook/reconnect/start', { method: 'POST' });
      location.href = result.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al iniciar reconexión');
      setLoading(false);
    }
  }

  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Seguridad & Conexiones</div>
          <h1 className="title">Conexión de Facebook</h1>
          <p className="subtitle">
            Administra el acceso de la API de Meta Graph para publicar en tus Facebook Pages.
          </p>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="card" style={{ maxWidth: 720 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 20,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: 12,
                background: '#eef2ff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#4f46e5',
              }}
            >
              <ShieldCheck size={24} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800 }}>
                Meta Graph Connection
              </h2>
              <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                Conexión oficial para Facebook Pages
              </span>
            </div>
          </div>

          <span
            className={`badge ${
              data?.connection?.status === 'ACTIVE'
                ? 'success'
                : data?.connection?.status
                  ? 'warn'
                  : ''
            }`}
            style={{ padding: '6px 14px', fontSize: '12px' }}
          >
            {data?.connection?.status ?? 'SIN CONEXIÓN'}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            background: '#f8fafc',
            border: '1px solid var(--line)',
            borderRadius: 12,
            padding: '16px 18px',
            marginBottom: 24,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '13.5px' }}>
            <Key size={16} style={{ color: '#6366f1', flexShrink: 0 }} />
            <div>
              <strong style={{ color: 'var(--ink)' }}>Permisos concedidos:</strong>{' '}
              <span style={{ color: 'var(--muted)' }}>
                {data?.connection?.grantedScopes?.length > 0
                  ? data.connection.grantedScopes.join(', ')
                  : 'Ninguno registrado'}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '13.5px' }}>
            <Calendar size={16} style={{ color: '#0284c7', flexShrink: 0 }} />
            <div>
              <strong style={{ color: 'var(--ink)' }}>Última validación:</strong>{' '}
              <span style={{ color: 'var(--muted)' }}>
                {data?.connection?.lastValidatedAt
                  ? new Date(data.connection.lastValidatedAt).toLocaleString('es', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })
                  : 'Sin datos registrados'}
              </span>
            </div>
          </div>
        </div>

        <div className="actions" style={{ marginTop: 24 }}>
          <button className="btn" disabled={loading} onClick={reconnect}>
            <RefreshCw size={15} />
            <span>{loading ? 'Redirigiendo a Facebook…' : 'Actualizar o renovar permisos'}</span>
          </button>
          {data?.connection && (
            <button className="btn danger" onClick={disconnect}>
              <Unlink size={15} />
              <span>Desconectar Facebook</span>
            </button>
          )}
        </div>
      </div>
    </AppShell>
  );
}
