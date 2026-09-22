'use client';
import { useState } from 'react';
import { api } from '../../lib/api';
export default function Login() {
  const [error, setError] = useState('');
  async function connect() {
    try {
      const r = await api<{ url: string }>('/auth/meta/start', { method: 'POST' });
      location.href = r.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo conectar');
    }
  }
  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
        background: '#153c30',
      }}
    >
      <section className="card" style={{ maxWidth: 470, padding: 38 }}>
        <div className="eyebrow">Publicador para Pages</div>
        <h1 className="title">Tu calendario de Facebook, bajo control.</h1>
        <p className="subtitle" style={{ lineHeight: 1.6 }}>
          Conecta Meta, prepara fotos o videos y publica el primer comentario como tu propia Página.
        </p>
        {error && <div className="error">{error}</div>}
        <button className="btn" onClick={connect} style={{ width: '100%', marginTop: 22 }}>
          Continuar con Facebook
        </button>
        <p className="muted" style={{ marginTop: 18 }}>
          Nunca publicamos desde tu perfil personal. Los accesos se cifran en el servidor.
        </p>
      </section>
    </main>
  );
}
