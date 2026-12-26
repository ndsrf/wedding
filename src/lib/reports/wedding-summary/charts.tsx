/**
 * PDF versions of the two RSVP charts of the reports page (RsvpProgressChart and
 * RsvpStatusChart). Same series and colours, without hover or projection: by the time
 * the summary is useful the replies are history, not a forecast.
 */

import React from 'react';
import { Line, Path, Svg, Text, View } from '@react-pdf/renderer';
import type { RsvpProgressPoint, RsvpStatusPoint } from '@/lib/reports/rsvp-progress';
import { pdfText } from './text';

const WIDTH = 523;
const HEIGHT = 230;
const MARGIN = { top: 10, right: 12, bottom: 24, left: 34 };
const PLOT_W = WIDTH - MARGIN.left - MARGIN.right;
const PLOT_H = HEIGHT - MARGIN.top - MARGIN.bottom;

const day = (date: string) => new Date(`${date}T00:00:00Z`).getTime();

/** Round axis maximum and step so that ticks are whole, distinct numbers. */
export function niceScale(maxValue: number): { max: number; step: number } {
  const rough = Math.max(1, maxValue) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough)!);
  return { max: Math.ceil(Math.max(1, maxValue) / step) * step, step };
}

function ChartFrame({
  dates, maxValue, locale, legend, children,
}: {
  dates: string[];
  maxValue: number;
  locale: string;
  legend: { color: string; label: string }[];
  children: (x: (date: string) => number, y: (value: number) => number) => React.ReactNode;
}) {
  const xMin = day(dates[0]);
  const xMax = day(dates[dates.length - 1]);
  const { max, step } = niceScale(maxValue);
  const x = (date: string) => MARGIN.left + (xMax === xMin ? 0 : ((day(date) - xMin) / (xMax - xMin)) * PLOT_W);
  const y = (value: number) => MARGIN.top + PLOT_H - (value / max) * PLOT_H;

  const yTicks: number[] = [];
  for (let value = 0; value <= max; value += step) yTicks.push(value);
  const xTickCount = Math.min(6, Math.round((xMax - xMin) / 86_400_000) + 1);
  const xTicks = Array.from({ length: xTickCount }, (_, i) =>
    new Date(xMin + (xTickCount === 1 ? 0 : ((xMax - xMin) * i) / (xTickCount - 1))).toISOString().slice(0, 10),
  );
  const tickLabel = { fontSize: 8, fill: '#6b7280' };

  return (
    <View wrap={false} style={{ marginBottom: 12 }}>
      <View style={{ flexDirection: 'row', gap: 14, marginBottom: 6 }}>
        {legend.map((item) => (
          <View key={item.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <View style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: item.color }} />
            <Text style={{ fontSize: 8, color: '#374151' }}>{pdfText(item.label)}</Text>
          </View>
        ))}
      </View>
      <Svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        {yTicks.map((value) => (
          <React.Fragment key={value}>
            <Line
              x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={y(value)} y2={y(value)}
              stroke={value === 0 ? '#c3c2b7' : '#e1e0d9'} strokeWidth={0.75}
            />
            <Text x={MARGIN.left - 6} y={y(value) + 3} textAnchor="end" style={tickLabel}>{String(value)}</Text>
          </React.Fragment>
        ))}
        {children(x, y)}
        {xTicks.map((date, i) => (
          <Text
            key={date}
            x={x(date)}
            y={HEIGHT - 8}
            textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
            style={tickLabel}
          >
            {pdfText(new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }))}
          </Text>
        ))}
      </Svg>
    </View>
  );
}

const linePath = (coords: [number, number][]) =>
  coords.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');

export function ProgressChart({
  points, labels, locale,
}: {
  points: RsvpProgressPoint[];
  labels: { sent: string; confirmed: string; pending: string };
  locale: string;
}) {
  const series = [
    { key: 'sent', color: '#2a78d6', label: labels.sent },
    { key: 'confirmed', color: '#008300', label: labels.confirmed },
    { key: 'pending', color: '#eb6834', label: labels.pending },
  ] as const;
  return (
    <ChartFrame
      dates={points.map((p) => p.date)}
      maxValue={Math.max(...points.map((p) => Math.max(p.sent, p.confirmed)))}
      locale={locale}
      legend={[...series]}
    >
      {(x, y) => series.map((s) => (
        <Path key={s.key} d={linePath(points.map((p) => [x(p.date), y(p[s.key])]))} stroke={s.color} strokeWidth={1.75} fill="none" />
      ))}
    </ChartFrame>
  );
}

export function StatusChart({
  points, labels, locale,
}: {
  points: RsvpStatusPoint[];
  labels: { submitted: string; opened: string; notOpened: string };
  locale: string;
}) {
  // Stacked from the bottom up
  const bands = [
    { color: '#008300', label: labels.submitted, from: () => 0, to: (p: RsvpStatusPoint) => p.submitted },
    { color: '#eda100', label: labels.opened, from: (p: RsvpStatusPoint) => p.submitted, to: (p: RsvpStatusPoint) => p.submitted + p.opened },
    { color: '#eb6834', label: labels.notOpened, from: (p: RsvpStatusPoint) => p.submitted + p.opened, to: (p: RsvpStatusPoint) => p.submitted + p.opened + p.notOpened },
  ];
  return (
    <ChartFrame
      dates={points.map((p) => p.date)}
      maxValue={Math.max(...points.map((p) => p.submitted + p.opened + p.notOpened))}
      locale={locale}
      legend={bands}
    >
      {(x, y) => bands.map((band) => (
        <Path
          key={band.label}
          d={`${linePath([
            ...points.map((p): [number, number] => [x(p.date), y(band.to(p))]),
            ...[...points].reverse().map((p): [number, number] => [x(p.date), y(band.from(p))]),
          ])} Z`}
          fill={band.color}
          fillOpacity={0.85}
        />
      ))}
    </ChartFrame>
  );
}
