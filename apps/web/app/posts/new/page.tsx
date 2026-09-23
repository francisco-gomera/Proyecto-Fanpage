'use client';

import type { SafeFacebookPageDto } from '@fanpage/contracts';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AppShell } from '../../../components/app-shell';
import { api, uploadDirect } from '../../../lib/api';
import { supportedTimeZones, timeZoneLabel, zonedDateTimeToUtc } from '../../../lib/timezones';

type PublishAction = 'now' | 'schedule';
type BatchResponse = {
  count: number;
  posts?: Array<{ id: string; scheduledFor?: string | null; status?: string }>;
};

const regionNames: Record<string, string> = {
  Africa: 'África',
  America: 'América',
  Antarctica: 'Antártida',
  Arctic: 'Ártico',
  Asia: 'Asia',
  Atlantic: 'Atlántico',
  Australia: 'Australia',
  Europe: 'Europa',
  Indian: 'Océano Índico',
  Pacific: 'Pacífico',
  Other: 'Otras',
};

export default function Composer() {
  const router = useRouter();
  const [detectedTimeZone, setDetectedTimeZone] = useState('UTC');
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [publishAction, setPublishAction] = useState<PublishAction | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [comment, setComment] = useState('');
  const [date, setDate] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [status, setStatus] = useState('');
  const [succeeded, setSucceeded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    setDetectedTimeZone(detected);
    setTimezone((current) => (current === 'UTC' ? detected : current));
  }, []);

  // Parse date and time from URL parameters (e.g. from calendar day or hour click)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get('date');
    const timeParam = params.get('time');

    if (dateParam) {
      let finalDateTime = dateParam;
      if (!dateParam.includes('T')) {
        const now = new Date();
        const parts = (timeParam || '').split(':');
        const hh = parts[0] ? parts[0].padStart(2, '0') : String(now.getHours()).padStart(2, '0');
        const mm = parts[1] ? parts[1].padStart(2, '0') : String(now.getMinutes()).padStart(2, '0');
        finalDateTime = `${dateParam}T${hh}:${mm}`;
      } else if (timeParam && !dateParam.includes(':')) {
        finalDateTime = `${dateParam.split('T')[0]}T${timeParam}`;
      }

      // Check if the parameter date is in the past; if so, default to now + 5 min
      const testDate = new Date(finalDateTime);
      if (!isNaN(testDate.getTime())) {
        if (testDate.getTime() < Date.now()) {
          const nowPlus5 = new Date(Date.now() + 5 * 60 * 1000);
          const yyyy = nowPlus5.getFullYear();
          const mm = String(nowPlus5.getMonth() + 1).padStart(2, '0');
          const dd = String(nowPlus5.getDate()).padStart(2, '0');
          const hh = String(nowPlus5.getHours()).padStart(2, '0');
          const min = String(nowPlus5.getMinutes()).padStart(2, '0');
          finalDateTime = `${yyyy}-${mm}-${dd}T${hh}:${min}`;
        }
        setDate(finalDateTime);
      }
    }
  }, []);

  // Compute minimum datetime allowed (now) for datetime-local picker
  const minDateTime = useMemo(() => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const min = String(now.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
  }, []);

  const timeZonesByRegion = useMemo(() => {
    const zones = [...new Set([...supportedTimeZones(), detectedTimeZone, 'UTC'])].sort((a, b) =>
      a.localeCompare(b),
    );
    return zones.reduce<Record<string, string[]>>((groups, zone) => {
      const region = zone.includes('/') ? (zone.split('/')[0] ?? 'Other') : 'Other';
      (groups[region] ??= []).push(zone);
      return groups;
    }, {});
  }, [detectedTimeZone]);

  useEffect(() => {
    api<SafeFacebookPageDto[]>('/facebook/pages')
      .then((items) =>
        setPages(
          items.filter(
            (item) =>
              item.selectionStatus === 'SELECTED' &&
              item.accessStatus === 'ACTIVE' &&
              item.canPublish,
          ),
        ),
      )
      .catch((error) => {
        setSucceeded(false);
        setStatus(error.message);
      });
  }, []);

  useEffect(() => {
    if (!publishAction) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) setPublishAction(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [publishAction, busy]);

  function choose(nextFile: File | null) {
    setFile(nextFile);
    setProgress(0);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(nextFile ? URL.createObjectURL(nextFile) : '');
  }

  function openPageSelection(action: PublishAction) {
    setSucceeded(false);
    if (!file) {
      setStatus('Selecciona una foto o un video antes de continuar.');
      return;
    }
    if (pages.length === 0) {
      setStatus(
        'No hay Pages activas con permiso para publicar. Activa una Page en la sección Pages.',
      );
      return;
    }
    if (action === 'schedule') {
      if (!date) {
        setStatus('Selecciona la fecha y hora de publicación.');
        return;
      }
      let utcIso: string;
      try {
        utcIso = zonedDateTimeToUtc(date, timezone);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'La fecha seleccionada no es válida.');
        return;
      }
      if (new Date(utcIso).getTime() <= Date.now()) {
        setStatus(
          'No se puede programar una publicación en una fecha u hora pasada. Selecciona una hora futura.',
        );
        return;
      }
    }
    setStatus('');
    setPublishAction(action);
  }

  function togglePage(pageId: string) {
    setSelectedPageIds((current) =>
      current.includes(pageId) ? current.filter((id) => id !== pageId) : [...current, pageId],
    );
  }

  async function submit() {
    if (!file || !publishAction || selectedPageIds.length === 0) return;
    setBusy(true);
    setSucceeded(false);
    try {
      setStatus('Preparando y subiendo el archivo…');
      setProgress(0);
      const presign = await api<{
        media: { id: string };
        upload: { url: string; headers: Record<string, string> };
      }>('/media/presign', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
        }),
      });
      await uploadDirect(presign.upload.url, file, presign.upload.headers, setProgress);
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await api(`/media/${presign.media.id}/complete`, { method: 'POST' });
          break;
        } catch (err) {
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 600));
          } else {
            throw err;
          }
        }
      }

      const publishNow = publishAction === 'now';
      if (!publishNow) {
        const utcIso = zonedDateTimeToUtc(date, timezone);
        if (new Date(utcIso).getTime() <= Date.now()) {
          setStatus('No se puede programar en tiempo pasado. Selecciona una fecha y hora futura.');
          setBusy(false);
          return;
        }
      }
      const result = await api<BatchResponse>('/posts/batch', {
        method: 'POST',
        body: JSON.stringify({
          facebookPageIds: selectedPageIds,
          mediaAssetId: presign.media.id,
          message,
          firstComment: comment,
          scheduledFor: publishNow ? null : zonedDateTimeToUtc(date, timezone),
          timezone,
          publishNow,
        }),
      });

      setSucceeded(true);
      const firstPost = result.posts?.[0];
      const targetDate =
        firstPost?.scheduledFor ||
        (publishNow ? new Date().toISOString() : zonedDateTimeToUtc(date, timezone));
      const highlightParam = firstPost?.id ? `&highlight=${firstPost.id}` : '';

      setStatus(
        publishNow
          ? `¡Publicación encolada! Redirigiendo al calendario…`
          : `¡Publicación programada! Redirigiendo al calendario…`,
      );

      setTimeout(() => {
        router.push(
          `/calendar?date=${encodeURIComponent(new Date(targetDate).toISOString())}${highlightParam}`,
        );
      }, 700);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'No se pudo guardar la publicación.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Compositor</div>
          <h1 className="title">Nueva publicación</h1>
          <p className="subtitle">Una pieza, una o varias Pages, el momento correcto.</p>
        </div>
      </div>
      <div className="composer">
        <section className="card">
          <div className="field">
            <label>Texto principal</label>
            <textarea
              value={message}
              maxLength={63206}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="¿Qué quieres compartir?"
            />
            <span className="muted">{message.length.toLocaleString()} / 63.206</span>
          </div>
          <div className="field">
            <label>Primer comentario (opcional)</label>
            <textarea
              value={comment}
              maxLength={8000}
              onChange={(event) => setComment(event.target.value)}
              placeholder="Enlace, contexto o llamada a la acción…"
            />
            <span className="muted">Se publicará como la Page, no como tu perfil.</span>
          </div>
          <div className="schedule-grid">
            <div className="field">
              <label htmlFor="scheduled-date">Fecha y hora local</label>
              <input
                id="scheduled-date"
                type="datetime-local"
                min={minDateTime}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="timezone">Región horaria</label>
              <select
                id="timezone"
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
              >
                {Object.entries(timeZonesByRegion).map(([region, zones]) => (
                  <optgroup key={region} label={regionNames[region] ?? region}>
                    {zones.map((zone) => (
                      <option key={zone} value={zone}>
                        {timeZoneLabel(zone)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <span className="muted" suppressHydrationWarning>
                Detectada: {detectedTimeZone}. La hora se convertirá automáticamente a UTC.
              </span>
            </div>
          </div>
          {status && <div className={succeeded ? 'success' : 'error'}>{status}</div>}
          <div className="actions">
            <button className="btn" onClick={() => openPageSelection('schedule')}>
              Programar
            </button>
            <button className="btn secondary" onClick={() => openPageSelection('now')}>
              Publicar ahora
            </button>
          </div>
        </section>
        <aside className="card">
          <h3>Medio</h3>
          <label className="drop">
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"
              hidden
              onChange={(event) => choose(event.target.files?.[0] ?? null)}
            />
            <b>{file ? file.name : 'Selecciona foto o video'}</b>
            <p className="muted">
              El archivo se sube una sola vez y se reutiliza en todas las Pages.
            </p>
          </label>
          {file && (
            <div
              style={{
                marginTop: 8,
                marginBottom: 8,
                fontSize: 13,
                color: 'var(--muted)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <span>Tamaño original: {(file.size / (1024 * 1024)).toFixed(1)} MB</span>
              {file.type.startsWith('video/') && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    background: 'linear-gradient(135deg, #eef2ff 0%, #eff6ff 100%)',
                    color: '#3730a3',
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: '1px solid #c7d2fe',
                    fontWeight: 650,
                    marginTop: 2,
                    fontSize: 12,
                  }}
                >
                  <span>⚡ Optimización automática activa</span>
                  <span style={{ fontSize: 11, fontWeight: 500, color: '#4f46e5' }}>
                    Compresión inteligente a MP4 (H.264 / CRF 23) para ahorrar espacio en R2 y
                    publicar al instante en Facebook.
                  </span>
                </div>
              )}
            </div>
          )}
          {preview && file?.type.startsWith('image/') && (
            <img className="preview" src={preview} alt="Vista previa del contenido" />
          )}
          {preview && file?.type.startsWith('video/') && (
            <video className="preview" src={preview} controls />
          )}
          {(busy || progress > 0) && (
            <div
              style={{
                marginTop: 14,
                padding: 12,
                background: 'var(--panel-2, #f8fafc)',
                borderRadius: 10,
                border: '1px solid var(--border, #e2e8f0)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 6,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                <span
                  style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--ink)' }}
                >
                  {file?.type.startsWith('video/') ? '🎬' : '📷'}
                  {progress < 100
                    ? file?.type.startsWith('video/')
                      ? 'Subiendo video a R2…'
                      : 'Subiendo imagen…'
                    : 'Procesando archivo…'}
                </span>
                <span style={{ color: '#4f46e5', fontWeight: 700 }}>{progress}%</span>
              </div>
              <div
                style={{
                  width: '100%',
                  height: 8,
                  background: '#e2e8f0',
                  borderRadius: 99,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${progress}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #3b82f6 0%, #2563eb 100%)',
                    borderRadius: 99,
                    transition: 'width 0.2s ease-out',
                  }}
                />
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginTop: 6,
                  fontSize: 11,
                  color: '#64748b',
                }}
              >
                <span>
                  {file ? ((file.size * (progress / 100)) / (1024 * 1024)).toFixed(1) : 0} MB de{' '}
                  {file ? (file.size / (1024 * 1024)).toFixed(1) : 0} MB
                </span>
                <span>{progress === 100 ? '¡Carga completa!' : 'Transfiriendo...'}</span>
              </div>
            </div>
          )}
        </aside>
      </div>

      {publishAction && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setPublishAction(null);
          }}
        >
          <section
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="page-dialog-title"
          >
            <div className="modal-heading">
              <div>
                <div className="eyebrow">Destino</div>
                <h2 id="page-dialog-title">Selecciona las Pages</h2>
                <p className="subtitle">La publicación se enviará a cada cuenta marcada.</p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Cerrar"
                disabled={busy}
                onClick={() => setPublishAction(null)}
              >
                ×
              </button>
            </div>
            <div className="selection-tools">
              <strong>{selectedPageIds.length} seleccionadas</strong>
              <div>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setSelectedPageIds(pages.map((page) => page.id))}
                >
                  Seleccionar todas
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setSelectedPageIds([])}
                >
                  Limpiar
                </button>
              </div>
            </div>
            <div className="page-options">
              {pages.map((page) => (
                <label className="page-option" key={page.id}>
                  <input
                    type="checkbox"
                    checked={selectedPageIds.includes(page.id)}
                    onChange={() => togglePage(page.id)}
                  />
                  {page.pictureUrl ? (
                    <img src={page.pictureUrl} alt="" />
                  ) : (
                    <span className="page-avatar">{page.name.slice(0, 1).toUpperCase()}</span>
                  )}
                  <span>
                    <strong>{page.name}</strong>
                    <small>Facebook Page</small>
                  </span>
                </label>
              ))}
            </div>
            {status && !succeeded && <div className="error">{status}</div>}
            {busy && (
              <div
                style={{
                  margin: '16px 0',
                  padding: 14,
                  background: '#eff6ff',
                  borderRadius: 10,
                  border: '1px solid #bfdbfe',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 6,
                    fontSize: 13,
                    fontWeight: 600,
                    color: '#1e3a8a',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ display: 'inline-block' }}>{progress < 100 ? '🚀' : '✨'}</span>
                    {progress < 100
                      ? file?.type.startsWith('video/')
                        ? 'Subiendo video a Cloudflare R2…'
                        : 'Subiendo imagen…'
                      : 'Guardando y preparando publicación…'}
                  </span>
                  <span style={{ color: '#1d4ed8', fontWeight: 700, fontSize: 14 }}>
                    {progress}%
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: 10,
                    background: '#dbeafe',
                    borderRadius: 99,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${progress}%`,
                      height: '100%',
                      background: 'linear-gradient(90deg, #3b82f6 0%, #1d4ed8 100%)',
                      borderRadius: 99,
                      transition: 'width 0.2s ease-out',
                    }}
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    marginTop: 6,
                    fontSize: 11,
                    color: '#4f46e5',
                  }}
                >
                  <span>
                    {file ? ((file.size * (progress / 100)) / (1024 * 1024)).toFixed(1) : 0} MB de{' '}
                    {file ? (file.size / (1024 * 1024)).toFixed(1) : 0} MB
                  </span>
                  <span>
                    {progress === 100
                      ? 'Configurando agenda...'
                      : 'Por favor no cierres la ventana'}
                  </span>
                </div>
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={busy}
                onClick={() => setPublishAction(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || selectedPageIds.length === 0}
                onClick={submit}
              >
                {busy
                  ? 'Guardando…'
                  : publishAction === 'now'
                    ? `Publicar en ${selectedPageIds.length}`
                    : `Programar en ${selectedPageIds.length}`}
              </button>
            </div>
          </section>
        </div>
      )}
    </AppShell>
  );
}
