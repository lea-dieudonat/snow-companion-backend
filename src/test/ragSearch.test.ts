import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import prisma from '@/config/prisma';
import { chunkSheet, parseFrontMatter, MAX_CHUNK_CHARS } from '@/rag/chunking';
import { replaceSheetChunks, toOrTsQuery } from '@/rag/store';
import { rrfFuse, RRF_K, searchKnowledge } from '@/rag/search';
import { searchKnowledgeBaseTool } from '@/tools/search-knowledge-base.tool';

/**
 * Faux modèle d'embeddings : un vecteur « thème » par mot-clé, pour des résultats prévisibles.
 * Dimension 1024 comme bge-m3 (imposée par la colonne vector(1024)).
 */
const { embedMock } = vi.hoisted(() => ({ embedMock: vi.fn() }));
vi.mock('@/rag/ollama', () => ({ embed: embedMock, generateJson: vi.fn() }));

function themeVector(text: string): number[] {
  const v = new Array<number>(1024).fill(0.001);
  if (/chien|quatre pattes/i.test(text)) v[0] = 1;
  if (/enfant|famille|garderie/i.test(text)) v[1] = 1;
  if (/soir|fête|réveillon/i.test(text)) v[2] = 1;
  return v;
}

const SHEET = `---
station_id: val-thorens
nom: "Val Thorens"
chiens: sous_conditions
sources:
  - https://station.example/chiens
  - https://station.example/famille
---

# Val Thorens (Savoie)

## Chiens

Chiens de compagnie acceptés sous conditions.
- tenus en laisse sur les sentiers piétons

## Familles et enfants

Station labellisée Famille Plus.
- garderie dès 18 mois

## Soirées et vie nocturne

- bars et discothèques
`;

const SOURCE = 'knowledge/stations/test-val-thorens.md';

describe('découpage des fiches', () => {
  it("lit l'en-tête YAML : identifiant, champs et sources", () => {
    const { meta, body } = parseFrontMatter(SHEET);
    expect(meta.stationId).toBe('val-thorens');
    expect(meta.fields['chiens']).toBe('sous_conditions');
    expect(meta.sources).toEqual([
      'https://station.example/chiens',
      'https://station.example/famille',
    ]);
    expect(body.startsWith('\n# Val Thorens')).toBe(true);
  });

  it('produit un extrait par section, avec le titre de la station', () => {
    const chunks = chunkSheet(SHEET);
    expect(chunks.map((c) => c.section)).toEqual([
      'Chiens',
      'Familles et enfants',
      'Soirées et vie nocturne',
    ]);
    expect(chunks[0]).toMatchObject({ stationId: 'val-thorens', title: 'Val Thorens (Savoie)' });
  });

  it('coupe une section trop longue, avec recouvrement', () => {
    const items = Array.from(
      { length: 80 },
      (_, i) => `- activité numéro ${i} avec un peu de texte`,
    );
    const chunks = chunkSheet(`# S\n\n## Sans skier\n\n${items.join('\n')}\n`);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    const firstLines = chunks[0]?.content.split('\n') ?? [];
    const lastOfFirst = firstLines[firstLines.length - 1];
    expect(chunks[1]?.content).toContain(lastOfFirst);
  });
});

describe('fusion RRF', () => {
  const item = (id: string) => ({
    id,
    stationId: null,
    title: '',
    section: '',
    content: '',
    sources: [],
    score: 0,
  });

  it('un extrait bien classé par les deux méthodes passe devant un premier isolé', () => {
    const fused = rrfFuse([
      { name: 'vector', items: [item('a'), item('b')] },
      { name: 'fulltext', items: [item('c'), item('b')] },
    ]);
    expect(fused[0]?.id).toBe('b');
    expect(fused[0]?.score).toBeCloseTo(2 / (RRF_K + 2));
    expect(fused[0]?.ranks).toEqual({ vector: 2, fulltext: 2 });
  });

  it('transforme une question en requête plein texte OU, sans syntaxe injectable', () => {
    expect(toOrTsQuery('Avec mon chien ? & | !)(')).toBe('avec | mon | chien');
    expect(toOrTsQuery('?!')).toBe('');
  });
});

describe('recherche hybride sur la base de test', () => {
  beforeAll(async () => {
    embedMock.mockImplementation(async (texts: string[]) => texts.map(themeVector));
    const chunks = chunkSheet(SHEET);
    await replaceSheetChunks(
      SOURCE,
      chunks,
      chunks.map((c) => themeVector(c.content)),
    );
  });

  afterAll(async () => {
    await prisma.knowledgeChunk.deleteMany({ where: { sourcePath: SOURCE } });
  });

  it('la recherche vectorielle trouve le sens sans les mots exacts', async () => {
    const [first] = await searchKnowledge('nos amis à quatre pattes', { mode: 'vector', limit: 1 });
    expect(first?.section).toBe('Chiens');
  });

  it('la recherche plein texte trouve les mots, au pluriel comme au singulier', async () => {
    const [first] = await searchKnowledge('discothèque', { mode: 'fulltext', limit: 1 });
    expect(first?.section).toBe('Soirées et vie nocturne');
  });

  it('la recherche hybride combine les deux et filtre par station', async () => {
    const results = await searchKnowledge('garderie pour enfant', { stationIds: ['val-thorens'] });
    expect(results[0]?.section).toBe('Familles et enfants');
    expect(results[0]?.ranks.vector).toBe(1);
    expect(results[0]?.ranks.fulltext).toBe(1);
    expect(await searchKnowledge('garderie', { stationIds: ['tignes'] })).toEqual([]);
  });

  it('réindexer une fiche remplace ses extraits au lieu de les dupliquer', async () => {
    const chunks = chunkSheet(SHEET);
    await replaceSheetChunks(
      SOURCE,
      chunks,
      chunks.map((c) => themeVector(c.content)),
    );
    expect(await prisma.knowledgeChunk.count({ where: { sourcePath: SOURCE } })).toBe(3);
  });
});

describe('tool search_knowledge_base', () => {
  it('refuse une requête invalide', async () => {
    expect(await searchKnowledgeBaseTool.execute({ query: '' }, 'user')).toEqual({
      error: 'Requête invalide pour search_knowledge_base.',
    });
  });

  it("renvoie une erreur générique si Ollama est indisponible, sans planter l'agent", async () => {
    embedMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect(await searchKnowledgeBaseTool.execute({ query: 'chiens acceptés' }, 'user')).toEqual({
      error: 'La base de connaissances est indisponible pour le moment.',
    });
  });
});
