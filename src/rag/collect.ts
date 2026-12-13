/**
 * Fonctions pures de la collecte des pages des sites officiels des stations.
 * Le script `src/scripts/rag/collect-station-pages.ts` les orchestre (réseau, fichiers).
 */
import * as cheerio from 'cheerio';

/** User-Agent honnête : identifie le projet, sans donnée personnelle. */
export const COLLECT_USER_AGENT = 'SillonBot/0.1 (projet personnel, collecte ponctuelle)';

/**
 * Thèmes recherchés dans les liens, du plus au moins prioritaire.
 * Chaque thème correspond à une question réelle d'utilisateur (chien, famille, non-skieurs, soirées).
 */
const LINK_THEMES: { weight: number; pattern: RegExp }[] = [
  { weight: 5, pattern: /chien|animau|animal/i },
  { weight: 5, pattern: /famil|enfant|garderie|bebe|bébé|kid/i },
  { weight: 4, pattern: /pieton|piéton|non-?skieur|sans-ski|hors-ski/i },
  { weight: 4, pattern: /soir|nuit|apres-ski|après-ski|nouvel-an|reveillon|réveillon|fete|fête/i },
  { weight: 3, pattern: /activit|loisir|que-faire|a-faire|decouvr|découvr/i },
  { weight: 2, pattern: /evenement|événement|agenda|animation/i },
  { weight: 1, pattern: /hiver|station|village|infos-pratiques|pratique/i },
];

/** Liens à ignorer : pages sans contenu utile ou hors langue française. */
const IGNORED_LINK =
  /\/(en|de|it|nl|es|ru)(\/|$)|login|connexion|panier|cart|boutique|shop|mentions-legales|cookies|\.(pdf|jpe?g|png|gif|zip)$/i;

export interface ScoredLink {
  url: string;
  score: number;
  /** Indice du thème principal (le plus prioritaire trouvé), -1 si aucun */
  theme: number;
}

/** Score d'une URL : somme des poids des thèmes trouvés dans son chemin et son texte. */
export function scoreLink(url: string, anchorText = ''): number {
  return matchThemes(url, anchorText).reduce(
    (score, i) => score + (LINK_THEMES[i]?.weight ?? 0),
    0,
  );
}

function matchThemes(url: string, anchorText: string): number[] {
  // Seul le chemin compte : le domaine (« ...-station.fr ») ferait matcher toutes les pages
  let pathPart = url;
  try {
    const parsed = new URL(url);
    pathPart = `${parsed.pathname}${parsed.search}`;
  } catch {
    // URL relative ou invalide : on garde la chaîne telle quelle
  }
  const haystack = `${decodeURIComponentSafe(pathPart)} ${anchorText}`;
  return LINK_THEMES.flatMap((t, i) => (t.pattern.test(haystack) ? [i] : []));
}

/** Pénalité par lien déjà retenu sur le même thème : évite 6 pages « famille » et rien sur les chiens. */
const SAME_THEME_PENALTY = 4;

/**
 * Extrait les liens internes d'une page et les classe par intérêt.
 * Seuls les liens du même domaine (www. ignoré), en français et avec un score > 0 sont gardés.
 */
export function rankInternalLinks(html: string, pageUrl: string, limit: number): ScoredLink[] {
  const $ = cheerio.load(html);
  const base = new URL(pageUrl);
  const host = stripWww(base.hostname);
  const best = new Map<string, ScoredLink>();

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      return;
    }
    if (!/^https?:$/.test(url.protocol) || stripWww(url.hostname) !== host) return;
    url.hash = '';
    const normalized = url.toString();
    if (IGNORED_LINK.test(normalized) || normalized === base.toString()) return;
    const themes = matchThemes(normalized, $(el).text());
    const score = themes.reduce((sum, i) => sum + (LINK_THEMES[i]?.weight ?? 0), 0);
    if (score > 0 && score > (best.get(normalized)?.score ?? 0)) {
      best.set(normalized, { url: normalized, score, theme: themes[0] ?? -1 });
    }
  });

  // Sélection gloutonne : à chaque tour, le meilleur lien une fois pénalisé par son thème déjà couvert
  const candidates = [...best.values()].sort(
    (a, b) => b.score - a.score || a.url.length - b.url.length,
  );
  const picked: ScoredLink[] = [];
  const perTheme = new Map<number, number>();
  while (picked.length < limit && candidates.length > 0) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    candidates.forEach((c, i) => {
      const value = c.score - SAME_THEME_PENALTY * (perTheme.get(c.theme) ?? 0);
      if (value > bestValue) {
        bestValue = value;
        bestIndex = i;
      }
    });
    const [chosen] = candidates.splice(bestIndex, 1);
    if (!chosen) break;
    picked.push(chosen);
    perTheme.set(chosen.theme, (perTheme.get(chosen.theme) ?? 0) + 1);
  }
  return picked;
}

/**
 * Convertit une page HTML en texte lisible : retire scripts, menus, pied de page et cookies,
 * garde titres, paragraphes et listes avec un saut de ligne par bloc.
 */
export function htmlToText(html: string): { title: string; text: string } {
  const $ = cheerio.load(html);
  $('script, style, noscript, svg, iframe, form, nav, header, footer, aside').remove();
  $('[class*="cookie" i], [id*="cookie" i], [class*="menu" i], [aria-hidden="true"]').remove();

  const title = ($('h1').first().text() || $('title').text()).replace(/\s+/g, ' ').trim();
  const root = $('main').length ? $('main') : $('body');
  const blocks: string[] = [];
  root.find('h1, h2, h3, h4, p, li, td, dt, dd').each((_, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text.length >= 3) blocks.push(text);
  });

  // Les blocs imbriqués (li contenant un p...) produisent des doublons consécutifs
  const text = blocks.filter((b, i) => b !== blocks[i - 1]).join('\n');
  return { title, text };
}

function stripWww(hostname: string): string {
  return hostname.replace(/^www\./, '');
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
