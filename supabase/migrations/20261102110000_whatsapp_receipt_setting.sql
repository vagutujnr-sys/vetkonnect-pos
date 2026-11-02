ALTER TABLE public.clinic_settings
  ADD COLUMN whatsapp_receipts_enabled BOOLEAN NOT NULL DEFAULT FALSE;
