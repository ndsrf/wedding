/**
 * Contents of the wedding summary, one builder per section of the wedding.
 *
 * Sections that already have a PDF export reuse it as is; the rest are laid out with the
 * blocks in ./blocks from the same queries the reports use.
 */

import type { PDFDocument } from '@cantoo/pdf-lib';
import type { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { formatDateByLanguage } from '@/lib/date-formatter';
import type { Language } from '@/lib/i18n/config';
import {
  CONTRACT_PDF_INCLUDE, INVOICE_PDF_INCLUDE, QUOTE_PDF_INCLUDE,
  renderContractPdf, renderInvoicePdf, renderQuotePdf, type ContractForPdf,
} from '@/lib/pdf/planner-documents';
import { renderWeddingProvidersPdf } from '@/lib/providers/wedding-providers-pdf';
import { fetchAgeAverage, fetchAttendeeColumnDefs, fetchAttendeeList, fetchGuestsPerAdmin } from '@/lib/reports/export';
import { fetchRsvpProgress } from '@/lib/reports/rsvp-progress';
import { exportSeatingPlanPdf } from '@/lib/reports/seating-plan-pdf';
import { getSchedulePdfHandler } from '@/lib/schedule/api-handlers';
import { generateTastingMenuPDFHandler, generateTastingReportHandler } from '@/lib/tasting/pdf-handlers';
import { collectAttachments, type AttachmentSource } from './attachments';
import { renderBlocks, type Block } from './blocks';
import { openPdf } from './builder';
import { loadStoredFile } from './files';
import { fetchNotesText } from './notes';
import { collectPhotos } from './photos';

const MAX_DOCUMENT_BYTES = 40 * 1024 * 1024;

export const SUMMARY_WEDDING_INCLUDE = {
  planner: { select: { name: true, email: true, phone: true } },
  main_event_location: true,
  wedding_admins: { orderBy: { created_at: 'asc' } },
  itinerary_items: { orderBy: { date_time: 'asc' }, include: { location: true } },
  providers: {
    orderBy: { category: { name: 'asc' } },
    include: { category: true, provider: true, payments: { orderBy: { date: 'asc' } } },
  },
} satisfies Prisma.WeddingInclude;

type SummaryWedding = Prisma.WeddingGetPayload<{ include: typeof SUMMARY_WEDDING_INCLUDE }>;
type SummaryProvider = SummaryWedding['providers'][number];

export interface SummaryContext {
  wedding: SummaryWedding;
  locale: Language;
  /** Decides whether schedule stages hidden from the couple are shown */
  audience: 'planner' | 'couple';
  /** Epoch ms after which no more attachments or photos are downloaded */
  deadline: number;
  t: (key: string, variables?: Record<string, string | number>) => string;
}

export interface SummaryPart {
  pdf: PDFDocument | Uint8Array;
  /** Adds a bookmark for this part inside the section */
  title?: string;
}

export interface SummarySection {
  id: string;
  /** Returns no parts when the wedding has nothing for this section */
  build: (ctx: SummaryContext) => Promise<SummaryPart[]>;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatters(ctx: SummaryContext) {
  const number = new Intl.NumberFormat(ctx.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
  const date = (value: Date | null | undefined) =>
    value ? formatDateByLanguage(value, ctx.locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '';
  return {
    date,
    dateTime: (value: Date) =>
      `${date(value)} ${value.toLocaleTimeString(ctx.locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })}`,
    money: (value: unknown) => `${number.format(Number(value))}\u00a0€`,
    paymentMethod: (method: string) =>
      method === 'OTHER' ? ctx.t('admin.weddingSummary.other') : ctx.t(`admin.payments.methods.${method}`),
    s: (key: string, variables?: Record<string, string | number>) => ctx.t(`admin.weddingSummary.${key}`, variables),
  };
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

const providerName = (provider: SummaryProvider) => provider.name || provider.provider?.name || provider.category.name;

async function blocksPart(ctx: SummaryContext, blocks: Block[], options: { title?: string; landscape?: boolean } = {}): Promise<SummaryPart> {
  return {
    pdf: await renderBlocks(blocks, { footer: ctx.wedding.couple_names, landscape: options.landscape }),
    title: options.title,
  };
}

/** The existing exports answer with an HTTP response; take the PDF out of it. */
async function responsePart(response: NextResponse, title?: string): Promise<SummaryPart> {
  if (!response.ok) throw new Error(`PDF export failed with status ${response.status}`);
  return { pdf: new Uint8Array(await response.arrayBuffer()), title };
}

/** Page that stands in for a document that could not be included. */
export function noticePart(ctx: SummaryContext, title: string, text: string, href?: string): Promise<SummaryPart> {
  return blocksPart(ctx, [
    { type: 'heading', text: title },
    { type: 'text', text },
    ...(href && /^https?:/i.test(href) ? [{ type: 'text', text: href, href } as const] : []),
  ], { title });
}

/** Uses the PDF already generated for a document, and renders it when missing or unreadable. */
async function storedOrRendered(url: string | null, render: () => Promise<Buffer>): Promise<PDFDocument | Uint8Array> {
  if (url) {
    try {
      return await openPdf(await loadStoredFile(url, MAX_DOCUMENT_BYTES));
    } catch (error) {
      console.warn('[wedding-summary] Stored PDF not readable, rendering it again:', error);
    }
  }
  return render();
}

// ─── Sections ────────────────────────────────────────────────────────────────

async function buildWedding(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, t } = ctx;
  const { s, date, dateTime, money } = formatters(ctx);
  const members = { family: { wedding_id: wedding.id } };
  const [guests, attending, declined, gifts] = await Promise.all([
    prisma.familyMember.count({ where: members }),
    prisma.familyMember.count({ where: { ...members, attending: true } }),
    prisma.familyMember.count({ where: { ...members, attending: false } }),
    prisma.gift.aggregate({
      where: { wedding_id: wedding.id, status: { in: ['RECEIVED', 'CONFIRMED'] } },
      _sum: { amount: true },
    }),
  ]);
  const blocks: Block[] = [
    {
      type: 'stats',
      items: [
        [s('guests'), guests],
        [s('attending'), attending],
        [s('notAttending'), declined],
        [s('pending'), guests - attending - declined],
        [s('providers'), wedding.providers.length],
        [s('giftsTotal'), money(gifts._sum.amount ?? 0)],
      ],
    },
    {
      type: 'facts',
      items: [
        [s('couple'), wedding.couple_names],
        [s('date'), date(wedding.wedding_date)],
        [s('time'), wedding.wedding_time],
        [s('place'), [wedding.main_event_location?.name ?? wedding.location, wedding.main_event_location?.address].filter(Boolean).join(', ')],
        [s('dressCode'), wedding.dress_code],
        [s('rsvpCutoff'), date(wedding.rsvp_cutoff_date)],
        [s('additionalInfo'), wedding.additional_info],
        [s('planner'), [wedding.planner.name, wedding.planner.email, wedding.planner.phone].filter(Boolean).join(' · ')],
        [s('admins'), wedding.wedding_admins.map((admin) => `${admin.name} (${admin.email})`).join('\n')],
      ],
    },
  ];
  if (wedding.itinerary_items.length > 0) {
    blocks.push(
      { type: 'heading', text: s('itinerary') },
      {
        type: 'table',
        columns: [
          { header: s('dateTime'), flex: 1.2 }, { header: s('type') }, { header: s('place'), flex: 1.6 },
          { header: s('address'), flex: 2 }, { header: s('notes'), flex: 2 },
        ],
        rows: wedding.itinerary_items.map((item) => [
          dateTime(item.date_time),
          t(`planner.weddings.itinerary.eventTypes.${item.item_type}`),
          item.location.name,
          item.location.address,
          item.notes,
        ]),
      },
    );
  }
  return [await blocksPart(ctx, blocks)];
}

async function buildGuests(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, t, locale } = ctx;
  const { s } = formatters(ctx);
  const [attendees, columns, perAdmin] = await Promise.all([
    fetchAttendeeList(wedding.id),
    fetchAttendeeColumnDefs(wedding.id, locale),
    fetchGuestsPerAdmin(wedding.id),
  ]);
  if (attendees.length === 0) return [];

  // The report data is in English; the summary is not
  const attendance: Record<string, string> = { Yes: s('yes'), No: s('no'), Pending: s('pending') };
  const parts = [
    await blocksPart(ctx, [
      {
        type: 'table',
        columns: [
          { header: s('family'), flex: 1.5 }, { header: s('guest'), flex: 1.7 }, { header: s('type'), flex: 0.8 },
          { header: s('age'), flex: 0.5 }, { header: s('attends'), flex: 1.1 }, { header: s('table'), flex: 0.9 },
          { header: s('phone'), flex: 1.2 }, { header: s('email'), flex: 2 },
          { header: s('dietary'), flex: 1.4 }, { header: s('accessibility'), flex: 1.3 },
        ],
        rows: attendees.map((guest) => [
          guest.familyName,
          guest.memberName,
          t(`guest.members.types.${guest.type.toLowerCase()}`),
          guest.age,
          attendance[guest.attending],
          guest.tableName,
          guest.phone || guest.whatsapp,
          guest.email,
          guest.dietaryRestrictions,
          guest.accessibilityNeeds,
        ]),
      },
    ], { title: t('admin.reports.attendeeList.title'), landscape: true }),
  ];

  // Answers to the custom questions of the RSVP form
  const questions = columns.filter((column) => /^(transportation_|extra_|family_dropdown_|guest_)/.test(column.key));
  const questionText = ({ key, header }: (typeof questions)[number]) =>
    key === 'transportation_answer' && header === 'Transportation' ? t('guest.rsvp.defaultTransportationQuestion') : header;
  const answers = attendees.flatMap((guest) => {
    const given = questions.flatMap((question) => {
      const value = guest[question.key as keyof typeof guest];
      if (value === null || value === undefined || value === '') return [];
      return `${questionText(question)}: ${question.isBool ? (value ? s('yes') : s('no')) : value}`;
    });
    return given.length > 0 ? [[guest.familyName, guest.memberName, given.join('\n')]] : [];
  });
  if (answers.length > 0) {
    parts.push(await blocksPart(ctx, [
      { type: 'heading', text: s('answers') },
      {
        type: 'table',
        columns: [{ header: s('family') }, { header: s('guest') }, { header: s('answers'), flex: 3 }],
        rows: answers,
      },
    ], { title: s('answers') }));
  }

  if (perAdmin.length > 0) {
    parts.push(await blocksPart(ctx, [
      { type: 'heading', text: t('admin.reports.guestsPerAdmin.title') },
      {
        type: 'table',
        columns: [
          { header: s('name'), flex: 2 }, { header: s('families'), align: 'right' }, { header: s('guests'), align: 'right' },
          { header: s('attending'), align: 'right' }, { header: s('notAttending'), align: 'right' }, { header: s('pending'), align: 'right' },
        ],
        rows: perAdmin.map((admin) => [
          admin.adminName, admin.totalFamilies, admin.totalGuests, admin.attendingGuests, admin.notAttendingGuests, admin.pendingGuests,
        ]),
      },
    ], { title: t('admin.reports.guestsPerAdmin.title') }));
  }
  return parts;
}

async function buildReports(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, t, locale } = ctx;
  const { s } = formatters(ctx);
  const [progress, ages] = await Promise.all([fetchRsvpProgress(wedding.id), fetchAgeAverage(wedding.id)]);
  const parts: SummaryPart[] = [];

  if (progress.hasData) {
    // The report runs until today; after the wedding that is only a flat tail
    const untilWedding = <T extends { date: string }>(points: T[]): T[] => {
      const kept = points.filter((point) => !progress.weddingDate || point.date <= progress.weddingDate);
      return kept.length > 0 ? kept : points;
    };
    const r = (key: string) => t(`admin.reports.rsvpProgress.${key}`);
    const blocks: Block[] = [
      { type: 'heading', text: r('chartTitle') },
      {
        type: 'stats',
        items: [
          [r('statSent'), progress.totalSent],
          [r('statConfirmed'), progress.totalConfirmed],
          [r('statPending'), progress.totalPending],
        ],
      },
      {
        type: 'progressChart',
        points: untilWedding(progress.points),
        labels: { sent: r('legendSent'), confirmed: r('legendConfirmed'), pending: r('legendPending') },
        locale,
      },
    ];
    if (progress.statusBreakdown) {
      blocks.push(
        { type: 'heading', text: r('statusChartTitle') },
        {
          type: 'statusChart',
          points: untilWedding(progress.statusBreakdown.points),
          labels: { submitted: r('statusSubmitted'), opened: r('statusOpened'), notOpened: r('statusNotOpened') },
          locale,
        },
      );
    }
    parts.push(await blocksPart(ctx, blocks, { title: r('title') }));
  }

  const agesWithData = ages.filter((group) => group.averageAge !== null);
  if (agesWithData.length > 0) {
    const a = (key: string) => t(`admin.reports.ageAverage.${key}`);
    const names: Record<string, string> = { 'Not Assigned': s('notAssigned'), 'Not Seated': s('notSeated'), Unknown: s('unknown') };
    parts.push(await blocksPart(ctx, [
      { type: 'heading', text: a('title') },
      {
        type: 'table',
        columns: [
          { header: a('groupType') }, { header: a('groupName'), flex: 2 }, { header: a('averageAge'), align: 'right' },
          { header: a('guestCount'), align: 'right' }, { header: a('minAge'), align: 'right' }, { header: a('maxAge'), align: 'right' },
        ],
        rows: agesWithData.map((group) => [
          group.groupType === 'Table' ? s('table') : s('admin'),
          names[group.groupName] ?? group.groupName,
          group.averageAge, group.guestCount, group.minAge, group.maxAge,
        ]),
      },
    ], { title: a('title') }));
  }
  return parts;
}

async function buildSchedule({ wedding, audience }: SummaryContext): Promise<SummaryPart[]> {
  const blocks = await prisma.scheduleBlock.count({ where: { wedding_id: wedding.id } });
  return blocks > 0 ? [await responsePart(await getSchedulePdfHandler(wedding.id, audience))] : [];
}

async function buildChecklist(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, t } = ctx;
  const { s, date } = formatters(ctx);
  const tasks = await prisma.checklistTask.findMany({
    where: { wedding_id: wedding.id },
    include: { section: { select: { id: true, name: true, order: true } } },
    orderBy: { order: 'asc' },
  });
  if (tasks.length === 0) return [];

  const c = (key: string) => t(`admin.checklist.${key}`);
  const assignees = { WEDDING_PLANNER: c('assignedTo.planner'), COUPLE: c('assignedTo.couple'), OTHER: c('assignedTo.other') };
  const groups = [...groupBy(tasks, (task) => task.section?.id ?? '').values()].sort(
    (a, b) => (a[0].section?.order ?? Infinity) - (b[0].section?.order ?? Infinity),
  );
  const blocks: Block[] = [
    {
      type: 'stats',
      items: [
        [s('tasks'), tasks.length],
        [c('status.COMPLETED'), tasks.filter((task) => task.completed || task.status === 'COMPLETED').length],
      ],
    },
  ];
  for (const group of groups) {
    blocks.push(
      { type: 'heading', text: group[0].section?.name ?? c('uncategorized') },
      {
        type: 'table',
        columns: [
          { header: c('columns.title'), flex: 2.4 }, { header: c('columns.description'), flex: 2.4 },
          { header: c('columns.assignedTo') }, { header: c('columns.dueDate') }, { header: c('columns.status') },
        ],
        rows: group.map((task) => [
          task.title, task.description, assignees[task.assigned_to], date(task.due_date),
          c(`status.${task.completed ? 'COMPLETED' : task.status}`),
        ]),
      },
    );
  }
  return [await blocksPart(ctx, blocks)];
}

async function buildMenu(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding } = ctx;
  const { s } = formatters(ctx);
  const [menus, selectedDishes] = await Promise.all([
    prisma.tastingMenu.findMany({
      where: { wedding_id: wedding.id, sections: { some: {} } },
      orderBy: { round_number: 'asc' },
      select: { id: true, title: true },
    }),
    prisma.tastingDish.count({ where: { is_selected: true, section: { menu: { wedding_id: wedding.id } } } }),
  ]);
  const parts: SummaryPart[] = [];
  if (selectedDishes > 0) {
    parts.push(await responsePart(await generateTastingMenuPDFHandler(wedding.id), s('weddingMenu')));
  }
  for (const menu of menus) {
    parts.push(await responsePart(await generateTastingReportHandler(wedding.id, menu.id), menu.title));
  }
  return parts;
}

async function buildSeating({ wedding, locale }: SummaryContext): Promise<SummaryPart[]> {
  const tables = await prisma.table.count({ where: { wedding_id: wedding.id } });
  return tables > 0 ? [{ pdf: (await exportSeatingPlanPdf(wedding.id, locale)).buffer }] : [];
}

async function buildProviders(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, locale } = ctx;
  const { s, date, money, paymentMethod } = formatters(ctx);
  const { providers } = wedding;
  if (providers.length === 0) return [];

  const actualGuests = await prisma.familyMember.count({ where: { family: { wedding_id: wedding.id } } });
  const parts: SummaryPart[] = [{
    pdf: await renderWeddingProvidersPdf({
      weddingProviders: providers,
      plannedGuests: wedding.planned_guests ?? 0,
      actualGuests,
      weddingId: wedding.id,
      locale,
    }),
  }];

  const blocks: Block[] = [
    { type: 'heading', text: s('providerContacts') },
    {
      type: 'table',
      columns: [
        { header: s('provider'), flex: 1.4 }, { header: s('contact'), flex: 1.2 }, { header: s('phone') },
        { header: s('email'), flex: 1.6 }, { header: s('notes'), flex: 2 },
      ],
      rows: providers.map((provider) => [
        providerName(provider),
        provider.contact_name || provider.provider?.contact_name,
        provider.phone || provider.provider?.phone,
        provider.email || provider.provider?.email,
        provider.notes,
      ]),
    },
  ];
  const payments = providers.flatMap((provider) => provider.payments.map((payment) => ({ provider, payment })));
  if (payments.length > 0) {
    blocks.push(
      { type: 'heading', text: s('payments') },
      {
        type: 'table',
        columns: [
          { header: s('date') }, { header: s('provider'), flex: 2 }, { header: s('method'), flex: 1.3 },
          { header: s('amount'), align: 'right' }, { header: s('notes'), flex: 2 },
        ],
        rows: payments
          .sort((a, b) => a.payment.date.getTime() - b.payment.date.getTime())
          .map(({ provider, payment }) => [
            date(payment.date), providerName(provider), paymentMethod(payment.method), money(payment.amount), payment.notes,
          ]),
      },
    );
  }
  parts.push(await blocksPart(ctx, blocks, { title: s('payments') }));
  return parts;
}

async function buildGifts(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, t } = ctx;
  const { s, date, money, paymentMethod } = formatters(ctx);
  const gifts = await prisma.gift.findMany({
    where: { wedding_id: wedding.id },
    include: { family: { select: { name: true } } },
    orderBy: { transaction_date: 'asc' },
  });
  if (gifts.length === 0) return [];

  const total = gifts.filter((gift) => gift.status !== 'PENDING').reduce((sum, gift) => sum + Number(gift.amount), 0);
  return [await blocksPart(ctx, [
    { type: 'stats', items: [[s('gifts'), gifts.length], [s('giftsTotal'), money(total)]] },
    {
      type: 'table',
      columns: [
        { header: s('date') }, { header: s('family'), flex: 2 }, { header: s('method'), flex: 1.4 },
        { header: s('status') }, { header: s('amount'), align: 'right' },
      ],
      rows: gifts.map((gift) => [
        date(gift.transaction_date),
        gift.family.name,
        paymentMethod(gift.payment_method),
        t(`admin.payments.statuses.${gift.status.toLowerCase()}`),
        gift.payment_method === 'PHYSICAL_GIFT' ? '-' : money(gift.amount),
      ]),
    },
  ])];
}

/** Same figures as the profit and loss page (FinanzasPageContent). */
async function buildFinances(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, t } = ctx;
  const { s, money } = formatters(ctx);
  const members = { family: { wedding_id: wedding.id } };
  const [guests, attending, gifts] = await Promise.all([
    prisma.familyMember.count({ where: members }),
    prisma.familyMember.count({ where: { ...members, attending: true } }),
    prisma.gift.aggregate({
      where: { wedding_id: wedding.id, status: { in: ['RECEIVED', 'CONFIRMED'] } },
      _sum: { amount: true },
    }),
  ]);
  const { providers } = wedding;
  const income = Number(gifts._sum.amount ?? 0);
  if (providers.length === 0 && income === 0) return [];

  const planned = wedding.planned_guests ?? 0;
  const plannedIncome = Number(wedding.planned_gift_per_person ?? 0) * planned;
  const cost = (list: SummaryProvider[], price: 'budgeted_price' | 'total_price', people: number) =>
    list.reduce((sum, p) => sum + Number(p[price] ?? 0) * (p.category.price_type === 'PER_PERSON' ? people : 1), 0);
  const costs = (list: SummaryProvider[]): [number, number, number] => [
    cost(list, 'budgeted_price', planned), cost(list, 'total_price', guests), cost(list, 'total_price', attending),
  ];
  const f = (key: string) => t(`admin.finanzas.${key}`);
  const row = (label: string, amounts: number[]) => [label, ...amounts.map(money)];

  const totals = costs(providers);
  const paid = providers.flatMap((p) => p.payments).reduce((sum, payment) => sum + Number(payment.amount), 0);
  const categories = [...groupBy(providers, (p) => p.category.name)];
  const rows = [
    [f('plannedGuests'), planned, guests, attending],
    row(`${f('sectionIncome')}: ${f('gifts')}`, [plannedIncome, income, income]),
    ...categories.map(([name, list]) => row(name, costs(list))),
    row(f('totalExpenses'), totals),
    row(f('balance'), [plannedIncome - totals[0], income - totals[1], income - totals[2]]),
  ];
  return [await blocksPart(ctx, [
    {
      type: 'table',
      columns: [
        { header: f('concept'), flex: 2 }, { header: f('projected'), align: 'right' },
        { header: s('realAllGuests'), align: 'right' }, { header: s('realAttending'), align: 'right' },
      ],
      rows,
      boldRows: [1, rows.length - 2, rows.length - 1],
    },
    { type: 'facts', items: [[f('totalPaid'), money(paid)], [f('totalPending'), money(totals[1] - paid)]] },
  ])];
}

/** When the signed copy of a contract cannot be read, a notice precedes its text, which has no signatures. */
async function contractParts(ctx: SummaryContext, contract: ContractForPdf): Promise<SummaryPart[]> {
  const { s } = formatters(ctx);
  const title = `${s('contract')}: ${contract.title}`;
  if (contract.signed_pdf_url) {
    try {
      return [{ title, pdf: await openPdf(await loadStoredFile(contract.signed_pdf_url, MAX_DOCUMENT_BYTES, '/contracts/')) }];
    } catch (error) {
      console.warn('[wedding-summary] Signed contract not readable:', error);
    }
  }
  const text = { pdf: await storedOrRendered(contract.pdf_url, () => renderContractPdf(contract, ctx.locale)) };
  if (contract.status !== 'SIGNED' && !contract.signed_pdf_url) return [{ ...text, title }];
  return [await noticePart(ctx, title, s('signedContractMissing'), contract.signed_pdf_url ?? undefined), text];
}

async function buildPlannerDocuments(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding, locale } = ctx;
  const { s } = formatters(ctx);

  // Documents not linked to the wedding can only be attributed to it through its customer,
  // which is safe only while that customer has no other wedding.
  const customerWeddings = wedding.customer_id
    ? await prisma.wedding.count({ where: { customer_id: wedding.customer_id } })
    : 0;
  const onlyCustomer = customerWeddings === 1 ? wedding.customer_id : null;
  // With a contract of its own, the customer's other contracts are not this wedding's
  const customerDocuments = onlyCustomer && !wedding.contract_id;
  const unlinkedContract = { customer_id: onlyCustomer, weddings: { none: {} } };

  const [contracts, quotes, invoices] = await Promise.all([
    wedding.contract_id || customerDocuments
      ? prisma.contract.findMany({
          where: {
            planner_id: wedding.planner_id,
            status: { notIn: ['DRAFT', 'CANCELLED'] },
            ...(wedding.contract_id ? { id: wedding.contract_id } : unlinkedContract),
          },
          include: CONTRACT_PDF_INCLUDE,
          orderBy: { created_at: 'asc' },
        })
      : [],
    prisma.quote.findMany({
      where: {
        planner_id: wedding.planner_id,
        status: 'ACCEPTED',
        OR: [
          { converted_to_wedding_id: wedding.id },
          { contracts: { some: { weddings: { some: { id: wedding.id } } } } },
          ...(customerDocuments ? [{ customer_id: onlyCustomer, converted_to_wedding_id: null }] : []),
        ],
      },
      include: QUOTE_PDF_INCLUDE,
      orderBy: { created_at: 'asc' },
    }),
    prisma.invoice.findMany({
      where: {
        planner_id: wedding.planner_id,
        status: { notIn: ['DRAFT', 'CANCELLED'] },
        OR: [
          { quote: { converted_to_wedding_id: wedding.id } },
          { contract: { weddings: { some: { id: wedding.id } } } },
          ...(onlyCustomer ? [{ customer_id: onlyCustomer, contract_id: null, quote_id: null }] : []),
          ...(customerDocuments
            ? [
                { customer_id: onlyCustomer, contract: unlinkedContract },
                { customer_id: onlyCustomer, contract_id: null, quote: { converted_to_wedding_id: null } },
              ]
            : []),
        ],
      },
      include: INVOICE_PDF_INCLUDE,
      orderBy: { created_at: 'asc' },
    }),
  ]);

  const parts: SummaryPart[] = [];
  for (const quote of quotes) {
    parts.push({ title: s('quote'), pdf: await storedOrRendered(quote.pdf_url, () => renderQuotePdf(quote, locale)) });
  }
  for (const contract of contracts) parts.push(...(await contractParts(ctx, contract)));
  for (const invoice of invoices) {
    parts.push({
      title: `${invoice.type === 'PROFORMA' ? s('proforma') : s('invoice')} ${invoice.invoice_number}`,
      // Never the stored PDF: it is not updated when a payment is recorded
      pdf: await renderInvoicePdf(invoice, locale),
    });
  }
  return parts;
}

async function buildMusic(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding } = ctx;
  const { s } = formatters(ctx);
  const songs = await prisma.songSuggestion.findMany({
    where: { wedding_id: wedding.id, status: { not: 'DISCARDED' } },
    include: { family: { select: { name: true } }, family_member: { select: { name: true } } },
    orderBy: { created_at: 'asc' },
  });
  if (songs.length === 0) return [];
  return [await blocksPart(ctx, [
    { type: 'facts', items: [[s('playlist'), wedding.spotify_playlist_url]] },
    {
      type: 'table',
      columns: [{ header: s('song'), flex: 2 }, { header: s('artist'), flex: 1.5 }, { header: s('suggestedBy'), flex: 1.5 }],
      rows: songs.map((song) => [
        song.track_title ?? song.raw_input,
        song.artist_name,
        song.family_member?.name ?? song.family?.name ?? s('couple'),
      ]),
    },
  ])];
}

async function buildMessages(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { wedding } = ctx;
  const { s } = formatters(ctx);
  const templates = await prisma.messageTemplate.findMany({
    where: { wedding_id: wedding.id, language: wedding.default_language },
    orderBy: [{ type: 'asc' }, { channel: 'asc' }],
  });
  if (templates.length === 0) return [];
  return [await blocksPart(ctx, templates.flatMap((template): Block[] => [
    { type: 'heading', text: `${s(`messageTypes.${template.type}`)} (${template.channel})` },
    ...(template.subject ? [{ type: 'text', text: template.subject, muted: true } as const] : []),
    { type: 'text', text: template.body },
  ]))];
}

async function buildNotes(ctx: SummaryContext): Promise<SummaryPart[]> {
  const text = await fetchNotesText(ctx.wedding.id);
  return text ? [await blocksPart(ctx, [{ type: 'text', text }])] : [];
}

async function buildPhotos(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { s } = formatters(ctx);
  const { items, total } = await collectPhotos(ctx.wedding.id, ctx.deadline);
  if (total === 0) return [];
  const blocks: Block[] = [];
  if (items.length < total) {
    blocks.push({ type: 'text', text: s('photosPartial', { shown: items.length, total }), muted: true });
  }
  if (items.length > 0) blocks.push({ type: 'photos', items });
  return [await blocksPart(ctx, blocks)];
}

async function buildAttachments(ctx: SummaryContext): Promise<SummaryPart[]> {
  const { s, date, money } = formatters(ctx);
  const sources = ctx.wedding.providers.flatMap((provider): AttachmentSource[] => [
    ...(provider.contract_url ? [{ url: provider.contract_url, origin: `${providerName(provider)} - ${s('contract')}` }] : []),
    ...provider.payments.flatMap((payment) =>
      payment.document_url
        ? [{ url: payment.document_url, origin: `${providerName(provider)} - ${s('payment')} ${date(payment.date)}, ${money(payment.amount)}` }]
        : [],
    ),
  ]);
  if (sources.length === 0) return [];

  const attachments = await collectAttachments(sources, ctx.deadline);
  return [
    await blocksPart(ctx, [
      { type: 'heading', text: s('attachmentList') },
      {
        type: 'table',
        columns: [{ header: s('file'), flex: 2 }, { header: s('origin'), flex: 2 }, { header: s('status'), flex: 2 }],
        rows: attachments.map((attachment) => [
          attachment.name,
          attachment.origin,
          attachment.document
            ? s('attachmentStatus.included', { pages: attachment.document.getPageCount() })
            : /^https?:/i.test(attachment.url)
              ? { text: s(`attachmentStatus.${attachment.status}`), href: attachment.url }
              : s(`attachmentStatus.${attachment.status}`),
        ]),
      },
    ]),
    ...attachments.flatMap((attachment) =>
      attachment.document ? [{ pdf: attachment.document, title: `${attachment.origin}: ${attachment.name}` }] : [],
    ),
  ];
}

/** In the order in which they appear; ids match admin.weddingSummary.sections.* */
export const SUMMARY_SECTIONS: SummarySection[] = [
  { id: 'wedding', build: buildWedding },
  { id: 'guests', build: buildGuests },
  { id: 'reports', build: buildReports },
  { id: 'schedule', build: buildSchedule },
  { id: 'menu', build: buildMenu },
  { id: 'seating', build: buildSeating },
  { id: 'providers', build: buildProviders },
  { id: 'gifts', build: buildGifts },
  { id: 'finances', build: buildFinances },
  { id: 'plannerDocuments', build: buildPlannerDocuments },
  { id: 'checklist', build: buildChecklist },
  { id: 'messages', build: buildMessages },
  { id: 'music', build: buildMusic },
  { id: 'notes', build: buildNotes },
  { id: 'photos', build: buildPhotos },
  { id: 'attachments', build: buildAttachments },
];
