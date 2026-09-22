import Link from 'next/link';
export default function Onboarding() {
  return (
    <main style={{ maxWidth: 650, margin: '80px auto', padding: 24 }}>
      <div className="card">
        <div className="eyebrow">Paso 1 de 1</div>
        <h1>Conecta las Pages que administras</h1>
        <p className="subtitle">
          Meta te pedirá acceso para listar Pages, publicar contenido y crear comentarios como la
          Page.
        </p>
        <Link className="btn" href="/login" style={{ display: 'inline-block', marginTop: 20 }}>
          Conectar Facebook
        </Link>
      </div>
    </main>
  );
}
