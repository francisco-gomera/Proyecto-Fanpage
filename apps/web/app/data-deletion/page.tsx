import Link from 'next/link';
import { Trash2, ArrowLeft, CheckCircle2, HelpCircle } from 'lucide-react';

export default function DataDeletionInstructionsPage() {
  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#090d16',
        backgroundImage: `
        radial-gradient(circle at 15% 15%, rgba(239, 68, 68, 0.12) 0%, transparent 40%),
        radial-gradient(circle at 85% 85%, rgba(79, 70, 229, 0.12) 0%, transparent 45%)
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
              backgroundColor: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: 20,
              fontSize: '0.8rem',
              fontWeight: 600,
              color: '#fca5a5',
              marginBottom: 16,
            }}
          >
            <Trash2 size={14} /> Solicitud de Eliminación de Datos de Usuario
          </div>
          <h1
            style={{
              fontSize: '2.4rem',
              fontWeight: 800,
              margin: '0 0 12px 0',
              letterSpacing: '-0.02em',
            }}
          >
            Instrucciones para la Eliminación de Datos
          </h1>
          <p style={{ color: '#94a3b8', margin: 0, fontSize: '1rem', lineHeight: 1.6 }}>
            De acuerdo con los Términos de la Plataforma de Meta y las normativas de privacidad
            vigentes, los usuarios tienen el derecho de solicitar la eliminación total de sus datos
            almacenados por <b>Creando Historias Fanpage</b>. A continuación se detallan las
            opciones disponibles para llevar a cabo este procedimiento.
          </p>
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
          {/* Method 1: Automatic through Facebook Settings */}
          <section style={{ marginBottom: 36 }}>
            <h2
              style={{
                fontSize: '1.35rem',
                fontWeight: 700,
                color: '#f8fafc',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span style={{ color: '#ef4444' }}>Opción 1:</span> Eliminación Automática desde tu
              cuenta de Facebook (Recomendado)
            </h2>
            <p>
              Si deseas revocar el acceso de la aplicación y solicitar que se eliminen
              automáticamente todos tus datos, puedes hacerlo directamente desde el panel de
              Facebook:
            </p>
            <ol style={{ paddingLeft: 24, margin: '16px 0' }}>
              <li style={{ marginBottom: 10 }}>
                Inicia sesión en tu cuenta de Facebook y ve a tu{' '}
                <b>Configuración y privacidad &gt; Configuración</b>.
              </li>
              <li style={{ marginBottom: 10 }}>
                En el menú lateral izquierdo, haz clic en <b>Apps y sitios web</b> (o ingresa
                directamente en{' '}
                <a
                  href="https://www.facebook.com/settings?tab=applications"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: '#38bdf8' }}
                >
                  facebook.com/settings?tab=applications
                </a>
                ).
              </li>
              <li style={{ marginBottom: 10 }}>
                Localiza la aplicación <b>Creando Historias Fanpage</b> en la lista de aplicaciones
                activas.
              </li>
              <li style={{ marginBottom: 10 }}>
                Haz clic en el botón <b>Eliminar</b> junto a la aplicación.
              </li>
              <li style={{ marginBottom: 10 }}>
                En la ventana emergente de confirmación, marca la casilla correspondiente y confirma
                la eliminación.
              </li>
              <li style={{ marginBottom: 10 }}>
                Facebook enviará una notificación automática a nuestro servidor mediante el
                protocolo <i>Data Deletion Callback</i> de Meta. Nuestro sistema purgará
                inmediatamente tus tokens, publicaciones programadas y archivos asociados.
              </li>
            </ol>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '32px 0',
            }}
          />

          {/* Method 2: Manual Request */}
          <section style={{ marginBottom: 36 }}>
            <h2
              style={{
                fontSize: '1.35rem',
                fontWeight: 700,
                color: '#f8fafc',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span style={{ color: '#ef4444' }}>Opción 2:</span> Solicitud Directa por Correo
              Electrónico
            </h2>
            <p>
              Si prefieres que nuestro equipo técnico realice el borrado manual de tu cuenta y todos
              los registros asociados, puedes enviar una solicitud a nuestro buzón de privacidad:
            </p>
            <div
              style={{
                padding: 20,
                backgroundColor: 'rgba(255, 255, 255, 0.03)',
                borderRadius: 12,
                border: '1px solid rgba(255, 255, 255, 0.08)',
                marginTop: 12,
                marginBottom: 16,
              }}
            >
              <p style={{ margin: '0 0 10px 0', fontSize: '0.95rem' }}>
                <b>Enviar solicitud a:</b>{' '}
                <span style={{ color: '#38bdf8' }}>mymcuriosities@gmail.com</span>
              </p>
              <p style={{ margin: '0 0 10px 0', fontSize: '0.95rem' }}>
                <b>Asunto:</b> Solicitud de Eliminación de Datos de Facebook
              </p>
              <p style={{ margin: 0, fontSize: '0.9rem', color: '#94a3b8' }}>
                Por favor incluye tu nombre completo, correo asociado a tu cuenta de Facebook o el
                ID de tu perfil para identificar tu cuenta con precisión.
              </p>
            </div>
            <p style={{ fontSize: '0.9rem', color: '#94a3b8' }}>
              Las solicitudes por correo electrónico son procesadas en un plazo máximo de{' '}
              <b>48 horas laborables</b>. Recibirás un correo de confirmación con el código de
              seguimiento de eliminación.
            </p>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '32px 0',
            }}
          />

          {/* What gets deleted */}
          <section style={{ marginBottom: 36 }}>
            <h2
              style={{
                fontSize: '1.35rem',
                fontWeight: 700,
                color: '#f8fafc',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <CheckCircle2 size={20} color="#10b981" /> ¿Qué datos se eliminan con este proceso?
            </h2>
            <p>
              Al ejecutarse la eliminación, nuestro sistema borra de forma permanente e
              irrecuperable:
            </p>
            <ul style={{ paddingLeft: 20, margin: '12px 0' }}>
              <li style={{ marginBottom: 6 }}>
                Tokens de acceso de Facebook y claves de autorización cifradas.
              </li>
              <li style={{ marginBottom: 6 }}>Identificadores de usuario y cuentas vinculadas.</li>
              <li style={{ marginBottom: 6 }}>Lista de Páginas de Facebook vinculadas.</li>
              <li style={{ marginBottom: 6 }}>
                Historial de publicaciones y comentarios programados.
              </li>
              <li style={{ marginBottom: 6 }}>
                Archivos multimedia (videos e imágenes) alojados en el almacenamiento en la nube.
              </li>
              <li style={{ marginBottom: 6 }}>
                Sesiones activas e historial de auditoría del usuario.
              </li>
            </ul>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '32px 0',
            }}
          />

          {/* Verification tool */}
          <section>
            <h2
              style={{
                fontSize: '1.35rem',
                fontWeight: 700,
                color: '#f8fafc',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <HelpCircle size={20} color="#38bdf8" /> Consultar Estado de una Solicitud
            </h2>
            <p>
              Si has recibido un <b>Código de Confirmación de Eliminación</b> generado por Meta o
              nuestro equipo de soporte, puedes comprobar el estado de borrado en tiempo real
              ingresando directamente a la URL de seguimiento:
            </p>
            <p
              style={{
                fontFamily: 'monospace',
                color: '#a5b4fc',
                backgroundColor: 'rgba(255, 255, 255, 0.04)',
                padding: '10px 14px',
                borderRadius: 8,
                fontSize: '0.9rem',
              }}
            >
              /data-deletion/[tu-codigo-de-confirmacion]
            </p>
          </section>
        </div>

        {/* Footer */}
        <div style={{ marginTop: 40, textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
          © {new Date().getFullYear()} Creando Historias. Todos los derechos reservados. |{' '}
          <Link href="/privacy" style={{ color: '#94a3b8', textDecoration: 'none' }}>
            Política de Privacidad
          </Link>{' '}
          |{' '}
          <Link href="/terms" style={{ color: '#94a3b8', textDecoration: 'none' }}>
            Términos de Uso
          </Link>
        </div>
      </div>
    </div>
  );
}
