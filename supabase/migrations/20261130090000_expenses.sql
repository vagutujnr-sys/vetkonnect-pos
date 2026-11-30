CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  purpose TEXT NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 250),
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by_user_id TEXT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX expenses_branch_date_idx
  ON expenses (organization_id, branch_id, expense_date DESC, created_at DESC);

ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.record_expense(
  p_expense_id TEXT,
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_user_id TEXT,
  p_amount NUMERIC,
  p_purpose TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expense expenses%ROWTYPE;
  v_purpose TEXT := BTRIM(COALESCE(p_purpose, ''));
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id
      AND organization_id = p_organization_id
      AND branch_id = p_branch_id
      AND active = true
      AND role IN ('ADMIN', 'SUPER_ADMIN')
  ) THEN
    RAISE EXCEPTION 'Only an active practice administrator can record expenses.';
  END IF;
  IF p_amount IS NULL OR p_amount < 0.01 OR p_amount > 9999999999.99
    OR p_amount::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Enter an expense amount between 0.01 and 9,999,999,999.99.';
  END IF;
  IF length(v_purpose) NOT BETWEEN 1 AND 250 THEN
    RAISE EXCEPTION 'Describe the expense in 1 to 250 characters.';
  END IF;

  INSERT INTO expenses (
    id, organization_id, branch_id, amount, purpose, created_by_user_id
  ) VALUES (
    p_expense_id, p_organization_id, p_branch_id, p_amount, v_purpose, p_user_id
  ) RETURNING * INTO v_expense;

  INSERT INTO audit_logs (
    id, organization_id, branch_id, user_id, action, entity, entity_id, details
  ) VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id,
    'EXPENSE_RECORDED', 'Expense', p_expense_id,
    jsonb_build_object('amount', p_amount, 'purpose', v_purpose)::text
  );

  RETURN to_jsonb(v_expense);
END;
$$;

REVOKE ALL ON FUNCTION public.record_expense(text, text, text, text, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_expense(text, text, text, text, numeric, text) TO service_role;
