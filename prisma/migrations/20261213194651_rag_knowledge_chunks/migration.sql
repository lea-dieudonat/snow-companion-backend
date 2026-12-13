-- Extension pgvector (disponible en local via docker compose, en CI et sur Neon)
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateTable
CREATE TABLE "knowledge_chunks" (
    "id" TEXT NOT NULL,
    "station_id" TEXT,
    "source_path" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sources" TEXT[],
    "embedding" vector(1024),
    "search_text" tsvector,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "knowledge_chunks_station_id_idx" ON "knowledge_chunks"("station_id");

-- AddForeignKey
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "Station"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Index de recherche du RAG (créés à la main : Prisma ne gère pas ces types)
-- HNSW : plus proches voisins approchés, distance cosinus (opérateur <=>)
CREATE INDEX "knowledge_chunks_embedding_idx" ON "knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops);
-- GIN : recherche plein texte en français
CREATE INDEX "knowledge_chunks_search_text_idx" ON "knowledge_chunks" USING gin ("search_text");
