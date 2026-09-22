import './globals.css';
export const metadata = {
  title: 'PagePilot',
  description: 'Programa publicaciones en Facebook Pages',
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
