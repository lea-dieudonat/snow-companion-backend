/**
 * Client minimal pour Ollama (modèles open source en local) : génération JSON contrainte
 * par un schéma, et embeddings. Aucune dépendance : deux appels HTTP.
 */
import { env } from '@/config/env';
import { fetchWithTimeout } from '@/utils/http';

/** Le premier appel charge le modèle en mémoire (plusieurs secondes) : délai large. */
const OLLAMA_TIMEOUT_MS = 180_000;

async function post<T>(route: string, body: unknown, timeoutMs = OLLAMA_TIMEOUT_MS): Promise<T> {
  const res = await fetchWithTimeout(
    `${env.ollamaUrl}${route}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`Ollama ${route} : HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * Demande au modèle une réponse qui respecte un schéma JSON.
 * Ollama contraint le décodage : la sortie est toujours un JSON valide pour ce schéma
 * (ce qui ne garantit pas que son contenu soit juste).
 */
export async function generateJson<T>(
  prompt: string,
  schema: Record<string, unknown>,
  model: string = env.ragExtractModel,
): Promise<T> {
  const data = await post<{ message: { content: string } }>('/api/chat', {
    model,
    stream: false,
    think: false, // pas de raisonnement visible : plus rapide, suffisant pour de l'extraction
    format: schema,
    options: { temperature: 0 },
    messages: [{ role: 'user', content: prompt }],
  });
  return JSON.parse(data.message.content) as T;
}

/** Calcule les vecteurs (embeddings) d'une liste de textes. */
export async function embed(
  texts: string[],
  model: string = env.ragEmbedModel,
): Promise<number[][]> {
  const data = await post<{ embeddings: number[][] }>('/api/embed', { model, input: texts });
  return data.embeddings;
}
