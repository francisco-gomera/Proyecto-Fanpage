import './globals.css';

export const metadata = {
  title: 'Creando-Historias Fanpage',
  description: 'Publica y programa contenido en Facebook Pages',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" data-scroll-behavior="smooth">
      <head>
        <meta name="facebook-domain-verification" content="7d9c5fsklzh32iektt7bjpqt7i2pay" />
        <script
          async
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6105500451798195"
          crossOrigin="anonymous"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
