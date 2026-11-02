DO $$
DECLARE
  v_definition TEXT;
  v_updated TEXT;
BEGIN
  v_definition := pg_get_functiondef(
    'public.create_sale(text,text,text,text,text,text,text,text,jsonb,text,double precision,text,text,text,text)'::regprocedure
  );
  v_updated := replace(
    v_definition,
    'round(v_line.unit_price * v_line.quantity, 2)',
    'round((v_line.unit_price * v_line.quantity)::numeric, 2)'
  );
  v_updated := replace(v_updated, 'round(v_subtotal, 2)', 'round(v_subtotal::numeric, 2)');
  v_updated := replace(v_updated, 'round(v_tax, 2)', 'round(v_tax::numeric, 2)');
  v_updated := replace(
    v_updated,
    'round(v_subtotal + v_tax, 2)',
    'round((v_subtotal + v_tax)::numeric, 2)'
  );
  v_updated := replace(
    v_updated,
    'round(COALESCE(p_received, 0), 2)',
    'round(COALESCE(p_received, 0)::numeric, 2)'
  );
  v_updated := replace(
    v_updated,
    'round(v_received - v_total, 2)',
    'round((v_received - v_total)::numeric, 2)'
  );
  v_updated := replace(
    v_updated,
    'round(v_line.unit_price, 2)',
    'round(v_line.unit_price::numeric, 2)'
  );

  IF v_updated = v_definition THEN
    RAISE EXCEPTION 'Could not update create_sale rounding expressions.';
  END IF;
  IF position('round(v_line.unit_price * v_line.quantity, 2)' IN v_updated) > 0
    OR position('round(v_subtotal, 2)' IN v_updated) > 0
    OR position('round(v_tax, 2)' IN v_updated) > 0
    OR position('round(v_subtotal + v_tax, 2)' IN v_updated) > 0
    OR position('round(COALESCE(p_received, 0), 2)' IN v_updated) > 0
    OR position('round(v_received - v_total, 2)' IN v_updated) > 0
    OR position('round(v_line.unit_price, 2)' IN v_updated) > 0
  THEN
    RAISE EXCEPTION 'Some create_sale rounding expressions were not updated.';
  END IF;

  EXECUTE v_updated;
END;
$$;
