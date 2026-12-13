/**
 * Extraction des faits utiles d'une page de station (étape « map »), fusion des faits
 * de toutes les pages (étape « reduce », déterministe) et rendu de la fiche Markdown.
 */

export type DogsVerdict = 'oui' | 'sous_conditions' | 'non' | 'non_precise';
export type YesNoUnknown = 'oui' | 'non' | 'non_precise';

/** Faits extraits d'une seule page par le modèle. */
export interface PageFacts {
  chiens_conditions: string;
  chiens_acceptes: DogsVerdict;
  label_famille_plus: YesNoUnknown;
  garderie_age_min_mois: number | null;
  activites_enfants: string[];
  activites_sans_ski: string[];
  soirees_et_vie_nocturne: string[];
  nouvel_an: string[];
}

/** Faits fusionnés d'une station, chaque information gardant ses sources. */
export interface StationFacts {
  chiens: { verdict: DogsVerdict; conditions: string[]; sources: string[] };
  familleplus: { verdict: YesNoUnknown; sources: string[] };
  garderieAgeMinMois: number | null;
  activitesEnfants: string[];
  activitesSansSki: string[];
  soirees: string[];
  nouvelAn: string[];
  sources: string[];
}

const list = { type: 'array', items: { type: 'string' } };

/**
 * Schéma imposé au modèle. L'ordre compte : les conditions sont écrites avant le verdict,
 * pour que le modèle « justifie » avant de trancher.
 */
export const PAGE_FACTS_SCHEMA = {
  type: 'object',
  properties: {
    chiens_conditions: { type: 'string' },
    chiens_acceptes: { type: 'string', enum: ['oui', 'sous_conditions', 'non', 'non_precise'] },
    label_famille_plus: { type: 'string', enum: ['oui', 'non', 'non_precise'] },
    garderie_age_min_mois: { type: ['integer', 'null'] },
    activites_enfants: list,
    activites_sans_ski: list,
    soirees_et_vie_nocturne: list,
    nouvel_an: list,
  },
  required: [
    'chiens_conditions',
    'chiens_acceptes',
    'label_famille_plus',
    'garderie_age_min_mois',
    'activites_enfants',
    'activites_sans_ski',
    'soirees_et_vie_nocturne',
    'nouvel_an',
  ],
};

/** Limite le texte envoyé au modèle : au-delà, la page est surtout du bruit et ralentit tout. */
export const MAX_PAGE_CHARS = 12_000;

export function buildPageFactsPrompt(stationName: string, pageTitle: string, text: string): string {
  return [
    `Tu analyses une page du site officiel de la station de ski ${stationName} (page « ${pageTitle} »).`,
    'Règles :',
    "- Utilise UNIQUEMENT le texte fourni. Si une information est absente, laisse la liste vide, la chaîne vide, null ou non_precise. N'invente rien.",
    '- Les chiens de traîneau (balades, baptêmes) ne disent RIEN sur les chiens de compagnie.',
    "- chiens_acceptes concerne la STATION en général (pistes piétonnes, village, remontées). Une règle propre à un hébergement, un restaurant ou un événement (« animaux non acceptés » dans une fiche d'hôtel) ne compte pas : réponds non_precise.",
    '- chiens_acceptes : oui = chiens de compagnie admis partout ; sous_conditions = admis avec des restrictions (laisse, certains lieux seulement) ; non = interdits ; non_precise = le texte ne parle pas des chiens de compagnie.',
    '- label_famille_plus : oui seulement si le label « Famille Plus » est cité pour cette station.',
    "- garderie_age_min_mois : âge minimum d'accueil en garderie, converti en mois (ex. 18 mois, 3 ans = 36).",
    '- activites_sans_ski : activités possibles sans skier (balades, piscine, spa, cinéma, luge...).',
    '- soirees_et_vie_nocturne : bars, discothèques, après-ski, concerts, soirées.',
    "- nouvel_an : ce qui est prévu pour le réveillon du 31 décembre ou le jour de l'An.",
    '- Écris chaque élément en français, en quelques mots, avec tes propres mots (pas de copie du texte).',
    '',
    'TEXTE :',
    text.slice(0, MAX_PAGE_CHARS),
  ].join('\n');
}

/** Rang de précision d'un verdict : une information explicite l'emporte sur « non précisé ». */
const DOGS_RANK: Record<DogsVerdict, number> = {
  non_precise: 0,
  oui: 1,
  sous_conditions: 2,
  non: 3,
};

/**
 * Pages qui décrivent un établissement ou un événement précis (fiche d'hôtel, soirée...).
 * Leur « animaux non acceptés » vaut pour ce lieu, pas pour la station : le modèle le généralise
 * malgré la consigne, donc le code l'écarte (défense en profondeur).
 */
const SPECIFIC_PAGE =
  /\/(agenda|evenements?|fete-manifestation|offres?|hebergements?|logements?|hotels?|restaurants?|commerces?)\/[^/]+/i;

export function isStationWidePage(url: string): boolean {
  try {
    return !SPECIFIC_PAGE.test(new URL(url).pathname);
  } catch {
    return true;
  }
}

/**
 * Fusionne les faits de plusieurs pages, sans modèle (règles explicables) :
 * - chiens : seules les pages générales comptent ; le verdict le plus restrictif gagne
 *   (une page « interdit » + une page « en laisse » = prudence) ;
 * - Famille Plus : oui si au moins une page le cite ;
 * - garderie : l'âge minimum le plus bas ;
 * - listes : union sans doublons (casse ignorée).
 */
export function mergePageFacts(pages: { url: string; facts: PageFacts }[]): StationFacts {
  const dogs = pages.filter(
    (p) => p.facts.chiens_acceptes !== 'non_precise' && isStationWidePage(p.url),
  );
  const verdict = dogs.reduce<DogsVerdict>(
    (acc, p) =>
      DOGS_RANK[p.facts.chiens_acceptes] > DOGS_RANK[acc] ? p.facts.chiens_acceptes : acc,
    'non_precise',
  );
  const familyPlus = pages.filter((p) => p.facts.label_famille_plus === 'oui');
  const ages = pages
    .map((p) => p.facts.garderie_age_min_mois)
    .filter((a): a is number => typeof a === 'number' && a >= 0 && a <= 72);

  return {
    chiens: {
      verdict,
      conditions: uniq(dogs.map((p) => p.facts.chiens_conditions)),
      sources: uniq(dogs.map((p) => p.url)),
    },
    familleplus: {
      verdict: familyPlus.length > 0 ? 'oui' : 'non_precise',
      sources: uniq(familyPlus.map((p) => p.url)),
    },
    garderieAgeMinMois: ages.length > 0 ? Math.min(...ages) : null,
    activitesEnfants: uniq(pages.flatMap((p) => p.facts.activites_enfants)),
    activitesSansSki: uniq(pages.flatMap((p) => p.facts.activites_sans_ski)),
    soirees: uniq(pages.flatMap((p) => p.facts.soirees_et_vie_nocturne)),
    nouvelAn: uniq(pages.flatMap((p) => p.facts.nouvel_an)),
    sources: uniq(pages.map((p) => p.url)),
  };
}

/**
 * Au-delà, ce n'est plus un élément de liste : un petit modèle y glisse parfois son raisonnement
 * (« luge (non mentionnée mais implicite... Je dois lister...) »). On l'écarte.
 */
export const MAX_ITEM_CHARS = 90;

/** Clé de dédoublonnage : casse, accents et ponctuation ignorés (« Cinéma » = « cinema »). */
export function dedupeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function uniq(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.replace(/\s+/g, ' ').trim();
    const key = dedupeKey(value);
    // « non_precise » recopié dans une liste par le modèle n'est pas un élément
    if (value && value.length <= MAX_ITEM_CHARS && !seen.has(key) && key !== 'non precise') {
      seen.add(key);
      out.push(value);
    }
  }
  return out;
}

const DOGS_LABEL: Record<DogsVerdict, string> = {
  oui: 'Chiens de compagnie acceptés.',
  sous_conditions: 'Chiens de compagnie acceptés sous conditions.',
  non: 'Chiens de compagnie non acceptés.',
  non_precise: "Le site officiel ne dit rien sur l'accueil des chiens de compagnie.",
};

function section(title: string, items: string[], empty: string): string {
  const body = items.length > 0 ? items.map((i) => `- ${i}`).join('\n') : empty;
  return `## ${title}\n\n${body}\n`;
}

/**
 * Fiche Markdown d'une station : un en-tête YAML (champs structurés + provenance),
 * puis une section par thème. Les titres `##` servent de frontières au découpage (chunking).
 */
export function renderStationSheet(args: {
  id: string;
  name: string;
  region: string;
  facts: StationFacts;
  collectedAt: string;
  model: string;
}): string {
  const { id, name, region, facts, collectedAt, model } = args;
  const age = facts.garderieAgeMinMois;
  const yaml = [
    '---',
    `station_id: ${id}`,
    `nom: "${name}"`,
    `region: "${region}"`,
    `chiens: ${facts.chiens.verdict}`,
    `famille_plus: ${facts.familleplus.verdict}`,
    `garderie_age_min_mois: ${age ?? 'null'}`,
    `collecte: ${collectedAt.slice(0, 10)}`,
    `modele: ${model}`,
    'relu: false',
    'sources:',
    ...facts.sources.map((s) => `  - ${s}`),
    '---',
  ].join('\n');

  const family = [
    facts.familleplus.verdict === 'oui' ? 'Station labellisée Famille Plus.' : '',
    age !== null ? `Garderie à partir de ${age} mois.` : '',
    ...facts.activitesEnfants.map((a) => `- ${a}`),
  ].filter(Boolean);

  return [
    yaml,
    '',
    `# ${name} (${region})`,
    '',
    'Fiche rédigée automatiquement à partir du site officiel de la station, à vérifier avant de partir.',
    '',
    `## Chiens\n\n${DOGS_LABEL[facts.chiens.verdict]}${
      facts.chiens.conditions.length > 0
        ? '\n' + facts.chiens.conditions.map((c) => `- ${c}`).join('\n')
        : ''
    }\n`,
    `## Familles et enfants\n\n${family.length > 0 ? family.join('\n') : 'Aucune information familles sur les pages collectées.'}\n`,
    section(
      'Sans skier',
      facts.activitesSansSki,
      'Aucune activité hors ski trouvée sur les pages collectées.',
    ),
    section(
      'Soirées et vie nocturne',
      facts.soirees,
      'Aucune information sur les soirées dans les pages collectées.',
    ),
    section(
      'Nouvel An',
      facts.nouvelAn,
      'Aucune information sur le réveillon dans les pages collectées.',
    ),
  ].join('\n');
}
