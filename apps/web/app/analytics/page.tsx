'use client';

import React, { useEffect, useState, useCallback, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  BarChart3,
  Users,
  FileText,
  ThumbsUp,
  MessageCircle,
  Eye,
  RefreshCw,
  AlertTriangle,
  Clock,
  ArrowRight,
  ShieldAlert,
  Sparkles,
  Layers,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
} from 'lucide-react';
import type {
  AnalyticsDashboardDto,
  SafeFacebookPageDto,
  AnalyticsSyncStatusDto,
} from '@fanpage/contracts';
import { AppShell } from '../../components/app-shell';
import { ViewsLineChart } from '../../components/analytics/views-line-chart';
import { api } from '../../lib/api';

function AnalyticsContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [days, setDays] = useState<number>(() => {
    const d = Number(searchParams?.get('days'));
    return [7, 28, 90].includes(d) ? d : 28;
  });

  const [selectedPageId, setSelectedPageId] = useState<string>(
    () => searchParams?.get('pageId') || '',
  );

  const [dashboard, setDashboard] = useState<AnalyticsDashboardDto | null>(null);
  const [pages, setPages] = useState<SafeFacebookPageDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncRun, setSyncRun] = useState<AnalyticsSyncStatusDto | null>(null);
  const pollTimerRef = React.useRef<NodeJS.Timeout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  type SortField = 'followers' | 'publications' | 'likes' | 'comments' | 'views' | 'name';
  type SortDirection = 'asc' | 'desc';

  const [sortField, setSortField] = useState<SortField>('followers');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  const sortedPages = useMemo(() => {
    if (!dashboard?.pages) return [];
    return [...dashboard.pages].sort((a, b) => {
      let comparison = 0;
      switch (sortField) {
        case 'followers': {
          const aVal = a.followersCurrent ?? -1;
          const bVal = b.followersCurrent ?? -1;
          comparison = aVal - bVal;
          break;
        }
        case 'publications':
          comparison = a.publications - b.publications;
          break;
        case 'likes':
          comparison = a.likes - b.likes;
          break;
        case 'comments':
          comparison = a.comments - b.comments;
          break;
        case 'views':
          comparison = a.views - b.views;
          break;
        case 'name':
          comparison = a.name.localeCompare(b.name);
          break;
      }
      return sortDirection === 'desc' ? -comparison : comparison;
    });
  }, [dashboard?.pages, sortField, sortDirection]);

  const loadData = useCallback(async (period: number, pageId: string) => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, pagesRes] = await Promise.all([
        api<AnalyticsDashboardDto>(
          `/analytics?days=${period}${pageId ? `&pageId=${encodeURIComponent(pageId)}` : ''}`,
        ),
        api<SafeFacebookPageDto[]>('/facebook/pages'),
      ]);
      setDashboard(dashRes);
      setPages(pagesRes);
    } catch (err: any) {
      setError(err?.message || 'No se pudieron cargar las analíticas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(days, selectedPageId);
  }, [days, selectedPageId, loadData]);

  const updateFilters = (newDays: number, newPageId: string) => {
    setDays(newDays);
    setSelectedPageId(newPageId);
    const params = new URLSearchParams();
    if (newDays !== 28) params.set('days', String(newDays));
    if (newPageId) params.set('pageId', newPageId);
    const query = params.toString();
    router.replace(`/analytics${query ? `?${query}` : ''}`);
  };

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const pollRun = useCallback(
    (runId: string) => {
      stopPolling();
      pollTimerRef.current = setInterval(async () => {
        try {
          const res = await api<{ run: AnalyticsSyncStatusDto }>(`/analytics/sync/${runId}`);
          const run = res.run;
          setSyncRun(run);

          if (run.status === 'SUCCEEDED') {
            stopPolling();
            setSyncing(false);
            setNotice('Sincronización completada exitosamente.');
            void loadData(days, selectedPageId);
          } else if (run.status === 'PARTIAL') {
            stopPolling();
            setSyncing(false);
            setNotice(
              'Sincronización completada parcialmente. Algunas páginas requirieron reautorización.',
            );
            void loadData(days, selectedPageId);
          } else if (run.status === 'FAILED') {
            stopPolling();
            setSyncing(false);
            setError('La sincronización de analíticas no pudo completarse.');
          }
        } catch {
          // Keep polling or let user retry
        }
      }, 2500);
    },
    [stopPolling, days, selectedPageId, loadData],
  );

  useEffect(() => {
    api<{ run: AnalyticsSyncStatusDto | null }>('/analytics/sync/latest')
      .then((res) => {
        if (res.run) {
          setSyncRun(res.run);
          if (res.run.status === 'PENDING' || res.run.status === 'RUNNING') {
            setSyncing(true);
            pollRun(res.run.id);
          }
        }
      })
      .catch(() => {});

    return () => {
      stopPolling();
    };
  }, [pollRun, stopPolling]);

  const handleManualSync = async () => {
    setSyncing(true);
    setNotice(null);
    setError(null);
    try {
      const res = await api<{
        accepted: boolean;
        runId: string;
        status: string;
        pagesTotal: number;
      }>('/analytics/sync', {
        method: 'POST',
        body: JSON.stringify(selectedPageId ? { pageId: selectedPageId } : {}),
      });

      setSyncRun({
        id: res.runId,
        status: 'PENDING',
        trigger: 'MANUAL',
        requestedPageId: selectedPageId || null,
        progress: {
          total: res.pagesTotal,
          processed: 0,
          succeeded: 0,
          partial: 0,
          failed: 0,
          percent: 0,
        },
        counts: {
          followersSucceeded: 0,
          postsSucceeded: 0,
          viewsSucceeded: 0,
        },
        requestedAt: new Date().toISOString(),
        startedAt: null,
        completedAt: null,
        heartbeatAt: null,
      });

      pollRun(res.runId);
    } catch (err: any) {
      setSyncing(false);
      setError(err?.message || 'Error al iniciar la sincronización.');
    }
  };

  const selectedPages = pages.filter((p) => p.selectionStatus === 'SELECTED');
  const needsReauthorization = pages.some((p) => p.selectionStatus === 'SELECTED' && !p.canAnalyze);

  return (
    <AppShell>
      <main
        className="content"
        style={{ maxWidth: '1200px', margin: '0 auto', paddingBottom: '60px' }}
      >
        {/* Header Section */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            gap: '16px',
            marginBottom: '28px',
          }}
        >
          <div>
            <div
              style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}
            >
              <span
                className="badge"
                style={{
                  background: 'rgba(99, 102, 241, 0.1)',
                  color: '#4f46e5',
                  borderColor: '#c7d2fe',
                }}
              >
                <BarChart3 size={14} /> Facebook Insights MVP
              </span>
              {dashboard?.freshness.stale && (
                <span
                  className="badge warn"
                  style={{ display: 'flex', alignItems: 'center', gap: '4px' }}
                >
                  <AlertTriangle size={13} /> Datos desactualizados (&gt;24h)
                </span>
              )}
            </div>
            <h1 style={{ margin: 0, fontSize: '28px', fontWeight: 850, letterSpacing: '-0.5px' }}>
              Analíticas de <span className="gradient-text">Facebook</span>
            </h1>
            <p style={{ margin: '6px 0 0 0', color: 'var(--muted)', fontSize: '14.5px' }}>
              Rendimiento, crecimiento de seguidores e interacción de tus páginas publicadas.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {dashboard?.freshness.lastCollectedAt && (
              <span
                style={{
                  fontSize: '12.5px',
                  color: 'var(--muted)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <Clock size={14} />
                Último sync:{' '}
                {new Date(dashboard.freshness.lastCollectedAt).toLocaleDateString('es-ES', {
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
            <button
              onClick={handleManualSync}
              disabled={syncing || loading}
              className="btn secondary"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '7px',
                fontSize: '13px',
                padding: '9px 14px',
              }}
            >
              <RefreshCw
                size={15}
                className={syncing ? 'animate-spin' : ''}
                style={{ animation: syncing ? 'spin 1s linear infinite' : 'none' }}
              />
              {syncing
                ? syncRun
                  ? `Sincronizando (${syncRun.progress.percent}%)`
                  : 'Sincronizando...'
                : 'Sincronizar ahora'}
            </button>
          </div>
        </div>

        {/* Sync Progress Card */}
        {syncRun &&
          (syncRun.status === 'PENDING' ||
            syncRun.status === 'RUNNING' ||
            syncRun.status === 'PARTIAL' ||
            syncRun.status === 'FAILED' ||
            (syncRun.status === 'SUCCEEDED' && syncing)) && (
            <div
              style={{
                background: '#ffffff',
                border: '1px solid var(--line)',
                borderRadius: '16px',
                padding: '18px 22px',
                marginBottom: '24px',
                boxShadow: 'var(--shadow-sm)',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {syncRun.status === 'PENDING' || syncRun.status === 'RUNNING' ? (
                    <RefreshCw
                      size={18}
                      color="var(--primary)"
                      style={{ animation: 'spin 1s linear infinite' }}
                    />
                  ) : syncRun.status === 'SUCCEEDED' ? (
                    <CheckCircle2 size={18} color="#16a34a" />
                  ) : (
                    <AlertTriangle
                      size={18}
                      color={syncRun.status === 'FAILED' ? '#ef4444' : '#d97706'}
                    />
                  )}
                  <span style={{ fontWeight: 800, fontSize: '15px', color: 'var(--ink)' }}>
                    {syncRun.status === 'PENDING'
                      ? 'Preparando sincronización de analíticas...'
                      : syncRun.status === 'RUNNING'
                        ? 'Sincronizando analíticas con Meta...'
                        : syncRun.status === 'SUCCEEDED'
                          ? 'Sincronización completada'
                          : syncRun.status === 'FAILED'
                            ? 'Sincronización fallida'
                            : 'Sincronización finalizada con advertencias'}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span
                    className={`badge ${
                      syncRun.status === 'SUCCEEDED'
                        ? 'success'
                        : syncRun.status === 'PARTIAL'
                          ? 'warn'
                          : syncRun.status === 'FAILED'
                            ? 'danger'
                            : 'primary'
                    }`}
                    style={{ fontSize: '12px', textTransform: 'uppercase' }}
                  >
                    {syncRun.status}
                  </span>
                  <span
                    style={{ fontSize: '13px', fontWeight: 800, color: 'var(--ink-secondary)' }}
                  >
                    {syncRun.progress.percent}%
                  </span>
                </div>
              </div>

              {/* Progress Bar */}
              <div
                style={{
                  width: '100%',
                  height: '8px',
                  background: '#f1f5f9',
                  borderRadius: '999px',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${Math.max(4, syncRun.progress.percent)}%`,
                    height: '100%',
                    background:
                      syncRun.status === 'PARTIAL'
                        ? '#f59e0b'
                        : syncRun.status === 'FAILED'
                          ? '#ef4444'
                          : 'var(--primary)',
                    transition: 'width 0.3s ease',
                    borderRadius: '999px',
                  }}
                />
              </div>

              {/* Progress Details */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                  fontSize: '12.5px',
                  color: 'var(--muted)',
                }}
              >
                <div>
                  <span>
                    {syncRun.progress.processed} de {syncRun.progress.total} páginas procesadas
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '14px', fontWeight: 600 }}>
                  <span style={{ color: '#16a34a' }}>Correctas: {syncRun.progress.succeeded}</span>
                  {syncRun.progress.partial > 0 && (
                    <span style={{ color: '#d97706' }}>Parciales: {syncRun.progress.partial}</span>
                  )}
                  {syncRun.progress.failed > 0 && (
                    <span style={{ color: '#dc2626' }}>Fallidas: {syncRun.progress.failed}</span>
                  )}
                </div>
              </div>
            </div>
          )}

        {/* Notices & Alerts */}
        {error && (
          <div
            style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#b91c1c',
              padding: '14px 16px',
              borderRadius: '12px',
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <AlertTriangle size={18} />
            <span style={{ fontSize: '14px', fontWeight: 600 }}>{error}</span>
          </div>
        )}

        {notice && (
          <div
            style={{
              background: '#ecfdf5',
              border: '1px solid #a7f3d0',
              color: '#065f46',
              padding: '14px 16px',
              borderRadius: '12px',
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <Sparkles size={18} />
            <span style={{ fontSize: '14px', fontWeight: 600 }}>{notice}</span>
          </div>
        )}

        {needsReauthorization && (
          <div
            style={{
              background: '#fffbeb',
              border: '1px solid #fde68a',
              color: '#92400e',
              padding: '16px 20px',
              borderRadius: '14px',
              marginBottom: '24px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <ShieldAlert size={22} color="#b45309" />
              <div>
                <div style={{ fontWeight: 750, fontSize: '14.5px' }}>
                  Permiso de analíticas pendiente (read_insights)
                </div>
                <div style={{ fontSize: '13px', color: '#78350f', marginTop: '2px' }}>
                  Algunas páginas requieren reautorización de Meta para extraer seguidores e
                  insights.
                </div>
              </div>
            </div>
            <Link
              href="/settings/facebook"
              className="btn"
              style={{
                padding: '8px 16px',
                fontSize: '13px',
                background: '#b45309',
                color: '#ffffff',
              }}
            >
              Reautorizar Facebook{' '}
              <ArrowRight size={14} style={{ marginLeft: '4px', verticalAlign: 'middle' }} />
            </Link>
          </div>
        )}

        {/* Filter Controls Bar */}
        <div
          style={{
            background: '#ffffff',
            border: '1px solid var(--line)',
            borderRadius: '14px',
            padding: '14px 18px',
            marginBottom: '24px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          {/* Page Dropdown */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label
              style={{
                fontSize: '13.5px',
                fontWeight: 700,
                color: 'var(--ink-secondary)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Layers size={16} color="var(--primary)" /> Página:
            </label>
            <select
              value={selectedPageId}
              onChange={(e) => updateFilters(days, e.target.value)}
              style={{
                border: '1px solid var(--line)',
                borderRadius: '8px',
                padding: '8px 12px',
                fontSize: '13.5px',
                fontWeight: 600,
                color: 'var(--ink)',
                background: 'var(--paper)',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="">Todas las Pages seleccionadas ({selectedPages.length})</option>
              {selectedPages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.canAnalyze ? '' : '(Requiere reautorización)'}
                </option>
              ))}
            </select>
          </div>

          {/* Timeframe Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span
              style={{
                fontSize: '13px',
                fontWeight: 700,
                color: 'var(--muted)',
                marginRight: '4px',
              }}
            >
              Período:
            </span>
            {[7, 28, 90].map((period) => (
              <button
                key={period}
                onClick={() => updateFilters(period, selectedPageId)}
                style={{
                  padding: '7px 14px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: '1px solid',
                  transition: 'all 0.15s ease',
                  borderColor: days === period ? 'var(--primary)' : 'var(--line)',
                  background: days === period ? 'var(--primary)' : '#ffffff',
                  color: days === period ? '#ffffff' : 'var(--ink-secondary)',
                  boxShadow: days === period ? 'var(--shadow-brand)' : 'none',
                }}
              >
                {period} días
              </button>
            ))}
          </div>
        </div>

        {/* Content Body */}
        {loading ? (
          /* Skeletons */
          <div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '16px',
                marginBottom: '24px',
              }}
            >
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  style={{
                    background: '#ffffff',
                    borderRadius: '16px',
                    padding: '24px',
                    border: '1px solid var(--line)',
                    height: '120px',
                    animation: 'pulse 1.5s infinite ease-in-out',
                  }}
                />
              ))}
            </div>
            <div
              style={{
                background: '#ffffff',
                borderRadius: '16px',
                padding: '28px',
                border: '1px solid var(--line)',
                height: '340px',
                marginBottom: '24px',
              }}
            />
          </div>
        ) : !dashboard || dashboard.pages.length === 0 ? (
          /* Empty State */
          <div
            style={{
              background: '#ffffff',
              borderRadius: '18px',
              border: '1px solid var(--line)',
              padding: '56px 24px',
              textAlign: 'center',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '20px',
                background: 'var(--primary-light)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 16px auto',
                color: 'var(--primary)',
              }}
            >
              <BarChart3 size={32} />
            </div>
            <h2 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 8px 0' }}>
              Aún no hay datos de analíticas
            </h2>
            <p
              style={{
                color: 'var(--muted)',
                fontSize: '14.5px',
                maxWidth: '440px',
                margin: '0 auto 24px auto',
              }}
            >
              Asegúrate de tener Pages seleccionadas en tu cuenta y ejecuta una sincronización para
              recopilar followers, posts y views diarias.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px' }}>
              <Link href="/pages" className="btn">
                Gestionar Facebook Pages
              </Link>
              <button onClick={handleManualSync} className="btn secondary">
                Sincronizar ahora
              </button>
            </div>
          </div>
        ) : (
          /* Real Analytics Data */
          <div>
            {/* 4 Metric Cards */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '16px',
                marginBottom: '24px',
              }}
            >
              {/* Card 1: Seguidores */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: '16px',
                  padding: '22px 24px',
                  border: '1px solid var(--line)',
                  boxShadow: 'var(--shadow-card)',
                  position: 'relative',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: '3px',
                    background: 'linear-gradient(90deg, #6366f1, #8b5cf6)',
                  }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '12px',
                  }}
                >
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)' }}>
                    Seguidores actuales
                  </span>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '10px',
                      background: '#eef2ff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#4f46e5',
                    }}
                  >
                    <Users size={19} />
                  </div>
                </div>
                <div
                  style={{
                    fontSize: '28px',
                    fontWeight: 850,
                    color: 'var(--ink)',
                    letterSpacing: '-0.5px',
                  }}
                >
                  {dashboard.totals.followersCurrent.toLocaleString()}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                  Audiencia total combinada
                </div>
              </div>

              {/* Card 2: Publicaciones */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: '16px',
                  padding: '22px 24px',
                  border: '1px solid var(--line)',
                  boxShadow: 'var(--shadow-card)',
                  position: 'relative',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: '3px',
                    background: 'linear-gradient(90deg, #3b82f6, #06b6d4)',
                  }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '12px',
                  }}
                >
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)' }}>
                    Publicaciones ({days}d)
                  </span>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '10px',
                      background: '#eff6ff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#2563eb',
                    }}
                  >
                    <FileText size={19} />
                  </div>
                </div>
                <div
                  style={{
                    fontSize: '28px',
                    fontWeight: 850,
                    color: 'var(--ink)',
                    letterSpacing: '-0.5px',
                  }}
                >
                  {dashboard.totals.publications.toLocaleString()}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                  Posts publicados en el rango
                </div>
              </div>

              {/* Card 3: Me gusta */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: '16px',
                  padding: '22px 24px',
                  border: '1px solid var(--line)',
                  boxShadow: 'var(--shadow-card)',
                  position: 'relative',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: '3px',
                    background: 'linear-gradient(90deg, #ec4899, #f43f5e)',
                  }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '12px',
                  }}
                >
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)' }}>
                    Me gusta recibidos
                  </span>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '10px',
                      background: '#fff1f2',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#e11d48',
                    }}
                  >
                    <ThumbsUp size={19} />
                  </div>
                </div>
                <div
                  style={{
                    fontSize: '28px',
                    fontWeight: 850,
                    color: 'var(--ink)',
                    letterSpacing: '-0.5px',
                  }}
                >
                  {dashboard.totals.likes.toLocaleString()}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                  Reacciones LIKE en publicaciones del período
                </div>
              </div>

              {/* Card 4: Comentarios */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: '16px',
                  padding: '22px 24px',
                  border: '1px solid var(--line)',
                  boxShadow: 'var(--shadow-card)',
                  position: 'relative',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: '3px',
                    background: 'linear-gradient(90deg, #f59e0b, #d97706)',
                  }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '12px',
                  }}
                >
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--muted)' }}>
                    Comentarios recibidos
                  </span>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '10px',
                      background: '#fffbeb',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#d97706',
                    }}
                  >
                    <MessageCircle size={19} />
                  </div>
                </div>
                <div
                  style={{
                    fontSize: '28px',
                    fontWeight: 850,
                    color: 'var(--ink)',
                    letterSpacing: '-0.5px',
                  }}
                >
                  {dashboard.totals.comments.toLocaleString()}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}>
                  Comentarios en publicaciones del período
                </div>
              </div>
            </div>

            {/* Views por día (Chart Section) */}
            <div
              style={{
                background: '#ffffff',
                borderRadius: '18px',
                border: '1px solid var(--line)',
                padding: '26px 28px',
                marginBottom: '28px',
                boxShadow: 'var(--shadow-card)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                  gap: '12px',
                  marginBottom: '20px',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Eye size={20} color="var(--primary)" />
                    <h2
                      style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: 'var(--ink)' }}
                    >
                      Views por día
                    </h2>
                  </div>
                  <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '13.5px' }}>
                    Evolución diaria de reproducciones y visualizaciones en el período seleccionado.
                  </p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '24px', fontWeight: 850, color: 'var(--primary)' }}>
                    {dashboard.totals.views.toLocaleString()}
                  </div>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--muted)' }}>
                    Total de views en {days} días
                  </div>
                </div>
              </div>

              <ViewsLineChart data={dashboard.viewsDaily} />
            </div>

            {/* Resumen por Page (Table Section) */}
            <div
              style={{
                background: '#ffffff',
                borderRadius: '18px',
                border: '1px solid var(--line)',
                padding: '26px 28px',
                boxShadow: 'var(--shadow-card)',
              }}
            >
              <div style={{ marginBottom: '18px' }}>
                <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: 'var(--ink)' }}>
                  Rendimiento por Facebook Page
                </h2>
                <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '13.5px' }}>
                  Detalle comparativo de seguidores, publicaciones e interacciones por página.
                </p>
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table
                  style={{
                    width: '100%',
                    borderCollapse: 'collapse',
                    textAlign: 'left',
                    fontSize: '13.5px',
                  }}
                >
                  <thead>
                    <tr
                      style={{
                        borderBottom: '2px solid var(--line)',
                        color: 'var(--muted)',
                        fontWeight: 700,
                      }}
                    >
                      <th
                        onClick={() => toggleSort('name')}
                        style={{ padding: '12px 14px', cursor: 'pointer', userSelect: 'none' }}
                      >
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span
                            style={{ color: sortField === 'name' ? 'var(--primary)' : 'inherit' }}
                          >
                            Page
                          </span>
                          {sortField === 'name' ? (
                            sortDirection === 'desc' ? (
                              <ArrowDown size={14} color="var(--primary)" />
                            ) : (
                              <ArrowUp size={14} color="var(--primary)" />
                            )
                          ) : (
                            <ArrowUpDown size={13} style={{ opacity: 0.35 }} />
                          )}
                        </div>
                      </th>
                      <th style={{ padding: '12px 14px' }}>Estado</th>
                      <th
                        onClick={() => toggleSort('followers')}
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          cursor: 'pointer',
                          userSelect: 'none',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <span
                            style={{
                              color: sortField === 'followers' ? 'var(--primary)' : 'inherit',
                            }}
                          >
                            Seguidores
                          </span>
                          {sortField === 'followers' ? (
                            sortDirection === 'desc' ? (
                              <ArrowDown size={14} color="var(--primary)" />
                            ) : (
                              <ArrowUp size={14} color="var(--primary)" />
                            )
                          ) : (
                            <ArrowUpDown size={13} style={{ opacity: 0.35 }} />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => toggleSort('publications')}
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          cursor: 'pointer',
                          userSelect: 'none',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <span
                            style={{
                              color: sortField === 'publications' ? 'var(--primary)' : 'inherit',
                            }}
                          >
                            Posts
                          </span>
                          {sortField === 'publications' ? (
                            sortDirection === 'desc' ? (
                              <ArrowDown size={14} color="var(--primary)" />
                            ) : (
                              <ArrowUp size={14} color="var(--primary)" />
                            )
                          ) : (
                            <ArrowUpDown size={13} style={{ opacity: 0.35 }} />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => toggleSort('likes')}
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          cursor: 'pointer',
                          userSelect: 'none',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <span
                            style={{ color: sortField === 'likes' ? 'var(--primary)' : 'inherit' }}
                          >
                            Me gusta
                          </span>
                          {sortField === 'likes' ? (
                            sortDirection === 'desc' ? (
                              <ArrowDown size={14} color="var(--primary)" />
                            ) : (
                              <ArrowUp size={14} color="var(--primary)" />
                            )
                          ) : (
                            <ArrowUpDown size={13} style={{ opacity: 0.35 }} />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => toggleSort('comments')}
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          cursor: 'pointer',
                          userSelect: 'none',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <span
                            style={{
                              color: sortField === 'comments' ? 'var(--primary)' : 'inherit',
                            }}
                          >
                            Comentarios
                          </span>
                          {sortField === 'comments' ? (
                            sortDirection === 'desc' ? (
                              <ArrowDown size={14} color="var(--primary)" />
                            ) : (
                              <ArrowUp size={14} color="var(--primary)" />
                            )
                          ) : (
                            <ArrowUpDown size={13} style={{ opacity: 0.35 }} />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => toggleSort('views')}
                        style={{
                          padding: '12px 14px',
                          textAlign: 'right',
                          cursor: 'pointer',
                          userSelect: 'none',
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <span
                            style={{ color: sortField === 'views' ? 'var(--primary)' : 'inherit' }}
                          >
                            Views
                          </span>
                          {sortField === 'views' ? (
                            sortDirection === 'desc' ? (
                              <ArrowDown size={14} color="var(--primary)" />
                            ) : (
                              <ArrowUp size={14} color="var(--primary)" />
                            )
                          ) : (
                            <ArrowUpDown size={13} style={{ opacity: 0.35 }} />
                          )}
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedPages.map((p) => (
                      <tr
                        key={p.id}
                        style={{
                          borderBottom: '1px solid var(--line-subtle)',
                          transition: 'background 0.15s ease',
                        }}
                      >
                        <td style={{ padding: '14px 14px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            {p.pictureUrl ? (
                              <img
                                src={p.pictureUrl}
                                alt={p.name}
                                style={{
                                  width: '32px',
                                  height: '32px',
                                  borderRadius: '50%',
                                  objectFit: 'cover',
                                }}
                              />
                            ) : (
                              <div
                                style={{
                                  width: '32px',
                                  height: '32px',
                                  borderRadius: '50%',
                                  background: 'var(--primary-light)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: 'var(--primary)',
                                  fontWeight: 700,
                                  fontSize: '13px',
                                }}
                              >
                                {p.name.charAt(0)}
                              </div>
                            )}
                            <div>
                              <div style={{ fontWeight: 750, color: 'var(--ink)' }}>{p.name}</div>
                              <div style={{ fontSize: '11px', color: 'var(--muted)' }}>
                                ID: {p.facebookPageId}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td style={{ padding: '14px 14px' }}>
                          {p.analyticsAvailable ? (
                            <span
                              className="badge success"
                              style={{ fontSize: '11px', padding: '3px 8px' }}
                            >
                              Activa
                            </span>
                          ) : (
                            <span
                              className="badge warn"
                              style={{ fontSize: '11px', padding: '3px 8px' }}
                            >
                              Reautorizar
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '14px 14px', textAlign: 'right', fontWeight: 700 }}>
                          {p.followersCurrent !== null ? p.followersCurrent.toLocaleString() : '—'}
                        </td>
                        <td style={{ padding: '14px 14px', textAlign: 'right', fontWeight: 600 }}>
                          {p.publications.toLocaleString()}
                        </td>
                        <td
                          style={{
                            padding: '14px 14px',
                            textAlign: 'right',
                            fontWeight: 600,
                            color: '#e11d48',
                          }}
                        >
                          {p.likes.toLocaleString()}
                        </td>
                        <td
                          style={{
                            padding: '14px 14px',
                            textAlign: 'right',
                            fontWeight: 600,
                            color: '#d97706',
                          }}
                        >
                          {p.comments.toLocaleString()}
                        </td>
                        <td
                          style={{
                            padding: '14px 14px',
                            textAlign: 'right',
                            fontWeight: 750,
                            color: 'var(--primary)',
                          }}
                        >
                          {p.views.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </main>
    </AppShell>
  );
}

export default function AnalyticsPage() {
  return (
    <Suspense
      fallback={
        <AppShell>
          <main
            className="content"
            style={{ maxWidth: '1200px', margin: '0 auto', paddingBottom: '60px' }}
          >
            <div
              style={{
                height: '80px',
                background: '#ffffff',
                borderRadius: '16px',
                marginBottom: '24px',
              }}
            />
          </main>
        </AppShell>
      }
    >
      <AnalyticsContent />
    </Suspense>
  );
}
