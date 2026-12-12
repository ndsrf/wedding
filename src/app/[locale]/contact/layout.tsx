import { SITE_URL } from '@/lib/site-url';
import { Metadata } from 'next';
import { generateAMPMetadata } from '@/lib/amp';
import { getTranslations } from '@/lib/i18n/server';
import { Language } from '@/lib/i18n/config';
import AMPLink from '@/components/AMPLink';
import ReCaptchaWrapper from '@/components/ReCaptchaWrapper';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const { t } = await getTranslations(locale as Language);
  const baseUrl = SITE_URL;

  return generateAMPMetadata({
    canonical: `${baseUrl}/${locale}/contact`,
    title: t('contact.title'),
    description: t('contact.subtitle'),
    type: 'website',
  });
}

export default async function ContactLayout({
  children,
  params
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const baseUrl = SITE_URL;

  return (
    <>
      <AMPLink ampUrl={`${baseUrl}/${locale}/contact/amp`} />
      <ReCaptchaWrapper>
        {children}
      </ReCaptchaWrapper>
    </>
  );
}