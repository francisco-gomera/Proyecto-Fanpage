import './globals.css';
export const metadata = {
  title: 'Creando-Historias Fanpage',
  description: 'Publica y programa contenido en Facebook Pages',
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" data-scroll-behavior="smooth">
      <body>{children}</body>
    </html>
  );
}
