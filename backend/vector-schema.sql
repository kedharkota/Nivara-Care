-- Optional PostgreSQL foundation. The current API uses lexical retrieval.
-- Run with a migration owner, not the application account.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS knowledge_chunks (
    id uuid PRIMARY KEY,
    clinic_id text NOT NULL,
    document_id uuid NOT NULL,
    source_title text NOT NULL,
    approved boolean NOT NULL DEFAULT false,
    content text NOT NULL,
    embedding vector(768),
    embedding_model text NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_tenant ON knowledge_chunks(clinic_id);
ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY clinic_isolation ON knowledge_chunks
    USING (clinic_id = current_setting('app.clinic_id', true))
    WITH CHECK (clinic_id = current_setting('app.clinic_id', true));
-- Set app.clinic_id with SET LOCAL inside each authenticated transaction.
-- Embedding dimension and model must match the selected embedding provider.
