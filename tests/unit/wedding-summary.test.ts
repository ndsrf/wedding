/**
 * @jest-environment node
 */
jest.mock('@react-pdf/renderer', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  renderToBuffer: jest.fn(),
}));
jest.mock('@/lib/collaboration/liveblocks', () => ({ getLiveblocks: jest.fn(), notesRoomId: jest.fn() }));
jest.mock('@/lib/storage', () => ({
  isUsingFilesystemStorage: jest.fn(() => true),
  readStorageFile: jest.fn(),
}));

import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName } from '@cantoo/pdf-lib';
import * as Y from 'yjs';
import { readStorageFile } from '@/lib/storage';
import { collectAttachments } from '@/lib/reports/wedding-summary/attachments';
import { SummaryBuilder } from '@/lib/reports/wedding-summary/builder';
import { niceScale } from '@/lib/reports/wedding-summary/charts';
import { attachmentName, FileNotAllowedError, FileTooLargeError, loadStoredFile } from '@/lib/reports/wedding-summary/files';
import { yjsUpdateToText } from '@/lib/reports/wedding-summary/notes';
import { pdfText } from '@/lib/reports/wedding-summary/text';

const readFile = readStorageFile as jest.Mock;

async function samplePdf(pages: number, password?: string): Promise<Buffer> {
  const document = await PDFDocument.create();
  for (let i = 0; i < pages; i++) document.addPage();
  if (password) document.encrypt({ userPassword: password, ownerPassword: password });
  return Buffer.from(await document.save());
}

beforeEach(() => {
  readFile.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('pdfText', () => {
  it('keeps what the standard fonts can draw and drops the rest', () => {
    expect(pdfText('Peña & Zoë “sí” 20 €')).toBe('Peña & Zoë “sí” 20 €');
    expect(pdfText('Łukasz Dvořák 🎉')).toBe('Lukasz Dvorák');
    expect(pdfText(null)).toBe('');
    expect(pdfText(0)).toBe('0');
  });
});

describe('niceScale', () => {
  it.each([[0, 1, 1], [3, 3, 1], [90, 100, 50], [250, 300, 100]])('covers %i with whole ticks', (value, max, step) => {
    expect(niceScale(value)).toEqual({ max, step });
  });
});

describe('loadStoredFile', () => {
  it.each([
    '/uploads/../../../etc/passwd',
    '../package.json',
    '/company-profile/logo.png',
    'http://169.254.169.254/latest/meta-data',
    'https://example.com/file.pdf',
    'https://blob.vercel-storage.com.example.com/file.pdf',
    'http://store.public.blob.vercel-storage.com/file.pdf',
  ])('refuses %s', async (url) => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    await expect(loadStoredFile(url, 100)).rejects.toBeInstanceOf(FileNotAllowedError);
    expect(readFile).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reads each kind of file only from its own folder', async () => {
    readFile.mockResolvedValue(Buffer.from('ok'));
    expect((await loadStoredFile('/gallery/w1/a.jpg', 10, '/gallery/')).toString()).toBe('ok');
    expect((await loadStoredFile('/contracts/c1/signed/signed-contract.pdf', 10, '/contracts/')).toString()).toBe('ok');
    await expect(loadStoredFile('/contracts/c1/signed/signed-contract.pdf', 10)).rejects.toBeInstanceOf(FileNotAllowedError);
    await expect(loadStoredFile('/gallery/../.env', 10, '/gallery/')).rejects.toBeInstanceOf(FileNotAllowedError);
  });

  it('downloads from blob storage and stops at the size limit', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('0123456789'));
    const url = 'https://store.public.blob.vercel-storage.com/uploads/a.pdf';
    expect((await loadStoredFile(url, 10)).toString()).toBe('0123456789');
    await expect(loadStoredFile(url, 9)).rejects.toBeInstanceOf(FileTooLargeError);
  });
});

describe('attachmentName', () => {
  it('removes the prefix added on upload', () => {
    expect(attachmentName('/uploads/1798243661151-459577c70e225e72-factura%20mayo.pdf')).toBe('factura mayo.pdf');
    expect(attachmentName('https://x.test/2026-contrato.pdf?download=1')).toBe('2026-contrato.pdf');
  });
});

describe('collectAttachments', () => {
  const files: Record<string, Buffer> = {};
  beforeAll(async () => {
    files['/uploads/ok.pdf'] = await samplePdf(2);
    files['/uploads/locked.pdf'] = await samplePdf(1, 'secret');
    files['/uploads/broken.pdf'] = Buffer.from('%PDF-1.4 nothing here');
    files['/uploads/data.zip'] = Buffer.from('PK not an image');
  });
  beforeEach(() => readFile.mockImplementation(async (path: string) => {
    if (!files[path]) throw new Error('ENOENT');
    return files[path];
  }));

  it('explains every file that cannot be included, and lists repeated files once', async () => {
    const urls = [...Object.keys(files), '/uploads/ok.pdf', '/uploads/missing.pdf', 'https://example.com/a.pdf'];
    const result = await collectAttachments(urls.map((url) => ({ url, origin: '' })), Date.now() + 60_000);
    expect(Object.fromEntries(result.map((file) => [file.url, file.status]))).toEqual({
      '/uploads/ok.pdf': 'included',
      '/uploads/locked.pdf': 'unreadable',
      '/uploads/broken.pdf': 'unreadable',
      '/uploads/data.zip': 'unsupported',
      '/uploads/missing.pdf': 'unreadable',
      'https://example.com/a.pdf': 'external',
    });
    expect(result).toHaveLength(6);
    expect(result[0].document?.getPageCount()).toBe(2);
  });

  it('stops reading files after the deadline', async () => {
    const [file] = await collectAttachments([{ url: '/uploads/ok.pdf', origin: '' }], Date.now() - 1);
    expect(file.status).toBe('noTime');
    expect(readFile).not.toHaveBeenCalled();
  });
});

describe('SummaryBuilder', () => {
  it('concatenates the sections after the cover and index, with bookmarks to each one', async () => {
    const builder = await SummaryBuilder.create();
    builder.startSection('Invitados');
    await builder.append(await samplePdf(3), 'Lista');
    builder.startSection('Facturas 🎉');
    await builder.append(await samplePdf(1));
    const bytes = await builder.finish({
      coupleNames: 'Ana & Łukasz', title: 'Resumen', date: '1/1/2026', place: null, indexTitle: 'Índice', generatedOn: 'hoy',
    });

    const document = await PDFDocument.load(bytes);
    // Cover + index + (title + 3) + (title + 1)
    expect(document.getPageCount()).toBe(8);

    const pageIndex = (item: PDFDict) => {
      const target = item.lookup(PDFName.of('Dest'), PDFArray).get(0);
      return document.getPages().findIndex((page) => page.ref === target);
    };
    const first = document.catalog.lookup(PDFName.of('Outlines'), PDFDict).lookup(PDFName.of('First'), PDFDict);
    const child = first.lookup(PDFName.of('First'), PDFDict);
    const second = first.lookup(PDFName.of('Next'), PDFDict);
    expect(first.lookup(PDFName.of('Title'), PDFHexString).decodeText()).toBe('1. Invitados');
    expect([first, child, second].map(pageIndex)).toEqual([2, 3, 6]);
    expect(document.getPage(1).node.Annots()?.size()).toBe(2);
  });
});

describe('yjsUpdateToText', () => {
  it('reads paragraphs, lists and mentions', () => {
    const document = new Y.Doc();
    const element = (name: string, ...children: (Y.XmlElement | Y.XmlText)[]) => {
      const node = new Y.XmlElement(name);
      node.insert(0, children);
      return node;
    };
    const mention = new Y.XmlElement('mention');
    mention.setAttribute('label', 'Ana');
    document.getXmlFragment('default').insert(0, [
      element('paragraph', new Y.XmlText('Hola '), mention, new Y.XmlText('!')),
      element('bulletList', element('listItem', element('paragraph', new Y.XmlText('uno'))), element('listItem', element('paragraph', new Y.XmlText('dos')))),
    ]);
    expect(yjsUpdateToText(Y.encodeStateAsUpdate(document))).toBe('Hola @Ana!\n• uno\n• dos');
  });
});
