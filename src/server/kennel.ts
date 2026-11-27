import { id } from "@/lib/ids";
import { fromDatabase, supabaseAdmin, throwDatabaseError, toDatabase } from "@/lib/supabase-admin";
import { writeAudit } from "./audit";
import type { Actor } from "./commerce";

function assertPracticeStaff(actor: Actor) {
  if (!["VET", "ADMIN", "SUPER_ADMIN"].includes(actor.role)) {
    throw new Error("Only practice staff can manage kennel stays.");
  }
}

export async function checkInKennelPatient(
  actor: Actor,
  input: { patientId: string; kennelName?: string; notes?: string },
) {
  assertPracticeStaff(actor);
  const patientId = input.patientId.trim();
  const kennelName = input.kennelName?.trim() || null;
  const notes = input.notes?.trim() || null;
  if (!patientId) throw new Error("Select a patient to check in.");
  if (kennelName && kennelName.length > 100) throw new Error("Kennel or cage name must be 100 characters or fewer.");
  if (notes && notes.length > 2000) throw new Error("Admission notes must be 2000 characters or fewer.");

  const client = supabaseAdmin();
  const { data: patientData, error: patientError } = await client.from("patients").select("id")
    .eq("organization_id", actor.organizationId).eq("branch_id", actor.branchId)
    .eq("id", patientId).eq("status", "ACTIVE").maybeSingle();
  throwDatabaseError(patientError);
  if (!patientData) throw new Error("Patient not found in this practice branch.");

  const stay = {
    id: id(),
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    patientId,
    kennelName,
    admissionNotes: notes,
    checkedInByUserId: actor.id,
    checkedInAt: new Date().toISOString(),
  };
  const { data, error } = await client.from("kennel_stays")
    .insert(toDatabase(stay) as never)
    .select("id,patient_id")
    .single();
  if (error?.code === "23505") throw new Error("This patient is already checked into the kennel.");
  throwDatabaseError(error);
  const created = fromDatabase<{ id: string; patientId: string }>(data);
  await writeAudit({
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    userId: actor.id,
    action: "KENNEL_PATIENT_CHECKED_IN",
    entity: "KennelStay",
    entityId: created.id,
    details: { patientId: created.patientId, kennelName },
  });
  return created;
}

export async function checkOutKennelPatient(
  actor: Actor,
  input: { stayId: string; notes?: string },
) {
  assertPracticeStaff(actor);
  const stayId = input.stayId.trim();
  const notes = input.notes?.trim() || null;
  if (!stayId) throw new Error("Select a kennel stay to check out.");
  if (notes && notes.length > 2000) throw new Error("Discharge notes must be 2000 characters or fewer.");

  const { data, error } = await supabaseAdmin().from("kennel_stays")
    .update(toDatabase({
      dischargeNotes: notes,
      checkedOutByUserId: actor.id,
      checkedOutAt: new Date().toISOString(),
    }) as never)
    .eq("organization_id", actor.organizationId)
    .eq("branch_id", actor.branchId)
    .eq("id", stayId)
    .is("checked_out_at", null)
    .select("id,patient_id")
    .maybeSingle();
  throwDatabaseError(error);
  if (!data) throw new Error("This kennel stay is no longer active. Refresh and try again.");
  const closed = fromDatabase<{ id: string; patientId: string }>(data);
  await writeAudit({
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    userId: actor.id,
    action: "KENNEL_PATIENT_CHECKED_OUT",
    entity: "KennelStay",
    entityId: closed.id,
    details: { patientId: closed.patientId },
  });
  return closed;
}
