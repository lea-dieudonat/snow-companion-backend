# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Base de données locale (PostgreSQL 16 + pgvector, port 5433)
docker compose up -d   # démarre la base (crée aussi snow_companion_test au premier lancement)
docker compose down    # l'arrête ; ajouter -v pour effacer les données

# Development
npm run dev          # Start dev server with hot reload (ts-node-dev)
npm run build        # Compile TypeScript + resolve path aliases (tsc && tsc-alias)
npm start            # Run compiled production server
npm run start:worker # Run only the cron jobs (no HTTP server); dev:worker for hot reload

# Testing (Vitest + Supertest against snow_companion_test DB)
npm test             # Run all tests once
npm run test:watch   # Watch mode
npm run test:coverage # Coverage report

# Linting & Formatting
npm run lint         # Check for lint/format issues
npm run lint:fix     # Auto-fix lint/format issues
npm run format       # Format all source files with Prettier

# Station population
npm run populate:stations    # Fetch French stations from open-piste + enrich with Overpass, insert new ones
npm run migrate:station-ids  # One-time migration: rename 4 station IDs to match open-piste slugs

# Database (Prisma)
make prisma-generate  # Regenerate Prisma Client after schema changes
make prisma-migrate   # Create and apply a new migration
make prisma-studio    # Open Prisma GUI
make prisma-reset     # Reset DB and reapply all migrations
make db-push          # Push schema changes without creating a migration
```

## Architecture

Express + TypeScript backend for a ski companion app. PostgreSQL 16 + pgvector (Docker en local, Neon en prod) via Prisma ORM. La CI utilise la même image `pgvector/pgvector:pg16`.

**Request flow:** `src/index.ts` → `src/app.ts` → `src/routes/*.routes.ts` → `src/controllers/*.controller.ts` → Prisma Client (`src/config/prisma.ts`)

> `src/app.ts` exports the Express app (used by both the server and tests). `src/index.ts` loads dotenv and calls `app.listen()`.

**Domain modules** (each has routes, controller, schema, and types):
- **auth** — register + login; returns JWT; passwords hashed with bcryptjs
- **sessions** — ski session tracking (date, station, tricks, conditions, rating, photos); all routes protected
- **users** — favorite stations management; all routes protected
- **stations** — read-only ski resort data. Populated from open-piste API + Overpass (OSM). Scope: French stations only. Supports filtering by region/price/altitude/level and Haversine-based nearby search
- **agent** — AI chat assistant (Snow Planner); streams SSE; route `POST /api/agent/chat`; protected

**Agent architecture** (`src/services/`):
- `POST /api/agent/chat` : `authenticate` → rate-limit (par minute) → `agentQuota` (quota journalier, 429 JSON avant tout flux SSE) → contrôleur. `agent-quota.service.ts` vérifie et incrémente en une instruction SQL atomique (`INSERT … ON CONFLICT DO UPDATE … WHERE requests < limit`) ; le plafond global est lu avant (peut être dépassé de quelques requêtes sous forte concurrence).
- L'appel Anthropic est annulé (`AbortController`) au timeout et si le client se déconnecte ; le client ne reçoit jamais le message d'erreur brut.
- Prompt caching (`agent-loop.ts`) : repère sur le bloc système (couvre tools + système, ~2 100 tokens) + cache automatique de la fin de conversation. Le cache est propre à chaque modèle : il fonctionne sur Sonnet 4.6 (minimum 1024 tokens), pas sur le seul préfixe avec Haiku 4.5 (minimum 4096). Ne pas mettre de donnée variable (date, heure) dans le prompt système. Chaque appel journalise `cache_lu` / `cache_écrit`.
- `agent.service.ts` — orchestrator: loads user data, manages SSE lifecycle, persists conversation
- `agent-system-prompt.ts` — pure function: builds the system prompt from user/profile/sessions
- `agent-loop.ts` — agentic loop: Anthropic streaming + tool execution (max 5 iterations)
- `src/tools/` — 7 tools (+ `search_knowledge_base` si `RAG_ENABLED`): `get_weather`, `get_slope_conditions`, `get_stations`, `get_station_activities`, `get_user_sessions`, `get_user_favorites`, `compare_stations` → voir [`docs/agent/tools.md`](docs/agent/tools.md)

**Data models** (defined in `prisma/schema.prisma`):
- `User` → has many `Session`, `Trip`, `AgentConversation`; has one `UserProfile`; holds `favoriteStations` as string[] of station IDs
- `Session` → belongs to `User`; tracks one ski outing; `station` (nom saisi) + `stationId` (FK optionnelle vers `Station`, SET NULL)
- `Station` → French ski resort data; has many `Trip`; most fields are nullable (stations from open-piste may have partial data); `openPisteCovered` flags stations not tracked by the open-piste API
- `StationLiveData` → live lift/piste/snow data synced from open-piste API (3x/day); 1-to-1 with Station
- `Trip` → planned trip linking a `User` to a `Station`
- `UserProfile` → rider profile (disciplines, rideStyles, freestyleLevel, snowPreference, etc.)
- `AgentConversation` → persisted chat history (messages as JSON, last 40 kept)
- `AgentUsage` → compteur de requêtes agent par utilisateur et par jour UTC (quota) ; `User.agentDailyQuota` surcharge `AGENT_DAILY_QUOTA` (compte démo : 5, 0 = agent désactivé)

## RAG (base de connaissances des stations)

Local uniquement (`RAG_ENABLED=true`, Ollama sur la machine, `bge-m3` + `qwen3.5:9b`). Code dans `src/rag/`, scripts dans `src/scripts/rag/`, fiches dans `knowledge/stations/*.md` (commitées, à relire : `relu: true`), pages brutes dans `knowledge/raw/` (jamais commitées).

```bash
npm run rag:collect   # pages utiles des sites officiels (robots.txt respecté, 1 req/s)
npm run rag:sheets    # fiches Markdown via le LLM local (--reuse : rendu sans relancer le modèle)
npm run rag:index     # découpage par section ## + vecteurs bge-m3 → table knowledge_chunks
npm run rag:search -- "question"   # compare vecteurs / plein texte / hybride
```

Recherche hybride (`src/rag/search.ts`) : top 20 cosinus (pgvector, index HNSW) + top 20 plein texte (`to_tsquery('french')`, mots reliés par OU, index GIN), fusion RRF k = 60. Tool `search_knowledge_base` enregistré seulement si `RAG_ENABLED`. Les index HNSW/GIN sont créés en SQL dans la migration et déclarés dans `schema.prisma` pour éviter que Prisma les supprime.

## Scheduled jobs (crons)

`src/cron/` : synchro des données live (3x/jour) et découverte hebdomadaire des stations. Chaque job passe par `runExclusive` (`job-lock.ts`), un verrou advisory PostgreSQL : même avec plusieurs instances, un seul exécute le job. `RUN_CRONS` (défaut `true`) décide si le serveur web lance les crons ; mettre `false` sur les instances web quand `npm run start:worker` tourne à part. Au démarrage, la synchro ne se lance que si les données live ont plus de 12 h (`syncLiveDataIfStale`). `src/utils/shutdown.ts` arrête proprement serveur, crons et Prisma sur SIGTERM/SIGINT. Tous les appels externes passent par `fetchWithTimeout` (`src/utils/http.ts`, 10 s par défaut).

## Station Population

Stations françaises uniquement. Sources : open-piste API (slugs + live data) + Overpass/OSM (coordonnées, altitude).

→ Voir [`docs/stations/population.md`](docs/stations/population.md)

## Authentication

JWT-based. The `authenticate` middleware (`src/middlewares/auth.ts`) verifies `Authorization: Bearer <token>` and attaches `userId` to the request as `AuthRequest`. Session and user routes use `router.use(authenticate)` to protect all their endpoints. `userId` always comes from the token, never the request body.

## Validation

Zod schemas in `src/schemas/` validate request bodies and query strings. `CreateSessionSchema` requires `date` as a full ISO 8601 datetime string (e.g. `2026-01-15T10:00:00Z`), not a date-only string.

Bornes (Zod) : `email` trim+lowercase, max 254 ; `name` 1..60 ; `password` 8..72 caractères et 72 octets max (bcrypt) ; session : station 100, conditions 200, notes 2000, tricks 50 x 60 car., photos 10 URLs x 2048 ; trip : name 100, notes 2000 ; agent : 40 messages max, 4000 caractères par message ; `/stations/nearby` : `maxDistance` <= 500 km (défaut 300), `limit` <= 100 (défaut 50), pré-filtre par boîte englobante avant Haversine. Corps JSON limité à 100 kb. Les rate-limiters passent par `createRateLimiter` (`src/middlewares/rateLimit.ts`, réponse 429 `{ error }`). Les tests fixent des limites très hautes dans `vitest.config.ts`.

**Swagger retiré en v1** (`/api/docs`, `swagger-jsdoc`, `swagger-ui-express` supprimés, aucune annotation n'existait) : à regénérer plus tard depuis les schémas Zod.

## Testing

Tests live in `src/test/`. The setup:
- `global-setup.ts` — runs `prisma migrate deploy` on `snow_companion_test` DB once before all tests
- `setup.ts` — deletes all rows from `trips`, `sessions`, `users` after each test (stations are preserved)
- `helpers.ts` — `createTestUser()` utility for registering a user and getting a token
- Test files run **sequentially** (`fileParallelism: false`) to avoid cross-file DB interference

## Path Aliases

Use `@/` for imports from `src/` (e.g., `import prisma from "@/config/prisma"`). Configured in `tsconfig.json`, resolved at runtime via `tsconfig-paths` and at build time via `tsc-alias`.

## Environment

Requires a `.env` file at the project root:
```
PORT=3001
NODE_ENV=development
DATABASE_URL="postgresql://postgres:postgres@localhost:5433/snow_companion"        # docker compose
DATABASE_URL_TEST="postgresql://postgres:postgres@localhost:5433/snow_companion_test"
JWT_SECRET="your-secret"
JWT_EXPIRES_IN="7d"

# Agent IA
ANTHROPIC_API_KEY=sk-ant-...
AGENT_MODEL_SYNTHESIS=claude-sonnet-4-6
AGENT_MODEL_TOOLS=claude-haiku-4-5-20251001
AGENT_MAX_ITERATIONS=5
AGENT_MAX_TOKENS=1024
AGENT_TIMEOUT_MS=30000
AGENT_RATE_LIMIT_WINDOW_MS=60000
AGENT_RATE_LIMIT_MAX=10
AGENT_DAILY_QUOTA=20          # requêtes de chat par utilisateur et par jour UTC
AGENT_GLOBAL_DAILY_QUOTA=200  # plafond tous utilisateurs confondus

# HTTP : CORS_ORIGIN (liste séparée par des virgules, obligatoire en production, défaut dev http://localhost:3000)
CORS_ORIGIN=http://localhost:3000
TRUST_PROXY=0   # nombre de reverse proxys de confiance (0 = désactivé)

# Rate-limit par IP (fenêtre en ms / max) : auth = login+register, stations
AUTH_RATE_LIMIT_WINDOW_MS=900000
AUTH_RATE_LIMIT_MAX=20
STATIONS_RATE_LIMIT_WINDOW_MS=60000
STATIONS_RATE_LIMIT_MAX=120

# Crons : false sur les instances web si un worker dédié tourne
RUN_CRONS=true

# Seed (demo account created outside production or with SEED_DEMO=true)
SEED_DEMO_PASSWORD=...
```

Env vars are validated in `src/config/env.ts` (`parseEnv`): integers are checked, `JWT_SECRET` needs 32+ chars in production.
