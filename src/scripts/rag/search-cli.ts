/**
 * Essai de la recherche en ligne de commande, en comparant les trois méthodes.
 *
 * Usage : npm run rag:search -- "station pour partir avec mon chien"
 */
import { config } from 'dotenv';
config();

import prisma from '@/config/prisma';
import { searchKnowledge, type SearchMode } from '@/rag/search';

async function main() {
  const query = process.argv.slice(2).join(' ').trim();
  if (!query) throw new Error('Usage : npm run rag:search -- "votre question"');

  for (const mode of ['vector', 'fulltext', 'hybrid'] as SearchMode[]) {
    const results = await searchKnowledge(query, { mode, limit: 5 });
    console.log(`\n== ${mode} ==`);
    for (const r of results) {
      const ranks = Object.entries(r.ranks)
        .map(([m, rank]) => `${m}#${rank}`)
        .join(' ');
      const preview = r.content.replace(/\s+/g, ' ').slice(0, 70);
      console.log(`${r.score.toFixed(4)}  ${r.title} › ${r.section}  [${ranks}]  ${preview}`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
