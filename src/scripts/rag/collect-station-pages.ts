/**
 * Collecte quelques pages utiles du site officiel de chaque station (chiens, familles,
 * non-skieurs, soirées...) pour rédiger ensuite les fiches de la base de connaissances.
 *
 * Règles : robots.txt respecté, une requête par seconde au plus (ou le Crawl-delay demandé),
 * pages en français seulement, profondeur 2 au maximum.
 * Les textes bruts vont dans `knowledge/raw/` (ignoré par git : ils appartiennent aux sites).
 *
 * Usage : npm run rag:collect -- isola-2000 valberg   (sans argument : toutes les stations listées)
 */
import { config } from 'dotenv';
config();

import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import robotsParser from 'robots-parser';
import prisma from '@/config/prisma';
import { fetchWithTimeout } from '@/utils/http';
import { COLLECT_USER_AGENT, htmlToText, rankInternalLinks } from '@/rag/collect';

/** Stations de la première version : proches de Nice, Alpes du Sud et grandes stations de Savoie. */
const DEFAULT_STATIONS = [
  'isola-2000',
  'valberg',
  'risoul',
  'vars',
  'les-orres',
  'serre-chevalier',
  'montgenevre',
  'val-thorens',
  'tignes',
  'les-gets',
  'la-clusaz',
];

const MAX_PAGES_PER_STATION = 8;
const LINKS_FROM_HOME = 6;
const LINKS_FROM_SUBPAGE = 3;
const MIN_WORDS = 80;
const DEFAULT_DELAY_MS = 1000;
const RAW_DIR = path.resolve(__dirname, '../../../knowledge/raw');

interface RawPage {
  stationId: string;
  url: string;
  title: string;
  fetchedAt: string;
  text: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Télécharge une page HTML. Un site qui refuse (403, 429...) n'est pas contourné :
 * pas de faux navigateur, on passe simplement à la suite.
 */
async function fetchHtml(url: string): Promise<{ finalUrl: string; html: string } | string> {
  const res = await fetchWithTimeout(
    url,
    { headers: { 'User-Agent': COLLECT_USER_AGENT, 'Accept-Language': 'fr' }, redirect: 'follow' },
    15_000,
  );
  if (!res.ok) return `HTTP ${res.status}`;
  if (!(res.headers.get('content-type') ?? '').includes('text/html')) return 'pas une page HTML';
  return { finalUrl: res.url, html: await res.text() };
}

async function collectStation(stationId: string, website: string): Promise<RawPage[]> {
  const home = await fetchHtml(website);
  if (typeof home === 'string') {
    throw new Error(`page d'accueil refusée ou inaccessible (${home}) : site ignoré`);
  }

  const origin = new URL(home.finalUrl).origin;
  const robotsUrl = `${origin}/robots.txt`;
  const robotsRes = await fetchWithTimeout(robotsUrl, {
    headers: { 'User-Agent': COLLECT_USER_AGENT },
  });
  const robots = robotsParser(robotsUrl, robotsRes.ok ? await robotsRes.text() : '');
  const delayMs = Math.max(
    DEFAULT_DELAY_MS,
    (robots.getCrawlDelay(COLLECT_USER_AGENT) ?? 0) * 1000,
  );
  const allowed = (url: string) => robots.isAllowed(url, COLLECT_USER_AGENT) !== false;

  if (!allowed(home.finalUrl)) throw new Error('robots.txt interdit la collecte');

  const pages: RawPage[] = [];
  const seen = new Set<string>([home.finalUrl]);
  const keptUrls = new Set<string>();
  const keep = (url: string, html: string) => {
    // Deux liens différents peuvent rediriger vers la même page
    if (keptUrls.has(url)) return;
    keptUrls.add(url);
    const { title, text } = htmlToText(html);
    if (text.split(/\s+/).length < MIN_WORDS) return;
    pages.push({ stationId, url, title, fetchedAt: new Date().toISOString(), text });
  };
  keep(home.finalUrl, home.html);

  // File d'attente : d'abord les meilleurs liens de l'accueil, puis ceux trouvés dans ces pages
  const queue = rankInternalLinks(home.html, home.finalUrl, LINKS_FROM_HOME).map((l) => l.url);
  while (queue.length > 0 && pages.length < MAX_PAGES_PER_STATION) {
    const url = queue.shift() as string;
    if (seen.has(url) || !allowed(url)) continue;
    seen.add(url);
    await sleep(delayMs);
    try {
      const page = await fetchHtml(url);
      if (typeof page === 'string') continue;
      keep(page.finalUrl, page.html);
      for (const link of rankInternalLinks(page.html, page.finalUrl, LINKS_FROM_SUBPAGE)) {
        if (!seen.has(link.url)) queue.push(link.url);
      }
    } catch (err) {
      console.log(`    ! ${url} : ${String(err)}`);
    }
  }
  return pages;
}

async function main() {
  const ids = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_STATIONS;
  const stations = await prisma.station.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, website: true },
  });

  for (const id of ids) {
    const station = stations.find((s) => s.id === id);
    if (!station?.website) {
      console.log(`✗ ${id} : station inconnue ou sans site web`);
      continue;
    }
    console.log(`→ ${station.name} (${station.website})`);
    try {
      const pages = await collectStation(id, station.website);
      const dir = path.join(RAW_DIR, id);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      await Promise.all(
        pages.map((p, i) =>
          writeFile(
            path.join(dir, `${String(i).padStart(2, '0')}.json`),
            JSON.stringify(p, null, 2),
          ),
        ),
      );
      console.log(
        `  ✓ ${pages.length} page(s) : ${pages.map((p) => new URL(p.url).pathname).join(', ')}`,
      );
    } catch (err) {
      console.log(`  ✗ ${String(err)}`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
