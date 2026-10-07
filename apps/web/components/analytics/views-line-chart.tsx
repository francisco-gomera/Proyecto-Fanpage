'use client';

import React, { useState, useMemo } from 'react';

interface ViewsLineChartProps {
  data: Array<{ date: string; views: number }>;
}

export function ViewsLineChart({ data }: ViewsLineChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const { points, areaPath, linePath, yTicks, xTicks } = useMemo(() => {
    if (!data || data.length === 0) {
      return { points: [], areaPath: '', linePath: '', yTicks: [], xTicks: [] };
    }

    const width = 800;
    const height = 240;
    const padding = { top: 20, right: 30, bottom: 40, left: 55 };

    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    const maxVal = Math.max(...data.map((d) => d.views), 10);
    // Round maxVal up to a nice number
    const magnitude = Math.pow(10, Math.floor(Math.log10(maxVal)));
    const maxY = Math.ceil(maxVal / magnitude) * magnitude;

    const points = data.map((d, index) => {
      const x =
        data.length === 1
          ? padding.left + chartWidth / 2
          : padding.left + (index / (data.length - 1)) * chartWidth;
      const y = padding.top + chartHeight - (d.views / maxY) * chartHeight;
      return { x, y, date: d.date, views: d.views };
    });

    const linePath = points.reduce((path, pt, i) => {
      return i === 0 ? `M ${pt.x} ${pt.y}` : `${path} L ${pt.x} ${pt.y}`;
    }, '');

    const areaPath =
      points.length > 0
        ? `${linePath} L ${points[points.length - 1]!.x} ${padding.top + chartHeight} L ${points[0]!.x} ${padding.top + chartHeight} Z`
        : '';

    const yTicks = [0, Math.round(maxY * 0.5), maxY].map((val) => ({
      val,
      y: padding.top + chartHeight - (val / maxY) * chartHeight,
      label:
        val >= 1000000
          ? `${(val / 1000000).toFixed(1)}M`
          : val >= 1000
            ? `${(val / 1000).toFixed(0)}k`
            : `${val}`,
    }));

    // Choose 5 to 7 x ticks
    const step = Math.max(1, Math.floor(data.length / 6));
    const xTicks = points.filter((_, idx) => idx % step === 0 || idx === points.length - 1);

    return { points, areaPath, linePath, maxY, yTicks, xTicks };
  }, [data]);

  const activePoint = hoveredIndex !== null && points[hoveredIndex] ? points[hoveredIndex] : null;

  return (
    <div
      className="analytics-chart-container"
      style={{ position: 'relative', width: '100%', height: '280px' }}
    >
      <svg
        viewBox="0 0 800 240"
        preserveAspectRatio="none"
        style={{ width: '100%', height: '100%', overflow: 'visible' }}
        onMouseLeave={() => setHoveredIndex(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const clientX = e.clientX - rect.left;
          const ratio = Math.max(0, Math.min(1, clientX / rect.width));
          const index = Math.round(ratio * (points.length - 1));
          if (index >= 0 && index < points.length) {
            setHoveredIndex(index);
          }
        }}
      >
        <defs>
          <linearGradient id="viewsAreaGradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#4f46e5" stopOpacity="0.32" />
            <stop offset="70%" stopColor="#4f46e5" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#4f46e5" stopOpacity="0" />
          </linearGradient>
          <filter id="chartGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="4" stdDeviation="4" floodColor="#4f46e5" floodOpacity="0.25" />
          </filter>
        </defs>

        {/* Horizontal grid lines & Y-axis labels */}
        {yTicks.map(({ val, y, label }) => (
          <g key={val}>
            <line
              x1="55"
              y1={y}
              x2="770"
              y2={y}
              stroke="var(--line, #e2e8f0)"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <text
              x="45"
              y={y + 4}
              textAnchor="end"
              fontSize="11"
              fill="var(--muted, #64748b)"
              fontFamily="inherit"
            >
              {label}
            </text>
          </g>
        ))}

        {/* Area fill */}
        {areaPath && <path d={areaPath} fill="url(#viewsAreaGradient)" />}

        {/* Stroke line */}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#4f46e5"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#chartGlow)"
          />
        )}

        {/* X-axis labels */}
        {xTicks.map((pt, i) => {
          const parts = pt.date.split('-');
          const label = parts.length === 3 ? `${parts[2]}/${parts[1]}` : pt.date;
          return (
            <text
              key={i}
              x={pt.x}
              y="230"
              textAnchor="middle"
              fontSize="11"
              fill="var(--muted, #64748b)"
              fontFamily="inherit"
            >
              {label}
            </text>
          );
        })}

        {/* Active Hover Point & Guide */}
        {activePoint && (
          <g>
            <line
              x1={activePoint.x}
              y1="20"
              x2={activePoint.x}
              y2="200"
              stroke="#6366f1"
              strokeDasharray="3 3"
              strokeWidth="1.5"
            />
            <circle
              cx={activePoint.x}
              cy={activePoint.y}
              r="6"
              fill="#ffffff"
              stroke="#4f46e5"
              strokeWidth="3"
            />
          </g>
        )}
      </svg>

      {/* Interactive Tooltip Card */}
      {activePoint && (
        <div
          style={{
            position: 'absolute',
            left: `${(activePoint.x / 800) * 100}%`,
            top: `${(activePoint.y / 240) * 100}%`,
            transform: 'translate(-50%, -120%)',
            pointerEvents: 'none',
            background: 'var(--ink, #0f172a)',
            color: '#ffffff',
            padding: '8px 12px',
            borderRadius: '8px',
            boxShadow: '0 8px 20px rgba(0,0,0,0.2)',
            fontSize: '12px',
            whiteSpace: 'nowrap',
            zIndex: 10,
            transition: 'left 0.05s ease, top 0.05s ease',
          }}
        >
          <div style={{ color: '#94a3b8', fontSize: '11px', marginBottom: '2px' }}>
            {activePoint.date}
          </div>
          <div style={{ fontWeight: 700, fontSize: '14px', color: '#818cf8' }}>
            {activePoint.views.toLocaleString()}{' '}
            <span style={{ fontSize: '11px', fontWeight: 500, color: '#e2e8f0' }}>views</span>
          </div>
        </div>
      )}
    </div>
  );
}
