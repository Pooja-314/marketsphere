-- AI-ready data model: grounded retrieval with tenant/role scoping, provenance and retention.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type TEXT NOT NULL CHECK (source_type IN ('POLICY','PRODUCT','FAQ','SELLER_GUIDE')),
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  -- access_scope + tenant fields are applied as SQL filters BEFORE similarity ranking.
  access_scope TEXT NOT NULL CHECK (access_scope IN ('PUBLIC','SELLER_ALL','SELLER','STAFF')),
  tenant_seller_id UUID REFERENCES sellers(id),
  source_url TEXT,
  content_hash TEXT NOT NULL,
  embedding_version TEXT NOT NULL,
  retention_until TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id),
  CHECK (access_scope <> 'SELLER' OR tenant_seller_id IS NOT NULL)
);
CREATE INDEX documents_scope_idx ON documents(access_scope, tenant_seller_id) WHERE deleted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index INT NOT NULL CHECK (chunk_index >= 0),
  content TEXT NOT NULL CHECK (length(content) > 0),
  token_count INT NOT NULL CHECK (token_count > 0),
  embedding vector(256) NOT NULL,
  embedding_model TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index)
);
CREATE INDEX document_chunks_embedding_idx ON document_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE product_embeddings (
  product_id UUID PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  embedding vector(256) NOT NULL,
  embedding_model TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX product_embeddings_idx ON product_embeddings USING hnsw (embedding vector_cosine_ops);

CREATE TABLE ai_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New conversation',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_conversations_user_idx ON ai_conversations(user_id, updated_at DESC);

CREATE TABLE ai_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  grounded BOOLEAN NOT NULL DEFAULT false,
  feedback SMALLINT CHECK (feedback IN (-1, 1)),
  correction TEXT,
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_messages_conv_idx ON ai_messages(conversation_id, created_at);

-- Request metadata only: no prompt text, no secrets.
CREATE TABLE ai_requests (
  id BIGSERIAL PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  feature TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  input_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('OK','FALLBACK','ERROR','REFUSED','RATE_LIMITED')),
  error_code TEXT,
  retrieval_hits INT NOT NULL DEFAULT 0,
  cost_micro_usd BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_requests_created_idx ON ai_requests(created_at DESC);
CREATE INDEX ai_requests_corr_idx ON ai_requests(correlation_id);

CREATE TABLE agent_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  user_role TEXT NOT NULL,
  workflow TEXT NOT NULL,
  goal TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PLANNING','GATHERING','AWAITING_APPROVAL','EXECUTING','COMPLETED','FAILED','ESCALATED','REJECTED')),
  checkpoint JSONB NOT NULL DEFAULT '{}'::jsonb,
  iterations INT NOT NULL DEFAULT 0 CHECK (iterations >= 0 AND iterations <= 10),
  prompt_version TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX agent_exec_user_idx ON agent_executions(user_id, created_at DESC);
CREATE INDEX agent_exec_state_idx ON agent_executions(state);

CREATE TABLE agent_tool_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id UUID NOT NULL REFERENCES agent_executions(id) ON DELETE CASCADE,
  step INT NOT NULL,
  tool TEXT NOT NULL,
  args JSONB NOT NULL,
  result JSONB,
  status TEXT NOT NULL CHECK (status IN ('OK','ERROR','DENIED','PROPOSED')),
  latency_ms INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (execution_id, step)
);

CREATE TABLE human_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id UUID NOT NULL REFERENCES agent_executions(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  proposed_args JSONB NOT NULL,
  rationale TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','EXECUTED','FAILED')),
  requested_by UUID NOT NULL REFERENCES users(id),
  decided_by UUID REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  result JSONB,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('SELF_SERVICE','FINANCIAL')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX human_approvals_status_idx ON human_approvals(status, created_at);

CREATE TABLE feature_flags (
  key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL,
  note TEXT,
  updated_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO feature_flags(key, enabled, note) VALUES
 ('ai.assistant', true, 'Customer/support assistant'),
 ('ai.recommendations', true, 'Vector recommendations (falls back to popularity when off)'),
 ('ai.agent', true, 'Return-resolution agent workflow');
