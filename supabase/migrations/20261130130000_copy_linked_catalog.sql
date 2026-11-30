CREATE OR REPLACE FUNCTION public.copy_linked_catalog(
  p_actor_user_id TEXT,
  p_actor_organization_id TEXT,
  p_source_organization_id TEXT,
  p_target_organization_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor public.users%ROWTYPE;
  v_target_user_id TEXT;
  v_target_branch_id TEXT;
  v_supplier RECORD;
  v_target_supplier_id TEXT;
  v_supplier_map JSONB := '{}'::JSONB;
  v_category TEXT;
  v_medication public.medications%ROWTYPE;
  v_products_copied INTEGER := 0;
  v_products_skipped INTEGER := 0;
  v_medicines_copied INTEGER := 0;
  v_medicines_skipped INTEGER := 0;
  v_suppliers_added INTEGER := 0;
  v_categories_added INTEGER := 0;
  v_rows INTEGER := 0;
  v_source_products INTEGER := 0;
BEGIN
  IF p_source_organization_id IS NULL OR p_target_organization_id IS NULL
     OR p_source_organization_id = p_target_organization_id THEN
    RAISE EXCEPTION 'Choose two different practices.';
  END IF;

  SELECT * INTO v_actor
  FROM public.users
  WHERE id = p_actor_user_id
    AND organization_id = p_actor_organization_id
    AND role = 'SUPER_ADMIN'
    AND active = TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active Super Admin access is required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.organizations
    WHERE id = p_source_organization_id AND status = 'ACTIVE'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.organizations
    WHERE id = p_target_organization_id AND status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Both practices must be active.';
  END IF;

  IF p_source_organization_id <> p_actor_organization_id AND NOT EXISTS (
    SELECT 1
    FROM public.linked_practices
    WHERE (owner_user_id = p_actor_user_id
           AND owner_organization_id = p_actor_organization_id
           AND practice_organization_id = p_source_organization_id)
       OR (practice_user_id = p_actor_user_id
           AND practice_organization_id = p_actor_organization_id
           AND owner_organization_id = p_source_organization_id)
  ) THEN
    RAISE EXCEPTION 'You do not have access to the source practice.';
  END IF;

  IF p_target_organization_id <> p_actor_organization_id AND NOT EXISTS (
    SELECT 1
    FROM public.linked_practices
    WHERE (owner_user_id = p_actor_user_id
           AND owner_organization_id = p_actor_organization_id
           AND practice_organization_id = p_target_organization_id)
       OR (practice_user_id = p_actor_user_id
           AND practice_organization_id = p_actor_organization_id
           AND owner_organization_id = p_target_organization_id)
  ) THEN
    RAISE EXCEPTION 'You do not have access to the destination practice.';
  END IF;

  IF p_target_organization_id = p_actor_organization_id THEN
    v_target_user_id := p_actor_user_id;
  ELSE
    SELECT CASE
      WHEN owner_user_id = p_actor_user_id THEN practice_user_id
      ELSE owner_user_id
    END
    INTO v_target_user_id
    FROM public.linked_practices
    WHERE (owner_user_id = p_actor_user_id
           AND owner_organization_id = p_actor_organization_id
           AND practice_organization_id = p_target_organization_id)
       OR (practice_user_id = p_actor_user_id
           AND practice_organization_id = p_actor_organization_id
           AND owner_organization_id = p_target_organization_id)
    LIMIT 1;
  END IF;

  SELECT branch_id INTO v_target_branch_id
  FROM public.users
  WHERE id = v_target_user_id
    AND organization_id = p_target_organization_id
    AND role = 'SUPER_ADMIN'
    AND active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The destination practice admin is not active.';
  END IF;

  FOR v_supplier IN
    SELECT DISTINCT supplier.id, supplier.name, supplier.contact, supplier.phone,
           supplier.email, supplier.address, supplier.notes
    FROM public.suppliers supplier
    WHERE supplier.organization_id = p_source_organization_id
      AND (
        EXISTS (
          SELECT 1 FROM public.products product
          WHERE product.organization_id = p_source_organization_id
            AND product.supplier_id = supplier.id
        )
        OR EXISTS (
          SELECT 1 FROM public.medications medicine
          WHERE medicine.organization_id = p_source_organization_id
            AND medicine.supplier_id = supplier.id
        )
      )
    ORDER BY supplier.id
  LOOP
    SELECT supplier.id INTO v_target_supplier_id
    FROM public.suppliers supplier
    WHERE supplier.organization_id = p_target_organization_id
      AND lower(btrim(supplier.name)) = lower(btrim(v_supplier.name))
    ORDER BY supplier.id
    LIMIT 1;

    IF NOT FOUND THEN
      v_target_supplier_id := gen_random_uuid()::TEXT;
      INSERT INTO public.suppliers (
        id, organization_id, branch_id, name, contact, phone, email, address, notes,
        is_demo, created_at, updated_at
      ) VALUES (
        v_target_supplier_id, p_target_organization_id, v_target_branch_id,
        v_supplier.name, v_supplier.contact, v_supplier.phone, v_supplier.email,
        v_supplier.address, v_supplier.notes, FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      );
      v_suppliers_added := v_suppliers_added + 1;
    END IF;

    v_supplier_map := v_supplier_map || jsonb_build_object(v_supplier.id, v_target_supplier_id);
  END LOOP;

  FOR v_category IN
    SELECT category
    FROM (
      SELECT category FROM public.products WHERE organization_id = p_source_organization_id
      UNION
      SELECT category FROM public.medications WHERE organization_id = p_source_organization_id
    ) categories
    WHERE NULLIF(BTRIM(category), '') IS NOT NULL
    ORDER BY lower(category)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.inventory_categories
      WHERE organization_id = p_target_organization_id
        AND lower(name) = lower(v_category)
    ) THEN
      INSERT INTO public.inventory_categories (id, organization_id, name)
      VALUES (gen_random_uuid()::TEXT, p_target_organization_id, v_category)
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_categories_added := v_categories_added + v_rows;
    END IF;
  END LOOP;

  SELECT COUNT(*) INTO v_source_products
  FROM public.products
  WHERE organization_id = p_source_organization_id;

  INSERT INTO public.products (
    id, organization_id, branch_id, sku, barcode, name, brand, category,
    cost_price, selling_price, reorder_level, supplier_id, active, is_demo,
    created_at, updated_at, print_name, search_tags
  )
  SELECT
    gen_random_uuid()::TEXT, p_target_organization_id, v_target_branch_id,
    product.sku, product.barcode, product.name, product.brand, product.category,
    product.cost_price, product.selling_price, product.reorder_level,
    v_supplier_map ->> product.supplier_id, product.active, FALSE,
    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, product.print_name, product.search_tags
  FROM public.products product
  WHERE product.organization_id = p_source_organization_id
  ON CONFLICT (organization_id, sku) DO NOTHING;

  GET DIAGNOSTICS v_products_copied = ROW_COUNT;
  v_products_skipped := GREATEST(v_source_products - v_products_copied, 0);

  FOR v_medication IN
    SELECT * FROM public.medications
    WHERE organization_id = p_source_organization_id
    ORDER BY lower(name), id
  LOOP
    IF EXISTS (
      SELECT 1
      FROM public.medications existing
      WHERE existing.organization_id = p_target_organization_id
        AND lower(btrim(existing.name)) = lower(btrim(v_medication.name))
        AND lower(btrim(COALESCE(existing.generic_name, ''))) = lower(btrim(COALESCE(v_medication.generic_name, '')))
        AND lower(btrim(COALESCE(existing.manufacturer, ''))) = lower(btrim(COALESCE(v_medication.manufacturer, '')))
        AND lower(btrim(COALESCE(existing.formulation, ''))) = lower(btrim(COALESCE(v_medication.formulation, '')))
        AND lower(btrim(COALESCE(existing.strength, ''))) = lower(btrim(COALESCE(v_medication.strength, '')))
        AND lower(btrim(existing.unit)) = lower(btrim(v_medication.unit))
        AND lower(btrim(COALESCE(existing.pack_size, ''))) = lower(btrim(COALESCE(v_medication.pack_size, '')))
    ) THEN
      v_medicines_skipped := v_medicines_skipped + 1;
    ELSE
      INSERT INTO public.medications (
        id, organization_id, branch_id, name, generic_name, category, manufacturer,
        formulation, strength, unit, pack_size, cost_price, selling_price, reorder_level,
        supplier_id, prescription_required, active, is_demo, created_at, updated_at,
        print_name, search_tags
      ) VALUES (
        gen_random_uuid()::TEXT, p_target_organization_id, v_target_branch_id,
        v_medication.name, v_medication.generic_name, v_medication.category,
        v_medication.manufacturer, v_medication.formulation, v_medication.strength,
        v_medication.unit, v_medication.pack_size, v_medication.cost_price,
        v_medication.selling_price, v_medication.reorder_level,
        v_supplier_map ->> v_medication.supplier_id, v_medication.prescription_required,
        v_medication.active, FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
        v_medication.print_name, v_medication.search_tags
      );
      v_medicines_copied := v_medicines_copied + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'products_copied', v_products_copied,
    'products_skipped', v_products_skipped,
    'medicines_copied', v_medicines_copied,
    'medicines_skipped', v_medicines_skipped,
    'suppliers_added', v_suppliers_added,
    'categories_added', v_categories_added
  );
END;
$$;

REVOKE ALL ON FUNCTION public.copy_linked_catalog(TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.copy_linked_catalog(TEXT, TEXT, TEXT, TEXT)
  TO service_role;
