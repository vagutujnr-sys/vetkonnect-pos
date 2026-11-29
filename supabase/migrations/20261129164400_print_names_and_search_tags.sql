ALTER TABLE services
  ADD COLUMN IF NOT EXISTS print_name TEXT,
  ADD COLUMN IF NOT EXISTS search_tags TEXT[] NOT NULL DEFAULT '{}'::TEXT[];

ALTER TABLE medications
  ADD COLUMN IF NOT EXISTS print_name TEXT,
  ADD COLUMN IF NOT EXISTS search_tags TEXT[] NOT NULL DEFAULT '{}'::TEXT[];

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS print_name TEXT,
  ADD COLUMN IF NOT EXISTS search_tags TEXT[] NOT NULL DEFAULT '{}'::TEXT[];

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS print_name TEXT;

CREATE OR REPLACE FUNCTION public.capture_sale_item_print_name()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NULLIF(BTRIM(NEW.print_name), '') IS NOT NULL OR NEW.item_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.item_type = 'SERVICE' THEN
    SELECT NULLIF(BTRIM(print_name), '') INTO NEW.print_name
    FROM services
    WHERE id = NEW.item_id AND organization_id = NEW.organization_id;
  ELSIF NEW.item_type = 'MEDICATION' THEN
    SELECT NULLIF(BTRIM(print_name), '') INTO NEW.print_name
    FROM medications
    WHERE id = NEW.item_id AND organization_id = NEW.organization_id;
  ELSIF NEW.item_type = 'PRODUCT' THEN
    SELECT NULLIF(BTRIM(print_name), '') INTO NEW.print_name
    FROM products
    WHERE id = NEW.item_id AND organization_id = NEW.organization_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sale_item_print_name_snapshot ON public.sale_items;
CREATE TRIGGER sale_item_print_name_snapshot
BEFORE INSERT ON public.sale_items
FOR EACH ROW
EXECUTE FUNCTION public.capture_sale_item_print_name();
