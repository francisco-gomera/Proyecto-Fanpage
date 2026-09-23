import Link from 'next/link';
import { FileText, ArrowLeft } from 'lucide-react';

export default function TermsPage() {
  const lastUpdated = '23 de septiembre de 2026';

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#090d16',
        backgroundImage: `
        radial-gradient(circle at 10% 10%, rgba(79, 70, 229, 0.15) 0%, transparent 40%),
        radial-gradient(circle at 90% 90%, rgba(14, 165, 233, 0.12) 0%, transparent 45%)
      `,
        color: '#f8fafc',
        padding: '48px 20px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <div style={{ maxWidth: 860, margin: '0 auto' }}>
        {/* Navigation */}
        <div style={{ marginBottom: 32 }}>
          <Link
            href="/login"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              color: '#94a3b8',
              textDecoration: 'none',
              fontSize: '0.9rem',
              transition: 'color 0.2s',
            }}
          >
            <ArrowLeft size={16} /> Volver a la plataforma
          </Link>
        </div>

        {/* Header Header Card */}
        <div
          style={{
            backgroundColor: '#0f172a',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 16,
            padding: '40px 32px',
            marginBottom: 32,
            position: 'relative',
            overflow: 'hidden',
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
            <FileText size={14} /> Condiciones de Servicio
          </div>
          <h1
            style={{
              fontSize: '2.4rem',
              fontWeight: 800,
              margin: '0 0 12px 0',
              letterSpacing: '-0.02em',
            }}
          >
            Términos y Condiciones de Uso
          </h1>
          <p style={{ color: '#94a3b8', margin: 0, fontSize: '1rem', lineHeight: 1.6 }}>
            Al utilizar <b>Creando Historias Fanpage</b>, usted acepta los siguientes términos y
            condiciones que rigen el uso de nuestra herramienta de gestión y programación de
            contenido para Páginas de Facebook.
          </p>
          <div style={{ marginTop: 20, fontSize: '0.85rem', color: '#64748b' }}>
            Última actualización: {lastUpdated}
          </div>
        </div>

        {/* Content Card */}
        <div
          style={{
            backgroundColor: '#0f172a',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 16,
            padding: '40px 32px',
            lineHeight: 1.7,
            color: '#cbd5e1',
          }}
        >
          <section style={{ marginBottom: 32 }}>
            <h2
              style={{ fontSize: '1.35rem', fontWeight: 700, color: '#f8fafc', marginBottom: 12 }}
            >
              1. Descripción del Servicio
            </h2>
            <p>
              Creando Historias es una plataforma tecnológica que facilita la gestión editorial y
              programación de contenido audiovisual (videos e imágenes) en Páginas de Facebook
              administradas legalmente por el usuario. El servicio opera en estricto cumplimiento
              con la Graph API de Meta.
            </p>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '28px 0',
            }}
          />

          <section style={{ marginBottom: 32 }}>
            <h2
              style={{ fontSize: '1.35rem', fontWeight: 700, color: '#f8fafc', marginBottom: 12 }}
            >
              2. Responsabilidad sobre el Contenido
            </h2>
            <p>
              El usuario es el único responsable de la titularidad de los derechos de autor,
              licencias y conformidad con las Normas Comunitarias de Meta sobre el contenido
              (videos, descripciones y comentarios) que programe a través de la plataforma. Creando
              Historias no supervisa ni es responsable de infracciones de derechos de autor
              cometidas por los usuarios.
            </p>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '28px 0',
            }}
          />

          <section style={{ marginBottom: 32 }}>
            <h2
              style={{ fontSize: '1.35rem', fontWeight: 700, color: '#f8fafc', marginBottom: 12 }}
            >
              3. Permisos y Autenticación con Meta
            </h2>
            <p>
              Para operar, la plataforma requiere autorización a través de Facebook Login for
              Business. El usuario puede revocar estos permisos en cualquier momento desde su perfil
              de Facebook o eliminar su cuenta desde la plataforma.
            </p>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '28px 0',
            }}
          />

          <section>
            <h2
              style={{ fontSize: '1.35rem', fontWeight: 700, color: '#f8fafc', marginBottom: 12 }}
            >
              4. Contacto Legal
            </h2>
            <p>Para cualquier consulta sobre estos términos, por favor escriba a:</p>
            <div style={{ color: '#38bdf8', fontWeight: 500, marginTop: 8 }}>
              mymcuriosities@gmail.com
            </div>
          </section>
        </div>

        {/* Footer */}
        <div style={{ marginTop: 40, textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
          © {new Date().getFullYear()} Creando Historias. Todos los derechos reservados. |{' '}
          <Link href="/privacy" style={{ color: '#94a3b8', textDecoration: 'none' }}>
            Política de Privacidad
          </Link>{' '}
          |{' '}
          <Link href="/data-deletion" style={{ color: '#94a3b8', textDecoration: 'none' }}>
            Eliminación de Datos
          </Link>
        </div>
      </div>
    </div>
  );
}
