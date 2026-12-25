/**
 * Wedding-wide gift statistics: total, who has given and averages,
 * optionally split by payment method.
 */

'use client';

import { Fragment, useState } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import { PHYSICAL_GIFT } from '@/lib/payments/methods';
import type { GiftBreakdown, GiftGroupStats, GiftSummary } from '@/types/api';

export function GiftSummaryCards({ summary }: { summary: GiftSummary }) {
  const t = useTranslations('admin.payments.summary');
  const tMethod = useTranslations('admin.payments.methods');
  const [splitByMethod, setSplitByMethod] = useState(false);
  const format = useFormatter();
  const money = (value: number) => format.number(value, { style: 'currency', currency: 'EUR' });
  const { attending } = summary;

  const progress = (label: string, given: number, total: number) => (
    <div>
      <div className="flex justify-between text-sm mb-1">
        <span className="font-medium text-gray-700">{label}</span>
        <span className="text-gray-600">{t('givenOf', { given, total })}</span>
      </div>
      <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
        <div
          className="h-full bg-green-500"
          style={{ width: `${total ? (given / total) * 100 : 0}%` }}
        />
      </div>
      <p className="mt-1 text-xs text-gray-500">{t('missing', { count: total - given })}</p>
    </div>
  );

  const groupRows = (breakdown: GiftBreakdown, amount: (value: number) => string = money) => {
    const rows: [string, GiftGroupStats][] = [
      [t('attending'), breakdown.attending],
      [t('declined'), breakdown.declined],
    ];
    // Only shown when it holds gifts, so that the rows add up to the total
    if (breakdown.unconfirmed.givingFamilies > 0) {
      rows.push([t('unconfirmed'), breakdown.unconfirmed]);
    }

    return rows.map(([label, stats]) => (
      <tr key={label}>
        <td className="py-2 pr-4">{label}</td>
        <td className="py-2 px-4 text-right">{stats.givingFamilies}</td>
        <td className="py-2 px-4 text-right">{amount(stats.averagePerFamily)}</td>
        <td className="py-2 px-4 text-right">{amount(stats.averagePerGuest)}</td>
        <td className="py-2 pl-4 text-right font-semibold">{amount(stats.totalAmount)}</td>
      </tr>
    ));
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 mb-6">
      <div className="bg-purple-50 p-4 rounded-lg shadow-sm border border-purple-200">
        <p className="text-sm font-medium text-purple-800">{t('total')}</p>
        <p className="text-3xl font-bold text-purple-900">{money(summary.totalAmount)}</p>
        {summary.pendingAmount > 0 && (
          <p className="mt-1 text-xs text-purple-700">
            {t('pendingIncluded', { amount: money(summary.pendingAmount) })}
          </p>
        )}
      </div>

      <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200 lg:col-span-2">
        <h3 className="text-sm font-semibold text-gray-700 mb-3">{t('progressTitle')}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {progress(t('families'), attending.givingFamilies, attending.families)}
          {progress(t('guests'), attending.givingGuests, attending.guests)}
        </div>
      </div>

      <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200 lg:col-span-3 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold text-gray-700">{t('averagesTitle')}</h3>
          <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={splitByMethod}
              onChange={(e) => setSplitByMethod(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
            />
            {t('splitByMethod')}
          </label>
        </div>
        <table className="min-w-full text-sm">
          <thead>
            <tr className="text-xs text-gray-500 uppercase">
              <th className="py-2 pr-4 text-left font-medium">{t('group')}</th>
              <th className="py-2 px-4 text-right font-medium">{t('givingFamilies')}</th>
              <th className="py-2 px-4 text-right font-medium">{t('perFamily')}</th>
              <th className="py-2 px-4 text-right font-medium">{t('perGuest')}</th>
              <th className="py-2 pl-4 text-right font-medium">{t('total')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 text-gray-900">
            {splitByMethod
              ? summary.byMethod.map((breakdown) => {
                  const amount = breakdown.method === PHYSICAL_GIFT ? () => '–' : money;
                  return (
                    <Fragment key={breakdown.method}>
                      <tr className="bg-gray-50 font-semibold">
                        <td colSpan={4} className="py-2 pr-4">
                          {tMethod(breakdown.method)}
                        </td>
                        <td className="py-2 pl-4 text-right">{amount(breakdown.totalAmount)}</td>
                      </tr>
                      {groupRows(breakdown, amount)}
                    </Fragment>
                  );
                })
              : groupRows(summary)}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-gray-500">{t('averagesNote')}</p>
      </div>
    </div>
  );
}
