import type { APIRoute } from 'astro';
import { env } from '../env';
import { HIDDEN_ROBOTS_TXT } from '../lib/store-status';

/** Cart, checkout, account, search and filtered lists stay out of search engines (both languages). */
const PRIVATE = ['/cart/', '/checkout/', '/account/', '/search/', '/track/', '/t/'];

/**
 * robots.txt. While the store is hidden from search engines (phase 27) nothing may be crawled and
 * the sitemap isn't named. Browsers and crawlers may keep it a minute; the change also purges
 * Varnish's copy at once.
 */
export const GET: APIRoute = ({ locals }) => {
    const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=60' };
    if (locals.storeStatus?.hideFromSearch) return new Response(HIDDEN_ROBOTS_TXT, { headers });
    const lines = ['User-agent: *'];
    for (const prefix of ['', '/en', '/bn']) {
        for (const path of PRIVATE) lines.push(`Disallow: ${prefix}${path}`);
    }
    // Filtered and re-sorted category pages (phase 13): `?filter.size=m`, `?sort=price-asc`.
    lines.push(
        'Disallow: /*?*filter.',
        'Disallow: /*?*sort=',
        '',
        `Sitemap: ${env().SITE_URL}/sitemap.xml`,
        '',
    );
    return new Response(lines.join('\n'), { headers });
};
