import Link from 'next/link';
import { useTranslations } from 'next-intl';

/** Says nothing about whether the proposal exists. */
export default function ApprovalNotFound() {
  const t = useTranslations('nupcibotProposals.card');

  return (
    <main className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="max-w-sm w-full rounded-xl bg-white p-8 text-center shadow-lg">
        <h1 className="mb-2 text-xl font-bold text-gray-900">{t('notFoundTitle')}</h1>
        <p className="mb-4 text-sm text-gray-600">{t('notFoundBody')}</p>
        <Link href="/" className="text-sm font-medium text-rose-600 hover:text-rose-700">{t('backHome')}</Link>
      </div>
    </main>
  );
}
