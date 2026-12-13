/**
 * Découpage des fiches Markdown en extraits (chunks) pour le RAG.
 * Fonctions pures : lecture de l'en-tête YAML, découpage par sections `##`, puis par taille.
 */

export interface SheetFrontMatter {
  stationId: string | null;
  sources: string[];
  fields: Record<string, string>;
}

export interface Chunk {
  stationId: string | null;
  title: string;
  section: string;
  content: string;
  sources: string[];
}

/** Taille cible d'un extrait : assez pour garder le contexte, assez petit pour rester précis. */
export const MAX_CHUNK_CHARS = 1200;
/** Lignes répétées d'un extrait au suivant, pour ne pas couper une idée en deux. */
export const OVERLAP_LINES = 2;

/** Lit l'en-tête YAML simple des fiches (clé: valeur, et la liste `sources`). */
export function parseFrontMatter(markdown: string): { meta: SheetFrontMatter; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(markdown);
  const fields: Record<string, string> = {};
  const sources: string[] = [];
  if (!match) return { meta: { stationId: null, sources, fields }, body: markdown };

  let inSources = false;
  for (const line of (match[1] ?? '').split('\n')) {
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (item && inSources) {
      sources.push((item[1] ?? '').trim());
      continue;
    }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1] ?? '';
    inSources = key === 'sources';
    if (!inSources) fields[key] = (kv[2] ?? '').replace(/^"(.*)"$/, '$1');
  }
  return {
    meta: { stationId: fields['station_id'] ?? null, sources, fields },
    body: markdown.slice(match[0].length),
  };
}

/**
 * Découpe une fiche : une section `##` = un extrait, sauf si elle dépasse MAX_CHUNK_CHARS,
 * auquel cas elle est coupée entre deux lignes, avec OVERLAP_LINES lignes de recouvrement.
 * Le titre `#` de la fiche devient le `title` de chaque extrait.
 */
export function chunkSheet(markdown: string): Chunk[] {
  const { meta, body } = parseFrontMatter(markdown);
  const title = (/^# (.+)$/m.exec(body)?.[1] ?? meta.fields['nom'] ?? 'Sans titre').trim();
  const chunks: Chunk[] = [];

  for (const part of body.split(/^## /m).slice(1)) {
    const [heading = '', ...rest] = part.split('\n');
    const lines = rest.map((l) => l.trimEnd()).filter((l) => l.trim() !== '');
    for (const content of splitLines(lines)) {
      chunks.push({
        stationId: meta.stationId,
        title,
        section: heading.trim(),
        content,
        sources: meta.sources,
      });
    }
  }
  return chunks;
}

function splitLines(lines: string[]): string[] {
  const pieces: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length + 1 > MAX_CHUNK_CHARS && current.length > OVERLAP_LINES) {
      pieces.push(current.join('\n'));
      current = current.slice(-OVERLAP_LINES);
      size = current.reduce((n, l) => n + l.length + 1, 0);
    }
    current.push(line);
    size += line.length + 1;
  }
  if (current.length > 0) pieces.push(current.join('\n'));
  return pieces;
}

/**
 * Texte réellement vectorisé et indexé : le contexte (station, section) est répété
 * dans chaque extrait, sinon « - patinoire » seul ne dit pas de quelle station il s'agit.
 */
export function chunkSearchText(chunk: Pick<Chunk, 'title' | 'section' | 'content'>): string {
  return `${chunk.title} — ${chunk.section}\n${chunk.content}`;
}
