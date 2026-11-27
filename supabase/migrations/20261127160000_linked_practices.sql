ALTER TABLE public.registration_intents
  ADD COLUMN parent_organization_id TEXT REFERENCES public.organizations(id) ON DELETE CASCADE,
  ADD COLUMN parent_user_id TEXT REFERENCES public.users(id) ON DELETE CASCADE;

CREATE TABLE public.linked_practices (
  owner_user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  owner_organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  practice_organization_id TEXT NOT NULL UNIQUE REFERENCES public.organizations(id) ON DELETE CASCADE,
  practice_user_id TEXT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT linked_practices_pkey PRIMARY KEY (owner_user_id, practice_organization_id)
);

ALTER TABLE public.linked_practices ENABLE ROW LEVEL SECURITY;
GRANT ALL ON TABLE public.linked_practices TO service_role;

CREATE OR REPLACE FUNCTION public.link_registered_practice_admin()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role <> 'SUPER_ADMIN' THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.linked_practices (
    owner_user_id,
    owner_organization_id,
    practice_organization_id,
    practice_user_id
  )
  SELECT
    intent.parent_user_id,
    intent.parent_organization_id,
    NEW.organization_id,
    NEW.id
  FROM public.organizations organization
  JOIN public.registration_intents intent ON intent.slug = organization.slug
  WHERE organization.id = NEW.organization_id
    AND intent.parent_user_id IS NOT NULL
    AND intent.parent_organization_id IS NOT NULL
    AND intent.email = NEW.email
  ON CONFLICT (practice_organization_id) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE TRIGGER linked_practice_admin_after_insert
AFTER INSERT ON public.users
FOR EACH ROW
EXECUTE FUNCTION public.link_registered_practice_admin();

REVOKE ALL ON FUNCTION public.link_registered_practice_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_registered_practice_admin() TO service_role;
