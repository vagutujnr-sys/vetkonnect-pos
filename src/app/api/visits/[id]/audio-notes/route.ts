import { NextResponse } from "next/server";
import { id } from "@/lib/ids";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";

const BUCKET = "visit-audio-notes";
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_DURATION_SECONDS = 10 * 60;
const MIME_EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "mp4",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
};

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_AUDIO_BYTES + 1024 * 1024) {
    return NextResponse.json({ error: "Audio recordings must be smaller than 15 MB." }, { status: 413 });
  }
  const session = await getSession();
  if (!session || !["VET", "SUPER_ADMIN"].includes(session.role)) {
    return NextResponse.json({ error: "A veterinarian must be signed in to save clinical audio notes." }, { status: 401 });
  }

  const client = supabaseAdmin();
  const [{ data: userData, error: userError }, { data: organization, error: organizationError }] = await Promise.all([
    client.from("users").select("active")
      .eq("organization_id", session.organizationId).eq("id", session.id).maybeSingle(),
    client.from("organizations").select("status").eq("id", session.organizationId).maybeSingle(),
  ]);
  throwDatabaseError(userError);
  throwDatabaseError(organizationError);
  const user = userData ? fromDatabase<{ active: boolean }>(userData) : null;
  if (!user?.active || organization?.status !== "ACTIVE") {
    return NextResponse.json({ error: "Practice access is inactive." }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Could not read the audio upload." }, { status: 400 });
  }
  const audio = form.get("audio");
  const transcript = form.get("transcript");
  const duration = Number(form.get("duration"));
  if (!(audio instanceof File) || typeof transcript !== "string" || !transcript.trim()) {
    return NextResponse.json({ error: "An audio recording and its transcript are required." }, { status: 400 });
  }
  if (audio.size < 1 || audio.size > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: "Audio recordings must be smaller than 15 MB." }, { status: 413 });
  }
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_DURATION_SECONDS) {
    return NextResponse.json({ error: "Audio recordings must be 10 minutes or shorter." }, { status: 400 });
  }
  if (transcript.trim().length > 20_000) {
    return NextResponse.json({ error: "The transcript is too long to save." }, { status: 400 });
  }
  const contentType = audio.type.split(";")[0].toLowerCase();
  const extension = MIME_EXTENSIONS[contentType];
  if (!extension) {
    return NextResponse.json({ error: "Use a supported audio format (WebM, MP4, Ogg, or WAV)." }, { status: 415 });
  }

  const { id: visitId } = await context.params;
  const { data: visitData, error: visitError } = await client.from("visits").select("id,patient_id,branch_id,status")
    .eq("organization_id", session.organizationId).eq("id", visitId).maybeSingle();
  throwDatabaseError(visitError);
  const visit = visitData ? fromDatabase<{ id: string; patientId: string; branchId: string; status: string }>(visitData) : null;
  if (!visit || visit.status !== "DRAFT") {
    return NextResponse.json({ error: "This visit cannot accept audio notes." }, { status: 404 });
  }

  const noteId = id();
  const objectPath = `${session.organizationId}/${visit.branchId}/${visit.id}/${noteId}.${extension}`;
  const { error: uploadError } = await client.storage.from(BUCKET).upload(
    objectPath,
    Buffer.from(await audio.arrayBuffer()),
    { contentType, cacheControl: "0", upsert: false },
  );
  if (uploadError) {
    console.error("Visit audio upload failed", uploadError);
    return NextResponse.json({ error: "Audio upload failed. Check your connection and try again." }, { status: 500 });
  }

  const { error: insertError } = await client.from("audio_notes").insert({
    id: noteId,
    organization_id: session.organizationId,
    branch_id: visit.branchId,
    patient_id: visit.patientId,
    visit_id: visit.id,
    veterinarian_id: session.id,
    storage_path: objectPath,
    duration,
    transcript: transcript.trim(),
    processing_status: "READY",
    synced_at: new Date().toISOString(),
  });
  if (insertError) {
    const { error: cleanupError } = await client.storage.from(BUCKET).remove([objectPath]);
    if (cleanupError) console.error("Could not remove unreferenced visit audio", cleanupError);
    console.error("Visit audio note insert failed", insertError);
    return NextResponse.json({ error: "The recording uploaded but its note could not be saved. Please try again." }, { status: 500 });
  }

  const { data: signedUrl, error: signedUrlError } = await client.storage.from(BUCKET).createSignedUrl(objectPath, 60 * 60);
  if (signedUrlError) console.error("Could not create visit audio preview URL", signedUrlError);
  return NextResponse.json({
    note: {
      id: noteId,
      audioUrl: signedUrl?.signedUrl ?? null,
      transcript: transcript.trim(),
      duration,
      createdAt: new Date().toISOString(),
    },
  }, { status: 201 });
}
