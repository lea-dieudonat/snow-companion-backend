import { z } from 'zod';
import type { AgentTool } from '@/types/agent.types';
import { searchKnowledge } from '@/rag/search';

const InputSchema = z.object({
  query: z.string().trim().min(3).max(300),
  station_ids: z.array(z.string().max(100)).max(10).optional(),
  limit: z.number().int().min(1).max(8).optional(),
});

/**
 * RAG : recherche hybride (sens + mots exacts) dans les fiches rédigées à partir
 * des sites officiels des stations. Enregistré seulement si RAG_ENABLED=true (Ollama requis).
 */
export const searchKnowledgeBaseTool: AgentTool = {
  definition: {
    name: 'search_knowledge_base',
    description:
      'Cherche dans les fiches des stations, rédigées à partir de leurs sites officiels : ' +
      'accueil des chiens, familles et jeunes enfants (label Famille Plus, garderie), ' +
      'activités sans skier, soirées et vie nocturne, réveillon du 31 décembre. ' +
      'Formule la requête comme une question en français (ex. « que faire quand on ne skie pas ? »). ' +
      'Chaque résultat indique sa station, sa section et ses sources : cite les sources dans ta réponse. ' +
      "Ces fiches couvrent peu de stations et peuvent être incomplètes : si aucun résultat ne répond, dis-le, n'invente rien.",
    input_schema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: "La question de l'utilisateur, reformulée si besoin (3 à 300 caractères)",
        },
        station_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Limiter la recherche à ces stations (IDs, ex. "isola-2000")',
        },
        limit: { type: 'number', description: 'Nombre de résultats (défaut 5, max 8)' },
      },
      required: ['query'],
    },
  },

  execute: async (input) => {
    const parsed = InputSchema.safeParse(input);
    if (!parsed.success) return { error: 'Requête invalide pour search_knowledge_base.' };
    const { query, station_ids, limit } = parsed.data;

    try {
      const results = await searchKnowledge(query, {
        limit: limit ?? 5,
        ...(station_ids && { stationIds: station_ids }),
      });
      if (results.length === 0) {
        return { results: [], note: 'Aucune fiche ne correspond à cette question.' };
      }
      return {
        results: results.map((r) => ({
          station_id: r.stationId,
          station: r.title,
          section: r.section,
          content: r.content,
          sources: r.sources,
        })),
        note: 'Fiches rédigées automatiquement depuis les sites officiels : à vérifier avant de partir.',
      };
    } catch {
      // Ollama arrêté, base indisponible... : l'agent continue sans la base de connaissances
      return { error: 'La base de connaissances est indisponible pour le moment.' };
    }
  },
};
