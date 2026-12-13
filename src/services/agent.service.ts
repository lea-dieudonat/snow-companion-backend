import type { Response } from 'express';
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import prisma from '@/config/prisma';
import type { Prisma } from '@prisma/client';
import { env } from '@/config/env';
import { getTools } from '@/tools/index';
import { buildSystemPrompt } from './agent-system-prompt';
import { runAgenticLoop } from './agent-loop';
import { trimHistory } from './agent-history';
import type { AgentMessage } from '@/types/agent.types';

const { user: userDb, userProfile, agentConversation, session } = prisma;

function sendSSE(res: Response, eventType: string, data: unknown): void {
  res.write(`event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function chatAgent(
  userId: string,
  res: Response,
  messages: AgentMessage[],
  conversationId?: string,
): Promise<void> {
  const timeoutMs = env.agentTimeoutMs;
  let responded = false;

  function end(eventType: string, data: unknown): void {
    if (responded) return;
    responded = true;
    sendSSE(res, eventType, data);
    res.end();
  }

  // Un seul signal pour tout couper : timeout, ou client qui ferme la connexion
  const abort = new AbortController();

  const timer = setTimeout(() => {
    end('error', { message: "L'agent n'a pas pu répondre dans les temps. Réessaie." });
    abort.abort(new Error('Agent timeout'));
  }, timeoutMs);

  res.on('close', () => {
    // 'close' est aussi émis après res.end() normal : on n'annule que si la réponse n'est pas terminée
    if (!responded) {
      responded = true;
      clearTimeout(timer);
      abort.abort(new Error('Client disconnected'));
    }
  });

  try {
    const [user, profile, recentSessions, existingConv] = await Promise.all([
      userDb.findUniqueOrThrow({
        where: { id: userId },
        select: { name: true, email: true, favoriteStations: true },
      }),
      userProfile.findUnique({ where: { userId } }),
      session.findMany({
        where: { userId },
        orderBy: { date: 'desc' },
        take: 50,
        select: { station: true, conditions: true, rating: true, tricks: true },
      }),
      conversationId
        ? agentConversation.findUnique({ where: { id: conversationId, userId } })
        : null,
    ]);

    const history: MessageParam[] = existingConv
      ? trimHistory(existingConv.messages as unknown as MessageParam[], 20)
      : [];

    const allMessages: MessageParam[] = [
      ...history,
      ...messages.map((m) => ({ role: m.role, content: m.content }) satisfies MessageParam),
    ];

    const finalMessages = await runAgenticLoop({
      messages: allMessages,
      systemPrompt: buildSystemPrompt(user, profile, recentSessions),
      tools: getTools(),
      maxIterations: env.agentMaxIterations,
      userId,
      signal: abort.signal,
      onText: (token) => sendSSE(res, 'token', { token }),
      onToolCall: (tool, input) => sendSSE(res, 'tool_call', { tool, input }),
    });

    // Conversation introuvable (supprimée, ou id d'un autre compte resté dans le navigateur) :
    // existingConv est null, on en crée une nouvelle au lieu d'échouer sur l'update
    const savedId = await saveConversation(userId, existingConv?.id, finalMessages);

    clearTimeout(timer);
    // La réponse est déjà affichée : même si la sauvegarde a échoué, on termine par 'done'
    end('done', savedId ? { conversationId: savedId } : {});
  } catch (error) {
    clearTimeout(timer);
    // Ne jamais renvoyer le message brut (peut contenir des détails internes ou de l'API)
    console.error('[agent] Erreur:', error);
    end('error', { message: 'Une erreur est survenue. Réessaie dans un instant.' });
  }
}

/** Sauvegarde la conversation ; retourne son id, ou null si l'écriture a échoué. */
async function saveConversation(
  userId: string,
  conversationId: string | undefined,
  messages: MessageParam[],
): Promise<string | null> {
  const data = { messages: trimHistory(messages, 40) as unknown as Prisma.InputJsonValue };

  try {
    const saved = conversationId
      ? await agentConversation.update({ where: { id: conversationId, userId }, data })
      : await agentConversation.create({ data: { userId, ...data } });
    return saved.id;
  } catch (error) {
    // Ne pas transformer une réponse réussie en erreur : on perd seulement l'historique
    console.error('[agent] Sauvegarde de la conversation impossible:', error);
    return null;
  }
}
