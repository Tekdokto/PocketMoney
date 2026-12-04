-- People are adult identities from Amazon Cognito. The id is the Cognito `sub`.
CREATE TABLE people (
  id text PRIMARY KEY,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX people_email_idx ON people (lower(email));

-- The account record. Purpose Accounts owns creating, editing and deleting it.
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  purpose_type text NOT NULL
    CHECK (purpose_type IN ('kid', 'parent', 'family', 'business', 'housing', 'other')),
  custom_purpose_name text,
  country text,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

-- One row per member of an account, each with exactly one role.
CREATE TABLE memberships (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  person_id text NOT NULL REFERENCES people (id),
  role text NOT NULL CHECK (role IN ('owner', 'sharing_adult', 'viewer', 'child')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, person_id)
);

CREATE INDEX memberships_person_idx ON memberships (person_id);

-- At most one owner per account. The owner row is written in the same
-- transaction as the account, so every account has exactly one.
CREATE UNIQUE INDEX memberships_one_owner_idx ON memberships (account_id) WHERE role = 'owner';

-- The owner row cannot be removed or demoted while its account exists, and no
-- other row can be promoted to owner. Ownership changes only at Kid Account
-- Handover, which replaces this trigger with its own rule.
CREATE FUNCTION memberships_keep_owner() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'owner' AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
      RAISE EXCEPTION 'the owner membership of account % cannot be removed', OLD.account_id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (OLD.role = 'owner') <> (NEW.role = 'owner') THEN
    RAISE EXCEPTION 'the owner of account % cannot change', OLD.account_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER memberships_keep_owner
  BEFORE UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION memberships_keep_owner();
