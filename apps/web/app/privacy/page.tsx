import Link from 'next/link';
import { ShieldCheck, Mail, ArrowLeft, CheckCircle2, ExternalLink } from 'lucide-react';

export default function PrivacyPage() {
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
            <ShieldCheck size={14} /> Cumplimiento de Políticas de Meta
          </div>
          <h1
            style={{
              fontSize: '2.4rem',
              fontWeight: 800,
              margin: '0 0 12px 0',
              letterSpacing: '-0.02em',
            }}
          >
            Política de Privacidad
          </h1>
          <p style={{ color: '#94a3b8', margin: 0, fontSize: '1rem', lineHeight: 1.6 }}>
            En <b>Creando Historias</b> nos comprometemos a proteger la privacidad de nuestros
            usuarios y la seguridad de sus Páginas de Facebook. Este documento describe de forma
            transparente cómo recopilamos, usamos, almacenamos y eliminamos los datos de conformidad
            con las directrices de la plataforma de Meta.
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
          {/* Section 1 */}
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
              <span style={{ color: '#6366f1' }}>1.</span> Responsable del Tratamiento
            </h2>
            <p>
              El responsable del tratamiento de los datos es la plataforma <b>Creando Historias</b>.
              Si tiene alguna duda o solicitud relacionada con la privacidad o el ejercicio de sus
              derechos, puede comunicarse a través de nuestro correo oficial de soporte:
            </p>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 18px',
                backgroundColor: 'rgba(255, 255, 255, 0.04)',
                borderRadius: 8,
                border: '1px solid rgba(255, 255, 255, 0.1)',
                color: '#38bdf8',
                fontWeight: 500,
                marginTop: 6,
              }}
            >
              <Mail size={16} /> mymcuriosities@gmail.com
            </div>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '32px 0',
            }}
          />

          {/* Section 2 */}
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
              <span style={{ color: '#6366f1' }}>2.</span> Datos que Recopilamos a través de Meta
            </h2>
            <p>
              Al iniciar sesión o conectar su cuenta de Facebook con nuestra aplicación para la
              gestión de contenido, solicitamos autorización explícita para acceder exclusivamente a
              los siguientes datos:
            </p>
            <ul style={{ paddingLeft: 20, margin: '12px 0' }}>
              <li style={{ marginBottom: 8 }}>
                <b>Identificador de Usuario de Facebook (Meta User ID):</b> Para identificar su
                cuenta y vincular su espacio de trabajo en la plataforma.
              </li>
              <li style={{ marginBottom: 8 }}>
                <b>Nombre y Foto de Perfil pública:</b> Con el único fin de personalizar su interfaz
                dentro de la aplicación.
              </li>
              <li style={{ marginBottom: 8 }}>
                <b>Lista de Páginas de Facebook administradas (pages_show_list):</b> Nombre de la
                Página, identificador único (Page ID) y avatar de las Páginas sobre las que posee
                rol de administrador o creador de contenido.
              </li>
              <li style={{ marginBottom: 8 }}>
                <b>Tokens de Acceso de Página (Page Access Tokens):</b> Otorgados por Meta para
                ejecutar publicaciones programadas y comentarios en las Páginas seleccionadas por el
                usuario.
              </li>
              <li style={{ marginBottom: 8 }}>
                <b>Contenido multimedia programado:</b> Videos, imágenes, textos y comentarios que
                usted sube voluntariamente para ser publicados.
              </li>
            </ul>
            <p style={{ fontSize: '0.9rem', color: '#94a3b8' }}>
              <b>Nota importante:</b> No solicitamos ni tenemos acceso a sus contraseñas de
              Facebook, mensajes privados (inbox), listas de amigos ni información financiera.
            </p>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '32px 0',
            }}
          />

          {/* Section 3 */}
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
              <span style={{ color: '#6366f1' }}>3.</span> Finalidad del Uso de los Datos
            </h2>
            <p>
              Los datos recopilados se utilizan única y exclusivamente para las funciones operativas
              de la herramienta:
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                gap: 16,
                marginTop: 16,
              }}
            >
              <div
                style={{
                  padding: 16,
                  backgroundColor: 'rgba(255, 255, 255, 0.02)',
                  borderRadius: 10,
                  border: '1px solid rgba(255, 255, 255, 0.05)',
                }}
              >
                <CheckCircle2 size={18} color="#10b981" style={{ marginBottom: 8 }} />
                <h3
                  style={{
                    fontSize: '1rem',
                    fontWeight: 600,
                    color: '#f8fafc',
                    margin: '0 0 4px 0',
                  }}
                >
                  Programación Editorial
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#94a3b8', margin: 0 }}>
                  Mostrar sus Páginas en el panel para permitirle seleccionar en cuáles desea
                  programar o publicar sus videos.
                </p>
              </div>
              <div
                style={{
                  padding: 16,
                  backgroundColor: 'rgba(255, 255, 255, 0.02)',
                  borderRadius: 10,
                  border: '1px solid rgba(255, 255, 255, 0.05)',
                }}
              >
                <CheckCircle2 size={18} color="#10b981" style={{ marginBottom: 8 }} />
                <h3
                  style={{
                    fontSize: '1rem',
                    fontWeight: 600,
                    color: '#f8fafc',
                    margin: '0 0 4px 0',
                  }}
                >
                  Despacho Automatizado
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#94a3b8', margin: 0 }}>
                  Subir videos e imágenes y añadir el primer comentario a la hora exacta configurada
                  mediante la API de Graph de Meta.
                </p>
              </div>
              <div
                style={{
                  padding: 16,
                  backgroundColor: 'rgba(255, 255, 255, 0.02)',
                  borderRadius: 10,
                  border: '1px solid rgba(255, 255, 255, 0.05)',
                }}
              >
                <CheckCircle2 size={18} color="#10b981" style={{ marginBottom: 8 }} />
                <h3
                  style={{
                    fontSize: '1rem',
                    fontWeight: 600,
                    color: '#f8fafc',
                    margin: '0 0 4px 0',
                  }}
                >
                  Supervisión de Estado
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#94a3b8', margin: 0 }}>
                  Consultar si Meta terminó de procesar un video subido para confirmar la
                  publicación y proveer el enlace directo.
                </p>
              </div>
            </div>
          </section>

          <hr
            style={{
              border: 'none',
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              margin: '32px 0',
            }}
          />

          {/* Section 4 */}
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
              <span style={{ color: '#6366f1' }}>4.</span> Seguridad, Cifrado y Almacenamiento
            </h2>
            <p>
              Implementamos rigurosas medidas técnicas para proteger la confidencialidad de sus
              credenciales:
            </p>
            <ul style={{ paddingLeft: 20, margin: '12px 0' }}>
              <li style={{ marginBottom: 8 }}>
                <b>Cifrado Fuerte AES-256-GCM:</b> Todos los tokens de acceso de Facebook se cifran
                en reposo dentro de nuestra base de datos. Ningún token es expuesto al navegador ni
                a terceros.
              </li>
              <li style={{ marginBottom: 8 }}>
                <b>Almacenamiento Temporal Seguro:</b> Los archivos de video se almacenan en
                almacenamiento protegido (Cloudflare R2) y se eliminan automáticamente del
                almacenamiento en la nube una vez que Meta ha completado el procesamiento en todas
                las Páginas destino.
              </li>
              <li style={{ marginBottom: 8 }}>
                <b>No venta ni compartición:</b> No vendemos, alquilamos ni compartimos sus datos ni
                los de sus Páginas con ninguna empresa de publicidad o análisis externa.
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

          {/* Section 5 */}
          <section style={{ marginBottom: 12 }}>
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
              <span style={{ color: '#6366f1' }}>5.</span> Derechos del Usuario y Eliminación de
              Datos
            </h2>
            <p>
              De conformidad con las leyes de protección de datos y las políticas de Meta, usted
              tiene derecho a acceder, rectificar o solicitar la eliminación total de sus datos en
              cualquier momento:
            </p>
            <ul style={{ paddingLeft: 20, margin: '12px 0' }}>
              <li style={{ marginBottom: 8 }}>
                Puede consultar nuestra guía detallada paso a paso para eliminar sus datos en:
                <br />
                <Link
                  href="/data-deletion"
                  style={{
                    color: '#38bdf8',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    marginTop: 4,
                  }}
                >
                  Instrucciones de Eliminación de Datos <ExternalLink size={14} />
                </Link>
              </li>
              <li style={{ marginBottom: 8 }}>
                También puede revocar el acceso de nuestra aplicación en cualquier momento
                directamente desde su perfil de Facebook en{' '}
                <b>Configuración y privacidad &gt; Configuración &gt; Apps y sitios web</b>.
              </li>
              <li style={{ marginBottom: 8 }}>
                Al desvincular o solicitar la eliminación, nuestro sistema purga automáticamente
                todos sus tokens, credenciales, historial de publicaciones y medios asociados en
                menos de 24 horas.
              </li>
            </ul>
          </section>
        </div>

        {/* Footer */}
        <div style={{ marginTop: 40, textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
          © {new Date().getFullYear()} Creando Historias. Todos los derechos reservados. |{' '}
          <Link href="/terms" style={{ color: '#94a3b8', textDecoration: 'none' }}>
            Términos de Uso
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
