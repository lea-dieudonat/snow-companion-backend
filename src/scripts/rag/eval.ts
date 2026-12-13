/**
 * Évalue la recherche sur le jeu de questions `knowledge/eval/questions.json` :
 * hit@5, recall@5 et MRR pour les vecteurs seuls, le plein texte seul et l'hybride (RRF).
 * Écrit aussi le détail dans `knowledge/eval/results.md`.
 *
 * Usage : npm run eval:rag   (prérequis : npm run rag:index, Ollama démarré)
 */
import { config } from 'dotenv';
config();

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import prisma from '@/config/prisma';
import { env } from '@/config/env';
import { searchKnowledge, type SearchMode } from '@/rag/search';
import {
  average,
  isRelevant,
  scoreQuery,
  type QueryScores,
  type RelevanceRule,
} from '@/rag/eval-metrics';

const K = 5;
const MODES: SearchMode[] = ['vector', 'fulltext', 'hybrid'];
const EVAL_DIR = path.resolve(__dirname, '../../../knowledge/eval');

interface Question {
  id: string;
  type: string;
  question: string;
  relevant: RelevanceRule[];
}

const pct = (v: number) => `${Math.round(v * 100)} %`;

async function main() {
  const { questions } = JSON.parse(
    await readFile(path.join(EVAL_DIR, 'questions.json'), 'utf8'),
  ) as { questions: Question[] };
  const allChunks = await prisma.knowledgeChunk.findMany({
    select: { stationId: true, section: true },
  });
  if (allChunks.length === 0) throw new Error('Base vide : lancer npm run rag:index');

  const scores: Record<SearchMode, QueryScores[]> = { vector: [], fulltext: [], hybrid: [] };
  const rows: string[] = [];

  for (const q of questions) {
    const totalRelevant = allChunks.filter((c) => isRelevant(c, q.relevant)).length;
    const cells: string[] = [];
    for (const mode of MODES) {
      const results = await searchKnowledge(q.question, { mode, limit: K });
      const s = scoreQuery(results, q.relevant, totalRelevant, K);
      scores[mode].push(s);
      cells.push(s.reciprocalRank > 0 ? `#${Math.round(1 / s.reciprocalRank)}` : '✗');
    }
    rows.push(`| ${q.question} | ${q.type} | ${cells.join(' | ')} |`);
  }

  const summary = MODES.map((mode) => {
    const a = average(scores[mode]);
    return `| ${mode} | ${pct(a.hit)} | ${pct(a.recall)} | ${a.reciprocalRank.toFixed(2)} |`;
  });
  const byType = (type: string) =>
    MODES.map((mode) => {
      const subset = scores[mode].filter((_, i) => questions[i]?.type === type);
      return `${mode} ${average(subset).reciprocalRank.toFixed(2)}`;
    }).join(' · ');

  const report = [
    `# Évaluation du RAG (${new Date().toISOString().slice(0, 10)})`,
    '',
    `${questions.length} questions, ${allChunks.length} extraits indexés, embeddings ${env.ragEmbedModel}, k = ${K}.`,
    '',
    `| Méthode | hit@${K} | recall@${K} | MRR |`,
    '| --- | --- | --- | --- |',
    ...summary,
    '',
    `MRR par type de question : paraphrases → ${byType('paraphrase')} ; mots exacts → ${byType('mots exacts')}.`,
    '',
    '## Rang du premier extrait pertinent (✗ = absent des 5 premiers)',
    '',
    '| Question | Type | Vecteurs | Plein texte | Hybride |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');

  await writeFile(path.join(EVAL_DIR, 'results.md'), report);
  console.log(report);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
