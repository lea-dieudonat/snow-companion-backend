/**
 * Écriture et lecture des extraits dans PostgreSQL (pgvector + plein texte).
 * Prisma ne sait pas manipuler les types `vector` et `tsvector` : requêtes SQL brutes, paramétrées.
 */
import { Prisma } from '@prisma/client';
import prisma from '@/config/prisma';
import { chunkSearchText, type Chunk } from '@/rag/chunking';

export interface StoredChunk {
  id: string;
  stationId: string | null;
  title: string;
  section: string;
  content: string;
  sources: string[];
  score: number;
}

/** Format texte attendu par pgvector : « [0.1,0.2,...] ». */
export function toVectorLiteral(vector: number[]): string {
  if (vector.some((v) => !Number.isFinite(v))) throw new Error('vecteur invalide (NaN ou infini)');
  return `[${vector.join(',')}]`;
}

/** Remplace tous les extraits d'une fiche (réindexation idempotente). */
export async function replaceSheetChunks(
  sourcePath: string,
  chunks: Chunk[],
  embeddings: number[][],
): Promise<void> {
  if (chunks.length !== embeddings.length) throw new Error('un vecteur par extrait attendu');
  await prisma.$transaction([
    prisma.knowledgeChunk.deleteMany({ where: { sourcePath } }),
    ...chunks.map((chunk, i) => {
      const id = `${sourcePath}#${i}`;
      return prisma.$executeRaw`
        INSERT INTO knowledge_chunks
          (id, station_id, source_path, title, section, content, sources, embedding, search_text)
        VALUES (
          ${id}, ${chunk.stationId}, ${sourcePath}, ${chunk.title}, ${chunk.section},
          ${chunk.content}, ${chunk.sources}, ${toVectorLiteral(embeddings[i] ?? [])}::vector,
          to_tsvector('french', ${chunkSearchText(chunk)})
        )`;
    }),
  ]);
}

const columns = Prisma.sql`id, station_id AS "stationId", title, section, content, sources`;

/** Plus proches voisins par distance cosinus (index HNSW). Score = similarité cosinus. */
export async function searchByVector(
  vector: number[],
  limit: number,
  stationIds?: string[],
): Promise<StoredChunk[]> {
  const literal = toVectorLiteral(vector);
  return prisma.$queryRaw<StoredChunk[]>`
    SELECT ${columns}, 1 - (embedding <=> ${literal}::vector) AS score
    FROM knowledge_chunks
    WHERE embedding IS NOT NULL ${stationFilter(stationIds)}
    ORDER BY embedding <=> ${literal}::vector
    LIMIT ${limit}`;
}

/**
 * Recherche plein texte en français (racinisation : « chiens » trouve « chien »).
 * Les mots de la question sont reliés par OU : une question en langage naturel contient
 * rarement tous ses mots dans un même extrait. Le classement (ts_rank_cd) favorise
 * les extraits qui en contiennent le plus.
 */
export async function searchByFullText(
  query: string,
  limit: number,
  stationIds?: string[],
): Promise<StoredChunk[]> {
  const orQuery = toOrTsQuery(query);
  if (!orQuery) return [];
  return prisma.$queryRaw<StoredChunk[]>`
    SELECT ${columns}, ts_rank_cd(search_text, to_tsquery('french', ${orQuery})) AS score
    FROM knowledge_chunks
    WHERE search_text @@ to_tsquery('french', ${orQuery}) ${stationFilter(stationIds)}
    ORDER BY score DESC
    LIMIT ${limit}`;
}

/** « avec mon chien ? » → « avec | mon | chien » (lettres seulement : aucune syntaxe tsquery injectable). */
export function toOrTsQuery(query: string): string {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);
  return [...new Set(words)].join(' | ');
}

function stationFilter(stationIds?: string[]): Prisma.Sql {
  return stationIds && stationIds.length > 0
    ? Prisma.sql`AND station_id IN (${Prisma.join(stationIds)})`
    : Prisma.empty;
}
