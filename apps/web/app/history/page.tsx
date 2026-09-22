import { AppShell } from '../../components/app-shell';
import { PostList } from '../../components/post-list';
export default function History() {
  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Resultados</div>
          <h1 className="title">Historial</h1>
          <p className="subtitle">Publicación y comentario tienen estados independientes.</p>
        </div>
      </div>
      <PostList mode="history" />
    </AppShell>
  );
}
