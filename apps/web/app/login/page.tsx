'use client';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
export default function Login() {
  const [error, setError] = useState('');
  const [missingPermissions, setMissingPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('error');
    if (!code) return;
    const messages: Record<string, string> = {
      META_PERMISSION_MISSING:
        'Facebook no concedió todos los permisos necesarios. Revisa la configuración de Facebook Login for Business y vuelve a autorizar.',
      META_LOGIN_CANCELLED: 'La autorización de Facebook fue cancelada antes de terminar.',
      META_TOKEN_INVALID: 'Facebook devolvió un acceso inválido o destinado a otra aplicación.',
      META_IDENTITY_MISMATCH: 'La identidad devuelta por Facebook no coincide con esta conexión.',
      META_LOGIN_FAILED: 'No pudimos completar el acceso con Facebook. Inténtalo nuevamente.',
    };
    setError(
      messages[code] ?? 'No pudimos completar el acceso con Facebook. Inténtalo nuevamente.',
    );
    setMissingPermissions(
      (params.get('missing') ?? '').split(',').filter((permission) => permission.length > 0),
    );
  }, []);
  async function connect() {
    try {
      setLoading(true);
      const r = await api<{ url: string }>('/auth/meta/start', {
        method: 'POST',
        body: JSON.stringify({ intent: 'SIGNUP_OR_LOGIN' }),
      });
      location.href = r.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo conectar');
      setLoading(false);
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
        {error && (
          <div className="error">
            {error}
            {missingPermissions.length > 0 && (
              <div style={{ marginTop: 8 }}>
                Faltan: <code>{missingPermissions.join(', ')}</code>
              </div>
            )}
          </div>
        )}
        <button
          className="btn"
          disabled={loading}
          onClick={connect}
          style={{ width: '100%', marginTop: 22 }}
        >
          {loading ? 'Abriendo Facebook…' : 'Continuar con Facebook'}
        </button>
        <p className="muted" style={{ marginTop: 18 }}>
          Nunca publicamos desde tu perfil personal. Los accesos se cifran en el servidor.
        </p>
        <p className="muted">
          Al continuar aceptas los <a href="/terms">Términos</a> y la{' '}
          <a href="/privacy">Política de privacidad</a>.
        </p>
      </section>
    </main>
  );
}
