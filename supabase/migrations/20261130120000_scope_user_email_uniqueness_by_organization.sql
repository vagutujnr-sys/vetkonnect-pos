DROP INDEX IF EXISTS public.user_email_non_platform_key;

CREATE UNIQUE INDEX user_email_non_platform_key
  ON public.users (organization_id, email)
  WHERE email IS NOT NULL AND role <> 'PLATFORM_ADMIN';
