import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Building2, MapPin, Phone, Sparkles } from 'lucide-react';
import { CompanyFooter } from '../../components/company-footer';
import { COMPANY_INFO } from '../../lib/company';

export const metadata: Metadata = {
  title: 'Sobre nosotros | Creando-Historias Fanpage',
  description:
    'Conoce a COMERCIAL ANITA, S.R.L., empresa propietaria y creadora de Creando-Historias Fanpage.',
};

export default function AboutPage() {
  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#090d16',
        backgroundImage: `
          radial-gradient(circle at 12% 12%, rgba(79, 70, 229, 0.16) 0%, transparent 42%),
          radial-gradient(circle at 88% 88%, rgba(14, 165, 233, 0.12) 0%, transparent 45%)
        `,
        color: '#f8fafc',
        padding: '48px 20px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <main style={{ maxWidth: 860, margin: '0 auto' }}>
        <nav aria-label="Navegación" style={{ marginBottom: 32 }}>
          <Link
            href="/login"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              color: '#94a3b8',
              textDecoration: 'none',
              fontSize: '0.9rem',
            }}
          >
            <ArrowLeft size={16} /> Volver al inicio de sesión
          </Link>
        </nav>

        <header
          style={{
            backgroundColor: '#0f172a',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 16,
            padding: '40px 32px',
            marginBottom: 24,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 12px',
              backgroundColor: 'rgba(79, 70, 229, 0.2)',
              border: '1px solid rgba(79, 70, 229, 0.4)',
              borderRadius: 20,
              fontSize: '0.8rem',
              fontWeight: 600,
              color: '#a5b4fc',
              marginBottom: 16,
            }}
          >
            <Building2 size={14} /> {COMPANY_INFO.legalName}
          </div>

          <h1
            style={{
              fontSize: '2.1rem',
              fontWeight: 800,
              margin: '0 0 12px',
              letterSpacing: '-0.02em',
              color: '#ffffff',
            }}
          >
            Sobre nosotros
          </h1>

          <p style={{ fontSize: '1.05rem', lineHeight: 1.65, color: '#cbd5e1', margin: 0 }}>
            {COMPANY_INFO.legalName} es la empresa propietaria y creadora de esta plataforma,
            desarrollada desde Barahona, República Dominicana.
          </p>
        </header>

        <div style={{ display: 'grid', gap: 20 }}>
          <section
            style={{
              backgroundColor: '#0f172a',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 16,
              padding: '28px 32px',
            }}
          >
            <h2
              style={{
                fontSize: '1.25rem',
                fontWeight: 700,
                color: '#ffffff',
                margin: '0 0 10px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Sparkles size={18} style={{ color: '#818cf8' }} /> El proyecto
            </h2>
            <p style={{ fontSize: '0.98rem', lineHeight: 1.7, color: '#cbd5e1', margin: 0 }}>
              Es una herramienta para administrar páginas de Facebook desde un solo lugar: permite
              preparar publicaciones con fotos y vídeos, programarlas y distribuirlas entre varias
              páginas a la vez, y automatizar el primer comentario, con seguimiento del estado de
              cada publicación.
            </p>
          </section>

          <section
            style={{
              backgroundColor: '#0f172a',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 16,
              padding: '28px 32px',
            }}
          >
            <h2
              style={{
                fontSize: '1.25rem',
                fontWeight: 700,
                color: '#ffffff',
                margin: '0 0 10px',
              }}
            >
              Qué nos motiva
            </h2>
            <p style={{ fontSize: '0.98rem', lineHeight: 1.7, color: '#cbd5e1', margin: 0 }}>
              Creemos que los negocios y creadores locales merecen herramientas profesionales,
              sencillas y accesibles para mantener presencia constante en redes sociales sin
              invertir horas en tareas repetitivas. Desarrollamos tecnología propia para ahorrar
              tiempo, reducir errores y que cada equipo se concentre en crear contenido y atender a
              su comunidad. También nos importa la transparencia: por eso la plataforma permite
              declarar ante Facebook cuándo un contenido ha sido generado con inteligencia
              artificial.
            </p>
          </section>

          <section
            style={{
              backgroundColor: '#0f172a',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 16,
              padding: '28px 32px',
            }}
          >
            <h2
              style={{
                fontSize: '1.25rem',
                fontWeight: 700,
                color: '#ffffff',
                margin: '0 0 16px',
              }}
            >
              Contacto
            </h2>
            <div style={{ display: 'grid', gap: 14, color: '#cbd5e1', fontSize: '0.98rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Phone size={18} style={{ color: '#818cf8', flexShrink: 0 }} />
                <span>
                  Teléfono:{' '}
                  <a
                    href={COMPANY_INFO.phoneHref}
                    style={{ color: '#93c5fd', textDecoration: 'underline' }}
                  >
                    {COMPANY_INFO.phoneDisplay}
                  </a>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <MapPin size={18} style={{ color: '#818cf8', flexShrink: 0, marginTop: 3 }} />
                <span>Dirección: {COMPANY_INFO.address}</span>
              </div>
            </div>
          </section>
        </div>

        <footer
          style={{
            marginTop: 32,
            paddingTop: 20,
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: '0.85rem' }}>
            <Link href="/privacy" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Política de Privacidad
            </Link>
            <Link href="/terms" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Condiciones del Servicio
            </Link>
            <Link href="/data-deletion" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Eliminación de datos
            </Link>
          </div>
          <CompanyFooter textColor="#94a3b8" linkColor="#a5b4fc" marginTop={4} />
        </footer>
      </main>
    </div>
  );
}
