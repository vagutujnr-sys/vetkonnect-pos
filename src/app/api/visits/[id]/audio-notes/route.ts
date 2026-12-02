import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { AudioNoteUploadError, parseAudioNoteUpload, storeAudioNote } from "@/server/audio-note-upload";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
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

  try {
    const upload = await parseAudioNoteUpload(request);
    const { id: visitId } = await context.params;
    const { data: visitData, error: visitError } = await client.from("visits").select("id,patient_id,branch_id,status")
      .eq("organization_id", session.organizationId).eq("id", visitId).maybeSingle();
    throwDatabaseError(visitError);
    const visit = visitData ? fromDatabase<{ id: string; patientId: string; branchId: string; status: string }>(visitData) : null;
    if (!visit || visit.status !== "DRAFT") {
      return NextResponse.json({ error: "This visit cannot accept audio notes." }, { status: 404 });
    }

    try {
      const note = await storeAudioNote({
        ...upload,
        organizationId: session.organizationId,
        branchId: visit.branchId,
        patientId: visit.patientId,
        visitId: visit.id,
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
