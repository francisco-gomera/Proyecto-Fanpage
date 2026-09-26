'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { SafeFacebookPageDto } from '@fanpage/contracts';
import { AppShell } from '../../components/app-shell';
import { api } from '../../lib/api';
import './calendar.css';

type GroupedCalendarPost = {
  id: string;
  primaryPost: CalendarPost;
  allPosts: CalendarPost[];
  pageCount: number;
  pages: { id: string; name: string; pictureUrl?: string | null }[];
  facebookPage: CalendarPost['facebookPage'];
  status: string;
  message: string;
  previewUrl?: string | null;
  mediaAsset?: CalendarPost['mediaAsset'];
  scheduledFor?: string | null;
  publishedAt?: string | null;
  createdAt: string;
};

function groupCalendarPosts(posts: CalendarPost[]): GroupedCalendarPost[] {
  const groups = new Map<string, CalendarPost[]>();
  for (const post of posts) {
    const timeKey = post.scheduledFor
      ? new Date(post.scheduledFor).toISOString().slice(0, 16)
      : post.publishedAt
        ? new Date(post.publishedAt).toISOString().slice(0, 16)
        : 'notime';
    const gKey = post.publicationGroupId
      ? `group_${post.publicationGroupId}`
      : post.mediaAsset?.id
        ? `media_${post.mediaAsset.id}_${timeKey}`
        : `msg_${post.message}_${timeKey}`;

    const g = groups.get(gKey) ?? [];
    g.push(post);
    groups.set(gKey, g);
  }

  const result: GroupedCalendarPost[] = [];
  for (const group of groups.values()) {
    const primary = group[0];
    if (!primary) continue;
    const pages = group.map((p) => p.facebookPage).filter(Boolean);

    let status = primary.status;
    const hasFailed = group.some((p) => ['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(p.status));
    const hasUnknown = group.some((p) => p.status === 'PUBLISH_UNKNOWN');
    const allCompleted = group.every((p) => ['COMPLETED', 'PUBLISHED'].includes(p.status));
    if (hasFailed) {
      status = 'PUBLISH_FAILED';
    } else if (hasUnknown) {
      status = 'PUBLISH_UNKNOWN';
    } else if (allCompleted) {
      status = 'COMPLETED';
    }

    result.push({
      id: primary.id,
      primaryPost: primary,
      allPosts: group,
      pageCount: group.length,
      pages,
      facebookPage: primary.facebookPage,
      status,
      message: primary.message,
      previewUrl: primary.previewUrl,
      mediaAsset: primary.mediaAsset,
      scheduledFor: primary.scheduledFor,
      publishedAt: primary.publishedAt,
      createdAt: primary.createdAt,
    });
  }

  return result;
}

type PostCategory = 'scheduled' | 'draft' | 'published' | 'failed';

type CalendarPost = {
  id: string;
  publicationGroupId?: string | null;
  message: string;
  status: string;
  scheduledFor?: string | null;
  publishedAt?: string | null;
  createdAt: string;
  previewUrl?: string | null;
  facebookPage: {
    id: string;
    name: string;
    pictureUrl?: string | null;
  };
  mediaAsset?: {
    id: string;
    type: 'IMAGE' | 'VIDEO';
    originalName?: string;
  } | null;
  lastErrorMessage?: string | null;
};

function getPostCategory(status: string): PostCategory {
  if (
    [
      'SCHEDULED',
      'QUEUED',
      'WAITING_MEDIA',
      'PUBLISHING',
      'PUBLISH_UNKNOWN',
      'PROCESSING_MEDIA',
    ].includes(status)
  ) {
    return 'scheduled';
  }
  if (status === 'DRAFT') {
    return 'draft';
  }
  if (['PUBLISHED', 'COMPLETED', 'COMMENT_PENDING'].includes(status)) {
    return 'published';
  }
  if (['PUBLISH_FAILED', 'COMMENT_FAILED'].includes(status)) {
    return 'failed';
  }
  return 'scheduled';
}

const CATEGORY_META: Record<
  PostCategory,
  { label: string; badgeClass: string; icon: string; dotClass: string }
> = {
  scheduled: {
    label: 'Programadas',
    badgeClass: 'badge-status scheduled',
    icon: '🕒',
    dotClass: 'status-dot dot-scheduled',
  },
  draft: {
    label: 'Borradores',
    badgeClass: 'badge-status draft',
    icon: '📝',
    dotClass: 'status-dot dot-draft',
  },
  published: {
    label: 'Publicadas',
    badgeClass: 'badge-status published',
    icon: '✓',
    dotClass: 'status-dot dot-published',
  },
  failed: {
    label: 'Con error',
    badgeClass: 'badge-status failed',
    icon: '⚠',
    dotClass: 'status-dot dot-failed',
  },
};

const WEEKDAY_NAMES = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

function formatHour(h: number): string {
  return `${h.toString().padStart(2, '0')}:00`;
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

function getPostDate(post: {
  scheduledFor?: string | null;
  publishedAt?: string | null;
  createdAt: string;
}): Date {
  const raw = post.scheduledFor || post.publishedAt || post.createdAt;
  return new Date(raw);
}

export default function Calendar() {
  const [viewMode, setViewMode] = useState<'month' | 'week'>('month');
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [posts, setPosts] = useState<CalendarPost[]>([]);
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [selectedPageId, setSelectedPageId] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showUnscheduled, setShowUnscheduled] = useState(false);
  const [highlightedPostId, setHighlightedPostId] = useState<string | null>(null);
  const [selectedDayModal, setSelectedDayModal] = useState<{
    date: Date;
    dateKey: string;
    posts: GroupedCalendarPost[];
  } | null>(null);

  // Compute visible date range for current view (Month or Week)
  const visibleRange = useMemo(() => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    if (viewMode === 'month') {
      const startOfMonth = new Date(year, month, 1);
      const dayOfWeek = (startOfMonth.getDay() + 6) % 7;
      const from = new Date(year, month, 1 - dayOfWeek, 0, 0, 0, 0);

      const endOfMonth = new Date(year, month + 1, 0);
      const lastDayOfWeek = (endOfMonth.getDay() + 6) % 7;
      const to = new Date(year, month + 1, 6 - lastDayOfWeek, 23, 59, 59, 999);
      return { from, to };
    } else {
      const dayOfWeek = (currentDate.getDay() + 6) % 7;
      const from = new Date(year, month, currentDate.getDate() - dayOfWeek, 0, 0, 0, 0);
      const to = new Date(
        from.getFullYear(),
        from.getMonth(),
        from.getDate() + 6,
        23,
        59,
        59,
        999,
      );
      return { from, to };
    }
  }, [currentDate, viewMode]);

  // Load active Facebook Pages once
  useEffect(() => {
    api<SafeFacebookPageDto[]>('/facebook/pages')
      .then((items) =>
        setPages(
          items.filter((p) => p.selectionStatus === 'SELECTED' && p.accessStatus === 'ACTIVE'),
        ),
      )
      .catch(() => {});
  }, []);

  // Fetch only posts within visible calendar range (Section 39)
  useEffect(() => {
    let active = true;
    async function fetchCalendar() {
      try {
        setLoading(true);
        const pageQuery =
          selectedPageId !== 'all' ? `&pageId=${encodeURIComponent(selectedPageId)}` : '';
        const url = `/posts/calendar?from=${encodeURIComponent(visibleRange.from.toISOString())}&to=${encodeURIComponent(visibleRange.to.toISOString())}${pageQuery}`;
        const res = await api<{ data: CalendarPost[] }>(url);
        if (active) {
          setPosts(res.data);
          setError('');
        }
      } catch (e) {
        if (active) {
          setError(
            e instanceof Error ? e.message : 'No se pudieron cargar los datos del calendario.',
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void fetchCalendar();
    return () => {
      active = false;
    };
  }, [visibleRange, selectedPageId]);

  // Listen to URL search parameters for post highlight and date focus
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const hl = params.get('highlight') || params.get('post');
    const dt = params.get('date');
    if (hl) setHighlightedPostId(hl);
    if (dt) {
      const parsed = new Date(dt);
      if (!isNaN(parsed.getTime())) {
        setCurrentDate(parsed);
      }
    }
  }, []);

  // When posts load or highlighted post changes, ensure date aligns and scroll into view
  useEffect(() => {
    if (!highlightedPostId || posts.length === 0) return;
    const targetPost = posts.find((p) => p.id === highlightedPostId);
    if (targetPost) {
      const targetDate = getPostDate(targetPost);
      setCurrentDate((cur) => {
        if (
          cur.getFullYear() !== targetDate.getFullYear() ||
          cur.getMonth() !== targetDate.getMonth()
        ) {
          return targetDate;
        }
        return cur;
      });
    }

    const timer = setTimeout(() => {
      const el =
        document.getElementById(`post-card-${highlightedPostId}`) ||
        document.getElementById(`post-card-week-${highlightedPostId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [highlightedPostId, posts]);

  // Filtered posts by Page and Category
  const filteredPosts = useMemo(() => {
    return posts.filter((post) => {
      if (selectedPageId !== 'all' && post.facebookPage?.id !== selectedPageId) {
        return false;
      }
      if (selectedCategory !== 'all') {
        const cat = getPostCategory(post.status);
        if (cat !== selectedCategory) return false;
      }
      return true;
    });
  }, [posts, selectedPageId, selectedCategory]);

  // Unscheduled drafts
  const unscheduledDrafts = useMemo(() => {
    return filteredPosts.filter((p) => !p.scheduledFor && !p.publishedAt);
  }, [filteredPosts]);

  // Map and group posts by date key (grouping multi-page posts into one)
  const postsByDateKey = useMemo(() => {
    const rawMap = new Map<string, CalendarPost[]>();
    for (const post of filteredPosts) {
      if (!post.scheduledFor && !post.publishedAt) continue;
      const d = getPostDate(post);
      const k = dateKey(d);
      const list = rawMap.get(k) ?? [];
      list.push(post);
      rawMap.set(k, list);
    }

    const groupedMap = new Map<string, GroupedCalendarPost[]>();
    for (const [k, list] of rawMap.entries()) {
      groupedMap.set(k, groupCalendarPosts(list));
    }
    return groupedMap;
  }, [filteredPosts]);

  // Navigation handlers
  const today = useMemo(() => new Date(), []);

  function handlePrev() {
    if (viewMode === 'month') {
      setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1));
    } else {
      const d = new Date(currentDate);
      d.setDate(d.getDate() - 7);
      setCurrentDate(d);
    }
  }

  function handleNext() {
    if (viewMode === 'month') {
      setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1));
    } else {
      const d = new Date(currentDate);
      d.setDate(d.getDate() + 7);
      setCurrentDate(d);
    }
  }

  function handleToday() {
    setCurrentDate(new Date());
  }

  // Title string
  const calendarTitle = useMemo(() => {
    if (viewMode === 'month') {
      const monthName = currentDate.toLocaleString('es', { month: 'long' });
      const year = currentDate.getFullYear();
      return monthName.charAt(0).toUpperCase() + monthName.slice(1) + ' ' + year;
    } else {
      // Week range
      const dayOfWeek = (currentDate.getDay() + 6) % 7; // Mon = 0, Sun = 6
      const start = new Date(currentDate);
      start.setDate(currentDate.getDate() - dayOfWeek);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);

      const startMonth = start.toLocaleString('es', { month: 'short' });
      const endMonth = end.toLocaleString('es', { month: 'short' });

      if (start.getMonth() === end.getMonth()) {
        return `${start.getDate()} - ${end.getDate()} de ${start.toLocaleString('es', {
          month: 'long',
        })}, ${start.getFullYear()}`;
      }
      return `${start.getDate()} ${startMonth} - ${end.getDate()} ${endMonth}, ${end.getFullYear()}`;
    }
  }, [viewMode, currentDate]);

  // Month days generation
  const monthDays = useMemo(() => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const firstDayOfMonth = new Date(year, month, 1);
    const lastDayOfMonth = new Date(year, month + 1, 0);

    // Monday as 0, Sunday as 6
    const firstDayWeekday = (firstDayOfMonth.getDay() + 6) % 7;
    const totalDaysInMonth = lastDayOfMonth.getDate();

    const days: Array<{
      date: Date;
      isCurrentMonth: boolean;
      isToday: boolean;
      key: string;
    }> = [];

    // Previous month padding
    const prevMonthLastDay = new Date(year, month, 0).getDate();
    for (let i = firstDayWeekday - 1; i >= 0; i--) {
      const d = new Date(year, month - 1, prevMonthLastDay - i);
      days.push({
        date: d,
        isCurrentMonth: false,
        isToday: dateKey(d) === dateKey(today),
        key: dateKey(d),
      });
    }

    // Current month days
    for (let i = 1; i <= totalDaysInMonth; i++) {
      const d = new Date(year, month, i);
      days.push({
        date: d,
        isCurrentMonth: true,
        isToday: dateKey(d) === dateKey(today),
        key: dateKey(d),
      });
    }

    // Next month padding to complete 7 columns per row (up to 35 or 42 days)
    const remaining = (7 - (days.length % 7)) % 7;
    for (let i = 1; i <= remaining; i++) {
      const d = new Date(year, month + 1, i);
      days.push({
        date: d,
        isCurrentMonth: false,
        isToday: dateKey(d) === dateKey(today),
        key: dateKey(d),
      });
    }

    return days;
  }, [currentDate, today]);

  // Week days generation (Monday to Sunday)
  const weekDays = useMemo(() => {
    const dayOfWeek = (currentDate.getDay() + 6) % 7;
    const start = new Date(currentDate);
    start.setDate(currentDate.getDate() - dayOfWeek);

    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return {
        date: d,
        dayName: WEEKDAY_NAMES[i],
        dayNumber: d.getDate(),
        isToday: dateKey(d) === dateKey(today),
        key: dateKey(d),
      };
    });
  }, [currentDate, today]);

  return (
    <AppShell>
      <div className="topline">
        <div>
          <div className="eyebrow">Agenda</div>
          <h1 className="title">Calendario editorial</h1>
          <p className="subtitle">
            Visualiza y programa tus publicaciones en vista mensual o semanal horaria.
          </p>
        </div>
        <div className="actions">
          <Link href="/posts/new" className="btn">
            + Nueva publicación
          </Link>
        </div>
      </div>

      {highlightedPostId && (
        <div className="highlight-banner">
          <div className="highlight-banner-content">
            <span style={{ fontSize: '1.4rem' }}>🎯</span>
            <div>
              <strong style={{ color: '#1e3a8a', fontSize: '0.95rem' }}>
                ¡Publicación programada / encolada con éxito!
              </strong>
              <p style={{ margin: 0, fontSize: '0.85rem', color: '#2563eb' }}>
                Tu publicación está enfocada y resaltada a continuación.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-dismiss-highlight"
            onClick={() => setHighlightedPostId(null)}
          >
            Cerrar aviso ✕
          </button>
        </div>
      )}
      {error && <div className="error">{error}</div>}

      <div className="calendar-container">
        {/* Toolbar: Navigation + View Mode + Filters */}
        <div className="calendar-toolbar">
          <div className="calendar-nav-group">
            <button className="nav-arrow-btn" onClick={handlePrev} title="Anterior">
              ←
            </button>
            <button className="nav-arrow-btn" onClick={handleNext} title="Siguiente">
              →
            </button>
            <button className="nav-today-btn" onClick={handleToday}>
              Hoy
            </button>
            <div className="calendar-title-display">{calendarTitle}</div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div className="calendar-view-toggle">
              <button
                className={`view-toggle-btn ${viewMode === 'month' ? 'active' : ''}`}
                onClick={() => setViewMode('month')}
              >
                📅 Mes
              </button>
              <button
                className={`view-toggle-btn ${viewMode === 'week' ? 'active' : ''}`}
                onClick={() => setViewMode('week')}
              >
                📊 Semana
              </button>
            </div>

            <div className="calendar-filters">
              <select
                className="calendar-select-filter"
                value={selectedPageId}
                onChange={(e) => setSelectedPageId(e.target.value)}
              >
                <option value="all">Todas las Pages</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <select
                className="calendar-select-filter"
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
              >
                <option value="all">Todos los estados</option>
                <option value="scheduled">Programadas</option>
                <option value="draft">Borradores</option>
                <option value="published">Publicadas</option>
                <option value="failed">Con error</option>
              </select>
            </div>
          </div>
        </div>

        {/* Legend */}
        <div className="status-legend">
          <span className="status-legend-title">Estados:</span>
          {(['scheduled', 'draft', 'published', 'failed'] as PostCategory[]).map((cat) => {
            const meta = CATEGORY_META[cat];
            return (
              <span key={cat} className="status-indicator">
                <span className={meta.dotClass}></span>
                <span>{meta.label}</span>
              </span>
            );
          })}
          {unscheduledDrafts.length > 0 && (
            <button
              onClick={() => setShowUnscheduled((v) => !v)}
              style={{
                marginLeft: 'auto',
                background: 'transparent',
                border: 'none',
                color: 'var(--green)',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {showUnscheduled ? 'Ocultar' : 'Ver'} {unscheduledDrafts.length} borradores sin fecha
            </button>
          )}
        </div>

        {/* Unscheduled Drafts Section */}
        {showUnscheduled && unscheduledDrafts.length > 0 && (
          <div className="unscheduled-drafts-card">
            <h3 style={{ margin: 0, fontSize: 15 }}>Borradores sin fecha programada</h3>
            <p className="muted" style={{ margin: '4px 0 10px', fontSize: 13 }}>
              Haz clic en cualquiera para abrirlo y fijar su fecha de publicación.
            </p>
            <div className="unscheduled-drafts-grid">
              {groupCalendarPosts(unscheduledDrafts).map((post) => (
                <PostCardItem
                  key={post.id}
                  post={post}
                  isHighlighted={post.allPosts.some((p) => p.id === highlightedPostId)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Loading state */}
        {loading && <div className="card">Cargando publicaciones del calendario…</div>}

        {/* VIEW: MONTH */}
        {!loading && viewMode === 'month' && (
          <div className="month-grid-container">
            <div className="month-weekday-header">
              {WEEKDAY_NAMES.map((name) => (
                <div key={name} className="month-weekday-cell">
                  {name}
                </div>
              ))}
            </div>

            <div className="month-days-grid">
              {(() => {
                const now = new Date();
                const todayStart = new Date(
                  now.getFullYear(),
                  now.getMonth(),
                  now.getDate(),
                ).getTime();
                const currentHour = String(now.getHours()).padStart(2, '0');
                const currentMinute = String(now.getMinutes()).padStart(2, '0');

                return monthDays.map((day) => {
                  const dayPosts = postsByDateKey.get(day.key) ?? [];
                  const dayTime = new Date(
                    day.date.getFullYear(),
                    day.date.getMonth(),
                    day.date.getDate(),
                  ).getTime();
                  const isPastDay = dayTime < todayStart;

                  return (
                    <div
                      key={day.key}
                      className={`month-day-cell ${!day.isCurrentMonth ? 'other-month' : ''} ${
                        day.isToday ? 'is-today' : ''
                      } ${isPastDay ? 'is-past-day' : ''}`}
                    >
                      <div className="day-cell-topbar">
                        <span className="day-number">{day.date.getDate()}</span>
                        {!isPastDay ? (
                          <Link
                            href={`/posts/new?date=${day.key}&time=${currentHour}:${currentMinute}`}
                            className="day-add-btn"
                            title={`Añadir publicación el ${day.key} a las ${currentHour}:${currentMinute}`}
                          >
                            +
                          </Link>
                        ) : (
                          <span
                            className="day-past-label"
                            title="Día pasado (no se puede programar)"
                          >
                            ✕
                          </span>
                        )}
                      </div>

                      <div className="day-posts-list">
                        {dayPosts.slice(0, 2).map((post) => (
                          <PostCardItem
                            key={post.id}
                            post={post}
                            isHighlighted={post.allPosts.some((p) => p.id === highlightedPostId)}
                          />
                        ))}
                        {dayPosts.length > 2 && (
                          <button
                            type="button"
                            className="day-more-posts-btn"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setSelectedDayModal({
                                date: day.date,
                                dateKey: day.key,
                                posts: dayPosts,
                              });
                            }}
                          >
                            +{dayPosts.length - 2} más
                          </button>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        )}

        {/* VIEW: WEEK (Karma Fanpage style) */}
        {!loading && viewMode === 'week' && (
          <div className="week-grid-container">
            {/* Week Header Row */}
            <div className="week-header-row">
              <div className="week-time-gutter-header">Hora</div>
              {weekDays.map((wd) => (
                <div key={wd.key} className={`week-day-header ${wd.isToday ? 'is-today' : ''}`}>
                  <span className="week-day-name">{wd.dayName}</span>
                  <span className="week-day-number">{wd.dayNumber}</span>
                </div>
              ))}
            </div>

            {/* Week Hours Body */}
            <div className="week-body-scroll">
              {HOURS.map((hour) => {
                const hourStr = String(hour).padStart(2, '0');

                return (
                  <div key={hour} className="week-hour-row">
                    <div className="week-time-label">{formatHour(hour)}</div>
                    {weekDays.map((wd) => {
                      const dayPosts = postsByDateKey.get(wd.key) ?? [];
                      const hourPosts = dayPosts.filter((p) => {
                        const d = getPostDate(p);
                        return d.getHours() === hour;
                      });

                      const slotDateTime = new Date(
                        wd.date.getFullYear(),
                        wd.date.getMonth(),
                        wd.date.getDate(),
                        hour,
                        0,
                        0,
                        0,
                      );
                      const isPastSlot = slotDateTime.getTime() <= Date.now();

                      return (
                        <div
                          key={wd.key}
                          className={`week-cell-slot ${isPastSlot ? 'is-past-slot' : ''}`}
                        >
                          {!isPastSlot ? (
                            <Link
                              href={`/posts/new?date=${wd.key}&time=${hourStr}:00`}
                              className="week-slot-add"
                              title={`Programar el ${wd.dayName} a las ${formatHour(hour)}`}
                            >
                              + {formatHour(hour)}
                            </Link>
                          ) : null}
                          {hourPosts.slice(0, 2).map((post) => (
                            <WeekPostCardItem
                              key={post.id}
                              post={post}
                              isHighlighted={post.allPosts.some((p) => p.id === highlightedPostId)}
                            />
                          ))}
                          {hourPosts.length > 2 && (
                            <button
                              type="button"
                              className="day-more-posts-btn"
                              style={{ fontSize: '10px', padding: '2px 4px' }}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setSelectedDayModal({
                                  date: wd.date,
                                  dateKey: wd.key,
                                  posts: hourPosts,
                                });
                              }}
                            >
                              +{hourPosts.length - 2} más
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* MODAL: VER TODAS LAS PUBLICACIONES DEL DIA */}
      {selectedDayModal && (
        <div className="day-modal-backdrop" onClick={() => setSelectedDayModal(null)}>
          <div className="day-modal-container" onClick={(e) => e.stopPropagation()}>
            <div className="day-modal-header">
              <div>
                <h3 className="day-modal-title">
                  {selectedDayModal.date.toLocaleDateString('es', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </h3>
                <p className="day-modal-subtitle">
                  {selectedDayModal.posts.length}{' '}
                  {selectedDayModal.posts.length === 1 ? 'publicación' : 'publicaciones'} para este
                  día
                </p>
              </div>
              <button
                type="button"
                className="day-modal-close-btn"
                onClick={() => setSelectedDayModal(null)}
              >
                ✕
              </button>
            </div>

            <div className="day-modal-body">
              {selectedDayModal.posts.map((post) => (
                <PostCardItem
                  key={post.id}
                  post={post}
                  isHighlighted={post.allPosts.some((p) => p.id === highlightedPostId)}
                />
              ))}
            </div>

            <div className="day-modal-footer">
              <button
                type="button"
                className="btn secondary"
                onClick={() => setSelectedDayModal(null)}
              >
                Cerrar
              </button>
              <Link
                href={`/posts/new?date=${selectedDayModal.dateKey}`}
                className="btn"
                onClick={() => setSelectedDayModal(null)}
              >
                + Nueva publicación
              </Link>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}

// Subcomponent: Card inside Month View
function PostCardItem({
  post,
  isHighlighted,
}: {
  post: GroupedCalendarPost;
  isHighlighted?: boolean;
}) {
  const category = getPostCategory(post.status);
  const meta = CATEGORY_META[category];
  const postDate = getPostDate(post);
  const timeFormatted = postDate.toLocaleTimeString('es', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const pageNames = post.pages.map((p) => p.name).join(', ');
  const cardTitle =
    post.pageCount > 1
      ? `[${post.pageCount} Pages: ${pageNames}] ${post.message || post.mediaAsset?.originalName || 'Publicación'}`
      : `${post.pages[0]?.name || 'Page'}: ${post.message || post.mediaAsset?.originalName || 'Publicación'}`;

  return (
    <Link
      id={`post-card-${post.id}`}
      href={`/posts/${post.id}`}
      className={`calendar-post-card ${isHighlighted ? 'highlighted-post-card' : ''}`}
      title={cardTitle}
    >
      {post.previewUrl ? (
        <img
          src={post.previewUrl}
          alt=""
          className="post-card-thumb"
          loading="lazy"
          decoding="async"
          width={68}
          height={68}
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      ) : (
        <div className="post-card-thumb-placeholder">
          {post.mediaAsset?.type === 'VIDEO' ? '🎬' : '📷'}
        </div>
      )}

      <div className="post-card-body">
        <div className="post-card-time-row">
          <span className="post-card-time">{timeFormatted}</span>
          <span
            className={meta.badgeClass}
            title={meta.label}
            style={{ padding: '2px 6px', fontSize: 11 }}
          >
            <span>{meta.icon}</span>
          </span>
        </div>
        {post.pageCount > 1 ? (
          <div style={{ marginTop: 2 }}>
            <span className="multi-pages-pill" title={`Distribuida en: ${pageNames}`}>
              📢 {post.pageCount} Pages
            </span>
          </div>
        ) : (
          <div
            style={{
              fontSize: 11,
              color: 'var(--muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              marginTop: 1,
            }}
            title={post.pages[0]?.name}
          >
            {post.pages[0]?.name}
          </div>
        )}
      </div>
    </Link>
  );
}

// Subcomponent: Card inside Week View (Karma style compact item)
function WeekPostCardItem({
  post,
  isHighlighted,
}: {
  post: GroupedCalendarPost;
  isHighlighted?: boolean;
}) {
  const category = getPostCategory(post.status);
  const meta = CATEGORY_META[category];
  const postDate = getPostDate(post);
  const timeFormatted = postDate.toLocaleTimeString('es', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const pageNames = post.pages.map((p) => p.name).join(', ');

  return (
    <Link
      href={`/posts/${post.id}`}
      id={`post-card-week-${post.id}`}
      className={`week-post-card cat-${category} ${isHighlighted ? 'highlighted-post-card' : ''}`}
      title={`${pageNames}: ${post.message || post.mediaAsset?.originalName}`}
    >
      {post.previewUrl ? (
        <img
          src={post.previewUrl}
          alt=""
          loading="lazy"
          decoding="async"
          width={34}
          height={34}
          style={{ width: 34, height: 34, borderRadius: 5, objectFit: 'cover' }}
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      ) : (
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 5,
            background: '#f1f5f9',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 14,
            flexShrink: 0,
          }}
        >
          {post.mediaAsset?.type === 'VIDEO' ? '🎬' : '📷'}
        </div>
      )}

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}
        >
          <b style={{ fontSize: 11, color: 'var(--ink)' }}>{timeFormatted}</b>
          <span
            className={meta.badgeClass}
            title={meta.label}
            style={{ padding: '2px 6px', fontSize: 11 }}
          >
            <span>{meta.icon}</span>
          </span>
        </div>
        {post.pageCount > 1 ? (
          <div>
            <span className="multi-pages-pill" style={{ fontSize: '9px', padding: '0 4px' }}>
              📢 {post.pageCount} Pages
            </span>
          </div>
        ) : (
          <div
            style={{
              fontSize: 10,
              color: 'var(--muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={post.pages[0]?.name}
          >
            {post.pages[0]?.name}
          </div>
        )}
      </div>
    </Link>
  );
}
