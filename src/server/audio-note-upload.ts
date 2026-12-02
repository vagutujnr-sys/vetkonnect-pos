import "server-only";

import { id } from "@/lib/ids";
import { supabaseAdmin } from "@/lib/supabase-admin";

const BUCKET = "visit-audio-notes";
export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
export const MAX_AUDIO_DURATION_SECONDS = 10 * 60;

const MIME_EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "mp4",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
};

export class AudioNoteUploadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function parseAudioNoteUpload(request: Request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_AUDIO_BYTES + 1024 * 1024) {
    throw new AudioNoteUploadError("Audio recordings must be smaller than 15 MB.", 413);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new AudioNoteUploadError("Could not read the audio upload.", 400);
  }
  const audio = form.get("audio");
  const transcript = form.get("transcript");
  const duration = Number(form.get("duration"));
  if (!(audio instanceof File) || typeof transcript !== "string" || !transcript.trim()) {
    throw new AudioNoteUploadError("An audio recording and its transcript are required.", 400);
  }
  if (audio.size < 1 || audio.size > MAX_AUDIO_BYTES) {
    throw new AudioNoteUploadError("Audio recordings must be smaller than 15 MB.", 413);
  }
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_AUDIO_DURATION_SECONDS) {
    throw new AudioNoteUploadError("Audio recordings must be 10 minutes or shorter.", 400);
  }
  if (transcript.trim().length > 20_000) {
    throw new AudioNoteUploadError("The transcript is too long to save.", 400);
  }

  const contentType = audio.type.split(";")[0].toLowerCase();
  const extension = MIME_EXTENSIONS[contentType];
  if (!extension) {
    throw new AudioNoteUploadError("Use a supported audio format (WebM, MP4, Ogg, or WAV).", 415);
  }
  return { audio, contentType, duration, extension, transcript: transcript.trim() };
}

export async function storeAudioNote(input: {
  organizationId: string;
  branchId: string;
  patientId: string;
  visitId: string | null;
  veterinarianId: string;
  audio: File;
  contentType: string;
  duration: number;
  extension: string;
  transcript: string;
}) {
  const client = supabaseAdmin();
  const noteId = id();
  const folder = input.visitId
    ? input.visitId
    : `patient/${input.patientId}`;
  const objectPath = `${input.organizationId}/${input.branchId}/${folder}/${noteId}.${input.extension}`;
  const { error: uploadError } = await client.storage.from(BUCKET).upload(
    objectPath,
    Buffer.from(await input.audio.arrayBuffer()),
    { contentType: input.contentType, cacheControl: "0", upsert: false },
  );
  if (uploadError) {
    console.error("Audio note upload failed", uploadError);
    throw new Error("Audio upload failed. Check your connection and try again.");
  }

  const { error: insertError } = await client.from("audio_notes").insert({
    id: noteId,
    organization_id: input.organizationId,
    branch_id: input.branchId,
    patient_id: input.patientId,
    visit_id: input.visitId,
    veterinarian_id: input.veterinarianId,
    storage_path: objectPath,
    duration: input.duration,
    transcript: input.transcript,
    processing_status: "READY",
    synced_at: new Date().toISOString(),
  });
  if (insertError) {
    const { error: cleanupError } = await client.storage.from(BUCKET).remove([objectPath]);
    if (cleanupError) console.error("Could not remove unreferenced audio note", cleanupError);
    console.error("Audio note insert failed", insertError);
    throw new Error("The recording uploaded but its note could not be saved. Please try again.");
  }

  const { data: signedUrl, error: signedUrlError } = await client.storage.from(BUCKET).createSignedUrl(objectPath, 60 * 60);
  if (signedUrlError) console.error("Could not create audio preview URL", signedUrlError);
  return {
    id: noteId,
    audioUrl: signedUrl?.signedUrl ?? null,
    transcript: input.transcript,
    duration: input.duration,
    createdAt: new Date().toISOString(),
  };
}
