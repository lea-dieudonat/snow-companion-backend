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

    const savedConv = await saveConversation(userId, conversationId, finalMessages);

    clearTimeout(timer);
    end('done', { conversationId: savedConv.id });
  } catch (error) {
    clearTimeout(timer);
    // Ne jamais renvoyer le message brut (peut contenir des détails internes ou de l'API)
    console.error('[agent] Erreur:', error);
    end('error', { message: 'Une erreur est survenue. Réessaie dans un instant.' });
  }
}

async function saveConversation(
  userId: string,
  conversationId: string | undefined,
  messages: MessageParam[],
) {
  const toSave = trimHistory(messages, 40);

  if (conversationId) {
    return agentConversation.update({
      where: { id: conversationId, userId },
      data: { messages: toSave as unknown as Prisma.InputJsonValue },
    });
  }

  return agentConversation.create({
    data: { userId, messages: toSave as unknown as Prisma.InputJsonValue },
  });
}
