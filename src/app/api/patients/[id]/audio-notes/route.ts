import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { AudioNoteUploadError, parseAudioNoteUpload, storeAudioNote } from "@/server/audio-note-upload";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || !["VET", "SUPER_ADMIN"].includes(session.role)) {
    return NextResponse.json({ error: "A veterinarian must be signed in to view clinical audio notes." }, { status: 401 });
  }
  const { id: patientId } = await context.params;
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

  const { data: patient, error: patientError } = await client.from("patients").select("id")
    .eq("organization_id", session.organizationId).eq("id", patientId).maybeSingle();
  throwDatabaseError(patientError);
  if (!patient) return NextResponse.json({ error: "Patient not found." }, { status: 404 });

  const { data, error } = await client.from("audio_notes").select("*")
    .eq("organization_id", session.organizationId).eq("patient_id", patientId)
    .order("created_at", { ascending: false }).limit(30);
  throwDatabaseError(error);
  const rows = fromDatabase<{
    id: string; branchId: string; visitId: string | null; storagePath: string | null; transcript: string | null;
    duration: number | null; createdAt: Date;
  }[]>(data ?? []);
  const notes = await Promise.all(rows.map(async (note) => {
    const expectedPrefix = note.visitId
      ? `${session.organizationId}/${note.branchId}/${note.visitId}/`
      : `${session.organizationId}/${note.branchId}/patient/${patientId}/`;
    let audioUrl: string | null = null;
    if (note.storagePath?.startsWith(`${expectedPrefix}${note.id}.`)) {
      const { data: signedUrl, error: signedUrlError } = await client.storage.from("visit-audio-notes")
        .createSignedUrl(note.storagePath, 60 * 60);
      if (signedUrlError) throw new Error(`Could not load patient audio note: ${signedUrlError.message}`);
      audioUrl = signedUrl.signedUrl;
    }
    return {
      id: note.id,
      audioUrl,
      transcript: note.transcript ?? "",
      duration: note.duration,
      createdAt: new Date(note.createdAt).toISOString(),
    };
  }));
  return NextResponse.json({ notes });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || !["VET", "SUPER_ADMIN"].includes(session.role)) {
    return NextResponse.json({ error: "A veterinarian must be signed in to save clinical audio notes." }, { status: 401 });
  }

  const client = supabaseAdmin();
  const [{ data: userData, error: userError }, { data: organization, error: organizationError }] = await Promise.all([
    client.from("users").select("active,branch_id")
      .eq("organization_id", session.organizationId).eq("id", session.id).maybeSingle(),
    client.from("organizations").select("status").eq("id", session.organizationId).maybeSingle(),
  ]);
  throwDatabaseError(userError);
  throwDatabaseError(organizationError);
  const user = userData ? fromDatabase<{ active: boolean; branchId: string }>(userData) : null;
  if (!user?.active || organization?.status !== "ACTIVE") {
    return NextResponse.json({ error: "Practice access is inactive." }, { status: 403 });
  }

  try {
    const upload = await parseAudioNoteUpload(request);
    const { id: patientId } = await context.params;
    const { data: patientData, error: patientError } = await client.from("patients").select("id,status")
      .eq("organization_id", session.organizationId).eq("id", patientId).maybeSingle();
    throwDatabaseError(patientError);
    const patient = patientData ? fromDatabase<{ id: string; status: string }>(patientData) : null;
    if (!patient || patient.status !== "ACTIVE") {
      return NextResponse.json({ error: "Choose an active patient before saving audio notes." }, { status: 404 });
    }

    try {
      const note = await storeAudioNote({
        ...upload,
        organizationId: session.organizationId,
        branchId: user.branchId,
        patientId: patient.id,
        visitId: null,
        veterinarianId: session.id,
      });
      return NextResponse.json({ note }, { status: 201 });
    } catch (error) {
      return NextResponse.json({
        error: error instanceof Error ? error.message : "Could not save the audio note.",
      }, { status: 500 });
    }
  } catch (error) {
    if (error instanceof AudioNoteUploadError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
