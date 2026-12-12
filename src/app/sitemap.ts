import { MetadataRoute } from 'next'
import { getAllArticles } from '@/lib/news/markdown'

const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://www.nupci.com'
const locales = ['en', 'es', 'fr', 'it', 'de']

// Revalidate sitemap every hour (3600 seconds)
// This ensures new articles appear in the sitemap within an hour of publishing
export const revalidate = 3600

// AMP URLs are intentionally excluded: they are alternates whose canonical points
// to the regular page, so listing them only produces "alternate page with proper
// canonical tag" indexing reports.
export default function sitemap(): MetadataRoute.Sitemap {
  const routes: MetadataRoute.Sitemap = []

  // Static routes for each locale
  const staticPages = [
    '',           // Home
    '/about',
    '/contact',
    '/docs',
    '/news',
    '/privacy',
  ]

  for (const locale of locales) {
    for (const page of staticPages) {
      // Regular page
      routes.push({
        url: `${baseUrl}/${locale}${page}`,
        lastModified: new Date(),
        changeFrequency: 'weekly',
        priority: page === '' ? 1.0 : 0.8,
      })
    }
  }

  // News articles for each locale
  for (const locale of locales) {
    try {
      const articles = getAllArticles(locale)

      for (const article of articles) {
        // Regular article page
        routes.push({
          url: `${baseUrl}/${locale}/news/${article.slug}`,
          lastModified: new Date(article.date),
          changeFrequency: 'monthly',
          priority: 0.6,
        })
      }
    } catch (error) {
      console.error(`Error loading articles for locale ${locale}:`, error)
    }
  }

  return routes
}
