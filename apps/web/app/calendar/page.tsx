import { AppShell } from '../../components/app-shell';
import { PostList } from '../../components/post-list';
export default function Calendar() {
  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Agenda</div>
          <h1 className="title">Calendario editorial</h1>
          <p className="subtitle">Publicaciones próximas en su hora programada.</p>
        </div>
      </div>
      <PostList mode="calendar" />
    </AppShell>
  );
}
