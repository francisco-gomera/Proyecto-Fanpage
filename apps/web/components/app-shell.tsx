import Link from 'next/link';
import { CalendarDays, History, Settings, PlusSquare, Facebook } from 'lucide-react';
const links = [
  ['/pages', 'Pages', Facebook],
  ['/posts/new', 'Crear', PlusSquare],
  ['/calendar', 'Calendario', CalendarDays],
  ['/history', 'Historial', History],
  ['/settings/facebook', 'Ajustes', Settings],
] as const;
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          Creando-Historias Fanpage<small>Publicador de Facebook Pages</small>
        </div>
        <nav className="nav">
          {links.map(([href, label, Icon]) => (
            <Link href={href} key={href}>
              <Icon size={17} style={{ verticalAlign: 'middle', marginRight: 9 }} />
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
