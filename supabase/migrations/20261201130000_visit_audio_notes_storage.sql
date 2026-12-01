ALTER TABLE public.audio_notes
  ADD COLUMN IF NOT EXISTS storage_path TEXT;

CREATE INDEX IF NOT EXISTS audio_note_visit_id_idx
  ON public.audio_notes(visit_id);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'visit-audio-notes',
  'visit-audio-notes',
  FALSE,
  15728640,
  ARRAY['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav']::text[]
)
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
