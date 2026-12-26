/**
 * Small set of building blocks for the summary sections that have no PDF export of their own.
 */

import React from 'react';
import { Document, Image, Link, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer';
import type { RsvpProgressPoint, RsvpStatusPoint } from '@/lib/reports/rsvp-progress';
import { ProgressChart, StatusChart } from './charts';
import { pdfText } from './text';

export interface TableColumn {
  header: string;
  /** Relative width */
  flex?: number;
  align?: 'left' | 'right';
}

/** Cell whose text links to a URL */
export interface LinkCell {
  text: string;
  href: string;
}

const isLinkCell = (cell: unknown): cell is LinkCell => typeof cell === 'object' && cell !== null && 'href' in cell;

/** Keep words whole, except those (emails, URLs) long enough to overflow a table cell. */
const breakLongWords = (word: string) => (word.length > 22 ? (word.match(/.{1,11}/g) ?? [word]) : [word]);

const MAX_CELL_LENGTH = 50_000;

/**
 * Rows are kept on one page unless they could be taller than it: react-pdf draws a row that
 * cannot be split past the bottom edge. Assumes about 15 characters per line, the narrowest
 * column of free text in use.
 */
const mayNeedSplitting = (row: unknown[]) =>
  row.some((cell) =>
    typeof cell === 'string' &&
    cell.split('\n').reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / 15)), 0) > 40);

export type Block =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string; muted?: boolean; href?: string }
  | { type: 'facts'; items: [label: string, value: string | null | undefined][] }
  | { type: 'stats'; items: [label: string, value: string | number][] }
  | { type: 'table'; columns: TableColumn[]; rows: unknown[][]; boldRows?: number[] }
  | { type: 'progressChart'; points: RsvpProgressPoint[]; labels: { sent: string; confirmed: string; pending: string }; locale: string }
  | { type: 'statusChart'; points: RsvpStatusPoint[]; labels: { submitted: string; opened: string; notOpened: string }; locale: string }
  | { type: 'photos'; items: { src: string; caption: string }[] };

const styles = StyleSheet.create({
  page: {
    fontFamily: 'Helvetica',
    fontSize: 9,
    color: '#111827',
    paddingTop: 36,
    paddingBottom: 44,
    paddingHorizontal: 36,
  },
  footer: {
    position: 'absolute',
    bottom: 20,
    left: 36,
    right: 36,
    fontSize: 7,
    color: '#9ca3af',
    textAlign: 'center',
  },
  heading: {
    fontSize: 13,
    fontFamily: 'Helvetica-Bold',
    color: '#be123c',
    marginTop: 12,
    marginBottom: 8,
  },
  text: { lineHeight: 1.5, marginBottom: 6 },
  muted: { color: '#6b7280' },
  factRow: { flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 0.5, borderBottomColor: '#e5e7eb' },
  factLabel: { width: 150, color: '#6b7280' },
  factValue: { flex: 1, lineHeight: 1.4 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8, marginTop: 4 },
  stat: { width: 122, backgroundColor: '#fff1f2', borderRadius: 4, padding: 8 },
  statValue: { fontSize: 16, fontFamily: 'Helvetica-Bold', color: '#be123c', marginBottom: 3 },
  statLabel: { fontSize: 8, color: '#6b7280' },
  headerRow: { flexDirection: 'row', backgroundColor: '#374151', color: '#ffffff', fontFamily: 'Helvetica-Bold' },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#e5e7eb' },
  rowAlt: { backgroundColor: '#f9fafb' },
  rowBold: { backgroundColor: '#ffe4e6', fontFamily: 'Helvetica-Bold' },
  cell: { paddingVertical: 4, paddingHorizontal: 5, fontSize: 8 },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  photo: { width: 167, height: 180, alignItems: 'center' },
  photoImage: { width: 167, height: 158, objectFit: 'contain' },
  photoCaption: { fontSize: 7, color: '#6b7280', marginTop: 4, height: 16, textAlign: 'center' },
});

function CellView({ cell, style }: { cell: unknown; style: React.ComponentProps<typeof View>['style'] }) {
  return (
    <Text style={style} hyphenationCallback={breakLongWords}>
      {isLinkCell(cell) ? <Link src={cell.href}>{pdfText(cell.text)}</Link> : pdfText(cell, MAX_CELL_LENGTH)}
    </Text>
  );
}

function Table({ columns, rows, boldRows }: Extract<Block, { type: 'table' }>) {
  const cellStyle = (column: TableColumn) => [
    styles.cell,
    { flex: column.flex ?? 1, textAlign: column.align ?? ('left' as const) },
  ];
  return (
    <View style={{ marginBottom: 8 }}>
      <View style={styles.headerRow} fixed>
        {columns.map((column, i) => (
          <Text key={i} style={cellStyle(column)} hyphenationCallback={breakLongWords}>{pdfText(column.header)}</Text>
        ))}
      </View>
      {rows.map((row, rowIndex) => (
        <View
          key={rowIndex}
          wrap={mayNeedSplitting(row)}
          style={[
            styles.row,
            rowIndex % 2 === 1 ? styles.rowAlt : {},
            boldRows?.includes(rowIndex) ? styles.rowBold : {},
          ]}
        >
          {columns.map((column, i) => (
            <CellView key={i} cell={row[i]} style={cellStyle(column)} />
          ))}
        </View>
      ))}
    </View>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case 'heading':
      return <Text style={styles.heading} minPresenceAhead={60}>{pdfText(block.text)}</Text>;
    case 'text':
      return (
        <Text style={[styles.text, block.muted ? styles.muted : {}]}>
          {block.href ? <Link src={block.href}>{pdfText(block.text)}</Link> : pdfText(block.text, 100_000)}
        </Text>
      );
    case 'facts':
      return (
        <View style={{ marginBottom: 8 }}>
          {block.items.map(([label, raw], i) => {
            const value = pdfText(raw);
            return value ? (
              <View key={i} style={styles.factRow}>
                <Text style={styles.factLabel}>{pdfText(label)}</Text>
                <Text style={styles.factValue}>{value}</Text>
              </View>
            ) : null;
          })}
        </View>
      );
    case 'stats':
      return (
        <View style={styles.stats}>
          {block.items.map(([label, value], i) => (
            <View key={i} style={styles.stat} wrap={false}>
              <Text style={styles.statValue}>{pdfText(value)}</Text>
              <Text style={styles.statLabel}>{pdfText(label)}</Text>
            </View>
          ))}
        </View>
      );
    case 'table':
      return <Table {...block} />;
    case 'progressChart':
      return <ProgressChart {...block} />;
    case 'statusChart':
      return <StatusChart {...block} />;
    case 'photos':
      return (
        <View style={styles.photos}>
          {block.items.map((photo, i) => (
            <View key={i} style={styles.photo} wrap={false}>
              <Image src={photo.src} style={styles.photoImage} />
              <Text style={styles.photoCaption}>{pdfText(photo.caption, 80)}</Text>
            </View>
          ))}
        </View>
      );
  }
}

export async function renderBlocks(
  blocks: Block[],
  { footer, landscape = false }: { footer: string; landscape?: boolean },
): Promise<Buffer> {
  return renderToBuffer(
    <Document>
      <Page size="A4" orientation={landscape ? 'landscape' : 'portrait'} style={styles.page}>
        {blocks.map((block, i) => (
          <BlockView key={i} block={block} />
        ))}
        <Text style={styles.footer} fixed>{pdfText(footer)}</Text>
      </Page>
    </Document>,
  );
}
