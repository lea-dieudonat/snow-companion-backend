/**
 * Rédige une fiche Markdown par station à partir des pages collectées (`rag:collect`),
 * avec un modèle open source local (Ollama) :
 *   1. map : extraction des faits de chaque page, sous un schéma JSON imposé ;
 *   2. reduce : fusion déterministe des faits (règles dans `mergePageFacts`) ;
 *   3. rendu : `knowledge/stations/<id>.md` (commité, relu à la main : passer `relu: true`).
 * Les faits intermédiaires restent dans `knowledge/raw/<id>/facts.json` (non commités).
 *
 * Usage : npm run rag:sheets -- isola-2000   (sans argument : toutes les stations collectées)
 *         npm run rag:sheets -- --reuse      (refait le rendu sans relancer le modèle)
 */
import { config } from 'dotenv';
config();

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import prisma from '@/config/prisma';
import { env } from '@/config/env';
import { generateJson } from '@/rag/ollama';
import {
  buildPageFactsPrompt,
  mergePageFacts,
  PAGE_FACTS_SCHEMA,
  renderStationSheet,
  type PageFacts,
} from '@/rag/station-facts';

const KNOWLEDGE_DIR = path.resolve(__dirname, '../../../knowledge');
const RAW_DIR = path.join(KNOWLEDGE_DIR, 'raw');
const SHEETS_DIR = path.join(KNOWLEDGE_DIR, 'stations');

interface RawPage {
  url: string;
  title: string;
  fetchedAt: string;
  text: string;
}

async function buildSheet(stationId: string, reuseFacts: boolean): Promise<void> {
  const station = await prisma.station.findUnique({
    where: { id: stationId },
    select: { name: true, region: true },
  });
  if (!station) throw new Error('station inconnue en base');

  const factsPath = path.join(RAW_DIR, stationId, 'facts.json');
  const files = (await readdir(path.join(RAW_DIR, stationId)))
    .filter((f) => /^\d+\.json$/.test(f))
    .sort();
  if (files.length === 0) throw new Error('aucune page collectée');

  // --reuse : refait seulement la fusion et le rendu à partir des faits déjà extraits (sans modèle)
  const extracted: { url: string; facts: PageFacts }[] = reuseFacts
    ? (JSON.parse(await readFile(factsPath, 'utf8')) as { url: string; facts: PageFacts }[])
    : [];
  for (const file of reuseFacts ? [] : files) {
    const page = JSON.parse(await readFile(path.join(RAW_DIR, stationId, file), 'utf8')) as RawPage;
    const started = Date.now();
    const facts = await generateJson<PageFacts>(
      buildPageFactsPrompt(station.name, page.title, page.text),
      PAGE_FACTS_SCHEMA,
    );
    console.log(
      `  · ${new URL(page.url).pathname} (${((Date.now() - started) / 1000).toFixed(1)} s)`,
    );
    extracted.push({ url: page.url, facts });
  }

  if (!reuseFacts) await writeFile(factsPath, JSON.stringify(extracted, null, 2));
  const facts = mergePageFacts(extracted);
  const sheet = renderStationSheet({
    id: stationId,
    name: station.name,
    region: station.region,
    facts,
    collectedAt: new Date().toISOString(),
    model: env.ragExtractModel,
  });
  await mkdir(SHEETS_DIR, { recursive: true });
  await writeFile(path.join(SHEETS_DIR, `${stationId}.md`), sheet);
  console.log(`  ✓ chiens=${facts.chiens.verdict} famille_plus=${facts.familleplus.verdict}`);
}

async function main() {
  const reuseFacts = process.argv.includes('--reuse');
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const ids =
    args.length > 0
      ? args
      : (await readdir(RAW_DIR, { withFileTypes: true }))
          .filter((d) => d.isDirectory())
          .map((d) => d.name);

  for (const id of ids) {
    console.log(`→ ${id}`);
    try {
      await buildSheet(id, reuseFacts);
    } catch (err) {
      console.log(`  ✗ ${String(err)}`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
