CREATE TABLE IF NOT EXISTS public.kennel_stays (
  id TEXT NOT NULL PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  kennel_name TEXT,
  admission_notes TEXT,
  checked_in_by_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  checked_in_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  discharge_notes TEXT,
  checked_out_by_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  checked_out_at TIMESTAMP(3),
  CONSTRAINT kennel_stay_checkout_after_checkin
    CHECK (checked_out_at IS NULL OR checked_out_at >= checked_in_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS kennel_stay_one_active_per_patient_key
  ON public.kennel_stays(patient_id)
  WHERE checked_out_at IS NULL;

CREATE INDEX IF NOT EXISTS kennel_stay_branch_checkin_idx
  ON public.kennel_stays(organization_id, branch_id, checked_in_at DESC);

ALTER TABLE public.kennel_stays ENABLE ROW LEVEL SECURITY;
GRANT ALL ON TABLE public.kennel_stays TO service_role;
