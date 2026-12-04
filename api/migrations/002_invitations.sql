-- An owner's invitation for an adult to join an account. The emailed link
-- carries a random token; only its SHA-256 hash is stored.
CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('sharing_adult', 'viewer')),
  token_hash text NOT NULL UNIQUE,
  sender_id text NOT NULL REFERENCES people (id),
  sent_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
  accepted_by text REFERENCES people (id),
  accepted_at timestamptz
);

CREATE INDEX invitations_account_idx ON invitations (account_id);
