# RAG : base de connaissances des stations

Le Snow Planner répond à des questions que les données structurées ne couvrent pas : « je pars avec mon chien », « ma mère ne skie pas », « un enfant en bas âge », « faire la fête le 31 ». Ces informations existent sur les sites officiels des stations, en texte libre. Le RAG (*retrieval-augmented generation*) les rend consultables par l'agent : il cherche les passages pertinents, puis Claude répond à partir d'eux en citant les sources.

**Local uniquement.** Les modèles tournent sur la machine avec Ollama, qui n'existe pas sur Render : le tool n'est enregistré que si `RAG_ENABLED=true`.

## Vue d'ensemble

```mermaid
flowchart LR
  subgraph Hors_ligne["Préparation (scripts, une fois)"]
    A[Sites officiels<br/>des stations] -->|rag:collect<br/>robots.txt, 1 req/s| B[Pages brutes<br/>knowledge/raw<br/>non commitées]
    B -->|rag:sheets<br/>Qwen3.5 9B local<br/>schéma JSON imposé| C[Faits par page]
    C -->|fusion déterministe<br/>+ relecture humaine| D[Fiches Markdown<br/>knowledge/stations]
    D -->|rag:index<br/>découpage par section<br/>bge-m3| E[(PostgreSQL<br/>knowledge_chunks<br/>vector + tsvector)]
  end
  subgraph En_ligne["Question de l'utilisateur"]
    Q[Question] --> T[tool<br/>search_knowledge_base]
    T -->|embedding bge-m3| V[Top 20 cosinus<br/>index HNSW]
    T -->|to_tsquery french| F[Top 20 plein texte<br/>index GIN]
    V --> R[Fusion RRF<br/>k = 60]
    F --> R
    R -->|5 extraits + sources| L[Claude<br/>réponse sourcée]
  end
  E -.-> V
  E -.-> F
```

## Les étapes et leurs choix

| Étape | Choix | Pourquoi |
| --- | --- | --- |
| Collecte (`src/rag/collect.ts`) | Quelques pages par station, liens classés par thème avec diversité, `robots.txt` respecté, un site qui refuse (403) n'est pas contourné | Les réponses sont dans des pages précises (famille, animaux, soirées). Sans la pénalité par thème, une station donnait 6 pages « famille » et aucune sur le reste |
| Rédaction des fiches (`src/rag/station-facts.ts`) | LLM open source local (Qwen3.5 9B via Ollama), sortie contrainte par un schéma JSON, extraction page par page (*map*) puis fusion par du code (*reduce*) | Données qui ne sortent pas de la machine, coût nul. La fusion déterministe est explicable et testable |
| Garde-fous | Définition de chaque valeur dans le prompt ; éléments de plus de 90 caractères écartés ; une page d'hôtel ou d'événement ne décide pas pour la station | Erreurs réellement observées : verdict « non précisé » faute de définitions, raisonnement du modèle glissé dans une liste, « animaux non acceptés » d'un hôtel généralisé à toute la station |
| Provenance | Chaque fiche garde ses URL sources, sa date, son modèle et `relu: false` tant qu'un humain ne l'a pas relue | C'est grâce aux sources que l'erreur de généralisation a été trouvée en deux minutes |
| Découpage (`src/rag/chunking.ts`) | Une section `##` = un extrait ; au-delà de 1 200 caractères, coupe entre deux lignes avec 2 lignes de recouvrement ; le contexte « Station — Section » est ajouté au texte vectorisé | Les fiches sont déjà structurées par thème. Sans contexte, « - patinoire » ne dit pas de quelle station il s'agit |
| Embeddings | `bge-m3` (1024 dimensions, multilingue) | Corpus en français ; `nomic-embed-text` est surtout anglais et impose des préfixes |
| Stockage | pgvector dans la base PostgreSQL existante, index HNSW (`vector_cosine_ops`) et GIN | Pas de base vectorielle à part : on combine vecteurs, plein texte et filtres SQL (`station_id`) dans une seule requête. Neon propose pgvector |
| Plein texte (`src/rag/store.ts`) | `to_tsquery('french')` avec les mots reliés par OU, classement `ts_rank_cd` | En ET, une question en langage naturel ne trouve presque rien. Les mots sont réduits à des lettres : aucune syntaxe de requête injectable |
| Fusion (`src/rag/search.ts`) | RRF (*Reciprocal Rank Fusion*), k = 60 | Les scores cosinus et `ts_rank` n'ont pas la même échelle : RRF ne compare que les rangs |

## Évaluation

`npm run eval:rag` mesure les trois méthodes sur 15 questions annotées (`knowledge/eval/questions.json`) : des paraphrases, où le sens compte, et des questions à mots exacts. Détail par question dans `knowledge/eval/results.md`.

| Méthode | hit@5 | recall@5 | MRR |
| --- | --- | --- | --- |
| Vecteurs seuls | 100 % | 86 % | 0,87 |
| Plein texte seul | 93 % | 72 % | 0,69 |
| Hybride (RRF) | 93 % | 83 % | 0,82 |

- **hit@5** : la réponse est-elle dans les 5 premiers extraits ? **recall@5** : quelle part des extraits pertinents y est ? **MRR** : 1 / rang du premier extrait pertinent, en moyenne (1 = toujours premier).

**Lecture honnête.** Sur ce corpus, les vecteurs seuls font aussi bien ou mieux que l'hybride :
- Le corpus est petit (46 extraits) et fait de listes courtes : `bge-m3` y trouve presque toujours la bonne section.
- Le plein texte se trompe sur des mots ambigus (« ma mère ne **skie** pas » remonte la « Fiesta du **ski** »), et RRF, qui donne le même poids aux deux listes, fait parfois descendre un bon résultat vectoriel.
- 15 questions ne suffisent pas à départager : une ou deux questions font la différence. Ajuster les réglages sur ce jeu serait du sur-apprentissage.

L'hybride reste le mode par défaut : il protège les recherches de termes exacts (noms propres, labels, codes), où les embeddings sont faibles, et son coût est négligeable. Pistes avant de trancher : un jeu de questions plus grand et rédigé par d'autres personnes, une RRF pondérée, un *reranker*.

## Limites connues

- 9 stations seulement ; Val Thorens et Auron refusent la collecte, Les Gets charge son contenu en JavaScript.
- Aucune page collectée ne parle de l'accueil des chiens à l'échelle de la station : la réponse est « non précisé » partout, ce qui est juste mais peu utile. Il faudra des pages ciblées ou une saisie manuelle.
- Fiches non relues (`relu: false`), données datées de la collecte.

## Commandes

```bash
docker compose up -d                 # PostgreSQL 16 + pgvector
brew services start ollama           # puis : ollama pull bge-m3 && ollama pull qwen3.5:9b
npm run rag:collect                  # pages des sites officiels
npm run rag:sheets                   # fiches (--reuse : rendu sans relancer le modèle)
npm run rag:index                    # extraits + vecteurs dans knowledge_chunks
npm run rag:search -- "ma question"  # compare les trois méthodes
npm run eval:rag                     # hit@5, recall@5, MRR
```
