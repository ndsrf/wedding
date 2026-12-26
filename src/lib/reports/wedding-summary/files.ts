/**
 * Reads the files attached to a wedding and turns each one into PDF pages.
 */

import path from 'path';
import type { PDFDocument as PDFDocumentType } from '@cantoo/pdf-lib';
import { PDFDocument } from '@cantoo/pdf-lib';
import { isUsingFilesystemStorage, readStorageFile } from '@/lib/storage';
import { renderBlocks } from './blocks';
import { openPdf } from './builder';

const DOWNLOAD_TIMEOUT_MS = 30_000;
const A4: [number, number] = [595.28, 841.89];
const PAGE_MARGIN = 36;

// Hosts the app itself stores files on. Attachment URLs are plain text that users can set
// through the API, so anything else is listed in the summary but never requested.
const TRUSTED_HOSTS = [/\.blob\.vercel-storage\.com$/, /^lh\d\.googleusercontent\.com$/];

export class FileNotAllowedError extends Error {}
export class FileTooLargeError extends Error {}

/** `folder` is where the storage layer keeps this kind of file when it uses the local disk. */
export async function loadStoredFile(
  url: string,
  maxBytes: number,
  folder: '/uploads/' | '/gallery/' | '/contracts/' = '/uploads/',
): Promise<Buffer> {
  if (/^https?:\/\//i.test(url)) {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' || !TRUSTED_HOSTS.some((host) => host.test(hostname))) {
      throw new FileNotAllowedError(`Untrusted file host: ${hostname}`);
    }
    const response = await fetch(url, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} reading attachment`);

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      // Leaving the loop cancels the download
      if (size > maxBytes) throw new FileTooLargeError(`Attachment exceeds ${maxBytes} bytes`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  const relative = path.posix.normalize(`/${url}`);
  if (!isUsingFilesystemStorage() || !relative.startsWith(folder)) {
    throw new FileNotAllowedError('Not an uploaded file');
  }
  const buffer = await readStorageFile(relative);
  if (buffer.length > maxBytes) throw new FileTooLargeError(`Attachment exceeds ${maxBytes} bytes`);
  return buffer;
}

/** File name as uploaded, without the timestamp and random prefix added by the storage layer. */
export function attachmentName(url: string): string {
  const base = url.split(/[?#]/)[0].split('/').pop() ?? '';
  let name = base;
  try {
    name = decodeURIComponent(base);
  } catch {
    // Keep the raw name when it is not valid percent-encoding
  }
  return name.replace(/^\d{10,}-[0-9a-f]{16}-/, '') || url;
}

async function toJpeg(buffer: Buffer, maxPx: number, quality: number): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  return sharp(buffer)
    .rotate()
    .resize(maxPx, maxPx, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality })
    .toBuffer();
}

export async function toThumbnail(buffer: Buffer): Promise<string> {
  return `data:image/jpeg;base64,${(await toJpeg(buffer, 640, 78)).toString('base64')}`;
}

async function imageToPdf(buffer: Buffer): Promise<PDFDocumentType> {
  const document = await PDFDocument.create();
  const image = await document.embedJpg(await toJpeg(buffer, 2000, 85));
  const size: [number, number] = image.width > image.height ? [A4[1], A4[0]] : A4;
  const { width, height } = image.scaleToFit(size[0] - PAGE_MARGIN * 2, size[1] - PAGE_MARGIN * 2);
  document.addPage(size).drawImage(image, {
    x: (size[0] - width) / 2,
    y: (size[1] - height) / 2,
    width,
    height,
  });
  return document;
}

/** Converts an attachment to PDF, or returns null when its format has no PDF equivalent here. */
export async function attachmentToPdf(buffer: Buffer, name: string): Promise<PDFDocumentType | null> {
  // The header may be preceded by a few stray bytes
  if (buffer.subarray(0, 1024).includes('%PDF-')) return openPdf(buffer);

  const extension = path.extname(name).toLowerCase();
  if (extension === '.docx') {
    const mammoth = await import('mammoth');
    const { value } = await mammoth.extractRawText({ buffer });
    return openPdf(await renderBlocks([{ type: 'text', text: value }], { footer: name }));
  }
  if (['.txt', '.md', '.csv'].includes(extension)) {
    return openPdf(await renderBlocks([{ type: 'text', text: buffer.toString('utf8') }], { footer: name }));
  }
  try {
    return await imageToPdf(buffer);
  } catch {
    return null;
  }
}
