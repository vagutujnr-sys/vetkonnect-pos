CREATE INDEX IF NOT EXISTS notification_user_created_at_idx
  ON public.notifications (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.restrict_completed_sale_notifications_to_superadmins()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF NEW.title = 'Completed' AND NEW.href LIKE '/sales/%' THEN
    SELECT role INTO v_role
    FROM public.users
    WHERE id = NEW.user_id
      AND organization_id = NEW.organization_id
      AND branch_id = NEW.branch_id
      AND active = TRUE;
    IF COALESCE(v_role, '') <> 'SUPER_ADMIN' THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS restrict_completed_sale_notifications_to_superadmins
  ON public.notifications;
CREATE TRIGGER restrict_completed_sale_notifications_to_superadmins
  BEFORE INSERT ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.restrict_completed_sale_notifications_to_superadmins();

CREATE OR REPLACE FUNCTION public.notify_superadmins_from_audit_log()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title TEXT;
  v_body TEXT;
  v_href TEXT := '/pos?panel=notifications';
  v_actor_name TEXT;
  v_amount NUMERIC;
  v_purpose TEXT;
BEGIN
  SELECT name INTO v_actor_name
  FROM public.users
  WHERE id = NEW.user_id AND organization_id = NEW.organization_id;
  v_actor_name := COALESCE(v_actor_name, 'Practice staff');

  CASE
    WHEN NEW.action = 'OWNER_CREATED' THEN
      v_title := 'New client registered';
      v_body := v_actor_name || ' registered a new client.';
      v_href := '/pos?panel=clients';
    WHEN NEW.action = 'OWNER_EDITED' THEN
      v_title := 'Client profile updated';
      v_body := v_actor_name || ' updated a client profile.';
      v_href := '/pos?panel=clients';
    WHEN NEW.action = 'PATIENT_CREATED' THEN
      v_title := 'New patient registered';
      v_body := v_actor_name || ' registered a new patient.';
      v_href := '/pos?panel=patients';
    WHEN NEW.action = 'PATIENT_EDITED' THEN
      v_title := 'Patient profile updated';
      v_body := v_actor_name || ' updated a patient profile.';
      v_href := '/pos?panel=patients';
    WHEN NEW.action = 'KENNEL_PATIENT_CHECKED_IN' THEN
      v_title := 'Patient checked into kennel';
      v_body := v_actor_name || ' checked a patient into the kennel.';
      v_href := '/pos?panel=patients';
    WHEN NEW.action = 'KENNEL_PATIENT_CHECKED_OUT' THEN
      v_title := 'Patient discharged from kennel';
      v_body := v_actor_name || ' checked a patient out of the kennel.';
      v_href := '/pos?panel=patients';
    WHEN NEW.action = 'EXPENSE_RECORDED' THEN
      SELECT amount, purpose INTO v_amount, v_purpose
      FROM public.expenses
      WHERE id = NEW.entity_id AND organization_id = NEW.organization_id;
      v_title := 'Expense recorded';
      v_body := v_actor_name || ' recorded ' ||
        COALESCE(to_char(v_amount, 'FM999999999990.00') || ' - ' || v_purpose, 'an expense') || '.';
      v_href := '/pos?panel=expenses';
    WHEN NEW.action = 'REFUND' THEN
      v_title := 'Transaction refunded';
      v_body := v_actor_name || ' refunded a transaction.';
      v_href := '/pos?panel=sales';
    WHEN NEW.action = 'DELETE' AND NEW.entity = 'Sale' THEN
      v_title := 'Transaction deleted';
      v_body := v_actor_name || ' deleted a transaction.';
      v_href := '/pos?panel=sales';
    WHEN NEW.action = 'SALE_FOLIO_SET' THEN
      v_title := 'Transaction Folio updated';
      v_body := v_actor_name || ' updated a transaction Folio number.';
      v_href := '/pos?panel=sales';
    WHEN NEW.action = 'SALE_DATE_CHANGED' THEN
      v_title := 'Transaction date changed';
      v_body := v_actor_name || ' changed a transaction date.';
      v_href := '/pos?panel=sales';
    WHEN NEW.action = 'SETTINGS_CHANGE' AND NEW.entity = 'User' THEN
      v_title := 'Staff account updated';
      v_body := v_actor_name || ' changed a staff account or login PIN.';
    WHEN NEW.action = 'SETTINGS_CHANGE' AND NEW.entity = 'ClinicSettings' THEN
      v_title := 'Practice settings updated';
      v_body := v_actor_name || ' updated practice settings.';
    WHEN NEW.action = 'SETTINGS_CHANGE' AND NEW.entity = 'PrinterConfig' THEN
      v_title := 'Printer settings updated';
      v_body := v_actor_name || ' updated printer settings.';
    WHEN NEW.action = 'SETTINGS_CHANGE' AND NEW.entity = 'Service' THEN
      v_title := 'Service catalog updated';
      v_body := v_actor_name || ' changed a service in the catalog.';
    WHEN NEW.action = 'SETTINGS_CHANGE' AND NEW.entity = 'DemoData' THEN
      v_title := 'Training data removed';
      v_body := v_actor_name || ' removed practice training data.';
    WHEN NEW.action = 'IMPORT_LINKED_CATALOG' THEN
      v_title := 'Linked catalog imported';
      v_body := v_actor_name || ' copied catalog items from a linked practice.';
      v_href := '/pos?panel=practices';
    WHEN NEW.action = 'LINKED_PRACTICE_CREATED' THEN
      v_title := 'Linked practice added';
      v_body := v_actor_name || ' added a linked practice.';
      v_href := '/pos?panel=practices';
    ELSE
      RETURN NEW;
  END CASE;

  INSERT INTO public.notifications (
    id, organization_id, branch_id, user_id, title, body, href
  )
  SELECT gen_random_uuid()::TEXT, NEW.organization_id, NEW.branch_id, recipient.id,
         v_title, v_body, v_href
  FROM public.users recipient
  WHERE recipient.organization_id = NEW.organization_id
    AND recipient.branch_id = NEW.branch_id
    AND recipient.role = 'SUPER_ADMIN'
    AND recipient.active = TRUE
    AND recipient.id <> COALESCE(NEW.user_id, '');

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_superadmins_from_audit_log
  ON public.audit_logs;
CREATE TRIGGER notify_superadmins_from_audit_log
  AFTER INSERT ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_superadmins_from_audit_log();

CREATE OR REPLACE FUNCTION public.audit_linked_practice_registration()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch_id TEXT;
  v_practice_id TEXT;
BEGIN
  IF NEW.status <> 'COMPLETED'
    OR OLD.status = 'COMPLETED'
    OR NEW.parent_organization_id IS NULL
    OR NEW.parent_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT branch_id INTO v_branch_id
  FROM public.users
  WHERE id = NEW.parent_user_id
    AND organization_id = NEW.parent_organization_id;
  IF v_branch_id IS NULL THEN RETURN NEW; END IF;

  SELECT id INTO v_practice_id
  FROM public.organizations
  WHERE slug = NEW.slug;
  IF v_practice_id IS NULL THEN RETURN NEW; END IF;

  INSERT INTO public.audit_logs (
    id, organization_id, branch_id, user_id, action, entity, entity_id, details
  ) VALUES (
    gen_random_uuid()::TEXT, NEW.parent_organization_id, v_branch_id, NEW.parent_user_id,
    'LINKED_PRACTICE_CREATED', 'Organization', v_practice_id,
    jsonb_build_object('practiceName', NEW.practice_name, 'slug', NEW.slug)::TEXT
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_linked_practice_registration
  ON public.registration_intents;
CREATE TRIGGER audit_linked_practice_registration
  AFTER UPDATE OF status ON public.registration_intents
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_linked_practice_registration();
