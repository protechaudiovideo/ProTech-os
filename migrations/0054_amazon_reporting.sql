CREATE TABLE core.amazon_business_connection (
  id text PRIMARY KEY CHECK (id = 'company'),
  token_sealed text NOT NULL,
  connected_by_id uuid REFERENCES core.users(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);
