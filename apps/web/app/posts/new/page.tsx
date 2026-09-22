'use client';
import { useEffect, useState } from 'react';
import { AppShell } from '../../../components/app-shell';
import { api, uploadDirect } from '../../../lib/api';
import type { SafeFacebookPageDto } from '@fanpage/contracts';
export default function Composer() {
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [page, setPage] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [comment, setComment] = useState('');
  const [date, setDate] = useState('');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [status, setStatus] = useState('');
  useEffect(() => {
    api<SafeFacebookPageDto[]>('/facebook/pages')
      .then((x) => {
        const selected = x.filter(
          (item) => item.selectionStatus === 'SELECTED' && item.accessStatus === 'ACTIVE',
        );
        setPages(selected);
        setPage(selected[0]?.id ?? '');
      })
      .catch((e) => setStatus(e.message));
  }, []);
  function choose(f: File | null) {
    setFile(f);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(f ? URL.createObjectURL(f) : '');
  }
  async function submit(now: boolean) {
    if (!file || !page) {
      setStatus('Selecciona una Page y un archivo.');
      return;
    }
    try {
      setStatus('Preparando archivo…');
      const p = await api<any>('/media/presign', {
        method: 'POST',
        body: JSON.stringify({ fileName: file.name, mimeType: file.type, sizeBytes: file.size }),
      });
      await uploadDirect(p.upload.url, file, p.upload.headers, setProgress);
      await api(`/media/${p.media.id}/complete`, { method: 'POST' });
      const scheduledFor = now ? null : new Date(date).toISOString();
      const post = await api<any>('/posts', {
        method: 'POST',
        body: JSON.stringify({
          facebookPageId: page,
          mediaAssetId: p.media.id,
          message,
          firstComment: comment,
          scheduledFor,
          timezone,
        }),
      });
      if (now) await api(`/posts/${post.id}/publish-now`, { method: 'POST' });
      setStatus(now ? 'Publicación encolada.' : 'Publicación programada.');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'No se pudo guardar');
    }
  }
  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Composer</div>
          <h1 className="title">Nueva publicación</h1>
          <p className="subtitle">Una pieza, una Page, el momento correcto.</p>
        </div>
      </div>
      <div className="composer">
        <section className="card">
          <div className="field">
            <label>Facebook Page</label>
            <select value={page} onChange={(e) => setPage(e.target.value)}>
              <option value="">Selecciona una Page</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Texto principal</label>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="¿Qué quieres compartir?"
            />
            <span className="muted">{message.length.toLocaleString()} / 63.206</span>
          </div>
          <div className="field">
            <label>Primer comentario (opcional)</label>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Enlace, contexto o llamada a la acción…"
            />
            <span className="muted">Se publicará como la Página, no como tu perfil.</span>
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="field">
              <label>Fecha y hora</label>
              <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="field">
              <label>Zona horaria</label>
              <input value={timezone} onChange={(e) => setTimezone(e.target.value)} />
            </div>
          </div>
          {status && (
            <div
              className={
                status.includes('programada') || status.includes('encolada') ? 'success' : 'error'
              }
            >
              {status}
            </div>
          )}
          <div className="actions">
            <button className="btn" onClick={() => submit(false)} disabled={!date}>
              Programar
            </button>
            <button className="btn secondary" onClick={() => submit(true)}>
              Publicar ahora
            </button>
          </div>
        </section>
        <aside className="card">
          <h3>Medio</h3>
          <label className="drop" style={{ display: 'block', cursor: 'pointer' }}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"
              hidden
              onChange={(e) => choose(e.target.files?.[0] ?? null)}
            />
            <b>{file ? file.name : 'Selecciona foto o video'}</b>
            <p className="muted">Subida directa al bucket privado.</p>
          </label>
          {preview && file?.type.startsWith('image/') && (
            <img className="preview" src={preview} alt="Preview" />
          )}
          {preview && file?.type.startsWith('video/') && (
            <video className="preview" src={preview} controls />
          )}
          {progress > 0 && <p className="muted">Subiendo: {progress}%</p>}
        </aside>
      </div>
    </AppShell>
  );
}
