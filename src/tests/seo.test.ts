/**
 * XOS Technical SEO, Metadata, Sitemap, Robots & Build Output Regression Suite
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  getPathForAuthRoute,
  getPublicOrAuthSeoConfig,
  getWorkspaceSeoConfig,
  normalizePathname,
  resolveAuthRouteFromLocation
} from '../utils/seo';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`SEO assertion failed: ${message}`);
  }
}

function runSeoTests() {
  console.log('--- Running XOS Technical & Build SEO Verification Suite ---');

  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const distDir = path.join(rootDir, 'dist');

  // ==========================================
  // TEST 1: URL Normalization & Route Resolution
  // ==========================================
  console.log('Test 1: URL normalization & public/auth/404 routing...');

  assert(normalizePathname('/index.html') === '/', '/index.html normalizes to /');
  assert(normalizePathname('/Login/') === '/login', '/Login/ normalizes to /login');
  assert(normalizePathname('///') === '/', 'Multiple slashes collapse cleanly');

  assert(
    resolveAuthRouteFromLocation({ pathname: '/', search: '', hash: '' }) === 'welcome',
    'Root URL resolves to welcome'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/login', search: '', hash: '' }) === 'login',
    '/login resolves to login'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/signup/', search: '', hash: '' }) === 'signup',
    '/signup/ resolves to signup'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/', search: '', hash: '#magic-link' }) === 'magic-link',
    'Backward-compatible #magic-link hash resolves cleanly'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/auth/callback', search: '?code=123', hash: '' }) === 'callback',
    'PKCE /auth/callback resolves to callback'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/admin', search: '', hash: '' }) === 'not-found',
    '/admin resolves to 404 not-found after admin removal'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/admin/users', search: '', hash: '' }) === 'not-found',
    '/admin/users resolves to 404 not-found after admin removal'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/does-not-exist', search: '', hash: '' }) === 'not-found',
    'Unknown path resolves to 404 not-found instead of duplicate welcome page'
  );
  assert(getPathForAuthRoute('signup') === '/signup', 'Auth route maps cleanly to /signup');

  // ==========================================
  // TEST 2: Public vs Private Indexing Policy
  // ==========================================
  console.log('Test 2: Robots noindex/canonical enforcement across private routes...');

  const welcomeSeo = getPublicOrAuthSeoConfig('welcome');
  assert(welcomeSeo.robots === 'index, follow', 'Public welcome page is index, follow');
  assert(welcomeSeo.canonicalPath === '/', 'Public welcome page canonicalizes to /');
  assert(
    welcomeSeo.title.length >= 30 && welcomeSeo.title.length <= 65,
    `Public title within snippet length (${welcomeSeo.title.length} chars)`
  );
  assert(
    welcomeSeo.description.length >= 120 && welcomeSeo.description.length <= 160,
    `Public description within snippet length (${welcomeSeo.description.length} chars)`
  );

  const nonIndexableRoutes = [
    'login',
    'signup',
    'magic-link',
    'forgot-password',
    'reset-password',
    'verify-email',
    'callback',
    'not-found'
  ] as const;

  for (const route of nonIndexableRoutes) {
    const cfg = getPublicOrAuthSeoConfig(route);
    assert(cfg.robots === 'noindex, nofollow', `${route} enforces noindex, nofollow`);
    assert(cfg.canonicalPath === null, `${route} omits canonical to /`);
  }

  for (const tab of ['Dashboard', 'Expenses', 'Income', 'Salary Management', 'Settings']) {
    const wsCfg = getWorkspaceSeoConfig(tab);
    assert(wsCfg.robots === 'noindex, nofollow', `Workspace tab ${tab} enforces noindex, nofollow`);
    assert(wsCfg.canonicalPath === null, `Workspace tab ${tab} omits canonical`);
    assert(!wsCfg.title.includes('@'), `Workspace title exposes zero user email`);
  }

  // ==========================================
  // TEST 3: Component Semantics & Heading Structure
  // ==========================================
  console.log('Test 3: Component headings, image attributes, and crawlable links...');

  const welcomeSrc = fs.readFileSync(path.join(rootDir, 'src/components/welcome/WelcomeView.tsx'), 'utf8');
  const authLayoutSrc = fs.readFileSync(path.join(rootDir, 'src/components/auth/AuthLayout.tsx'), 'utf8');
  const logoSrc = fs.readFileSync(path.join(rootDir, 'src/components/common/XOSLogo.tsx'), 'utf8');

  assert((welcomeSrc.match(/<h1\b/g) || []).length === 1, 'WelcomeView contains exactly one H1');
  assert(welcomeSrc.includes('href="/signup"') && welcomeSrc.includes('href="/login"'), 'WelcomeView exposes crawlable <a> nav links');
  assert(
    welcomeSrc.includes("href: '#overview'") &&
      welcomeSrc.includes("href: '#features'") &&
      welcomeSrc.includes("href: '#ovelis-ai'") &&
      welcomeSrc.includes("href: '#privacy'") &&
      !/github\.com|musthafacz13-hub/i.test(welcomeSrc),
    'WelcomeView exposes section anchors and omits public GitHub repository links'
  );
  assert(
    !/Live Architecture|Unified Ledger|IST Precision|Payout Ready|overtime|Private by architecture|storage policies/i.test(
      welcomeSrc
    ),
    'WelcomeView removes fake workspace cards and obsolete claims'
  );
  assert(authLayoutSrc.includes('<h1') && authLayoutSrc.includes('<motion.main'), 'AuthLayout uses semantic main landmark and H1');
  assert(logoSrc.includes('width={px}') && logoSrc.includes('height={px}') && logoSrc.includes('alt={alt}'), 'XOSLogo sets explicit width, height, and alt');

  // ==========================================
  // TEST 4: Built Artifacts Verification (dist/)
  // ==========================================
  console.log('Test 4: Inspecting production dist/ artifacts...');

  assert(fs.existsSync(path.join(distDir, 'index.html')), 'dist/index.html exists');
  assert(fs.existsSync(path.join(distDir, '404.html')), 'dist/404.html exists');
  assert(fs.existsSync(path.join(distDir, 'robots.txt')), 'dist/robots.txt exists');
  assert(fs.existsSync(path.join(distDir, 'assets/branding/og-cover.png')), 'OG cover image exists in dist');

  const distIndex = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  assert(distIndex.includes('<html lang="en">'), 'dist/index.html specifies lang="en"');
  assert((distIndex.match(/<h1\b/gi) || []).length === 1, 'Prerendered dist/index.html contains exactly one H1');
  assert(distIndex.includes('Your finances. Your work. One clear picture.'), 'Prerendered dist/index.html contains hero H1 copy');
  assert(
    distIndex.includes('href="#overview"') &&
      distIndex.includes('href="#features"') &&
      distIndex.includes('href="#ovelis-ai"') &&
      distIndex.includes('href="#privacy"') &&
      !/github\.com|musthafacz13-hub/i.test(distIndex),
    'dist/index.html fallback exposes matching section anchors and omits GitHub repository links'
  );
  assert(
    !/overtime|payout calculations/i.test(distIndex),
    'dist/index.html contains zero obsolete overtime/payout claims'
  );
  assert(distIndex.includes('<meta property="og:image:width" content="1200"'), 'dist/index.html sets 1200px OG image width');
  assert(distIndex.includes('<meta name="twitter:card" content="summary_large_image"'), 'dist/index.html uses summary_large_image');

  const jsonLdMatch = distIndex.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  assert(Boolean(jsonLdMatch), 'dist/index.html embeds JSON-LD script');
  const jsonLdObj = JSON.parse(jsonLdMatch![1]);
  assert(Array.isArray(jsonLdObj['@graph']) && jsonLdObj['@graph'].length === 2, 'JSON-LD defines WebSite + WebApplication graph');
  assert(!JSON.stringify(jsonLdObj).includes('aggregateRating'), 'JSON-LD contains zero fabricated ratings');
  assert(!JSON.stringify(jsonLdObj).includes('MY_APP_URL'), 'JSON-LD never contains MY_APP_URL placeholder');

  const dist404 = fs.readFileSync(path.join(distDir, '404.html'), 'utf8');
  assert(dist404.includes('noindex, nofollow'), 'dist/404.html enforces noindex, nofollow');
  assert(!dist404.includes('rel="canonical"'), 'dist/404.html does not canonicalize to /');

  const distRobots = fs.readFileSync(path.join(distDir, 'robots.txt'), 'utf8');
  assert(
    distRobots.includes('Allow: /') &&
      distRobots.includes('Allow: /llms.txt') &&
      distRobots.includes('Disallow: /auth/') &&
      distRobots.includes('Disallow: /login'),
    'dist/robots.txt allows / and /llms.txt and blocks auth routes'
  );

  assert(fs.existsSync(path.join(distDir, 'llms.txt')), 'dist/llms.txt exists');
  const distLlms = fs.readFileSync(path.join(distDir, 'llms.txt'), 'utf8');
  assert(
    distLlms.includes('# OVELIS') &&
      distLlms.includes('Expenses') &&
      distLlms.includes('Row-Level Security') &&
      !distLlms.includes('MY_APP_URL') &&
      !/github\.com|musthafacz13-hub/i.test(distLlms),
    'dist/llms.txt exposes structured GEO summary without placeholders or public source repository links'
  );

  assert(!fs.existsSync(path.join(distDir, 'assets/aistudio')), 'dist omits internal assets/aistudio directory');
  const distAssetFiles = fs.existsSync(path.join(distDir, 'assets'))
    ? fs.readdirSync(path.join(distDir, 'assets'), { recursive: true })
    : [];
  assert(
    !distAssetFiles.some((f) => String(f).endsWith('.map')),
    'Production dist/assets contains zero source map (.map) files'
  );

  assert(distIndex.includes('<link rel="canonical" href="https://'), 'dist/index.html emits canonical link');

  const sitemapPath = path.join(distDir, 'sitemap.xml');
  assert(fs.existsSync(sitemapPath), 'dist/sitemap.xml exists');
  const sitemapXml = fs.readFileSync(sitemapPath, 'utf8');
  assert(sitemapXml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'), 'sitemap.xml uses valid protocol namespace');
  assert(!sitemapXml.includes('/login') && !sitemapXml.includes('/signup') && !sitemapXml.includes('/auth'), 'sitemap.xml excludes private/auth URLs');
  assert(!sitemapXml.includes('MY_APP_URL'), 'sitemap.xml contains zero placeholders');
  assert(distRobots.includes('Sitemap: https://') || distRobots.includes('Sitemap: http://'), 'robots.txt references Sitemap URL when sitemap.xml exists');

  const vercelJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
  assert(vercelJson.trailingSlash === false, 'vercel.json normalizes trailing slashes');
  assert(
    Array.isArray(vercelJson.headers) && vercelJson.headers.some((h: { source: string }) => h.source === '/llms.txt'),
    'vercel.json configures explicit /llms.txt content-type headers'
  );
  assert(
    Array.isArray(vercelJson.rewrites) &&
      !vercelJson.rewrites.some((r: { source: string }) => r.source.includes('((?!')),
    'vercel.json avoids catch-all soft-404 rewrite'
  );

  console.log('All XOS Technical & Build SEO checks passed!');
}

runSeoTests();
