/**
 * Métriques d'évaluation de la recherche (fonctions pures).
 *  - hit@k : au moins un extrait pertinent dans les k premiers ? (la réponse est-elle trouvable ?)
 *  - recall@k : part des extraits pertinents trouvés, rapportée à ce que k résultats peuvent contenir
 *  - MRR : moyenne de 1 / rang du premier extrait pertinent (1 = toujours en tête)
 */

export interface RelevanceRule {
  station?: string;
  section: string;
}

export interface ChunkRef {
  stationId: string | null;
  section: string;
}

export function isRelevant(chunk: ChunkRef, rules: RelevanceRule[]): boolean {
  return rules.some(
    (r) =>
      r.section === chunk.section && (r.station === undefined || r.station === chunk.stationId),
  );
}

export interface QueryScores {
  hit: number;
  recall: number;
  reciprocalRank: number;
}

/**
 * @param ranked résultats renvoyés, dans l'ordre
 * @param totalRelevant nombre d'extraits pertinents présents dans la base
 */
export function scoreQuery(
  ranked: ChunkRef[],
  rules: RelevanceRule[],
  totalRelevant: number,
  k: number,
): QueryScores {
  const top = ranked.slice(0, k);
  const relevantFlags = top.map((c) => isRelevant(c, rules));
  const found = relevantFlags.filter(Boolean).length;
  const firstRank = relevantFlags.indexOf(true) + 1;
  const reachable = Math.min(k, totalRelevant);
  return {
    hit: found > 0 ? 1 : 0,
    recall: reachable > 0 ? found / reachable : 0,
    reciprocalRank: firstRank > 0 ? 1 / firstRank : 0,
  };
}

export function average(scores: QueryScores[]): QueryScores {
  const n = scores.length || 1;
  return {
    hit: scores.reduce((s, q) => s + q.hit, 0) / n,
    recall: scores.reduce((s, q) => s + q.recall, 0) / n,
    reciprocalRank: scores.reduce((s, q) => s + q.reciprocalRank, 0) / n,
  };
}
