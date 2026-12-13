import Anthropic from '@anthropic-ai/sdk';
import type {
  MessageParam,
  ToolUseBlock,
  ToolResultBlockParam,
} from '@anthropic-ai/sdk/resources/messages';
import anthropic from '@/config/anthropic';
import { env } from '@/config/env';
import type { AgentTool } from '@/types/agent.types';

interface AgentLoopOptions {
  messages: MessageParam[];
  systemPrompt: string;
  tools: AgentTool[];
  maxIterations: number;
  onText: (token: string) => void;
  onToolCall: (tool: string, input: Record<string, unknown>) => void;
  userId: string;
  /** Annule l'appel Anthropic en cours (timeout ou client déconnecté) */
  signal?: AbortSignal;
}

/** Une ligne par appel : permet de vérifier dans les logs que le cache est bien lu. */
function logUsage(model: string, usage: Anthropic.Usage | undefined): void {
  if (!usage) return;
  console.log(
    `[agent] ${model} entrée=${usage.input_tokens} cache_lu=${usage.cache_read_input_tokens ?? 0} ` +
      `cache_écrit=${usage.cache_creation_input_tokens ?? 0} sortie=${usage.output_tokens}`,
  );
}

export async function runAgenticLoop({
  messages,
  systemPrompt,
  tools,
  maxIterations,
  onText,
  onToolCall,
  userId,
  signal,
}: AgentLoopOptions): Promise<MessageParam[]> {
  const allMessages = [...messages];
  const toolDefinitions = tools.map((t) => t.definition);
  let iteration = 0;
  let toolsUsed = false;

  while (iteration < maxIterations) {
    // Ne démarre pas un nouvel appel facturé si la requête est déjà abandonnée
    signal?.throwIfAborted();
    iteration++;

    const model = toolsUsed ? env.agentModelSynthesis : env.agentModelTools;

    const stream = anthropic.messages.stream(
      {
        model,
        max_tokens: env.agentMaxTokens,
        // Prompt caching. Ordre de rendu : tools -> system -> messages.
        // Ce repère met en cache tools + system ensemble (identiques à chaque itération et
        // entre les messages d'un même utilisateur). Minimum : 1024 tokens sur Sonnet 4.6,
        // 4096 sur Haiku 4.5 (en dessous, rien n'est mis en cache, sans erreur).
        system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }],
        tools: toolDefinitions as Anthropic.Tool[],
        messages: allMessages,
        // Cache automatique de la fin de conversation (le repère avance à chaque tour)
        cache_control: { type: 'ephemeral' },
      },
      // Le signal coupe la connexion vers Anthropic : la génération s'arrête, elle n'est plus facturée
      signal ? { signal } : {},
    );

    stream.on('text', onText);

    const response = await stream.finalMessage();
    logUsage(model, response.usage);

    if (response.stop_reason === 'end_turn') {
      allMessages.push({ role: 'assistant', content: response.content });
      break;
    }

    if (response.stop_reason === 'tool_use') {
      const toolUseBlocks = response.content.filter(
        (b): b is ToolUseBlock => b.type === 'tool_use',
      );

      for (const block of toolUseBlocks) {
        onToolCall(block.name, block.input as Record<string, unknown>);
      }

      signal?.throwIfAborted();

      const toolResults: ToolResultBlockParam[] = await Promise.all(
        toolUseBlocks.map(async (block) => {
          const tool = tools.find((t) => t.definition.name === block.name);
          let result: unknown;

          if (tool) {
            try {
              result = await tool.execute(block.input as Record<string, unknown>, userId);
            } catch (err) {
              result = {
                error: err instanceof Error ? err.message : "Erreur lors de l'exécution du tool.",
              };
            }
          } else {
            result = { error: `Tool "${block.name}" inconnu.` };
          }

          return {
            type: 'tool_result' as const,
            tool_use_id: block.id,
            content: JSON.stringify(result),
          };
        }),
      );

      allMessages.push({ role: 'assistant', content: response.content });
      allMessages.push({ role: 'user', content: toolResults });
      toolsUsed = true;
    } else {
      break;
    }
  }

  return allMessages;
}
