import { notFound, redirect } from "next/navigation";
import { VisitWizard } from "@/components/VisitWizard";
import { ageLabel, formatDate, isExpired, isExpiringSoon, toDateInput } from "@/lib/dates";
import { getClinicSettings } from "@/lib/clinic";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { medicationCatalog } from "@/server/queries";

export default async function VisitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session) notFound();
  const client = supabaseAdmin();
  const { data: visitData, error: visitError } = await client.from("visits").select("*")
    .eq("organization_id", session.organizationId).eq("id", id).maybeSingle();
  throwDatabaseError(visitError);
  if (!visitData) notFound();
  const visit = fromDatabase<{
    id: string; status: string; patientId: string; branchId: string; step: string; veterinarianId: string | null;
    presentingComplaint: string | null; history: string | null; weight: number | null; temperature: number | null;
    examination: string | null; treatmentNotes: string | null; clinicalNotes: string | null; followUpDate: Date | null;
  }>(visitData);
  if (visit.status === "COMPLETED") {
    const { data: sale, error } = await client.from("sales").select("id")
      .eq("organization_id", session.organizationId).eq("visit_id", visit.id).maybeSingle();
    throwDatabaseError(error);
    redirect(sale ? `/receipts/${sale.id}` : `/patients/${visit.patientId}`);
  }
  const [patientResult, serviceLinesResult, medicationLinesResult, diagnosesResult, servicesResult,
    suggestionsResult, methodsResult, vetsResult, settings, medicines, inventoryLotsResult, audioNotesResult] = await Promise.all([
    client.from("patients").select("*").eq("organization_id", session.organizationId).eq("id", visit.patientId).maybeSingle(),
    client.from("visit_services").select("*").eq("organization_id", session.organizationId).eq("visit_id", visit.id),
    client.from("visit_medications").select("*").eq("organization_id", session.organizationId).eq("visit_id", visit.id),
    client.from("diagnoses").select("*").eq("organization_id", session.organizationId).eq("visit_id", visit.id),
    client.from("services").select("*").eq("organization_id", session.organizationId).eq("active", true).order("name"),
    client.from("service_suggestions").select("service_id,medication_id").eq("organization_id", session.organizationId),
    client.from("payment_methods").select("name").eq("organization_id", session.organizationId).or("active.eq.true,name.eq.VKWallet").order("sort_order"),
    client.from("users").select("id,name").eq("organization_id", session.organizationId).eq("active", true).in("role", ["VET", "SUPER_ADMIN"]).order("name"),
    getClinicSettings(),
    medicationCatalog(),
    client.from("inventory_lots")
      .select("item_id,medication_batch_id,quantity_remaining,unit_selling_price,is_opening_balance,received_at")
      .eq("organization_id", session.organizationId).eq("branch_id", visit.branchId)
      .eq("item_type", "MEDICATION").gt("quantity_remaining", 0),
    client.from("audio_notes").select("*")
      .eq("organization_id", session.organizationId).eq("visit_id", visit.id).order("created_at", { ascending: false }),
  ]);
  for (const result of [patientResult, serviceLinesResult, medicationLinesResult, diagnosesResult, servicesResult, suggestionsResult, methodsResult, vetsResult, inventoryLotsResult, audioNotesResult]) {
    throwDatabaseError(result.error);
  }
  if (!patientResult.data) notFound();
  const patient = fromDatabase<{
    id: string; ownerId: string; name: string; species: string; breed: string | null; sex: string; dob: Date | null;
    estimatedAge: string | null; weight: number | null; clinicalAlerts: string | null; allergies: string | null;
  }>(patientResult.data);
  const { data: ownerData, error: ownerError } = await client.from("owners").select("full_name,mobile")
    .eq("organization_id", session.organizationId).eq("id", patient.ownerId).maybeSingle();
  throwDatabaseError(ownerError);
  if (!ownerData) notFound();
  const owner = fromDatabase<{ fullName: string; mobile: string }>(ownerData);
  const serviceLines = fromDatabase<{ serviceId: string; name: string; price: number; quantity: number }[]>(serviceLinesResult.data ?? []);
  const medicationLines = fromDatabase<{
    id: string; medicationId: string; batchId: string | null; name: string; quantity: number; unitPrice: number; dispensed: boolean;
  }[]>(medicationLinesResult.data ?? []);
  const medicationLots = fromDatabase<{
    itemId: string; medicationBatchId: string | null; quantityRemaining: number; unitSellingPrice: number;
    isOpeningBalance: boolean; receivedAt: Date;
  }[]>(inventoryLotsResult.data ?? []);
  const diagnoses = fromDatabase<{ id: string; label: string }[]>(diagnosesResult.data ?? []);
  const audioNotes = fromDatabase<{
    id: string; storagePath: string | null; transcript: string | null; duration: number | null; createdAt: Date;
  }[]>(audioNotesResult.data ?? []);
  const visibleAudioNotes = await Promise.all(audioNotes.map(async (note) => {
    const expectedPrefix = `${session.organizationId}/${visit.branchId}/${visit.id}/`;
    let audioUrl: string | null = null;
    if (note.storagePath?.startsWith(expectedPrefix)) {
      const { data, error } = await client.storage.from("visit-audio-notes").createSignedUrl(note.storagePath, 60 * 60);
      if (error) throw new Error(`Could not load a visit audio note: ${error.message}`);
      audioUrl = data.signedUrl;
    }
    return {
      id: note.id,
      audioUrl,
      transcript: note.transcript ?? "",
      duration: note.duration,
      createdAt: new Date(note.createdAt).toISOString(),
    };
  }));
  const services = fromDatabase<{ id: string; name: string; category: string; price: number; taxable: boolean }[]>(servicesResult.data ?? []);
  const suggestions = fromDatabase<{ serviceId: string; medicationId: string }[]>(suggestionsResult.data ?? []);
  const methods = fromDatabase<{ name: string }[]>(methodsResult.data ?? []);
  const vets = fromDatabase<{ id: string; name: string }[]>(vetsResult.data ?? []);
  return (
    <VisitWizard
      symbol={settings?.currencySymbol ?? "$"}
      taxRate={settings?.taxRate ?? 0}
      vets={vets.map((vet) => ({ id: vet.id, name: vet.name }))}
      methods={methods.map((method) => method.name)}
      audioNotes={visibleAudioNotes}
      services={services.map((service) => ({
        id: service.id, name: service.name, category: service.category, price: service.price, taxable: service.taxable,
      }))}
      suggestions={suggestions.map((item) => ({ serviceId: item.serviceId, medicationId: item.medicationId }))}
      medicines={medicines.map((medicine) => ({
        id: medicine.id,
        name: medicine.name,
        unit: medicine.unit,
        strength: medicine.strength,
        sellingPrice: medicine.sellingPrice,
        category: medicine.category,
        onHand: medicine.onHand,
        batches: medicine.batches.map((batch) => ({
          id: batch.id,
          batchNumber: batch.batchNumber,
          expiry: formatDate(batch.expiryDate),
          onHand: batch.onHand,
          expired: isExpired(batch.expiryDate),
          expiring: isExpiringSoon(batch.expiryDate, 60),
        })),
      }))}
      visit={{
        id: visit.id,
        step: visit.step,
        veterinarianId: visit.veterinarianId,
        presentingComplaint: visit.presentingComplaint ?? "",
        history: visit.history ?? "",
        weight: visit.weight?.toString() ?? "",
        temperature: visit.temperature?.toString() ?? "",
        examination: visit.examination ?? "",
        treatmentNotes: visit.treatmentNotes ?? "",
        clinicalNotes: visit.clinicalNotes ?? "",
        followUpDate: toDateInput(visit.followUpDate),
        patient: {
          name: patient.name,
          species: patient.species,
          breed: patient.breed ?? "",
          sex: patient.sex,
          age: ageLabel(patient.dob, patient.estimatedAge),
          weight: patient.weight?.toString() ?? "",
          alerts: patient.clinicalAlerts ?? "",
          allergies: patient.allergies ?? "",
          owner: owner.fullName,
          mobile: owner.mobile,
        },
        services: serviceLines.map((service) => ({
          serviceId: service.serviceId,
          name: service.name,
          price: service.price,
          quantity: service.quantity,
        })),
        medications: medicationLines.map((line) => ({
          id: line.id,
          medicationId: line.medicationId,
          name: line.name,
          quantity: line.quantity,
          unitPrice: (() => {
            if (line.dispensed || line.unitPrice === 0 || !line.batchId) return line.unitPrice;
            const lots = medicationLots.filter((lot) =>
              lot.itemId === line.medicationId && lot.medicationBatchId === line.batchId,
            ).sort((a, b) => {
              if (a.isOpeningBalance !== b.isOpeningBalance) return a.isOpeningBalance ? -1 : 1;
              return new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime();
            });
            let remaining = line.quantity;
            let total = 0;
            for (const lot of lots) {
              if (remaining <= 0) break;
              const quantity = Math.min(remaining, lot.quantityRemaining);
              total += Math.round((quantity * lot.unitSellingPrice + Number.EPSILON) * 100) / 100;
              remaining -= quantity;
            }
            return remaining <= 0.000001 ? total / line.quantity : line.unitPrice;
          })(),
          dispensed: line.dispensed,
          category: medicines.find((medicine) => medicine.id === line.medicationId)?.category ?? "",
        })),
        diagnoses: diagnoses.map((item) => ({ id: item.id, label: item.label })),
      }}
    />
  );
}
