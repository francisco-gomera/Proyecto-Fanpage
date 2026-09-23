'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CalendarDays,
  History,
  Settings,
  PlusCircle,
  Layers,
  ExternalLink,
  Sparkles,
} from 'lucide-react';

const links = [
  { href: '/pages', label: 'Facebook Pages', icon: Layers },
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
                <Link
                  href={href}
                  key={href}
                  className={`nav-item ${isActive ? 'active' : ''}`}
                >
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
        </div>
      </aside>

      <main className="main">{children}</main>
    </div>
  );
}
