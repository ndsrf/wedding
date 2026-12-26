/**
 * @jest-environment node
 */
import { PDFDocument } from '@cantoo/pdf-lib';

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    wedding: { count: jest.fn() },
    contract: { findMany: jest.fn() },
    quote: { findMany: jest.fn() },
    invoice: { findMany: jest.fn() },
    familyMember: { findMany: jest.fn() },
    table: { findMany: jest.fn() },
    weddingAdmin: { findMany: jest.fn() },
  },
}));
jest.mock('@/lib/pdf/planner-documents', () => ({
  renderContractPdf: jest.fn(async () => 'rendered contract'),
  renderInvoicePdf: jest.fn(async () => 'rendered invoice'),
  renderQuotePdf: jest.fn(),
}));
jest.mock('@/lib/providers/wedding-providers-pdf', () => ({ renderWeddingProvidersPdf: jest.fn() }));
jest.mock('@/lib/reports/seating-plan-pdf', () => ({ exportSeatingPlanPdf: jest.fn() }));
jest.mock('@/lib/schedule/api-handlers', () => ({ getSchedulePdfHandler: jest.fn() }));
jest.mock('@/lib/tasting/pdf-handlers', () => ({ generateTastingMenuPDFHandler: jest.fn(), generateTastingReportHandler: jest.fn() }));
jest.mock('@/lib/reports/wedding-summary/blocks', () => ({ renderBlocks: jest.fn(async (blocks) => blocks) }));
jest.mock('@/lib/reports/wedding-summary/notes', () => ({ fetchNotesText: jest.fn() }));
jest.mock('@/lib/reports/wedding-summary/photos', () => ({ collectPhotos: jest.fn() }));
jest.mock('@/lib/storage', () => ({ isUsingFilesystemStorage: () => true, readStorageFile: jest.fn() }));

import { prisma } from '@/lib/db/prisma';
import { fetchAgeAverage } from '@/lib/reports/export';
import { SUMMARY_SECTIONS, type SummaryContext } from '@/lib/reports/wedding-summary/sections';
import { readStorageFile } from '@/lib/storage';

const db = prisma as unknown as Record<string, { findMany: jest.Mock; count: jest.Mock }>;
const readFile = readStorageFile as jest.Mock;
const build = (wedding: object) =>
  SUMMARY_SECTIONS.find((section) => section.id === 'plannerDocuments')!.build({
    wedding: { id: 'w1', planner_id: 'p1', customer_id: 'cu1', contract_id: null, couple_names: 'A & B', ...wedding },
    locale: 'es',
    t: (key: string) => key,
  } as unknown as SummaryContext);

const signed = { id: 'c1', title: 'Boda', status: 'SIGNED', pdf_url: null, signed_pdf_url: '/contracts/c1/signed/signed-contract.pdf' };

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  db.wedding.count.mockResolvedValue(1);
  for (const model of ['contract', 'quote', 'invoice']) db[model].findMany.mockReset().mockResolvedValue([]);
  readFile.mockReset();
});

describe('planner documents in the wedding summary', () => {
  it('includes the signed copy of a contract', async () => {
    const document = await PDFDocument.create();
    document.addPage();
    readFile.mockResolvedValue(Buffer.from(await document.save()));
    db.contract.findMany.mockResolvedValue([signed]);
    const parts = await build({ contract_id: 'c1' });
    expect(parts).toHaveLength(1);
    expect(parts[0].pdf).toBeInstanceOf(PDFDocument);
  });

  it('says so when the signed copy cannot be read', async () => {
    readFile.mockRejectedValue(new Error('ENOENT'));
    db.contract.findMany.mockResolvedValue([signed]);
    const parts = await build({ contract_id: 'c1' });
    expect(JSON.stringify(parts[0].pdf)).toContain('signedContractMissing');
    expect(parts[1].pdf).toBe('rendered contract');
  });

  it('renders invoices again so that they show the payments', async () => {
    db.invoice.findMany.mockResolvedValue([{ type: 'INVOICE', invoice_number: 'F-1', pdf_url: '/uploads/old.pdf' }]);
    expect((await build({}))[0].pdf).toBe('rendered invoice');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('looks for the contract through the customer only when that customer has a single wedding', async () => {
    await build({});
    expect(db.contract.findMany.mock.calls[0][0].where).toMatchObject({ customer_id: 'cu1', weddings: { none: {} } });

    db.contract.findMany.mockClear();
    db.wedding.count.mockResolvedValue(2);
    await build({});
    expect(db.contract.findMany).not.toHaveBeenCalled();
  });
});

describe('fetchAgeAverage', () => {
  it('keeps tables without a name apart by their number', async () => {
    const member = (table_id: string, age: number) => ({ table_id, age, family: { invited_by_admin_id: null } });
    db.familyMember.findMany.mockResolvedValue([member('t1', 20), member('t2', 40)]);
    db.table.findMany.mockResolvedValue([{ id: 't1', name: null, number: 1 }, { id: 't2', name: null, number: 2 }]);
    db.weddingAdmin.findMany.mockResolvedValue([]);
    const tables = (await fetchAgeAverage('w1')).filter((row) => row.groupType === 'Table');
    expect(tables.map((row) => [row.groupName, row.averageAge])).toEqual([['1', 20], ['2', 40]]);
  });
});
