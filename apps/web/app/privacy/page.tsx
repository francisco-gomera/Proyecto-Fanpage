export default function Privacy() {
  return (
    <main style={{ maxWidth: 760, margin: '60px auto', padding: 24 }}>
      <div className="card">
        <div className="eyebrow">Legal</div>
        <h1>Política de privacidad</h1>
        <p>
          Creando-Historias Fanpage usa los datos autorizados por el usuario únicamente para mostrar
          sus Facebook Pages, almacenar su configuración y publicar el contenido que programe.
        </p>
        <p>
          Los tokens se cifran en el servidor. No se venden datos personales ni se exponen tokens al
          navegador. El usuario puede desconectar Meta o solicitar la eliminación de sus datos.
        </p>
        <p className="muted">
          Plantilla para staging: debe ser revisada y completada por el responsable legal antes de
          producción.
        </p>
      </div>
    </main>
  );
}
