/**
 * Indexe les fiches de `knowledge/stations/` : découpage en extraits, vecteurs bge-m3 (Ollama),
 * puis écriture dans `knowledge_chunks` (vecteur + index plein texte). Idempotent.
 *
 * Usage : npm run rag:index
 */
import { config } from 'dotenv';
config();

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import prisma from '@/config/prisma';
import { env } from '@/config/env';
import { embed } from '@/rag/ollama';
import { chunkSearchText, chunkSheet } from '@/rag/chunking';
import { replaceSheetChunks } from '@/rag/store';

const SHEETS_DIR = path.resolve(__dirname, '../../../knowledge/stations');

async function main() {
  const files = (await readdir(SHEETS_DIR)).filter((f) => f.endsWith('.md')).sort();
  const indexed = new Set<string>();
  let total = 0;

  for (const file of files) {
    const sourcePath = `knowledge/stations/${file}`;
    const chunks = chunkSheet(await readFile(path.join(SHEETS_DIR, file), 'utf8'));
    const started = Date.now();
    const embeddings = await embed(chunks.map(chunkSearchText));
    await replaceSheetChunks(sourcePath, chunks, embeddings);
    indexed.add(sourcePath);
    total += chunks.length;
    console.log(`✓ ${file} : ${chunks.length} extraits (${Date.now() - started} ms)`);
  }

  // Fiches supprimées du dossier : leurs extraits disparaissent aussi
  const removed = await prisma.knowledgeChunk.deleteMany({
    where: { sourcePath: { notIn: [...indexed] } },
  });
  console.log(
    `${total} extraits indexés avec ${env.ragEmbedModel}` +
      (removed.count > 0 ? `, ${removed.count} extraits orphelins supprimés` : ''),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
