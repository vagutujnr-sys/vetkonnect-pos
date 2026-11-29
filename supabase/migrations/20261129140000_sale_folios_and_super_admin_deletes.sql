ALTER TABLE sales ADD COLUMN IF NOT EXISTS folio_number TEXT;

CREATE OR REPLACE FUNCTION public.delete_sale_transaction(
  p_sale_id text,
  p_organization_id text,
  p_branch_id text,
  p_user_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale sales%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id
      AND organization_id = p_organization_id
      AND role = 'SUPER_ADMIN'
      AND active = true
  ) THEN
    RAISE EXCEPTION 'Only a Super Admin can delete transactions.';
  END IF;

  SELECT * INTO v_sale FROM sales
    WHERE id = p_sale_id AND organization_id = p_organization_id
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found.'; END IF;

  IF v_sale.status = 'COMPLETED' THEN
    INSERT INTO stock_movements (
      id, organization_id, branch_id, item_type, item_id, batch_id, quantity,
      movement_type, related_type, related_id, user_id, reason
    )
    SELECT gen_random_uuid()::text, p_organization_id, p_branch_id, movement.item_type,
      movement.item_id, movement.batch_id, -movement.quantity,
      'ADJUSTMENT', 'SALE_DELETION', p_sale_id, p_user_id,
      'Deleted transaction ' || v_sale.receipt_number
    FROM stock_movements movement
    WHERE movement.organization_id = p_organization_id
      AND movement.related_type = 'SALE'
      AND movement.related_id = p_sale_id
      AND movement.movement_type = 'SOLD';
  END IF;

  DELETE FROM timeline_events
    WHERE organization_id = p_organization_id
      AND related_type = 'Sale'
      AND related_id = p_sale_id;
  DELETE FROM notifications
    WHERE organization_id = p_organization_id
      AND href = concat('/sales/', p_sale_id);

  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id,
    'DELETE', 'Sale', p_sale_id,
    jsonb_build_object(
      'receiptNumber', v_sale.receipt_number,
      'status', v_sale.status,
      'stockRestored', v_sale.status = 'COMPLETED'
    )::text
  );

  DELETE FROM sales
    WHERE id = p_sale_id AND organization_id = p_organization_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_sale_transaction(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_sale_transaction(text, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.set_sale_folio_number(
  p_sale_id text,
  p_organization_id text,
  p_branch_id text,
  p_user_id text,
  p_folio_number text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_folio_number text := NULLIF(trim(COALESCE(p_folio_number, '')), '');
  v_receipt_number text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id
      AND organization_id = p_organization_id
      AND role = 'SUPER_ADMIN'
      AND active = true
  ) THEN
    RAISE EXCEPTION 'Only a Super Admin can set a Folio number.';
  END IF;
  IF length(v_folio_number) > 40 THEN RAISE EXCEPTION 'Folio numbers must be 40 characters or fewer.'; END IF;

  UPDATE sales
    SET folio_number = v_folio_number, updated_at = now()
    WHERE id = p_sale_id AND organization_id = p_organization_id
    RETURNING receipt_number INTO v_receipt_number;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found.'; END IF;

  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id,
    'SALE_FOLIO_SET', 'Sale', p_sale_id,
    jsonb_build_object('receiptNumber', v_receipt_number, 'folioNumber', v_folio_number)::text
  );
  RETURN v_folio_number;
END;
$$;

REVOKE ALL ON FUNCTION public.set_sale_folio_number(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_sale_folio_number(text, text, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.set_sale_transaction_date(
  p_sale_id text,
  p_organization_id text,
  p_branch_id text,
  p_user_id text,
  p_transaction_date date
)
RETURNS timestamp
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_created_at timestamp;
  v_new_created_at timestamp;
  v_receipt_number text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id
      AND organization_id = p_organization_id
      AND role = 'SUPER_ADMIN'
      AND active = true
  ) THEN
    RAISE EXCEPTION 'Only a Super Admin can change a transaction date.';
  END IF;

  SELECT created_at, receipt_number INTO v_old_created_at, v_receipt_number
    FROM sales
    WHERE id = p_sale_id AND organization_id = p_organization_id
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found.'; END IF;

  v_new_created_at := p_transaction_date + (v_old_created_at::time);
  UPDATE sales
    SET created_at = v_new_created_at, updated_at = now()
    WHERE id = p_sale_id AND organization_id = p_organization_id;

  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id,
    'SALE_DATE_CHANGED', 'Sale', p_sale_id,
    jsonb_build_object(
      'receiptNumber', v_receipt_number,
      'previousDate', v_old_created_at::date,
      'newDate', p_transaction_date,
      'timePreserved', true
    )::text
  );
  RETURN v_new_created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.set_sale_transaction_date(text, text, text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_sale_transaction_date(text, text, text, text, date) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_catalog_product(
  p_product_id text,
  p_organization_id text,
  p_branch_id text,
  p_user_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product products%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id
      AND organization_id = p_organization_id
      AND role = 'SUPER_ADMIN'
      AND active = true
  ) THEN
    RAISE EXCEPTION 'Only a Super Admin can delete products.';
  END IF;

  SELECT * INTO v_product FROM products
    WHERE id = p_product_id AND organization_id = p_organization_id
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found.'; END IF;

  DELETE FROM products
    WHERE id = p_product_id AND organization_id = p_organization_id;

  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id,
    'DELETE', 'Product', p_product_id,
    jsonb_build_object('name', v_product.name, 'sku', v_product.sku)::text
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_catalog_product(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_catalog_product(text, text, text, text) TO service_role;
