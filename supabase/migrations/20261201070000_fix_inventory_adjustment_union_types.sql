CREATE OR REPLACE FUNCTION public.adjust_inventory_lot_stock(
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_user_id TEXT,
  p_item_type TEXT,
  p_item_id TEXT,
  p_batch_id TEXT,
  p_actual DOUBLE PRECISION,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item_name TEXT;
  v_cost DOUBLE PRECISION;
  v_selling DOUBLE PRECISION;
  v_supplier TEXT;
  v_expected DOUBLE PRECISION;
  v_delta DOUBLE PRECISION;
  v_remaining DOUBLE PRECISION;
  v_take DOUBLE PRECISION;
  v_item_branch_id TEXT;
  v_lot inventory_lots%ROWTYPE;
  v_lot_id TEXT;
BEGIN
  IF p_item_type NOT IN ('MEDICATION', 'PRODUCT') OR p_actual IS NULL OR p_actual < 0
    OR p_actual::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Enter a valid stock count.';
  END IF;
  IF NULLIF(BTRIM(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Enter a reason for the stock adjustment.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id AND organization_id = p_organization_id
      AND branch_id = p_branch_id AND active = true
  ) THEN RAISE EXCEPTION 'Active practice staff required to adjust stock.'; END IF;
  SELECT name, cost_price, selling_price, supplier_id, branch_id
    INTO v_item_name, v_cost, v_selling, v_supplier, v_item_branch_id
  FROM (
    SELECT 'PRODUCT'::TEXT AS item_type, id, organization_id, name, cost_price, selling_price, supplier_id, branch_id
    FROM products
    UNION ALL
    SELECT 'MEDICATION'::TEXT AS item_type, id, organization_id, name, cost_price, selling_price, supplier_id, branch_id
    FROM medications
  ) item
  WHERE id = p_item_id AND organization_id = p_organization_id
    AND item_type = p_item_type;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock item not found.'; END IF;
  IF v_item_branch_id <> p_branch_id THEN RAISE EXCEPTION 'Stock item belongs to a different branch.'; END IF;
  IF p_item_type = 'MEDICATION' AND p_batch_id IS NULL THEN RAISE EXCEPTION 'Select a medicine batch.'; END IF;
  IF p_item_type = 'MEDICATION' AND NOT EXISTS (
    SELECT 1 FROM medication_batches
    WHERE id = p_batch_id AND organization_id = p_organization_id AND medication_id = p_item_id
  ) THEN RAISE EXCEPTION 'Medicine batch not found.'; END IF;

  PERFORM 1 FROM inventory_lots
  WHERE organization_id = p_organization_id AND branch_id = p_branch_id
    AND item_type = p_item_type AND item_id = p_item_id
    AND (p_item_type <> 'MEDICATION' OR medication_batch_id = p_batch_id)
  ORDER BY received_at FOR UPDATE;
  SELECT COALESCE(SUM(quantity_remaining), 0) INTO v_expected
  FROM inventory_lots
  WHERE organization_id = p_organization_id AND branch_id = p_branch_id
    AND item_type = p_item_type AND item_id = p_item_id
    AND (p_item_type <> 'MEDICATION' OR medication_batch_id = p_batch_id);
  v_delta := ROUND((p_actual - v_expected)::numeric, 3)::double precision;
  IF v_delta = 0 THEN
    RETURN jsonb_build_object('expected', v_expected, 'actual', p_actual, 'variance', 0);
  END IF;

  IF v_delta > 0 THEN
    v_lot_id := gen_random_uuid()::text;
    INSERT INTO inventory_lots (
      id, organization_id, branch_id, item_type, item_id, medication_batch_id, supplier_id,
      received_at, initial_quantity, quantity_remaining, unit_cost_price, unit_selling_price, created_by_user_id
    ) VALUES (
      v_lot_id, p_organization_id, p_branch_id, p_item_type, p_item_id, p_batch_id, v_supplier,
      now(), v_delta, v_delta, v_cost, v_selling, p_user_id
    );
    INSERT INTO stock_movements (
      id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id,
      quantity, movement_type, related_type, user_id, reason
    ) VALUES (
      gen_random_uuid()::text, p_organization_id, p_branch_id, p_item_type, p_item_id, p_batch_id, v_lot_id,
      v_delta, 'ADJUSTMENT', 'STOCK_TAKE', p_user_id, BTRIM(p_reason)
    );
  ELSE
    v_remaining := -v_delta;
    FOR v_lot IN
      SELECT lot.*
      FROM inventory_lots lot
      LEFT JOIN medication_batches batch ON batch.id = lot.medication_batch_id
      WHERE lot.organization_id = p_organization_id AND lot.item_type = p_item_type
        AND lot.branch_id = p_branch_id AND lot.item_id = p_item_id AND lot.quantity_remaining > 0
        AND (p_item_type <> 'MEDICATION' OR lot.medication_batch_id = p_batch_id)
      ORDER BY
        CASE WHEN p_item_type = 'MEDICATION' THEN batch.expiry_date END ASC NULLS LAST,
        lot.is_opening_balance DESC, lot.received_at ASC, lot.id
      FOR UPDATE OF lot
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_take := LEAST(v_remaining, v_lot.quantity_remaining);
      UPDATE inventory_lots SET quantity_remaining = quantity_remaining - v_take WHERE id = v_lot.id;
      INSERT INTO stock_movements (
        id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id,
        quantity, movement_type, related_type, user_id, reason
      ) VALUES (
        gen_random_uuid()::text, p_organization_id, p_branch_id, p_item_type, p_item_id,
        v_lot.medication_batch_id, v_lot.id, -v_take, 'ADJUSTMENT', 'STOCK_TAKE', p_user_id, BTRIM(p_reason)
      );
      v_remaining := v_remaining - v_take;
    END LOOP;
    IF v_remaining > 0.000001 THEN RAISE EXCEPTION 'Stock lots changed during the adjustment; refresh and try again.'; END IF;
  END IF;

  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id, 'STOCK_ADJUSTMENT',
    CASE WHEN p_item_type = 'MEDICATION' THEN 'MedicationBatch' ELSE 'Product' END,
    COALESCE(p_batch_id, p_item_id),
    jsonb_build_object('name', v_item_name, 'expected', v_expected, 'actual', p_actual, 'variance', v_delta, 'reason', BTRIM(p_reason))::text
  );
  RETURN jsonb_build_object('expected', v_expected, 'actual', p_actual, 'variance', v_delta);
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_inventory_lot_stock(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_inventory_lot_stock(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, TEXT)
  TO service_role;
