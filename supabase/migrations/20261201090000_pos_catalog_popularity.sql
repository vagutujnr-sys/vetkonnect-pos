CREATE TABLE IF NOT EXISTS public.pos_catalog_search_selections (
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('SERVICE', 'MEDICATION', 'PRODUCT')),
  item_id TEXT NOT NULL,
  period_date DATE NOT NULL,
  selection_count BIGINT NOT NULL DEFAULT 0 CHECK (selection_count >= 0),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, branch_id, item_type, item_id, period_date)
);

CREATE INDEX IF NOT EXISTS pos_catalog_search_selections_recent_idx
  ON public.pos_catalog_search_selections (organization_id, branch_id, period_date);

ALTER TABLE public.pos_catalog_search_selections ENABLE ROW LEVEL SECURITY;
GRANT ALL ON TABLE public.pos_catalog_search_selections TO service_role;

CREATE OR REPLACE FUNCTION public.record_pos_catalog_search_selection(
  p_user_id TEXT,
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_item_type TEXT,
  p_item_id TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_valid_user BOOLEAN;
  v_valid_item BOOLEAN := FALSE;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = p_user_id
      AND organization_id = p_organization_id
      AND branch_id = p_branch_id
      AND active = TRUE
  ) INTO v_valid_user;
  IF NOT v_valid_user THEN RAISE EXCEPTION 'Active practice staff required.'; END IF;

  IF p_item_type = 'PRODUCT' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.products
      WHERE id = p_item_id AND organization_id = p_organization_id
        AND branch_id = p_branch_id AND active = TRUE
    ) INTO v_valid_item;
  ELSIF p_item_type = 'MEDICATION' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.medications
      WHERE id = p_item_id AND organization_id = p_organization_id
        AND branch_id = p_branch_id AND active = TRUE
    ) INTO v_valid_item;
  ELSIF p_item_type = 'SERVICE' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.services
      WHERE id = p_item_id AND organization_id = p_organization_id
        AND branch_id = p_branch_id AND active = TRUE
    ) INTO v_valid_item;
  ELSE
    RAISE EXCEPTION 'Choose a valid catalog item.';
  END IF;
  IF NOT v_valid_item THEN RAISE EXCEPTION 'Catalog item not found in this branch.'; END IF;

  INSERT INTO public.pos_catalog_search_selections (
    organization_id, branch_id, item_type, item_id, period_date, selection_count, updated_at
  ) VALUES (
    p_organization_id, p_branch_id, p_item_type, p_item_id, CURRENT_DATE, 1, CURRENT_TIMESTAMP
  )
  ON CONFLICT (organization_id, branch_id, item_type, item_id, period_date)
  DO UPDATE SET
    selection_count = public.pos_catalog_search_selections.selection_count + 1,
    updated_at = CURRENT_TIMESTAMP;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_pos_catalog_popularity(
  p_organization_id TEXT,
  p_branch_id TEXT,
  p_since TIMESTAMP WITH TIME ZONE
) RETURNS TABLE (
  item_type TEXT,
  item_id TEXT,
  units_sold DOUBLE PRECISION,
  search_selections BIGINT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH sold AS (
    SELECT item.item_type, item.item_id, SUM(item.quantity)::DOUBLE PRECISION AS units_sold
    FROM public.sale_items item
    JOIN public.sales sale
      ON sale.id = item.sale_id
      AND sale.organization_id = item.organization_id
    WHERE item.organization_id = p_organization_id
      AND sale.branch_id = p_branch_id
      AND sale.status = 'COMPLETED'
      AND sale.created_at >= p_since
      AND item.item_type IN ('SERVICE', 'MEDICATION', 'PRODUCT')
      AND item.item_id IS NOT NULL
    GROUP BY item.item_type, item.item_id
  ),
  searched AS (
    SELECT selection.item_type, selection.item_id,
           SUM(selection.selection_count)::BIGINT AS search_selections
    FROM public.pos_catalog_search_selections selection
    WHERE selection.organization_id = p_organization_id
      AND selection.branch_id = p_branch_id
      AND selection.period_date >= p_since::DATE
    GROUP BY selection.item_type, selection.item_id
  ),
  combined AS (
    SELECT sold.item_type, sold.item_id, sold.units_sold, 0::BIGINT AS search_selections
    FROM sold
    UNION ALL
    SELECT searched.item_type, searched.item_id, 0::DOUBLE PRECISION, searched.search_selections
    FROM searched
  )
  SELECT combined.item_type,
         combined.item_id,
         SUM(combined.units_sold)::DOUBLE PRECISION,
         SUM(combined.search_selections)::BIGINT
  FROM combined
  GROUP BY combined.item_type, combined.item_id;
$$;

REVOKE ALL ON FUNCTION public.record_pos_catalog_search_selection(TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_pos_catalog_search_selection(TEXT, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.get_pos_catalog_popularity(TEXT, TEXT, TIMESTAMP WITH TIME ZONE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_pos_catalog_popularity(TEXT, TEXT, TIMESTAMP WITH TIME ZONE)
  TO service_role;
