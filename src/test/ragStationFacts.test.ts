import { describe, expect, it } from 'vitest';
import { htmlToText, rankInternalLinks, scoreLink } from '@/rag/collect';
import { average, isRelevant, scoreQuery } from '@/rag/eval-metrics';
import {
  isStationWidePage,
  MAX_ITEM_CHARS,
  mergePageFacts,
  renderStationSheet,
  uniq,
  type PageFacts,
} from '@/rag/station-facts';

const emptyFacts: PageFacts = {
  chiens_conditions: '',
  chiens_acceptes: 'non_precise',
  label_famille_plus: 'non_precise',
  garderie_age_min_mois: null,
  activites_enfants: [],
  activites_sans_ski: [],
  soirees_et_vie_nocturne: [],
  nouvel_an: [],
};

describe('collecte : classement des liens', () => {
  it('donne un score aux thèmes utiles et 0 au reste', () => {
    expect(scoreLink('https://station.fr/infos/chiens-acceptes')).toBeGreaterThan(0);
    expect(scoreLink('https://station.fr/contact')).toBe(0);
  });

  it('garde les liens internes, ignore les externes, les langues étrangères et les PDF', () => {
    const html = `
      <a href="/famille/garderie">Garderie</a>
      <a href="https://autre-site.fr/famille">Ailleurs</a>
      <a href="/en/family">Family</a>
      <a href="/docs/plan-famille.pdf">Plan</a>
      <a href="https://station.fr/contact">Contact</a>`;
    const links = rankInternalLinks(html, 'https://www.station.fr/', 10);
    expect(links.map((l) => l.url)).toEqual(['https://www.station.fr/famille/garderie']);
  });

  it('varie les thèmes au lieu de ne prendre que des pages famille', () => {
    const html = `
      <a href="/famille/a">a</a><a href="/famille/b">b</a><a href="/famille/c">c</a>
      <a href="/animaux/chiens">chiens</a><a href="/soirees/apres-ski">soirées</a>`;
    const urls = rankInternalLinks(html, 'https://station.fr/', 3).map(
      (l) => new URL(l.url).pathname,
    );
    expect(urls).toContain('/animaux/chiens');
    expect(urls).toContain('/soirees/apres-ski');
  });
});

describe('collecte : HTML vers texte', () => {
  it('retire scripts, menus et pied de page, garde le titre et les paragraphes', () => {
    const { title, text } = htmlToText(`
      <html><head><title>Titre onglet</title><script>var x = 1;</script></head>
      <body><nav>Menu</nav><main><h1>Venir avec son chien</h1>
      <p>Les chiens en laisse sont acceptés.</p></main><footer>Mentions</footer></body></html>`);
    expect(title).toBe('Venir avec son chien');
    expect(text).toContain('Les chiens en laisse sont acceptés.');
    expect(text).not.toMatch(/var x|Menu|Mentions/);
  });
});

describe('fiches : fusion des faits', () => {
  it('le verdict chiens le plus restrictif gagne, non précisé ne compte pas', () => {
    const merged = mergePageFacts([
      {
        url: 'https://s.fr/a',
        facts: { ...emptyFacts, chiens_acceptes: 'oui', chiens_conditions: 'bienvenus' },
      },
      {
        url: 'https://s.fr/b',
        facts: {
          ...emptyFacts,
          chiens_acceptes: 'sous_conditions',
          chiens_conditions: 'en laisse',
        },
      },
      { url: 'https://s.fr/c', facts: emptyFacts },
    ]);
    expect(merged.chiens.verdict).toBe('sous_conditions');
    expect(merged.chiens.sources).toEqual(['https://s.fr/a', 'https://s.fr/b']);
  });

  it("ignore le verdict chiens d'une page d'événement ou d'hébergement", () => {
    const merged = mergePageFacts([
      {
        url: 'https://station.fr/agenda/soiree-savoyarde/',
        facts: { ...emptyFacts, chiens_acceptes: 'non', chiens_conditions: 'non' },
      },
      {
        url: 'https://station.fr/fr/offres/hotel-du-col-123/',
        facts: { ...emptyFacts, chiens_acceptes: 'non' },
      },
    ]);
    expect(merged.chiens.verdict).toBe('non_precise');
    expect(isStationWidePage('https://station.fr/infos/venir-avec-son-chien')).toBe(true);
  });

  it('Famille Plus si une page le cite, garderie au plus jeune âge plausible', () => {
    const merged = mergePageFacts([
      { url: 'a', facts: { ...emptyFacts, garderie_age_min_mois: 18 } },
      { url: 'b', facts: { ...emptyFacts, label_famille_plus: 'oui', garderie_age_min_mois: 6 } },
      { url: 'c', facts: { ...emptyFacts, garderie_age_min_mois: 999 } },
    ]);
    expect(merged.familleplus).toEqual({ verdict: 'oui', sources: ['b'] });
    expect(merged.garderieAgeMinMois).toBe(6);
  });

  it('dédoublonne sans tenir compte des accents ni de la casse, écarte les éléments trop longs', () => {
    expect(uniq(['Cinéma', 'cinema', ' Patinoire ', 'x'.repeat(MAX_ITEM_CHARS + 1)])).toEqual([
      'Cinéma',
      'Patinoire',
    ]);
  });

  it('rend une fiche avec en-tête YAML et une section par thème', () => {
    const sheet = renderStationSheet({
      id: 'test',
      name: 'Station Test',
      region: 'Savoie',
      facts: mergePageFacts([{ url: 'https://s.fr/', facts: emptyFacts }]),
      collectedAt: '2026-12-13T10:00:00Z',
      model: 'modele-test',
    });
    expect(sheet).toMatch(/^---\nstation_id: test\n/);
    expect(sheet).toContain('relu: false');
    expect(sheet).toContain("Le site officiel ne dit rien sur l'accueil des chiens de compagnie.");
    for (const h of [
      '## Chiens',
      '## Familles et enfants',
      '## Sans skier',
      '## Soirées et vie nocturne',
      '## Nouvel An',
    ]) {
      expect(sheet).toContain(h);
    }
  });
});

describe("métriques d'évaluation", () => {
  const rules = [{ station: 'vars', section: 'Sans skier' }, { section: 'Chiens' }];

  it('reconnaît un extrait pertinent par station + section, ou section seule', () => {
    expect(isRelevant({ stationId: 'vars', section: 'Sans skier' }, rules)).toBe(true);
    expect(isRelevant({ stationId: 'tignes', section: 'Chiens' }, rules)).toBe(true);
    expect(isRelevant({ stationId: 'tignes', section: 'Sans skier' }, rules)).toBe(false);
  });

  it('calcule hit, recall plafonné à k et rang réciproque', () => {
    const ranked = [
      { stationId: 'tignes', section: 'Nouvel An' },
      { stationId: 'vars', section: 'Sans skier' },
      { stationId: 'vars', section: 'Chiens' },
    ];
    expect(scoreQuery(ranked, rules, 10, 5)).toEqual({
      hit: 1,
      recall: 2 / 5,
      reciprocalRank: 0.5,
    });
    expect(scoreQuery(ranked.slice(0, 1), rules, 2, 5)).toEqual({
      hit: 0,
      recall: 0,
      reciprocalRank: 0,
    });
    expect(
      average([
        { hit: 1, recall: 1, reciprocalRank: 1 },
        { hit: 0, recall: 0, reciprocalRank: 0 },
      ]),
    ).toEqual({
      hit: 0.5,
      recall: 0.5,
      reciprocalRank: 0.5,
    });
  });
});
