CREATE TABLE IF NOT EXISTS inventory_lots (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('MEDICATION', 'PRODUCT')),
  item_id TEXT NOT NULL,
  medication_batch_id TEXT,
  supplier_id TEXT,
  received_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  initial_quantity DOUBLE PRECISION NOT NULL CHECK (initial_quantity >= 0),
  quantity_remaining DOUBLE PRECISION NOT NULL CHECK (quantity_remaining >= 0),
  unit_cost_price DOUBLE PRECISION NOT NULL CHECK (unit_cost_price >= 0),
  unit_selling_price DOUBLE PRECISION NOT NULL CHECK (unit_selling_price >= 0),
  is_opening_balance BOOLEAN NOT NULL DEFAULT false,
  created_by_user_id TEXT,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (item_type <> 'MEDICATION' OR medication_batch_id IS NOT NULL OR is_opening_balance),
  CHECK (initial_quantity::text NOT IN ('Infinity', '-Infinity', 'NaN')),
  CHECK (quantity_remaining::text NOT IN ('Infinity', '-Infinity', 'NaN')),
  CHECK (unit_cost_price::text NOT IN ('Infinity', '-Infinity', 'NaN')),
  CHECK (unit_selling_price::text NOT IN ('Infinity', '-Infinity', 'NaN'))
);

CREATE INDEX IF NOT EXISTS inventory_lots_available_idx
  ON inventory_lots (organization_id, branch_id, item_type, item_id, quantity_remaining, received_at);
CREATE INDEX IF NOT EXISTS inventory_lots_batch_idx
  ON inventory_lots (organization_id, branch_id, medication_batch_id, quantity_remaining);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS inventory_lot_id TEXT;
ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS inventory_lot_id TEXT,
  ADD COLUMN IF NOT EXISTS unit_cost_price DOUBLE PRECISION;
ALTER TABLE visit_medications ADD COLUMN IF NOT EXISTS dispensed_unit_cost_price DOUBLE PRECISION;

INSERT INTO inventory_lots (
  id, organization_id, branch_id, item_type, item_id, medication_batch_id, supplier_id,
  received_at, initial_quantity, quantity_remaining, unit_cost_price, unit_selling_price,
  is_opening_balance
)
SELECT
  'OPEN-P-' || p.id,
  p.organization_id,
  p.branch_id,
  'PRODUCT',
  p.id,
  NULL,
  p.supplier_id,
  '1900-01-01'::timestamp,
  GREATEST(COALESCE(SUM(m.quantity), 0), 0),
  GREATEST(COALESCE(SUM(m.quantity), 0), 0),
  p.cost_price,
  p.selling_price,
  true
FROM products p
LEFT JOIN stock_movements m
  ON m.organization_id = p.organization_id
  AND m.item_type = 'PRODUCT'
  AND m.item_id = p.id
  AND m.batch_id IS NULL
GROUP BY p.id
ON CONFLICT (id) DO NOTHING;

INSERT INTO inventory_lots (
  id, organization_id, branch_id, item_type, item_id, medication_batch_id, supplier_id,
  received_at, initial_quantity, quantity_remaining, unit_cost_price, unit_selling_price,
  is_opening_balance
)
SELECT
  'OPEN-M-' || mb.id,
  m.organization_id,
  m.branch_id,
  'MEDICATION',
  m.id,
  mb.id,
  COALESCE(mb.supplier_id, m.supplier_id),
  '1900-01-01'::timestamp,
  GREATEST(COALESCE(SUM(sm.quantity), 0), 0),
  GREATEST(COALESCE(SUM(sm.quantity), 0), 0),
  COALESCE(mb.cost_price, m.cost_price),
  m.selling_price,
  true
FROM medications m
JOIN medication_batches mb
  ON mb.organization_id = m.organization_id
  AND mb.medication_id = m.id
LEFT JOIN stock_movements sm
  ON sm.organization_id = m.organization_id
  AND sm.item_type = 'MEDICATION'
  AND sm.item_id = m.id
  AND sm.batch_id = mb.id
GROUP BY m.id, mb.id
ON CONFLICT (id) DO NOTHING;

INSERT INTO inventory_lots (
  id, organization_id, branch_id, item_type, item_id, medication_batch_id,
  received_at, initial_quantity, quantity_remaining, unit_cost_price, unit_selling_price,
  is_opening_balance
)
SELECT
  'OPEN-M-' || m.id || '-UNBATCHED',
  m.organization_id,
  m.branch_id,
  'MEDICATION',
  m.id,
  NULL,
  '1900-01-01'::timestamp,
  GREATEST(COALESCE(SUM(sm.quantity), 0), 0),
  GREATEST(COALESCE(SUM(sm.quantity), 0), 0),
  m.cost_price,
  m.selling_price,
  true
FROM medications m
LEFT JOIN stock_movements sm
  ON sm.organization_id = m.organization_id
  AND sm.item_type = 'MEDICATION'
  AND sm.item_id = m.id
  AND sm.batch_id IS NULL
GROUP BY m.id
HAVING COALESCE(SUM(sm.quantity), 0) > 0
ON CONFLICT (id) DO NOTHING;

UPDATE sale_items si
SET inventory_lot_id = lot.id
FROM inventory_lots lot
WHERE si.inventory_lot_id IS NULL
  AND si.item_type = lot.item_type
  AND si.item_id = lot.item_id
  AND si.organization_id = lot.organization_id
  AND si.batch_id IS NOT DISTINCT FROM lot.medication_batch_id
  AND lot.is_opening_balance = true;

UPDATE sale_items si
SET unit_cost_price = lot.unit_cost_price
FROM inventory_lots lot
WHERE si.unit_cost_price IS NULL
  AND si.inventory_lot_id = lot.id
  AND si.organization_id = lot.organization_id;

CREATE OR REPLACE FUNCTION public.receive_inventory_lot(
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_user_id TEXT,
  p_item_type TEXT,
  p_item_id TEXT,
  p_quantity DOUBLE PRECISION,
  p_unit_cost_price DOUBLE PRECISION,
  p_unit_selling_price DOUBLE PRECISION,
  p_supplier_id TEXT,
  p_batch_number TEXT,
  p_expiry_date DATE,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lot_id TEXT := gen_random_uuid()::text;
  v_batch_id TEXT;
  v_item_name TEXT;
  v_default_cost DOUBLE PRECISION;
  v_default_selling DOUBLE PRECISION;
  v_default_supplier TEXT;
  v_branch_id TEXT;
BEGIN
  IF p_item_type NOT IN ('MEDICATION', 'PRODUCT') THEN RAISE EXCEPTION 'Choose a valid stock item.'; END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Quantity must be greater than zero.';
  END IF;
  IF p_unit_cost_price IS NULL OR p_unit_cost_price < 0
    OR p_unit_cost_price::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Enter a valid unit cost price.';
  END IF;
  IF p_unit_selling_price IS NULL OR p_unit_selling_price < 0
    OR p_unit_selling_price::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Enter a valid unit selling price.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id AND organization_id = p_organization_id AND branch_id = p_branch_id AND active = true
  ) THEN RAISE EXCEPTION 'Active practice staff required to receive stock.'; END IF;
  IF p_supplier_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM suppliers WHERE id = p_supplier_id AND organization_id = p_organization_id
  ) THEN RAISE EXCEPTION 'Supplier not found.'; END IF;

  IF p_item_type = 'PRODUCT' THEN
    SELECT name, cost_price, selling_price, supplier_id, branch_id
      INTO v_item_name, v_default_cost, v_default_selling, v_default_supplier, v_branch_id
    FROM products
    WHERE id = p_item_id AND organization_id = p_organization_id AND active = true
    FOR UPDATE;
  ELSE
    SELECT name, cost_price, selling_price, supplier_id, branch_id
      INTO v_item_name, v_default_cost, v_default_selling, v_default_supplier, v_branch_id
    FROM medications
    WHERE id = p_item_id AND organization_id = p_organization_id AND active = true
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Medicine not found.'; END IF;
    IF NULLIF(BTRIM(p_batch_number), '') IS NULL OR p_expiry_date IS NULL THEN
      RAISE EXCEPTION 'Enter the medicine batch number and expiry date.';
    END IF;
    SELECT id INTO v_batch_id
    FROM medication_batches
    WHERE organization_id = p_organization_id AND medication_id = p_item_id
      AND batch_number = BTRIM(p_batch_number)
    FOR UPDATE;
    IF FOUND THEN
      IF (SELECT expiry_date::date FROM medication_batches WHERE id = v_batch_id) <> p_expiry_date THEN
        RAISE EXCEPTION 'That medicine batch already exists with a different expiry date.';
      END IF;
    ELSE
      v_batch_id := gen_random_uuid()::text;
      INSERT INTO medication_batches (
        id, organization_id, medication_id, batch_number, expiry_date, supplier_id,
        received_at, cost_price, updated_at
      ) VALUES (
        v_batch_id, p_organization_id, p_item_id, BTRIM(p_batch_number),
        p_expiry_date::timestamp, COALESCE(p_supplier_id, v_default_supplier),
        now(), p_unit_cost_price, now()
      );
    END IF;
  END IF;
  IF v_item_name IS NULL THEN RAISE EXCEPTION 'Stock item not found or inactive.'; END IF;
  IF v_branch_id <> p_branch_id THEN RAISE EXCEPTION 'Stock item belongs to a different branch.'; END IF;

  INSERT INTO inventory_lots (
    id, organization_id, branch_id, item_type, item_id, medication_batch_id, supplier_id,
    received_at, initial_quantity, quantity_remaining, unit_cost_price, unit_selling_price, created_by_user_id
  ) VALUES (
    v_lot_id, p_organization_id, p_branch_id, p_item_type, p_item_id, v_batch_id,
    COALESCE(p_supplier_id, v_default_supplier), now(), p_quantity, p_quantity,
    p_unit_cost_price, p_unit_selling_price, p_user_id
  );
  INSERT INTO stock_movements (
    id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id,
    quantity, movement_type, related_type, user_id, reason
  ) VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_item_type, p_item_id, v_batch_id, v_lot_id,
    p_quantity, 'RECEIVED', 'RECEIPT', p_user_id,
    COALESCE(NULLIF(BTRIM(p_reason), ''), 'Stock received')
  );
  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id, 'STOCK_RECEIVED',
    CASE WHEN p_item_type = 'MEDICATION' THEN 'MedicationLot' ELSE 'ProductLot' END, v_lot_id,
    jsonb_build_object(
      'name', v_item_name, 'quantity', p_quantity, 'unitCostPrice', p_unit_cost_price,
      'unitSellingPrice', p_unit_selling_price, 'batchNumber', p_batch_number
    )::text
  );
  RETURN jsonb_build_object('id', v_lot_id, 'batchId', v_batch_id, 'itemName', v_item_name);
END;
$$;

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
  FROM (SELECT id, organization_id, name, cost_price, selling_price, supplier_id, branch_id FROM products
        WHERE p_item_type = 'PRODUCT'
        UNION ALL
        SELECT id, organization_id, name, cost_price, selling_price, supplier_id, branch_id FROM medications
        WHERE p_item_type = 'MEDICATION') item
  WHERE id = p_item_id AND organization_id = p_organization_id;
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

CREATE OR REPLACE FUNCTION public.consume_medication_lot_stock(
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_user_id TEXT,
  p_medication_id TEXT,
  p_batch_id TEXT,
  p_quantity DOUBLE PRECISION,
  p_related_type TEXT,
  p_related_id TEXT,
  p_reason TEXT
)
RETURNS DOUBLE PRECISION
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch medication_batches%ROWTYPE;
  v_lot inventory_lots%ROWTYPE;
  v_remaining DOUBLE PRECISION := p_quantity;
  v_take DOUBLE PRECISION;
  v_cost_total DOUBLE PRECISION := 0;
BEGIN
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Quantity must be greater than zero.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id AND organization_id = p_organization_id AND branch_id = p_branch_id AND active = true
  ) THEN RAISE EXCEPTION 'Active practice staff required to dispense medicine.'; END IF;
  SELECT * INTO v_batch FROM medication_batches
  WHERE id = p_batch_id AND organization_id = p_organization_id AND medication_id = p_medication_id
  FOR UPDATE;
  IF NOT FOUND OR v_batch.expiry_date::date < CURRENT_DATE THEN RAISE EXCEPTION 'Choose a valid, unexpired medicine batch.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM medications
    WHERE id = p_medication_id AND organization_id = p_organization_id AND branch_id = p_branch_id AND active = true
  ) THEN RAISE EXCEPTION 'Medicine is unavailable in this branch.'; END IF;
  FOR v_lot IN
    SELECT lot.* FROM inventory_lots lot
    WHERE lot.organization_id = p_organization_id AND lot.item_type = 'MEDICATION'
      AND lot.branch_id = p_branch_id AND lot.item_id = p_medication_id AND lot.medication_batch_id = p_batch_id
      AND lot.quantity_remaining > 0
    ORDER BY lot.is_opening_balance DESC, lot.received_at, lot.id
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_remaining, v_lot.quantity_remaining);
    v_cost_total := v_cost_total + v_take * v_lot.unit_cost_price;
    UPDATE inventory_lots SET quantity_remaining = quantity_remaining - v_take WHERE id = v_lot.id;
    INSERT INTO stock_movements (
      id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id,
      quantity, movement_type, related_type, related_id, user_id, reason
    ) VALUES (
      gen_random_uuid()::text, p_organization_id, p_branch_id, 'MEDICATION',
      p_medication_id, p_batch_id, v_lot.id, -v_take, 'DISPENSED',
      p_related_type, p_related_id, p_user_id, p_reason
    );
    v_remaining := v_remaining - v_take;
  END LOOP;
  IF v_remaining > 0.000001 THEN RAISE EXCEPTION 'Not enough medicine remains in this batch.'; END IF;
  RETURN v_cost_total / p_quantity;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_inventory_lot(text, text, text, text, text, double precision, double precision, double precision, text, text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.receive_inventory_lot(text, text, text, text, text, double precision, double precision, double precision, text, text, date, text) TO service_role;
REVOKE ALL ON FUNCTION public.adjust_inventory_lot_stock(text, text, text, text, text, text, double precision, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adjust_inventory_lot_stock(text, text, text, text, text, text, double precision, text) TO service_role;
REVOKE ALL ON FUNCTION public.consume_medication_lot_stock(text, text, text, text, text, double precision, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_medication_lot_stock(text, text, text, text, text, double precision, text, text, text) TO service_role;

DROP FUNCTION IF EXISTS public.create_sale(text, text, text, text, text, text, text, text, jsonb, text, double precision, text, text, text, text);

CREATE OR REPLACE FUNCTION public.create_sale(
  p_sale_id TEXT,
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_staff_id TEXT,
  p_veterinarian_id TEXT,
  p_patient_id TEXT,
  p_owner_id TEXT,
  p_visit_id TEXT,
  p_lines JSONB,
  p_method TEXT,
  p_received DOUBLE PRECISION,
  p_reference TEXT,
  p_notes TEXT,
  p_timeline_title TEXT,
  p_timeline_summary TEXT,
  p_expected_total DOUBLE PRECISION DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_line RECORD;
  v_lot inventory_lots%ROWTYPE;
  v_settings clinic_settings%ROWTYPE;
  v_payment_method payment_methods%ROWTYPE;
  v_sale sales%ROWTYPE;
  v_seq INTEGER;
  v_receipt TEXT;
  v_subtotal DOUBLE PRECISION := 0;
  v_tax DOUBLE PRECISION := 0;
  v_total DOUBLE PRECISION := 0;
  v_received DOUBLE PRECISION := 0;
  v_change DOUBLE PRECISION := 0;
  v_patient_name TEXT := 'Walk-in';
  v_service_count DOUBLE PRECISION := 0;
  v_item_count DOUBLE PRECISION := 0;
  v_remaining DOUBLE PRECISION;
  v_take DOUBLE PRECISION;
  v_unit_price DOUBLE PRECISION;
  v_line_name TEXT;
  v_item_active BOOLEAN;
  v_item_taxable BOOLEAN;
  v_batch_number TEXT;
BEGIN
  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id AND organization_id = p_organization_id;
  IF FOUND THEN RETURN to_jsonb(v_sale); END IF;
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Add at least one item.';
  END IF;
  SELECT * INTO v_payment_method FROM payment_methods
  WHERE name = p_method AND active = true AND (organization_id = p_organization_id OR organization_id IS NULL)
  ORDER BY organization_id NULLS LAST LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a payment method.'; END IF;
  SELECT * INTO v_settings FROM clinic_settings WHERE organization_id = p_organization_id LIMIT 1;

  v_seq := public.next_sequence(p_organization_id, 'RECEIPT');
  v_receipt := 'R' || to_char(CURRENT_DATE, 'YYYYMMDD') || '-' || lpad(v_seq::text, 4, '0');
  INSERT INTO sales (
    id, organization_id, branch_id, receipt_number, patient_id, owner_id, visit_id,
    staff_id, veterinarian_id, status, subtotal, total, notes, created_at, updated_at
  ) VALUES (
    p_sale_id, p_organization_id, p_branch_id, v_receipt, p_patient_id, p_owner_id, p_visit_id,
    p_staff_id, p_veterinarian_id, 'COMPLETED', 0, 0, p_notes, now(), now()
  ) RETURNING * INTO v_sale;

  FOR v_line IN
    SELECT * FROM jsonb_to_recordset(p_lines) AS line(
      item_type TEXT, item_id TEXT, batch_id TEXT, inventory_lot_id TEXT, name TEXT,
      quantity DOUBLE PRECISION, unit_price DOUBLE PRECISION, unit_cost_price DOUBLE PRECISION,
      use_lot_price BOOLEAN, skip_stock BOOLEAN
    )
  LOOP
    IF v_line.quantity IS NULL OR v_line.quantity <= 0
      OR v_line.quantity::text IN ('Infinity', '-Infinity', 'NaN') THEN
      RAISE EXCEPTION 'Quantity must be greater than zero.';
    END IF;
    IF v_line.item_type NOT IN ('SERVICE', 'MEDICATION', 'PRODUCT', 'CUSTOM') THEN
      RAISE EXCEPTION 'Choose a valid sale item.';
    END IF;
    v_item_count := v_item_count + v_line.quantity;
    IF v_line.item_type IN ('SERVICE', 'CUSTOM') THEN v_service_count := v_service_count + v_line.quantity; END IF;

    IF v_line.item_type IN ('SERVICE', 'CUSTOM') OR COALESCE(v_line.skip_stock, false) THEN
      IF v_line.unit_price IS NULL OR v_line.unit_price < 0
        OR v_line.unit_price::text IN ('Infinity', '-Infinity', 'NaN') THEN
        RAISE EXCEPTION 'Sale items must have a valid price.';
      END IF;
      IF v_line.item_type = 'SERVICE' THEN
        SELECT active, taxable INTO v_item_active, v_item_taxable FROM services
        WHERE id = v_line.item_id AND organization_id = p_organization_id AND branch_id = p_branch_id;
        IF NOT FOUND OR NOT v_item_active THEN RAISE EXCEPTION 'A service is no longer available.'; END IF;
        IF v_item_taxable THEN v_tax := v_tax + v_line.unit_price * v_line.quantity * COALESCE(v_settings.tax_rate, 0); END IF;
      ELSIF v_line.item_type = 'PRODUCT' THEN
        SELECT active INTO v_item_active FROM products
        WHERE id = v_line.item_id AND organization_id = p_organization_id AND branch_id = p_branch_id;
        IF NOT FOUND OR NOT v_item_active THEN RAISE EXCEPTION 'A product is no longer available.'; END IF;
      ELSIF v_line.item_type = 'MEDICATION' THEN
        SELECT active INTO v_item_active FROM medications
        WHERE id = v_line.item_id AND organization_id = p_organization_id AND branch_id = p_branch_id;
        IF NOT FOUND OR NOT v_item_active THEN RAISE EXCEPTION 'A medicine is no longer available.'; END IF;
      END IF;

      INSERT INTO sale_items (
        id, organization_id, sale_id, item_type, item_id, batch_id, inventory_lot_id,
        name, quantity, unit_price, unit_cost_price, line_total
      ) VALUES (
        gen_random_uuid()::text, p_organization_id, p_sale_id, v_line.item_type, NULLIF(v_line.item_id, ''),
        v_line.batch_id, v_line.inventory_lot_id, v_line.name, v_line.quantity,
        ROUND(v_line.unit_price::numeric, 2)::double precision, v_line.unit_cost_price,
        ROUND((v_line.unit_price * v_line.quantity)::numeric, 2)::double precision
      );
      v_subtotal := v_subtotal + ROUND((v_line.unit_price * v_line.quantity)::numeric, 2)::double precision;
      IF v_line.item_type IN ('MEDICATION', 'PRODUCT') AND COALESCE(v_line.skip_stock, false) THEN
        SELECT active INTO v_item_active
        FROM (SELECT id, organization_id, branch_id, active FROM products
              UNION ALL
              SELECT id, organization_id, branch_id, active FROM medications) item
        WHERE id = v_line.item_id AND organization_id = p_organization_id AND branch_id = p_branch_id;
        IF NOT FOUND OR NOT v_item_active THEN RAISE EXCEPTION 'A stock item is no longer available.'; END IF;
      END IF;
    ELSE
      IF v_line.item_type = 'PRODUCT' THEN
        SELECT active INTO v_item_active FROM products
        WHERE id = v_line.item_id AND organization_id = p_organization_id AND branch_id = p_branch_id;
      ELSE
        SELECT active INTO v_item_active FROM medications
        WHERE id = v_line.item_id AND organization_id = p_organization_id AND branch_id = p_branch_id;
      END IF;
      IF NOT FOUND OR NOT v_item_active THEN RAISE EXCEPTION 'A stock item is no longer available.'; END IF;
      v_remaining := v_line.quantity;
      FOR v_lot IN
        SELECT lot.*
        FROM inventory_lots lot
        LEFT JOIN medication_batches batch ON batch.id = lot.medication_batch_id
        WHERE lot.organization_id = p_organization_id
          AND lot.branch_id = p_branch_id
          AND lot.item_type = v_line.item_type
          AND lot.item_id = v_line.item_id
          AND lot.quantity_remaining > 0
          AND (v_line.item_type <> 'MEDICATION' OR batch.expiry_date::date >= CURRENT_DATE)
          AND (v_line.batch_id IS NULL OR lot.medication_batch_id = v_line.batch_id)
        ORDER BY
          CASE WHEN v_line.item_type = 'MEDICATION' THEN batch.expiry_date END ASC NULLS LAST,
          lot.is_opening_balance DESC, lot.received_at ASC, lot.id
        FOR UPDATE OF lot
      LOOP
        EXIT WHEN v_remaining <= 0;
        v_take := LEAST(v_remaining, v_lot.quantity_remaining);
        v_unit_price := CASE
          WHEN COALESCE(v_line.use_lot_price, false) THEN v_lot.unit_selling_price
          ELSE COALESCE(v_line.unit_price, v_lot.unit_selling_price)
        END;
        IF v_unit_price IS NULL OR v_unit_price < 0
          OR v_unit_price::text IN ('Infinity', '-Infinity', 'NaN') THEN
          RAISE EXCEPTION 'A stock lot has an invalid selling price. Correct the lot before selling.';
        END IF;
        v_line_name := COALESCE(NULLIF(v_line.name, ''), v_lot.item_id);
        v_batch_number := NULL;
        IF v_line.item_type = 'MEDICATION' THEN
          SELECT batch_number INTO v_batch_number FROM medication_batches WHERE id = v_lot.medication_batch_id;
          IF v_batch_number IS NOT NULL AND position(v_batch_number IN v_line_name) = 0 THEN
            v_line_name := v_line_name || ' · ' || v_batch_number;
          END IF;
        END IF;
        UPDATE inventory_lots
          SET quantity_remaining = quantity_remaining - v_take
          WHERE id = v_lot.id AND quantity_remaining >= v_take;
        IF NOT FOUND THEN RAISE EXCEPTION 'Stock changed during checkout. Refresh and try again.'; END IF;
        INSERT INTO sale_items (
          id, organization_id, sale_id, item_type, item_id, batch_id, inventory_lot_id,
          name, quantity, unit_price, unit_cost_price, line_total
        ) VALUES (
          gen_random_uuid()::text, p_organization_id, p_sale_id, v_line.item_type, v_line.item_id,
          v_lot.medication_batch_id, v_lot.id, v_line_name, v_take,
          ROUND(v_unit_price::numeric, 2)::double precision, v_lot.unit_cost_price,
          ROUND((v_unit_price * v_take)::numeric, 2)::double precision
        );
        INSERT INTO stock_movements (
          id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id,
          quantity, movement_type, related_type, related_id, user_id, reason
        ) VALUES (
          gen_random_uuid()::text, p_organization_id, p_branch_id, v_line.item_type, v_line.item_id,
          v_lot.medication_batch_id, v_lot.id, -v_take, 'SOLD', 'SALE', p_sale_id, p_staff_id, v_receipt
        );
        v_subtotal := v_subtotal + ROUND((v_unit_price * v_take)::numeric, 2)::double precision;
        v_remaining := v_remaining - v_take;
      END LOOP;
      IF v_remaining > 0.000001 THEN
        RAISE EXCEPTION 'Not enough unexpired stock for %. Refresh the cart and try again.', COALESCE(v_line.name, 'item');
      END IF;
    END IF;
  END LOOP;

  v_subtotal := ROUND(v_subtotal::numeric, 2)::double precision;
  v_tax := ROUND(v_tax::numeric, 2)::double precision;
  v_total := ROUND((v_subtotal + v_tax)::numeric, 2)::double precision;
  IF p_expected_total IS NOT NULL AND ROUND(p_expected_total::numeric, 2)::double precision <> v_total THEN
    RAISE EXCEPTION 'Stock prices or availability changed. Review the cart total and try again.';
  END IF;
  v_received := CASE WHEN p_method = 'Cash'
    THEN ROUND(COALESCE(p_received, 0)::numeric, 2)::double precision ELSE v_total END;
  IF p_method = 'Cash' AND COALESCE(p_received, 0)::text IN ('Infinity', '-Infinity', 'NaN') THEN
    RAISE EXCEPTION 'Enter a valid amount received.';
  END IF;
  IF p_method = 'Cash' AND v_received + 0.001 < v_total THEN
    RAISE EXCEPTION 'Amount received is less than the updated total.';
  END IF;
  v_change := CASE WHEN p_method = 'Cash'
    THEN ROUND((v_received - v_total)::numeric, 2)::double precision ELSE 0 END;
  UPDATE sales SET subtotal = v_subtotal, total = v_total, updated_at = now()
  WHERE id = p_sale_id AND organization_id = p_organization_id
  RETURNING * INTO v_sale;
  INSERT INTO payments (id, organization_id, sale_id, method, amount, received, change_given, reference)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_sale_id, p_method, v_total, v_received,
    v_change, NULLIF(TRIM(p_reference), '')
  );
  IF p_patient_id IS NOT NULL THEN
    SELECT name INTO v_patient_name FROM patients WHERE id = p_patient_id AND organization_id = p_organization_id;
    INSERT INTO timeline_events (
      id, organization_id, patient_id, visit_id, event_type, title, summary, occurred_at,
      veterinarian_id, related_type, related_id
    ) VALUES (
      gen_random_uuid()::text, p_organization_id, p_patient_id, p_visit_id,
      CASE WHEN p_visit_id IS NULL THEN 'SALE' ELSE 'VISIT' END,
      COALESCE(NULLIF(p_timeline_title, ''), CASE WHEN p_visit_id IS NULL THEN 'Sale' ELSE 'Consultation' END),
      COALESCE(NULLIF(p_timeline_summary, ''), v_receipt), now(),
      p_veterinarian_id, 'Sale', p_sale_id
    );
  END IF;
  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_staff_id, 'SALE', 'Sale', p_sale_id,
    jsonb_build_object('receiptNumber', v_receipt, 'total', v_total, 'method', p_method)::text
  );
  INSERT INTO notifications (id, organization_id, branch_id, user_id, title, body, href)
  SELECT gen_random_uuid()::text, p_organization_id, p_branch_id, u.id, 'Completed',
    v_patient_name || ' (' || COALESCE(NULLIF(v_service_count, 0), v_item_count)::text || ') - ' ||
      COALESCE(v_settings.currency_symbol, '$') || to_char(v_total, 'FM999999999990.00'),
    '/sales/' || p_sale_id
  FROM users u
  WHERE u.organization_id = p_organization_id AND u.branch_id = p_branch_id
    AND u.active = true AND u.role IN ('ADMIN', 'SUPER_ADMIN') AND u.id <> p_staff_id;
  IF p_visit_id IS NOT NULL THEN
    UPDATE visits SET status = 'COMPLETED', step = 'COMPLETE', veterinarian_id = p_veterinarian_id, updated_at = now()
    WHERE id = p_visit_id AND organization_id = p_organization_id AND status = 'DRAFT';
    IF NOT FOUND THEN RAISE EXCEPTION 'This visit is already complete.'; END IF;
  END IF;
  RETURN to_jsonb(v_sale);
END;
$$;

REVOKE ALL ON FUNCTION public.create_sale(text, text, text, text, text, text, text, text, jsonb, text, double precision, text, text, text, text, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_sale(text, text, text, text, text, text, text, text, jsonb, text, double precision, text, text, text, text, double precision) TO service_role;

CREATE OR REPLACE FUNCTION public.refund_sale(
  p_sale_id TEXT,
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_user_id TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale sales%ROWTYPE;
  v_movement RECORD;
  v_lot_id TEXT;
BEGIN
  IF TRIM(COALESCE(p_reason, '')) = '' THEN RAISE EXCEPTION 'A reason is required to refund.'; END IF;
  SELECT * INTO v_sale FROM sales
  WHERE id = p_sale_id AND organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found.'; END IF;
  IF v_sale.status = 'REFUNDED' THEN RAISE EXCEPTION 'This sale is already refunded.'; END IF;
  UPDATE sales SET status = 'REFUNDED', updated_at = now()
  WHERE id = p_sale_id AND organization_id = p_organization_id;

  FOR v_movement IN
    SELECT sm.*,
      COALESCE(sm.inventory_lot_id, (
        SELECT si.inventory_lot_id FROM sale_items si
        WHERE si.organization_id = sm.organization_id AND si.sale_id = p_sale_id
          AND si.item_type = sm.item_type AND si.item_id = sm.item_id
          AND si.batch_id IS NOT DISTINCT FROM sm.batch_id
          AND si.inventory_lot_id IS NOT NULL
        ORDER BY si.id LIMIT 1
      )) AS resolved_lot_id
    FROM stock_movements sm
    WHERE sm.organization_id = p_organization_id AND sm.related_type = 'SALE'
      AND sm.related_id = p_sale_id AND sm.movement_type = 'SOLD'
    FOR UPDATE
  LOOP
    v_lot_id := v_movement.resolved_lot_id;
    IF v_lot_id IS NOT NULL THEN
      UPDATE inventory_lots SET quantity_remaining = quantity_remaining - v_movement.quantity
      WHERE id = v_lot_id AND organization_id = p_organization_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'The stock lot for this sale could not be restored.'; END IF;
    END IF;
    INSERT INTO stock_movements (
      id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id,
      quantity, movement_type, related_type, related_id, user_id, reason
    ) VALUES (
      gen_random_uuid()::text, p_organization_id, p_branch_id, v_movement.item_type, v_movement.item_id,
      v_movement.batch_id, v_lot_id, -v_movement.quantity, 'REFUND', 'SALE', p_sale_id, p_user_id, TRIM(p_reason)
    );
  END LOOP;

  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id, 'REFUND', 'Sale', p_sale_id,
    jsonb_build_object('receiptNumber', v_sale.receipt_number, 'reason', TRIM(p_reason))::text
  );
  RETURN to_jsonb(v_sale);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_sale_transaction(
  p_sale_id TEXT,
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_user_id TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale sales%ROWTYPE;
  v_movement RECORD;
  v_lot_id TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users
    WHERE id = p_user_id AND organization_id = p_organization_id
      AND role = 'SUPER_ADMIN' AND active = true
  ) THEN RAISE EXCEPTION 'Only a Super Admin can delete transactions.'; END IF;
  SELECT * INTO v_sale FROM sales
  WHERE id = p_sale_id AND organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found.'; END IF;

  IF v_sale.status = 'COMPLETED' THEN
    FOR v_movement IN
      SELECT sm.*,
        COALESCE(sm.inventory_lot_id, (
          SELECT si.inventory_lot_id FROM sale_items si
          WHERE si.organization_id = sm.organization_id AND si.sale_id = p_sale_id
            AND si.item_type = sm.item_type AND si.item_id = sm.item_id
            AND si.batch_id IS NOT DISTINCT FROM sm.batch_id
            AND si.inventory_lot_id IS NOT NULL
          ORDER BY si.id LIMIT 1
        )) AS resolved_lot_id
      FROM stock_movements sm
      WHERE sm.organization_id = p_organization_id AND sm.related_type = 'SALE'
        AND sm.related_id = p_sale_id AND sm.movement_type = 'SOLD'
      FOR UPDATE
    LOOP
      v_lot_id := v_movement.resolved_lot_id;
      IF v_lot_id IS NOT NULL THEN
        UPDATE inventory_lots SET quantity_remaining = quantity_remaining - v_movement.quantity
        WHERE id = v_lot_id AND organization_id = p_organization_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'The stock lot for this sale could not be restored.'; END IF;
      END IF;
      INSERT INTO stock_movements (
        id, organization_id, branch_id, item_type, item_id, batch_id, inventory_lot_id, quantity,
        movement_type, related_type, related_id, user_id, reason
      ) VALUES (
        gen_random_uuid()::text, p_organization_id, p_branch_id, v_movement.item_type, v_movement.item_id,
        v_movement.batch_id, v_lot_id, -v_movement.quantity, 'ADJUSTMENT', 'SALE_DELETION',
        p_sale_id, p_user_id, 'Deleted transaction ' || v_sale.receipt_number
      );
    END LOOP;
  END IF;

  DELETE FROM timeline_events
  WHERE organization_id = p_organization_id AND related_type = 'Sale' AND related_id = p_sale_id;
  DELETE FROM notifications
  WHERE organization_id = p_organization_id AND href = concat('/sales/', p_sale_id);
  INSERT INTO audit_logs (id, organization_id, branch_id, user_id, action, entity, entity_id, details)
  VALUES (
    gen_random_uuid()::text, p_organization_id, p_branch_id, p_user_id, 'DELETE', 'Sale', p_sale_id,
    jsonb_build_object(
      'receiptNumber', v_sale.receipt_number,
      'status', v_sale.status,
      'stockRestored', v_sale.status = 'COMPLETED'
    )::text
  );
  DELETE FROM sales WHERE id = p_sale_id AND organization_id = p_organization_id;
END;
$$;

REVOKE ALL ON FUNCTION public.refund_sale(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.refund_sale(text, text, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.delete_sale_transaction(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_sale_transaction(text, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.remove_demo_data(p_organization_id TEXT, p_branch_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_patient_ids TEXT[];
  v_visit_ids TEXT[];
  v_sale_ids TEXT[];
  v_prescription_ids TEXT[];
  v_medication_ids TEXT[];
  v_product_ids TEXT[];
  v_service_ids TEXT[];
BEGIN
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_patient_ids
  FROM patients WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_visit_ids
  FROM visits WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_sale_ids
  FROM sales WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_prescription_ids
  FROM prescriptions WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_medication_ids
  FROM medications WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_product_ids
  FROM products WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  SELECT COALESCE(array_agg(id), ARRAY[]::text[]) INTO v_service_ids
  FROM services WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;

  DELETE FROM payments WHERE organization_id = p_organization_id AND sale_id = ANY(v_sale_ids);
  DELETE FROM sale_items WHERE organization_id = p_organization_id AND sale_id = ANY(v_sale_ids);
  DELETE FROM sales WHERE id = ANY(v_sale_ids);
  DELETE FROM prescription_items WHERE organization_id = p_organization_id AND prescription_id = ANY(v_prescription_ids);
  DELETE FROM prescriptions WHERE id = ANY(v_prescription_ids);
  DELETE FROM vaccinations
  WHERE organization_id = p_organization_id
    AND (is_demo = true OR patient_id = ANY(v_patient_ids) OR visit_id = ANY(v_visit_ids));
  DELETE FROM timeline_events
  WHERE organization_id = p_organization_id AND (patient_id = ANY(v_patient_ids) OR visit_id = ANY(v_visit_ids));
  DELETE FROM diagnoses
  WHERE organization_id = p_organization_id AND (patient_id = ANY(v_patient_ids) OR visit_id = ANY(v_visit_ids));
  DELETE FROM visit_medications WHERE organization_id = p_organization_id AND visit_id = ANY(v_visit_ids);
  DELETE FROM visit_services WHERE organization_id = p_organization_id AND visit_id = ANY(v_visit_ids);
  DELETE FROM visits WHERE id = ANY(v_visit_ids);
  DELETE FROM stock_movements
  WHERE organization_id = p_organization_id
    AND ((item_type = 'MEDICATION' AND item_id = ANY(v_medication_ids))
      OR (item_type = 'PRODUCT' AND item_id = ANY(v_product_ids))
      OR (related_type = 'SALE' AND related_id = ANY(v_sale_ids)));
  DELETE FROM inventory_lots
  WHERE organization_id = p_organization_id
    AND ((item_type = 'MEDICATION' AND item_id = ANY(v_medication_ids))
      OR (item_type = 'PRODUCT' AND item_id = ANY(v_product_ids)));
  DELETE FROM service_suggestions WHERE organization_id = p_organization_id AND service_id = ANY(v_service_ids);
  DELETE FROM medication_batches
  WHERE organization_id = p_organization_id AND (is_demo = true OR medication_id = ANY(v_medication_ids));
  DELETE FROM medications WHERE id = ANY(v_medication_ids);
  DELETE FROM products WHERE id = ANY(v_product_ids);
  DELETE FROM services WHERE id = ANY(v_service_ids);
  DELETE FROM patients WHERE id = ANY(v_patient_ids);
  DELETE FROM owners
  WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
  DELETE FROM suppliers
  WHERE organization_id = p_organization_id AND branch_id = p_branch_id AND is_demo = true;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_demo_data(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_demo_data(text, text) TO service_role;
