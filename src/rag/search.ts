/**
 * Recherche hybride dans la base de connaissances :
 *   - vecteurs (bge-m3 + pgvector) : trouve le sens (« quatre pattes » ≈ « chiens ») ;
 *   - plein texte (PostgreSQL, français) : trouve les mots exacts (« Famille Plus », un nom de station) ;
 *   - fusion RRF (Reciprocal Rank Fusion) : combine les deux classements sans comparer leurs scores,
 *     qui n'ont pas la même échelle (similarité cosinus vs ts_rank).
 */
import { embed } from '@/rag/ollama';
import { searchByFullText, searchByVector, type StoredChunk } from '@/rag/store';

export type SearchMode = 'hybrid' | 'vector' | 'fulltext';

export interface SearchResult extends Omit<StoredChunk, 'score'> {
  /** Score RRF en mode hybride, sinon score natif de la méthode */
  score: number;
  /** Rang dans chaque méthode (1 = meilleur), pour expliquer le résultat */
  ranks: { vector?: number; fulltext?: number };
}

/** Nombre de candidats demandés à chaque méthode avant fusion. */
export const CANDIDATES_PER_METHOD = 20;
/** Constante de RRF : 60 est la valeur de l'article d'origine (Cormack et al., 2009). */
export const RRF_K = 60;

/**
 * Reciprocal Rank Fusion : score(d) = Σ 1 / (k + rang de d dans chaque liste).
 * Un extrait bien classé par les deux méthodes passe devant un extrait premier d'une seule.
 */
export function rrfFuse(
  lists: { name: 'vector' | 'fulltext'; items: StoredChunk[] }[],
  k = RRF_K,
): SearchResult[] {
  const fused = new Map<string, SearchResult>();
  for (const { name, items } of lists) {
    items.forEach((item, index) => {
      const rank = index + 1;
      const existing = fused.get(item.id);
      if (existing) {
        existing.score += 1 / (k + rank);
        existing.ranks[name] = rank;
      } else {
        fused.set(item.id, { ...item, score: 1 / (k + rank), ranks: { [name]: rank } });
      }
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score);
}

export async function searchKnowledge(
  query: string,
  options: { limit?: number; mode?: SearchMode; stationIds?: string[] } = {},
): Promise<SearchResult[]> {
  const { limit = 5, mode = 'hybrid', stationIds } = options;
  const candidates = mode === 'hybrid' ? CANDIDATES_PER_METHOD : limit;

  const [vectorItems, fulltextItems] = await Promise.all([
    mode === 'fulltext'
      ? Promise.resolve([])
      : embed([query]).then(([vector]) => searchByVector(vector ?? [], candidates, stationIds)),
    mode === 'vector' ? Promise.resolve([]) : searchByFullText(query, candidates, stationIds),
  ]);

  if (mode === 'vector') return vectorItems.map((c, i) => ({ ...c, ranks: { vector: i + 1 } }));
  if (mode === 'fulltext') {
    return fulltextItems.map((c, i) => ({ ...c, ranks: { fulltext: i + 1 } }));
  }
  return rrfFuse([
    { name: 'vector', items: vectorItems },
    { name: 'fulltext', items: fulltextItems },
  ]).slice(0, limit);
}
