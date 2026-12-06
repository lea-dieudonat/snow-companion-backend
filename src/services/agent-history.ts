import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';

/** Vrai message de l'utilisateur (texte), par opposition au message `user` qui transporte des tool_result. */
function isUserTurnStart(message: MessageParam): boolean {
  if (message.role !== 'user') return false;
  if (typeof message.content === 'string') return true;
  return !message.content.some((block) => block.type === 'tool_result');
}

/**
 * Garde au plus `max` messages récents, en coupant à une frontière de tour :
 * l'historique commence toujours par un vrai message de l'utilisateur.
 * Une coupe au milieu d'un échange tool_use / tool_result provoquerait une erreur 400 d'Anthropic.
 */
export function trimHistory(messages: MessageParam[], max: number): MessageParam[] {
  const recent = messages.slice(-max);
  const start = recent.findIndex(isUserTurnStart);
  return start === -1 ? [] : recent.slice(start);
}
