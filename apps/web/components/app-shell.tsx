'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CalendarDays,
  History,
  Settings,
  PlusCircle,
  Layers,
  BarChart3,
  MessageSquare,
  ExternalLink,
  Sparkles,
} from 'lucide-react';

const links = [
  { href: '/pages', label: 'Facebook Pages', icon: Layers },
  { href: '/analytics', label: 'Analíticas', icon: BarChart3 },
  { href: '/comments', label: 'Comentarios', icon: MessageSquare },
  { href: '/posts/new', label: 'Nueva publicación', icon: PlusCircle, badge: 'Crear' },
  { href: '/calendar', label: 'Calendario', icon: CalendarDays },
  { href: '/history', label: 'Historial', icon: History },
  { href: '/settings/facebook', label: 'Ajustes de Meta', icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="layout">
      <aside className="sidebar">
        <div>
          {/* Brand Header */}
          <div className="brand-header">
            <Link href="/calendar" className="brand-link">
              <div className="brand-icon-box">
                <Sparkles size={20} />
              </div>
              <div className="brand-text-col">
                <span className="brand-name">
                  Creando-<span className="gradient-text">Fanpage</span>
                </span>
                <span className="brand-badge">EDITORIAL PRO</span>
              </div>
            </Link>
          </div>

          {/* Navigation Menu */}
          <nav className="nav">
            {links.map(({ href, label, icon: Icon, badge }) => {
              const isActive =
                pathname === href ||
                (href !== '/' &&
                  pathname.startsWith(href) &&
                  (href !== '/posts' || pathname === '/posts/new'));

              return (
                <Link href={href} key={href} className={`nav-item ${isActive ? 'active' : ''}`}>
                  <div className="nav-item-content">
                    <Icon size={18} />
                    <span>{label}</span>
                  </div>
                  {badge && <span className="nav-item-badge">{badge}</span>}
                  {isActive && <div className="nav-active-pill" />}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="sidebar-footer">
          <a
            href="https://www.creando-historias.com"
            target="_blank"
            rel="noopener noreferrer"
            className="sidebar-user-card"
            style={{ textDecoration: 'none', transition: 'background 0.15s ease' }}
          >
            <div className="sidebar-user-info">
              <div className="sidebar-user-avatar">CH</div>
              <div>
                <div className="sidebar-user-name">creando-historias.com</div>
                <div className="sidebar-user-role">Blog principal</div>
              </div>
            </div>
            <ExternalLink size={14} style={{ color: '#64748b' }} />
          </a>

          {/* Legal and compliance links */}
          <div
            style={{
              marginTop: 14,
              paddingTop: 12,
              borderTop: '1px solid rgba(255, 255, 255, 0.06)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px 12px',
              fontSize: '0.72rem',
              color: '#64748b',
              justifyContent: 'center',
            }}
          >
            <Link
              href="/privacy"
              style={{
                color: '#64748b',
                textDecoration: 'none',
                transition: 'color 0.15s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = '#a5b4fc')}
              onMouseLeave={(e) => (e.currentTarget.style.color = '#64748b')}
            >
              Privacidad
            </Link>
            <span>·</span>
            <Link
              href="/terms"
              style={{
                color: '#64748b',
                textDecoration: 'none',
                transition: 'color 0.15s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = '#a5b4fc')}
              onMouseLeave={(e) => (e.currentTarget.style.color = '#64748b')}
            >
              Términos
            </Link>
            <span>·</span>
            <Link
              href="/data-deletion"
              style={{
                color: '#64748b',
                textDecoration: 'none',
                transition: 'color 0.15s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = '#a5b4fc')}
              onMouseLeave={(e) => (e.currentTarget.style.color = '#64748b')}
            >
              Eliminación de datos
            </Link>
            <span>·</span>
            <Link
              href="/about"
              style={{
                color: '#64748b',
                textDecoration: 'none',
                transition: 'color 0.15s',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = '#a5b4fc')}
              onMouseLeave={(e) => (e.currentTarget.style.color = '#64748b')}
            >
              Sobre nosotros
            </Link>
          </div>
        </div>
      </aside>

      <main
        className="main"
        style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}
      >
        <div style={{ flex: 1 }}>{children}</div>
        <footer
          style={{
            padding: '24px 32px',
            borderTop: '1px solid rgba(255, 255, 255, 0.05)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '0.8rem',
            color: '#64748b',
            flexWrap: 'wrap',
            gap: 12,
            marginTop: 40,
          }}
        >
          <div>© {new Date().getFullYear()} Creando-Fanpage · Todos los derechos reservados.</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <Link href="/privacy" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Política de Privacidad
            </Link>
            <Link href="/terms" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Condiciones del Servicio
            </Link>
            <Link href="/data-deletion" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Instrucciones de Eliminación de Datos
            </Link>
            <Link href="/about" style={{ color: '#94a3b8', textDecoration: 'none' }}>
              Sobre nosotros
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
