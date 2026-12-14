'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Sparkles, ShieldCheck, CheckCircle2, Lock, ArrowRight } from 'lucide-react';
import { CompanyFooter } from '../../components/company-footer';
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
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '32px 20px',
        backgroundColor: '#090d16',
        backgroundImage: `
          radial-gradient(circle at 15% 15%, rgba(79, 70, 229, 0.22) 0%, transparent 40%),
          radial-gradient(circle at 85% 85%, rgba(14, 165, 233, 0.18) 0%, transparent 45%),
          radial-gradient(circle at 50% 50%, rgba(99, 102, 241, 0.08) 0%, transparent 60%)
        `,
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Decorative ambient ring */}
      <div
        style={{
          position: 'absolute',
          width: '600px',
          height: '600px',
          borderRadius: '50%',
          background: 'linear-gradient(135deg, rgba(79, 70, 229, 0.15), rgba(6, 182, 212, 0.15))',
          filter: 'blur(90px)',
          top: '-150px',
          right: '-150px',
          pointerEvents: 'none',
        }}
      />

      <section
        style={{
          width: '100%',
          maxWidth: '520px',
          background: 'rgba(15, 23, 42, 0.78)',
          backdropFilter: 'blur(24px)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          borderRadius: '24px',
          padding: '44px 38px',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.06)',
          position: 'relative',
          zIndex: 1,
        }}
      >
        {/* Brand Header */}
        <div style={{ textAlign: 'center', marginBottom: 32 }}>
          <div
            style={{
              width: 56,
              height: 56,
              margin: '0 auto 16px',
              borderRadius: 16,
              background:
                'linear-gradient(135deg, rgba(79, 70, 229, 0.3) 0%, rgba(59, 130, 246, 0.3) 100%)',
              border: '1px solid rgba(129, 140, 248, 0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#818cf8',
              boxShadow: '0 0 24px rgba(99, 102, 241, 0.35)',
            }}
          >
            <Sparkles size={28} />
          </div>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 12px',
              borderRadius: 999,
              background: 'rgba(99, 102, 241, 0.15)',
              border: '1px solid rgba(129, 140, 248, 0.3)',
              color: '#a5b4fc',
              fontSize: '11px',
              fontWeight: 700,
              letterSpacing: '1px',
              textTransform: 'uppercase',
              marginBottom: 12,
            }}
          >
            <ShieldCheck size={14} />
            <span>Meta Graph API Oficial</span>
          </div>

          <h1
            style={{
              fontSize: '28px',
              fontWeight: 900,
              letterSpacing: '-0.8px',
              color: '#ffffff',
              margin: '0 0 8px',
              lineHeight: 1.2,
            }}
          >
            Creando-<span className="gradient-text">Historias</span>
            <span
              style={{
                display: 'block',
                fontSize: '20px',
                fontWeight: 600,
                color: '#94a3b8',
                marginTop: 4,
              }}
            >
              Fanpage Publisher Pro
            </span>
          </h1>

          <p style={{ color: '#94a3b8', fontSize: '14px', lineHeight: 1.5, margin: 0 }}>
            Gestiona, programa y publica contenido multimedia en tus Facebook Pages con
            sincronización automática.
          </p>
        </div>

        {/* Feature bullets */}
        <div
          style={{
            background: 'rgba(255, 255, 255, 0.03)',
            border: '1px solid rgba(255, 255, 255, 0.07)',
            borderRadius: 14,
            padding: '16px 18px',
            marginBottom: 26,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {[
            'Optimización automática de video y miniaturas WebP al 50%',
            'Calendario editorial con vistas de mes y semana horaria',
            'Publicación automática de primer comentario como la Page',
          ].map((feat, i) => (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                fontSize: '13px',
                color: '#cbd5e1',
              }}
            >
              <CheckCircle2 size={16} style={{ color: '#10b981', flexShrink: 0 }} />
              <span>{feat}</span>
            </div>
          ))}
        </div>

        {/* Error notification */}
        {error && (
          <div
            style={{
              background: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              color: '#fca5a5',
              padding: '14px 16px',
              borderRadius: 12,
              fontSize: '13.5px',
              marginBottom: 20,
              lineHeight: 1.45,
            }}
          >
            <b>Error de conexión:</b> {error}
            {missingPermissions.length > 0 && (
              <div style={{ marginTop: 6, fontSize: '12px', color: '#f87171' }}>
                Permisos requeridos faltantes: <code>{missingPermissions.join(', ')}</code>
              </div>
            )}
          </div>
        )}

        {/* Official Facebook Login Button */}
        <button
          type="button"
          disabled={loading}
          onClick={connect}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            padding: '14px 20px',
            borderRadius: 12,
            background: 'linear-gradient(135deg, #1877f2 0%, #0d65d9 100%)',
            border: 'none',
            color: '#ffffff',
            fontSize: '15px',
            fontWeight: 700,
            cursor: loading ? 'not-allowed' : 'pointer',
            boxShadow: '0 4px 20px rgba(24, 119, 242, 0.45)',
            transition: 'all 0.2s ease',
          }}
        >
          {/* Official Facebook SVG Logo */}
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
          </svg>
          <span>{loading ? 'Conectando con Meta…' : 'Continuar con Facebook'}</span>
          {!loading && <ArrowRight size={16} />}
        </button>

        {/* Security Reassurance */}
        <div
          style={{
            marginTop: 24,
            paddingTop: 18,
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: '12px',
              color: '#64748b',
              marginBottom: 8,
            }}
          >
            <Lock size={12} />
            <span>Tus credenciales y tokens se almacenan cifrados con AES-256</span>
          </div>

          <p style={{ margin: 0, fontSize: '11.5px', color: '#64748b', lineHeight: 1.5 }}>
            Nunca publicamos en tu perfil personal.{' '}
            <Link href="/privacy" style={{ color: '#818cf8', textDecoration: 'none' }}>
              Privacidad
            </Link>{' '}
            ·{' '}
            <Link href="/terms" style={{ color: '#818cf8', textDecoration: 'none' }}>
              Términos
            </Link>{' '}
            ·{' '}
            <Link href="/data-deletion" style={{ color: '#818cf8', textDecoration: 'none' }}>
              Eliminación de datos
            </Link>
          </p>
          <CompanyFooter />
        </div>
      </section>
    </main>
  );
}
