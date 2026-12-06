import { describe, it, expect } from 'vitest';
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { trimHistory } from '@/services/agent-history';

const question = (text: string): MessageParam => ({ role: 'user', content: text });
const reponse = (text: string): MessageParam => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
});
const appelTool = (id: string): MessageParam => ({
  role: 'assistant',
  content: [{ type: 'tool_use', id, name: 'get_weather', input: {} }],
});
const resultatTool = (id: string): MessageParam => ({
  role: 'user',
  content: [{ type: 'tool_result', tool_use_id: id, content: '{}' }],
});

// Tour 1 : sans tool (2 messages) ; tour 2 : avec tool (4 messages)
const conversation: MessageParam[] = [
  question('Salut'),
  reponse('Bonjour !'),
  question('Météo à Tignes ?'),
  appelTool('t1'),
  resultatTool('t1'),
  reponse('Grand soleil.'),
];

describe('trimHistory', () => {
  it("ne change rien quand l'historique tient dans la limite", () => {
    expect(trimHistory(conversation, 20)).toEqual(conversation);
  });

  it("ne commence jamais par un tool_result orphelin (coupe au milieu d'un échange)", () => {
    // slice(-2) = [tool_result, réponse] : commencerait par un tool_result orphelin (erreur 400)
    // slice(-3) = [tool_use, tool_result, réponse] : commencerait par l'assistant
    // Aucun début de tour dans la fenêtre : on n'envoie pas d'historique plutôt qu'un historique invalide
    expect(trimHistory(conversation, 2)).toEqual([]);
    expect(trimHistory(conversation, 3)).toEqual([]);
  });

  it("recule jusqu'au début du tour suivant si la coupe tombe sur une réponse", () => {
    // slice(-5) commence par la réponse 'Bonjour !' : on repart de 'Météo à Tignes ?'
    expect(trimHistory(conversation, 5)).toEqual(conversation.slice(2));
  });

  it('commence toujours par un vrai message utilisateur', () => {
    for (let max = 1; max <= conversation.length; max++) {
      const result = trimHistory(conversation, max);
      if (result.length > 0) {
        expect(result[0]?.role).toBe('user');
        expect(typeof result[0]?.content).toBe('string');
      }
    }
  });

  it('accepte un message utilisateur en blocs de texte (pas seulement une chaîne)', () => {
    const blocs: MessageParam = { role: 'user', content: [{ type: 'text', text: 'Et demain ?' }] };

    expect(trimHistory([reponse('…'), blocs, reponse('Neige.')], 3)).toEqual([
      blocs,
      reponse('Neige.'),
    ]);
  });
});
