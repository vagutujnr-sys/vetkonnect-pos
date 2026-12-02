"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hashPin, isFourDigitPin, verifyPin } from "@/lib/pin";
import { SEXES, SPECIES } from "@/lib/constants";
import { verifyPassword } from "@/lib/password";
import { id } from "@/lib/ids";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { billingSupabaseAdmin } from "@/lib/billing-supabase";
import { clearSessionCookie, getSession, setSessionCookie } from "@/lib/session";
import type { SessionUser } from "@/lib/session-token";
import { actor } from "./actor";
import {
  backupDatabase,
  removeDemoData,
  removeInventoryCategory,
  removeProduct,
  saveMedication,
  saveInventoryCategory,
  savePrinter,
  saveProduct,
  saveService,
  saveSettings,
  saveSupplier,
  saveUser,
} from "./admin";
import { writeAudit } from "./audit";
import {
  addDiagnosis,
  addVisitMedication,
  buildDirectSaleLines,
  confirmVaccination,
  createOwner,
  createPatient,
  createPrescription,
  openVisit,
  payVisit,
  recordExternalVaccination,
  removeVisitMedication,
  savePatientPhoto,
  savePatientPosNote,
  saveVisit,
  setVisitServices,
  updateOwner,
  updatePatient,
} from "./clinical";
import { commitSale, refundSale, type SaleLine } from "./commerce";
import { adjustStock, receiveMedication, receiveProduct } from "./inventory";
import { checkInKennelPatient, checkOutKennelPatient } from "./kennel";
import { checkSupabaseConnection } from "./sync";
import { appUrl } from "@/lib/app-url";
import { tenantUrl } from "@/lib/tenant-url";
import { getPaynow } from "@/lib/paynow";
import { hashVoucherCode, isValidVoucherCode, normalizeVoucherCode } from "@/lib/vouchers";
import { removeClinicLogo, uploadClinicLogo, uploadPatientPhoto } from "@/lib/supabase-storage";
import {
  completePracticeRegistration,
  createRegistrationIntent,
  deleteRegistrationIntent,
  updateRegistrationIntentPollUrl,
} from "./billing-db";

const attempts = new Map<string, { count: number; until: number }>();

function bubble(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    String((error as { digest?: string }).digest ?? "").startsWith("NEXT_")
  ) {
    throw error;
  }
}

function text(formData: FormData, key: string) {
  return String(formData.get(key) ?? "").trim();
}

function num(formData: FormData, key: string) {
  const value = text(formData, key);
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function redirectToPos(panel: string, error?: string): never {
  revalidatePath("/pos");
  const query = error
    ? `error=${encodeURIComponent(error)}`
    : "saved=1";
  redirect(`/pos?panel=${panel}&${query}`);
}

export async function loginWithPin(pin: string, practiceCode: string, destination: "pos" | "clients-onboarding" = "pos") {
  const attemptKey = `pin-login:${practiceCode}`;
  const locked = attempts.get(attemptKey);
  if (locked && locked.until > Date.now()) {
    return { ok: false as const, error: "Too many attempts. Wait 30 seconds." };
  }
  const { data: organizationData, error: organizationError } = await supabaseAdmin()
    .from("organizations").select("id,slug,status").eq("slug", practiceCode).maybeSingle();
  throwDatabaseError(organizationError);
  const organization = organizationData ? fromDatabase<{ id: string; slug: string; status: string }>(organizationData) : null;
  if (!organization || organization.status !== "ACTIVE") return { ok: false as const, error: "Incorrect PIN." };
  const { data: userData, error: userError } = await supabaseAdmin().from("users")
    .select("id,name,role,organization_id,branch_id,pin_hash")
    .eq("organization_id", organization.id).eq("active", true);
  throwDatabaseError(userError);
  const users = fromDatabase<{ id: string; name: string; role: string; organizationId: string; branchId: string; pinHash: string }[]>(userData ?? []);
  const matchingUsers = users.filter((user) => verifyPin(pin, user.pinHash));
  if (matchingUsers.length !== 1) {
    const count = (locked && locked.until > Date.now() ? locked.count : locked?.count ?? 0) + 1;
    attempts.set(attemptKey, { count, until: count >= 5 ? Date.now() + 30_000 : 0 });
    return { ok: false as const, error: "Incorrect PIN." };
  }
  const user = matchingUsers[0];
  attempts.delete(attemptKey);
  await setSessionCookie({
    id: user.id,
    name: user.name,
    role: user.role as SessionUser["role"],
    organizationId: organization.id,
    organizationSlug: organization.slug,
  });
  await writeAudit({
    organizationId: user.organizationId,
    branchId: user.branchId,
    userId: user.id,
    action: "LOGIN",
    entity: "User",
    entityId: user.id,
  });
  redirect(user.role === "PLATFORM_ADMIN"
    ? "/platform"
    : destination === "clients-onboarding"
      ? tenantUrl(organization.slug, "/clients-onboarding")
      : "/pos");
}

export async function lockClientsOnboardingAction() {
  const session = await getSession();
  if (!session || session.role === "PLATFORM_ADMIN") redirect("/");
  await clearSessionCookie();
  redirect(tenantUrl(session.organizationSlug, "/clients-onboarding"));
}

export async function createClientsOnboardingRecords(input: {
  owner: { fullName: string; mobile: string; email?: string; address?: string };
  pets: { name: string; species: string; breed?: string; sex: string; dob?: string; estimatedAge?: string }[];
}) {
  const currentActor = await actor();
  if (
    !input
    || typeof input !== "object"
    || !input.owner
    || typeof input.owner.fullName !== "string"
    || typeof input.owner.mobile !== "string"
    || (input.owner.email !== undefined && typeof input.owner.email !== "string")
    || (input.owner.address !== undefined && typeof input.owner.address !== "string")
    || !Array.isArray(input.pets)
    || input.pets.some((pet) => !pet || typeof pet !== "object"
      || typeof pet.name !== "string"
      || typeof pet.species !== "string"
      || typeof pet.sex !== "string"
      || (pet.breed !== undefined && typeof pet.breed !== "string")
      || (pet.dob !== undefined && typeof pet.dob !== "string")
      || (pet.estimatedAge !== undefined && typeof pet.estimatedAge !== "string"))
  ) {
    return { ok: false as const, partial: false, error: "Enter valid client and pet details." };
  }
  const owner = {
    fullName: input.owner.fullName.trim(),
    mobile: input.owner.mobile.trim(),
    email: input.owner.email?.trim() ?? "",
    address: input.owner.address?.trim() ?? "",
  };
  if (owner.fullName.length < 2 || owner.fullName.length > 120) {
    return { ok: false as const, partial: false, error: "Enter the client's full name." };
  }
  if (owner.mobile.length < 7 || owner.mobile.length > 30) {
    return { ok: false as const, partial: false, error: "Enter a valid phone number." };
  }
  if (owner.email.length > 254 || (owner.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner.email))) {
    return { ok: false as const, partial: false, error: "Enter a valid email address." };
  }
  if (owner.address.length > 500) {
    return { ok: false as const, partial: false, error: "The address is too long." };
  }
  if (!Array.isArray(input.pets) || input.pets.length < 1 || input.pets.length > 8) {
    return { ok: false as const, partial: false, error: "Add between one and eight pets." };
  }

  const pets = input.pets.map((pet) => ({
    name: pet.name.trim(),
    species: pet.species,
    breed: pet.breed?.trim() ?? "",
    sex: pet.sex,
    dob: pet.dob?.trim() ?? "",
    estimatedAge: pet.estimatedAge?.trim() ?? "",
  }));
  for (const pet of pets) {
    if (!pet.name || pet.name.length > 80) {
      return { ok: false as const, partial: false, error: "Each pet needs a name of 80 characters or fewer." };
    }
    if (!SPECIES.includes(pet.species as (typeof SPECIES)[number])) {
      return { ok: false as const, partial: false, error: "Choose a valid species for each pet." };
    }
    if (!SEXES.includes(pet.sex as (typeof SEXES)[number])) {
      return { ok: false as const, partial: false, error: "Choose a valid sex for each pet." };
    }
    if (pet.breed.length > 120 || pet.estimatedAge.length > 80) {
      return { ok: false as const, partial: false, error: "Pet details are too long." };
    }
    if (pet.dob) {
      const date = new Date(`${pet.dob}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(pet.dob) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== pet.dob || date > new Date()) {
        return { ok: false as const, partial: false, error: `Enter a valid date of birth for ${pet.name}.` };
      }
    }
  }

  let savedOwner: Awaited<ReturnType<typeof createOwner>>;
  try {
    savedOwner = await createOwner(currentActor, owner);
  } catch (error) {
    console.error("Client onboarding could not save the client record.", error);
    return { ok: false as const, partial: false, error: "Could not save the client details. Please try again." };
  }

  const savedPetNames: string[] = [];
  for (const pet of pets) {
    try {
      await createPatient(currentActor, {
        ownerId: savedOwner.id,
        name: pet.name,
        species: pet.species,
        breed: pet.breed,
        sex: pet.sex,
        dob: pet.dob,
        estimatedAge: pet.estimatedAge,
      });
      savedPetNames.push(pet.name);
    } catch (error) {
      console.error("Client onboarding could not save all pet records.", error);
      return {
        ok: false as const,
        partial: true,
        error: `Client saved. ${savedPetNames.length} of ${pets.length} pets were added; please ask a staff member to finish this registration.`,
      };
    }
  }

  revalidatePath("/pos");
  revalidatePath("/patients");
  revalidatePath("/owners");
  return { ok: true as const, ownerName: savedOwner.fullName, petNames: savedPetNames };
}

export async function loginPlatformAdmin(formData: FormData) {
  const email = text(formData, "email").toLowerCase();
  const password = String(formData.get("password") ?? "");
  const attemptKey = `platform-login:${email}`;
  const locked = attempts.get(attemptKey);
  if (locked && locked.until > Date.now()) redirect("/platform/login?error=locked");

  const { data: userData, error: userError } = await supabaseAdmin().from("users")
    .select("id,name,organization_id,branch_id,password_hash")
    .eq("email", email).eq("role", "PLATFORM_ADMIN").eq("active", true).maybeSingle();
  throwDatabaseError(userError);
  const user = userData ? fromDatabase<{
    id: string; name: string; organizationId: string; branchId: string; passwordHash: string | null;
  }>(userData) : null;
  if (!user?.passwordHash || !verifyPassword(password, user.passwordHash)) {
    const count = (locked?.count ?? 0) + 1;
    attempts.set(attemptKey, { count, until: count >= 5 ? Date.now() + 30_000 : 0 });
    redirect("/platform/login?error=invalid");
  }

  attempts.delete(attemptKey);
  const { data: organizationData, error: organizationError } = await supabaseAdmin().from("organizations")
    .select("id,slug,status").eq("id", user.organizationId).maybeSingle();
  throwDatabaseError(organizationError);
  const organization = organizationData ? fromDatabase<{ id: string; slug: string; status: string }>(organizationData) : null;
  if (!organization || organization.status !== "ACTIVE") redirect("/platform/login?error=inactive");
  await setSessionCookie({
    id: user.id,
    name: user.name,
    role: "PLATFORM_ADMIN",
    organizationId: organization.id,
    organizationSlug: organization.slug,
  });
  await writeAudit({
    organizationId: user.organizationId,
    branchId: user.branchId,
    userId: user.id,
    action: "LOGIN",
    entity: "User",
    entityId: user.id,
  });
  redirect("/platform");
}

export async function unlockPosAdminAccess(pin: string) {
  const session = await getSession();
  if (!session) return { ok: false as const, error: "Sign in again to continue." };
  const attemptKey = `pos-admin-pin:${session.organizationId}:${session.id}`;
  const locked = attempts.get(attemptKey);
  if (locked && locked.until > Date.now()) {
    return { ok: false as const, error: "Too many attempts. Wait 30 seconds." };
  }
  if (!isFourDigitPin(pin)) return { ok: false as const, error: "Enter a 4-digit admin PIN." };

  const { data: organizationData, error: organizationError } = await supabaseAdmin().from("organizations")
    .select("id,slug,status").eq("id", session.organizationId).maybeSingle();
  throwDatabaseError(organizationError);
  const organization = organizationData ? fromDatabase<{ id: string; slug: string; status: string }>(organizationData) : null;
  if (!organization || organization.status !== "ACTIVE") {
    return { ok: false as const, error: "This practice is unavailable." };
  }
  const { data: adminData, error: adminError } = await supabaseAdmin().from("users")
    .select("id,name,role,organization_id,branch_id,pin_hash")
    .eq("organization_id", organization.id).eq("active", true).eq("role", "SUPER_ADMIN");
  throwDatabaseError(adminError);
  const admins = fromDatabase<{
    id: string; name: string; role: string; organizationId: string; branchId: string; pinHash: string;
  }[]>(adminData ?? []);
  const matchingAdmins = admins.filter((user) => verifyPin(pin, user.pinHash));
  if (matchingAdmins.length !== 1) {
    const count = (locked?.count ?? 0) + 1;
    attempts.set(attemptKey, { count, until: count >= 5 ? Date.now() + 30_000 : 0 });
    return { ok: false as const, error: "Incorrect admin PIN." };
  }

  const admin = matchingAdmins[0];
  attempts.delete(attemptKey);
  await setSessionCookie({
    id: admin.id,
    name: admin.name,
    role: admin.role as SessionUser["role"],
    organizationId: organization.id,
    organizationSlug: organization.slug,
  });
  await writeAudit({
    organizationId: admin.organizationId,
    branchId: admin.branchId,
    userId: admin.id,
    action: "ADMIN_ACCESS",
    entity: "User",
    entityId: admin.id,
  });
  return { ok: true as const, name: admin.name };
}

export async function registerPracticeAction(formData: FormData) {
  if (await getSession()) redirect("/home");
  const name = text(formData, "practiceName");
  const adminName = text(formData, "adminName");
  const pin = text(formData, "pin");
  const email = text(formData, "email");
  const phone = text(formData, "phone");
  const address = text(formData, "address");
  const paymentMethod = text(formData, "paymentMethod");
  const voucherCode = normalizeVoucherCode(text(formData, "voucherCode"));
  const logo = formData.get("clinicLogo");
  if (
    name.length < 2 || adminName.length < 2 || !/^\S+@\S+\.\S+$/.test(email) ||
    phone.length < 5 || address.length < 5 || !isFourDigitPin(pin) ||
    !(logo instanceof File) || logo.size === 0 || logo.size > 5_000_000 ||
    !["image/png", "image/jpeg", "image/webp"].includes(logo.type)
  ) {
    redirect("/register?error=Check%20the%20practice%20details%2C%20logo%2C%20email%2C%20and%204-digit%20PIN.");
  }

  if (!["PAYNOW", "VOUCHER"].includes(paymentMethod)) {
    redirect("/register?error=Choose%20a%20valid%20payment%20method.");
  }
  if (paymentMethod === "VOUCHER" && !isValidVoucherCode(voucherCode)) {
    redirect("/register?error=Enter%20a%20valid%20subscription%20voucher%20code.");
  }
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    redirect("/register?error=Online%20registration%20is%20not%20configured%20yet.");
  }
  if (paymentMethod === "PAYNOW" && (!process.env.PAYNOW_INTEGRATION_ID || !process.env.PAYNOW_INTEGRATION_KEY)) {
    redirect("/register?error=Paynow%20is%20not%20configured%20yet.");
  }

  const slugBase = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 45).replace(/-$/g, "");
  if (!slugBase) redirect("/register?error=Enter%20a%20valid%20practice%20name.");
  let slug = slugBase;
  for (let suffix = 2; suffix <= 100; suffix += 1) {
    const [{ data: organization, error: organizationError }, { data: intent, error: intentError }] = await Promise.all([
      supabaseAdmin().from("organizations").select("id").eq("slug", slug).maybeSingle(),
      billingSupabaseAdmin().from("registration_intents").select("id").eq("slug", slug).maybeSingle(),
    ]);
    throwDatabaseError(organizationError);
    throwDatabaseError(intentError);
    if (!organization && !intent) break;
    slug = `${slugBase}-${suffix}`;
    if (suffix === 100) redirect("/register?error=Could%20not%20reserve%20a%20practice%20URL.");
  }

  const intentId = id();
  const logoPath = `${slug}/clinic-logo`;
  let logoUrl = "";
  try {
    logoUrl = await uploadClinicLogo(logoPath, logo);
    await createRegistrationIntent({
      id: intentId,
      slug,
      practiceName: name,
      adminName,
      email,
      phone,
      address,
      pinHash: hashPin(pin),
      logoUrl,
      paymentMethod,
    });
    if (paymentMethod === "VOUCHER") {
      const completed = await completePracticeRegistration({
        intentId,
        paymentMethod: "VOUCHER",
        codeHash: hashVoucherCode(voucherCode),
      });
      if (!completed) {
        await deleteRegistrationIntent(intentId);
        await removeClinicLogo(logoPath);
        redirect("/register?error=That%20voucher%20is%20invalid%2C%20revoked%2C%20or%20already%20used.");
      }
      redirect(`/register/success?reference=${encodeURIComponent(intentId)}`);
    }
    const paynow = getPaynow(`${appUrl()}/register/success?reference=${encodeURIComponent(intentId)}`);
    const payment = paynow.createPayment(intentId, email);
    payment.add("VetKonnect P.O.S & Management monthly subscription", 5);
    const response = await paynow.send(payment);
    if (!response?.success || !response.redirectUrl || !response.pollUrl) {
      throw new Error(String(response?.error || "Paynow did not return a payment link."));
    }
    await updateRegistrationIntentPollUrl(intentId, String(response.pollUrl));
    redirect(String(response.redirectUrl));
  } catch (error) {
    bubble(error);
    await deleteRegistrationIntent(intentId);
    if (logoUrl) await removeClinicLogo(logoPath).catch(() => undefined);
    redirect("/register?error=Could%20not%20start%20secure%20checkout.%20Please%20try%20again.");
  }
}

export async function addLinkedPracticeAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== "SUPER_ADMIN") throw new Error("Super Admin access required.");

  const { data: adminData, error: adminError } = await supabaseAdmin().from("users")
    .select("id,name,organization_id,branch_id,email,pin_hash,role,active")
    .eq("id", session.id).eq("organization_id", session.organizationId).maybeSingle();
  throwDatabaseError(adminError);
  const admin = adminData ? fromDatabase<{
    id: string;
    name: string;
    organizationId: string;
    branchId: string;
    email: string | null;
    pinHash: string;
    role: string;
    active: boolean;
  }>(adminData) : null;
  if (!admin?.active || admin.role !== "SUPER_ADMIN" || !admin.email) {
    throw new Error("An active Super Admin with an email address is required.");
  }

  const { data: organizationData, error: organizationError } = await supabaseAdmin().from("organizations")
    .select("id,slug,name,logo_url,status")
    .eq("id", session.organizationId).maybeSingle();
  throwDatabaseError(organizationError);
  const organization = organizationData ? fromDatabase<{
    id: string;
    slug: string;
    name: string;
    logoUrl: string | null;
    status: string;
  }>(organizationData) : null;
  if (!organization || organization.status !== "ACTIVE") throw new Error("The current practice is not active.");

  const name = text(formData, "practiceName");
  const phone = text(formData, "phone");
  const address = text(formData, "address");
  const paymentMethod = text(formData, "paymentMethod");
  const voucherCode = normalizeVoucherCode(text(formData, "voucherCode"));
  const fail = (message: string): never => redirect(`/pos?panel=practices&error=${encodeURIComponent(message)}`);
  if (name.length < 2 || phone.length < 5 || address.length < 5) {
    fail("Enter a practice name, phone number, and address.");
  }
  if (!["PAYNOW", "VOUCHER"].includes(paymentMethod)) fail("Choose a valid payment method.");
  if (paymentMethod === "VOUCHER" && !isValidVoucherCode(voucherCode)) fail("Enter a valid subscription voucher code.");
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    fail("Online registration is not configured yet.");
  }
  if (paymentMethod === "PAYNOW" && (!process.env.PAYNOW_INTEGRATION_ID || !process.env.PAYNOW_INTEGRATION_KEY)) {
    fail("Paynow is not configured yet.");
  }

  const slugBase = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 45).replace(/-$/g, "");
  if (!slugBase) fail("Enter a valid practice name.");
  let slug = slugBase;
  let availableSlug = false;
  for (let suffix = 1; suffix <= 100; suffix += 1) {
    slug = suffix === 1 ? slugBase : `${slugBase}-${suffix}`;
    const [{ data: existingOrganization, error: existingOrganizationError }, { data: existingIntent, error: existingIntentError }] = await Promise.all([
      supabaseAdmin().from("organizations").select("id").eq("slug", slug).maybeSingle(),
      billingSupabaseAdmin().from("registration_intents").select("id").eq("slug", slug).maybeSingle(),
    ]);
    throwDatabaseError(existingOrganizationError);
    throwDatabaseError(existingIntentError);
    if (!existingOrganization && !existingIntent) {
      availableSlug = true;
      break;
    }
  }
  if (!availableSlug) fail("Could not reserve a practice URL.");

  const intentId = id();
  try {
    await createRegistrationIntent({
      id: intentId,
      slug,
      practiceName: name,
      adminName: admin.name,
      email: admin.email,
      phone,
      address,
      pinHash: admin.pinHash,
      logoUrl: organization.logoUrl ?? "/vetkonnect-logo.png",
      paymentMethod,
      parentOrganizationId: organization.id,
      parentUserId: admin.id,
    });
    if (paymentMethod === "VOUCHER") {
      const completed = await completePracticeRegistration({
        intentId,
        paymentMethod: "VOUCHER",
        codeHash: hashVoucherCode(voucherCode),
      });
      if (!completed) {
        await deleteRegistrationIntent(intentId);
        fail("That voucher is invalid, revoked, or already used.");
      }
      redirect("/pos?panel=practices&saved=1");
    }

    const paynow = getPaynow(`${appUrl()}/register/success?reference=${encodeURIComponent(intentId)}`);
    const payment = paynow.createPayment(intentId, admin.email);
    payment.add("VetKonnect P.O.S & Management monthly subscription", 5);
    const response = await paynow.send(payment);
    if (!response?.success || !response.redirectUrl || !response.pollUrl) {
      throw new Error(String(response?.error || "Paynow did not return a payment link."));
    }
    await updateRegistrationIntentPollUrl(intentId, String(response.pollUrl));
    redirect(String(response.redirectUrl));
  } catch (error) {
    bubble(error);
    console.error("Linked practice registration failed.", error);
    try {
      await deleteRegistrationIntent(intentId);
    } catch (cleanupError) {
      console.error("Could not remove the failed linked-practice registration intent.", cleanupError);
    }
    redirectToPos("practices", error instanceof Error ? error.message : "Could not complete the linked-practice registration.");
  }
}

export async function copyLinkedCatalogAction(formData: FormData) {
  const user = await actor();
  if (user.role !== "SUPER_ADMIN") throw new Error("Super Admin access required.");
  const sourceOrganizationId = text(formData, "sourceOrganizationId");
  const targetOrganizationId = text(formData, "targetOrganizationId");
  if (!sourceOrganizationId || !targetOrganizationId || sourceOrganizationId === targetOrganizationId) {
    redirectToPos("practices", "Choose two different practices.");
  }

  try {
    const { data, error } = await supabaseAdmin().rpc("copy_linked_catalog", {
      p_actor_user_id: user.id,
      p_actor_organization_id: user.organizationId,
      p_source_organization_id: sourceOrganizationId,
      p_target_organization_id: targetOrganizationId,
    });
    throwDatabaseError(error);
    const result = fromDatabase<{
      productsCopied: number;
      productsSkipped: number;
      medicinesCopied: number;
      medicinesSkipped: number;
      suppliersAdded: number;
      categoriesAdded: number;
    }>(data);
    await writeAudit({
      organizationId: user.organizationId,
      branchId: user.branchId,
      userId: user.id,
      action: "IMPORT_LINKED_CATALOG",
      entity: "PracticeCatalog",
      entityId: targetOrganizationId,
      details: { sourceOrganizationId, ...result },
    });
    revalidatePath("/pos");
    const query = new URLSearchParams({
      panel: "practices",
      catalogImport: "1",
      productsCopied: String(result.productsCopied),
      productsSkipped: String(result.productsSkipped),
      medicinesCopied: String(result.medicinesCopied),
      medicinesSkipped: String(result.medicinesSkipped),
    });
    redirect(`/pos?${query.toString()}`);
  } catch (error) {
    bubble(error);
    redirectToPos("practices", error instanceof Error ? error.message : "Could not copy the catalog.");
  }
}

export async function switchLinkedPracticeAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== "SUPER_ADMIN") throw new Error("Super Admin access required.");
  const { data: currentUserData, error: currentUserError } = await supabaseAdmin().from("users")
    .select("id,role,active")
    .eq("id", session.id).eq("organization_id", session.organizationId).maybeSingle();
  throwDatabaseError(currentUserError);
  if (!currentUserData?.active || currentUserData.role !== "SUPER_ADMIN") {
    throw new Error("An active Super Admin account is required.");
  }
  const direction = text(formData, "direction");
  let targetUserId: string;
  let targetOrganizationId: string;
  if (direction === "linked") {
    const practiceOrganizationId = text(formData, "practiceOrganizationId");
    const { data, error } = await billingSupabaseAdmin().from("linked_practices")
      .select("practice_user_id,practice_organization_id")
      .eq("owner_organization_id", session.organizationId)
      .eq("practice_organization_id", practiceOrganizationId)
      .maybeSingle();
    throwDatabaseError(error);
    if (!data) throw new Error("You do not have access to that practice.");
    targetUserId = data.practice_user_id;
    targetOrganizationId = data.practice_organization_id;
  } else if (direction === "owner") {
    const { data, error } = await billingSupabaseAdmin().from("linked_practices")
      .select("owner_user_id,owner_organization_id")
      .eq("practice_organization_id", session.organizationId)
      .maybeSingle();
    throwDatabaseError(error);
    if (!data) throw new Error("You do not have access to the originating practice.");
    targetUserId = data.owner_user_id;
    targetOrganizationId = data.owner_organization_id;
  } else {
    throw new Error("Invalid practice switch request.");
  }

  const [{ data: userData, error: userError }, { data: organizationData, error: organizationError }] = await Promise.all([
    supabaseAdmin().from("users").select("id,name,role,organization_id,branch_id,active")
      .eq("id", targetUserId).eq("organization_id", targetOrganizationId).maybeSingle(),
    supabaseAdmin().from("organizations").select("id,slug,status").eq("id", targetOrganizationId).maybeSingle(),
  ]);
  throwDatabaseError(userError);
  throwDatabaseError(organizationError);
  const targetUser = userData ? fromDatabase<{
    id: string; name: string; role: string; organizationId: string; branchId: string; active: boolean;
  }>(userData) : null;
  const targetOrganization = organizationData ? fromDatabase<{ id: string; slug: string; status: string }>(organizationData) : null;
  if (!targetUser?.active || targetUser.role !== "SUPER_ADMIN" || !targetOrganization || targetOrganization.status !== "ACTIVE") {
    throw new Error("The linked practice account is not active.");
  }

  await setSessionCookie({
    id: targetUser.id,
    name: targetUser.name,
    role: "SUPER_ADMIN",
    organizationId: targetOrganization.id,
    organizationSlug: targetOrganization.slug,
  });
  await writeAudit({
    organizationId: targetUser.organizationId,
    branchId: targetUser.branchId,
    userId: targetUser.id,
    action: "SWITCH_PRACTICE",
    entity: "Organization",
    entityId: targetOrganization.id,
  });
  redirect(tenantUrl(targetOrganization.slug, "/pos?panel=practices"));
}

export async function setOrganizationStatusAction(formData: FormData) {
  const session = await getSession();
  if (!session || session.role !== "PLATFORM_ADMIN") throw new Error("Platform admin access required.");
  const { data: platformAdminData, error: adminError } = await supabaseAdmin().from("users")
    .select("id,organization_id,branch_id,role,active")
    .eq("id", session.id).eq("organization_id", session.organizationId).maybeSingle();
  throwDatabaseError(adminError);
  const platformAdmin = platformAdminData ? fromDatabase<{
    id: string; organizationId: string; branchId: string; role: string; active: boolean;
  }>(platformAdminData) : null;
  if (!platformAdmin?.active || platformAdmin.role !== "PLATFORM_ADMIN") throw new Error("Platform admin access required.");
  const organizationId = text(formData, "organizationId");
  const status = text(formData, "status");
  if (!organizationId || !["ACTIVE", "SUSPENDED"].includes(status)) throw new Error("Invalid account update.");
  const { data: targetData, error: targetError } = await supabaseAdmin().from("organizations")
    .select("id,slug").eq("id", organizationId).maybeSingle();
  throwDatabaseError(targetError);
  const target = targetData ? fromDatabase<{ id: string; slug: string }>(targetData) : null;
  if (!target || target.slug === "0000000") throw new Error("The platform account cannot be changed here.");
  const { error: updateError } = await supabaseAdmin().from("organizations").update({ status })
    .eq("id", organizationId);
  throwDatabaseError(updateError);
  await writeAudit({
    organizationId: platformAdmin.organizationId,
    branchId: platformAdmin.branchId,
    userId: platformAdmin.id,
    action: "ACCOUNT_STATUS_CHANGED",
    entity: "Organization",
    entityId: organizationId,
    details: { slug: target.slug, status },
  });
  revalidatePath("/platform");
  revalidatePath("/platform/practices");
}

export async function unlockWithPin(pin: string) {
  const user = await actor();
  const { data, error } = await supabaseAdmin().from("users").select("pin_hash")
    .eq("id", user.id).eq("organization_id", user.organizationId).maybeSingle();
  throwDatabaseError(error);
  const row = data ? fromDatabase<{ pinHash: string }>(data) : null;
  if (!row || !verifyPin(pin, row.pinHash)) return { ok: false as const, error: "Incorrect PIN." };
  return { ok: true as const };
}

export async function openNotification(id: string) {
  const user = await actor();
  const { data, error } = await supabaseAdmin().from("notifications")
    .select("id,read_at").eq("id", id).eq("organization_id", user.organizationId).eq("user_id", user.id).maybeSingle();
  throwDatabaseError(error);
  const note = data ? fromDatabase<{ id: string; readAt: Date | null }>(data) : null;
  if (!note) redirect("/home");
  if (!note.readAt) {
    const { error: updateError } = await supabaseAdmin().from("notifications")
      .update({ read_at: new Date().toISOString() }).eq("id", note.id).eq("user_id", user.id);
    throwDatabaseError(updateError);
  }
  revalidatePath("/pos");
  redirect("/pos?panel=notifications");
}

export async function pollAdminNotificationsAction(after: string) {
  const user = await actor();
  if (user.role !== "SUPER_ADMIN") {
    return { ok: false as const, error: "Practice Super Admin access required." };
  }
  if (typeof after !== "string" || !after.trim()) {
    return { ok: false as const, error: "A valid notification cursor is required." };
  }
  const cursor = new Date(after);
  if (Number.isNaN(cursor.getTime())) {
    return { ok: false as const, error: "A valid notification cursor is required." };
  }
  try {
    const { data, error } = await supabaseAdmin().from("notifications")
      .select("id,title,body,created_at,href")
      .eq("organization_id", user.organizationId)
      .eq("branch_id", user.branchId)
      .eq("user_id", user.id)
      .gt("created_at", cursor.toISOString())
      .order("created_at", { ascending: true })
      .limit(50);
    throwDatabaseError(error);
    const notifications = fromDatabase<{
      id: string;
      title: string;
      body: string;
      createdAt: Date;
      href: string | null;
    }[]>(data ?? []);
    return { ok: true as const, notifications, serverNow: new Date().toISOString() };
  } catch (error) {
    bubble(error);
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Could not check for new notifications.",
    };
  }
}

export async function markNotificationReadAction(notificationId: string) {
  const user = await actor();
  try {
    if (!notificationId.trim()) throw new Error("Select a notification.");
    const { data, error } = await supabaseAdmin().from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", notificationId).eq("organization_id", user.organizationId).eq("user_id", user.id)
      .select("id").maybeSingle();
    throwDatabaseError(error);
    if (!data) throw new Error("Notification not found.");
    revalidatePath("/pos");
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not update notification." };
  }
}

export async function signOut() {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const { data, error } = await supabaseAdmin().from("users")
    .select("id,organization_id,branch_id,active")
    .eq("id", session.id).eq("organization_id", session.organizationId).maybeSingle();
  throwDatabaseError(error);
  const user = data ? fromDatabase<{ id: string; organizationId: string; branchId: string; active: boolean }>(data) : null;
  await clearSessionCookie();
  if (user) {
    await writeAudit({
      organizationId: user.organizationId,
      branchId: user.branchId,
      userId: user.id,
      action: "LOGOUT",
      entity: "User",
      entityId: user.id,
    });
  }
  redirect(session.role === "PLATFORM_ADMIN" ? "/platform/login" : tenantUrl(session.organizationSlug));
}

export async function createOwnerAction(formData: FormData) {
  const user = await actor();
  try {
    const owner = await createOwner(user, {
      fullName: text(formData, "fullName"),
      mobile: text(formData, "mobile"),
      altMobile: text(formData, "altMobile"),
      email: text(formData, "email"),
      address: text(formData, "address"),
      notes: text(formData, "notes"),
    });
    redirect(`/pos?panel=clients&clientId=${owner.id}`);
  } catch (error) {
    bubble(error);
    redirect(`/pos?panel=clients&error=${encodeURIComponent(error instanceof Error ? error.message : "Could not save")}`);
  }
}

export async function createClientOnboardingAction(input: {
  owner: { fullName: string; mobile: string; email?: string; address?: string };
  pets: { name: string; species: string; breed?: string; sex: string; dob?: string; estimatedAge?: string }[];
}) {
  const user = await actor();
  if (!input || typeof input !== "object" || !input.owner || !Array.isArray(input.pets)) {
    return { ok: false as const, error: "Enter the client and pet details." };
  }
  const owner = {
    fullName: typeof input.owner.fullName === "string" ? input.owner.fullName.trim() : "",
    mobile: typeof input.owner.mobile === "string" ? input.owner.mobile.trim() : "",
    email: typeof input.owner.email === "string" ? input.owner.email.trim() : "",
    address: typeof input.owner.address === "string" ? input.owner.address.trim() : "",
  };
  if (owner.fullName.length < 2 || owner.fullName.length > 120 || owner.mobile.length < 7 || owner.mobile.length > 30) {
    return { ok: false as const, error: "Enter a valid client name and mobile number." };
  }
  if (owner.email.length > 254 || owner.address.length > 300) {
    return { ok: false as const, error: "Some client details are too long." };
  }
  if (input.pets.length < 1 || input.pets.length > 8) {
    return { ok: false as const, error: "Add between one and eight pets." };
  }
  const pets = input.pets.map((pet) => ({
    name: typeof pet?.name === "string" ? pet.name.trim() : "",
    species: typeof pet?.species === "string" ? pet.species : "",
    breed: typeof pet?.breed === "string" ? pet.breed.trim() : "",
    sex: typeof pet?.sex === "string" ? pet.sex : "",
    dob: typeof pet?.dob === "string" ? pet.dob : "",
    estimatedAge: typeof pet?.estimatedAge === "string" ? pet.estimatedAge.trim() : "",
  }));
  if (pets.some((pet) =>
    !pet.name || pet.name.length > 100 ||
    !SPECIES.some((species) => species === pet.species) ||
    !SEXES.some((sex) => sex === pet.sex) ||
    pet.breed.length > 100 ||
    pet.estimatedAge.length > 40 ||
    (pet.dob !== "" && (!/^\d{4}-\d{2}-\d{2}$/.test(pet.dob) || Number.isNaN(new Date(`${pet.dob}T00:00:00`).getTime()))),
  )) {
    return { ok: false as const, error: "Check each pet's name, species, sex, and date of birth." };
  }

  let ownerName = "";
  const savedPetNames: string[] = [];
  try {
    const savedOwner = await createOwner(user, owner);
    ownerName = savedOwner.fullName;
    for (const pet of pets) {
      await createPatient(user, {
        ownerId: savedOwner.id,
        ...pet,
      });
      savedPetNames.push(pet.name);
    }
    revalidatePath("/owners");
    revalidatePath("/patients");
    revalidatePath("/pos");
    return { ok: true as const, ownerName, petNames: savedPetNames };
  } catch (error) {
    bubble(error);
    const message = error instanceof Error ? error.message : "Could not save the client details.";
    return {
      ok: false as const,
      error: ownerName
        ? `Client ${ownerName} and ${savedPetNames.length} pet(s) were saved, but the rest could not be completed. ${message}`
        : message,
      partial: Boolean(ownerName),
    };
  }
}

export async function updateOwnerAction(formData: FormData) {
  const user = await actor();
  const ownerId = text(formData, "ownerId");
  try {
    await updateOwner(user, ownerId, {
      fullName: text(formData, "fullName"),
      mobile: text(formData, "mobile"),
      altMobile: text(formData, "altMobile"),
      email: text(formData, "email"),
      address: text(formData, "address"),
      notes: text(formData, "notes"),
    });
    redirect(`/owners/${ownerId}`);
  } catch (error) {
    bubble(error);
    redirect(`/owners/${ownerId}/edit?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not save")}`);
  }
}

export async function createPatientAction(formData: FormData) {
  const user = await actor();
  const ownerId = text(formData, "ownerId");
  try {
    await createPatient(user, {
      ownerId: ownerId || undefined,
      owner: ownerId
        ? undefined
        : {
            fullName: text(formData, "ownerName"),
            mobile: text(formData, "ownerMobile"),
            altMobile: text(formData, "ownerAlt"),
            email: text(formData, "ownerEmail"),
            address: text(formData, "ownerAddress"),
          },
      name: text(formData, "name"),
      species: text(formData, "species") || "Dog",
      breed: text(formData, "breed"),
      sex: text(formData, "sex") || "Unknown",
      dob: text(formData, "dob"),
      estimatedAge: text(formData, "estimatedAge"),
      colour: text(formData, "colour"),
      weight: num(formData, "weight"),
      microchip: text(formData, "microchip"),
      spayedNeutered: text(formData, "spayedNeutered"),
      identifyingMarks: text(formData, "identifyingMarks"),
      allergies: text(formData, "allergies"),
      clinicalAlerts: text(formData, "clinicalAlerts"),
      notes: text(formData, "notes"),
    });
    redirectToPos("patients");
  } catch (error) {
    bubble(error);
    redirectToPos("patients", error instanceof Error ? error.message : "Could not save");
  }
}

export async function checkInKennelPatientAction(formData: FormData) {
  const user = await actor();
  try {
    await checkInKennelPatient(user, {
      patientId: text(formData, "patientId"),
      kennelName: text(formData, "kennelName"),
      notes: text(formData, "admissionNotes"),
    });
    redirectToPos("patients");
  } catch (error) {
    bubble(error);
    redirectToPos("patients", error instanceof Error ? error.message : "Could not check in the patient.");
  }
}

export async function checkOutKennelPatientAction(formData: FormData) {
  const user = await actor();
  try {
    await checkOutKennelPatient(user, {
      stayId: text(formData, "stayId"),
      notes: text(formData, "dischargeNotes"),
    });
    redirectToPos("patients");
  } catch (error) {
    bubble(error);
    redirectToPos("patients", error instanceof Error ? error.message : "Could not check out the patient.");
  }
}

export async function updatePatientAction(formData: FormData) {
  const user = await actor();
  const patientId = text(formData, "patientId");
  try {
    await updatePatient(user, patientId, {
      name: text(formData, "name"),
      species: text(formData, "species"),
      breed: text(formData, "breed"),
      sex: text(formData, "sex"),
      dob: text(formData, "dob"),
      estimatedAge: text(formData, "estimatedAge"),
      colour: text(formData, "colour"),
      weight: num(formData, "weight"),
      microchip: text(formData, "microchip"),
      spayedNeutered: text(formData, "spayedNeutered"),
      identifyingMarks: text(formData, "identifyingMarks"),
      allergies: text(formData, "allergies"),
      clinicalAlerts: text(formData, "clinicalAlerts"),
      notes: text(formData, "notes"),
      status: text(formData, "status") || "ACTIVE",
    });
    redirect(`/patients/${patientId}`);
  } catch (error) {
    bubble(error);
    redirect(
      `/patients/${patientId}/edit?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not save")}`,
    );
  }
}

export async function uploadPhotoAction(formData: FormData) {
  const user = await actor();
  const patientId = text(formData, "patientId");
  const file = formData.get("photo");
  if (!(file instanceof File) || file.size === 0) return { ok: false as const, error: "Choose a photo." };
  if (file.size > 4_000_000) return { ok: false as const, error: "Use a photo under 4 MB." };
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    return { ok: false as const, error: "Choose a PNG, JPEG, or WebP photo." };
  }
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) return { ok: false as const, error: "Choose a valid patient." };
  const objectPath = await uploadPatientPhoto(user.organizationId, patientId, file);
  await savePatientPhoto(user, patientId, objectPath);
  revalidatePath(`/patients/${patientId}`);
  return { ok: true as const };
}

export async function startVisitAction(patientId: string) {
  const user = await actor();
  try {
    const visit = await openVisit(user, patientId);
    redirect(`/visit/${visit.id}`);
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not start the visit." };
  }
}

export async function saveVisitAction(input: {
  visitId: string;
  step?: string;
  veterinarianId?: string | null;
  presentingComplaint?: string;
  history?: string;
  weight?: number | null;
  temperature?: number | null;
  examination?: string;
  treatmentNotes?: string;
  clinicalNotes?: string;
  followUpDate?: string | null;
}) {
  const user = await actor();
  try {
    await saveVisit(user, input);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not save." };
  }
}

export async function savePatientPosNoteAction(input: {
  patientId: string;
  notes: string;
}) {
  const user = await actor();
  try {
    const note = await savePatientPosNote(user, input);
    revalidatePath(`/patients/${input.patientId}`);
    return { ok: true as const, noteId: note.id };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not save the patient note." };
  }
}

export async function setServicesAction(visitId: string, serviceIds: string[]) {
  const user = await actor();
  try {
    await setVisitServices(user, visitId, serviceIds);
    revalidatePath(`/visit/${visitId}`);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not update services." };
  }
}

export async function addMedicationAction(input: {
  visitId: string;
  medicationId: string;
  batchId: string;
  quantity: number;
  dose?: string;
}) {
  const user = await actor();
  try {
    await addVisitMedication(user, input);
    revalidatePath(`/visit/${input.visitId}`);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not add medicine." };
  }
}

export async function removeMedicationAction(visitId: string, lineId: string) {
  const user = await actor();
  try {
    await removeVisitMedication(user, lineId);
    revalidatePath(`/visit/${visitId}`);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not remove medicine." };
  }
}

export async function addDiagnosisAction(visitId: string, label: string) {
  const user = await actor();
  try {
    await addDiagnosis(user, visitId, label);
    revalidatePath(`/visit/${visitId}`);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not add diagnosis." };
  }
}

export async function confirmVaccinationAction(input: {
  visitId: string;
  lineId: string;
  disease?: string;
  dose?: string;
  nextDue?: string;
}) {
  const user = await actor();
  try {
    await confirmVaccination(user, input);
    revalidatePath(`/visit/${input.visitId}`);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not confirm vaccination." };
  }
}

export async function payVisitAction(input: {
  visitId: string;
  method: string;
  received?: number | null;
  reference?: string | null;
  expectedTotal?: number;
}) {
  const user = await actor();
  try {
    const sale = await payVisit(user, input);
    redirect(`/receipts/${sale.id}?auto=1`);
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Payment was not completed." };
  }
}

export async function checkoutAction(input: {
  ownerId?: string;
  patientId?: string;
  lines: {
    itemType: "SERVICE" | "MEDICATION" | "PRODUCT" | "CUSTOM";
    itemId?: string;
    batchId?: string | null;
    quantity: number;
    name?: string;
    unitPrice?: number;
    unitPriceOverride?: number;
  }[];
  method: string;
  received?: number | null;
  reference?: string | null;
  expectedTotal?: number;
}) {
  const user = await actor();
  try {
    const custom = input.lines.filter((line) => line.itemType === "CUSTOM");
    const hasTreatmentPriceOverrides = input.lines.some((line) => line.unitPriceOverride != null);
    if (hasTreatmentPriceOverrides && user.role !== "VET" && user.role !== "SUPER_ADMIN") {
      return { ok: false as const, error: "Only a veterinarian or Super Admin can adjust a Treatment total." };
    }
    if (input.lines.some((line) => line.unitPriceOverride != null &&
      (!Number.isFinite(line.unitPriceOverride) || line.unitPriceOverride < 0))) {
      return { ok: false as const, error: "Treatment item prices must be valid non-negative amounts." };
    }
    if (input.lines.some((line) => line.itemType === "CUSTOM" && line.unitPriceOverride != null)) {
      return { ok: false as const, error: "Only injection items in a Treatment bundle can have adjusted prices." };
    }
    if (custom.length && user.role !== "VET" && user.role !== "SUPER_ADMIN") {
      return { ok: false as const, error: "Only a veterinarian can add a custom consult." };
    }
    for (const line of custom) {
      if (!line.name?.trim()) return { ok: false as const, error: "Name the custom consult." };
      if (line.unitPrice == null || line.unitPrice < 0) return { ok: false as const, error: "Enter the consult fee." };
    }
    const resolvedCatalog = await buildDirectSaleLines(
      input.lines
        .filter((line) => line.itemType !== "CUSTOM")
        .map((line) => ({
          itemType: line.itemType as "SERVICE" | "MEDICATION" | "PRODUCT",
          itemId: line.itemId || "",
          batchId: line.batchId,
          quantity: line.quantity,
          unitPriceOverride: line.unitPriceOverride,
        })),
    );
    if (hasTreatmentPriceOverrides) {
      const injectionLines = resolvedCatalog.filter((line) =>
        (line.itemType === "MEDICATION" || line.itemType === "PRODUCT") &&
        [line.name, line.printName ?? ""].some((name) => name.trim().toUpperCase().startsWith("INJ-")),
      );
      const distinctInjectionItems = new Set(injectionLines.map((line) => `${line.itemType}:${line.itemId}`));
      const hasConsultation = [...resolvedCatalog, ...custom].some((line) =>
        (line.itemType === "SERVICE" || line.itemType === "CUSTOM") &&
        /\bconsultation\b/i.test(`${line.name} ${"printName" in line ? line.printName ?? "" : ""}`),
      );
      if (!hasConsultation || distinctInjectionItems.size < 2) {
        return { ok: false as const, error: "A Treatment total can only be adjusted when a consultation and multiple INJ- items are in the cart." };
      }
    }
    const catalog: SaleLine[] = resolvedCatalog.map((line) => ({
      itemType: line.itemType,
      itemId: line.itemId,
      batchId: line.batchId,
      name: line.name,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      unitCostPrice: line.unitCostPrice,
      useLotPrice: line.useLotPrice,
      skipStock: line.skipStock,
    }));
    const lines = [
      ...catalog,
      ...custom.map((line) => ({
        itemType: "CUSTOM" as const,
        itemId: "",
        name: line.name!.trim(),
        quantity: line.quantity,
        unitPrice: line.unitPrice!,
      })),
    ];
    let patient: { id: string; ownerId: string | null } | null = null;
    let ownerId: string | null = input.ownerId || null;
    if (input.patientId) {
      const { data: patientData, error: patientError } = await supabaseAdmin().from("patients")
        .select("id,owner_id").eq("id", input.patientId).eq("organization_id", user.organizationId).maybeSingle();
      throwDatabaseError(patientError);
      patient = patientData ? fromDatabase<{ id: string; ownerId: string | null }>(patientData) : null;
      if (!patient) return { ok: false as const, error: "That patient is no longer available." };
      if (ownerId && patient.ownerId && ownerId !== patient.ownerId) {
        return { ok: false as const, error: "The selected client does not own this patient." };
      }
      ownerId = patient.ownerId ?? ownerId;
    }
    if (ownerId) {
      const { data: owner, error: ownerError } = await supabaseAdmin().from("owners").select("id")
        .eq("id", ownerId).eq("organization_id", user.organizationId).maybeSingle();
      throwDatabaseError(ownerError);
      if (!owner) return { ok: false as const, error: "That client is no longer available." };
    }
    const sale = await commitSale(user, {
      lines,
      method: input.method,
      received: input.received,
      reference: input.reference,
      expectedTotal: input.expectedTotal,
      patientId: patient?.id,
      ownerId,
      veterinarianId: user.role === "VET" || user.role === "SUPER_ADMIN" ? user.id : null,
    });
    revalidatePath("/pos");
    return { ok: true as const, saleId: sale.id, receiptNumber: sale.receiptNumber };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Payment was not completed." };
  }
}

export async function recordCatalogSearchSelectionAction(input: {
  itemType: "SERVICE" | "MEDICATION" | "PRODUCT";
  itemId: string;
}) {
  const user = await actor();
  if (!input.itemId.trim()) return { ok: false as const, error: "Choose a catalog item." };
  try {
    const { error } = await supabaseAdmin().rpc("record_pos_catalog_search_selection", {
      p_user_id: user.id,
      p_organization_id: user.organizationId,
      p_branch_id: user.branchId,
      p_item_type: input.itemType,
      p_item_id: input.itemId,
    });
    throwDatabaseError(error);
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not record item search activity." };
  }
}

export async function refundAction(formData: FormData) {
  const user = await actor();
  const saleId = text(formData, "saleId");
  try {
    await refundSale(user, saleId, text(formData, "reason"));
    redirect(`/sales/${saleId}`);
  } catch (error) {
    bubble(error);
    redirect(`/sales/${saleId}?error=${encodeURIComponent(error instanceof Error ? error.message : "Refund failed")}`);
  }
}

export async function saveSaleFolioAction(saleId: string, rawFolioNumber: string) {
  const user = await actor();
  if (user.role !== "SUPER_ADMIN") throw new Error("Only a Super Admin can set a Folio number.");
  const folioNumber = rawFolioNumber.trim();
  if (folioNumber.length > 40) throw new Error("Folio numbers must be 40 characters or fewer.");
  const { data, error } = await supabaseAdmin().rpc("set_sale_folio_number", {
    p_sale_id: saleId,
    p_organization_id: user.organizationId,
    p_branch_id: user.branchId,
    p_user_id: user.id,
    p_folio_number: folioNumber,
  });
  throwDatabaseError(error);
  revalidatePath("/pos");
  revalidatePath("/sales");
  revalidatePath(`/sales/${saleId}`);
  revalidatePath(`/receipts/${saleId}`);
  return { ok: true as const, folioNumber: data ?? "" };
}

export async function saveSaleDateAction(saleId: string, rawDate: string) {
  const user = await actor();
  if (user.role !== "SUPER_ADMIN") throw new Error("Only a Super Admin can change a transaction date.");
  const transactionDate = rawDate.trim();
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(transactionDate)
    ? new Date(`${transactionDate}T00:00:00.000Z`)
    : null;
  if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== transactionDate) {
    throw new Error("Choose a valid transaction date.");
  }
  const { error } = await supabaseAdmin().rpc("set_sale_transaction_date", {
    p_sale_id: saleId,
    p_organization_id: user.organizationId,
    p_branch_id: user.branchId,
    p_user_id: user.id,
    p_transaction_date: transactionDate,
  });
  throwDatabaseError(error);
  revalidatePath("/pos");
  revalidatePath("/sales");
  revalidatePath(`/sales/${saleId}`);
  revalidatePath(`/receipts/${saleId}`);
  revalidatePath("/reports");
  revalidatePath("/platform/analytics");
  return { ok: true as const };
}

export async function deleteSaleAction(saleId: string) {
  const user = await actor();
  if (user.role !== "SUPER_ADMIN") throw new Error("Only a Super Admin can delete transactions.");
  const { error } = await supabaseAdmin().rpc("delete_sale_transaction", {
    p_sale_id: saleId,
    p_organization_id: user.organizationId,
    p_branch_id: user.branchId,
    p_user_id: user.id,
  });
  throwDatabaseError(error);
  revalidatePath("/pos");
  revalidatePath("/sales");
  revalidatePath(`/sales/${saleId}`);
  revalidatePath(`/receipts/${saleId}`);
  return { ok: true as const };
}

export async function externalVaccineAction(formData: FormData) {
  const user = await actor();
  const patientId = text(formData, "patientId");
  try {
    await recordExternalVaccination(user, {
      patientId,
      vaccineName: text(formData, "vaccineName"),
      disease: text(formData, "disease"),
      batchNumber: text(formData, "batchNumber"),
      clinic: text(formData, "clinic"),
      veterinarian: text(formData, "veterinarian"),
      administeredAt: text(formData, "administeredAt"),
      nextDue: text(formData, "nextDue"),
    });
    redirect(`/patients/${patientId}?tab=vaccines`);
  } catch (error) {
    bubble(error);
    redirect(
      `/patients/${patientId}?tab=vaccines&error=${encodeURIComponent(error instanceof Error ? error.message : "Could not save")}`,
    );
  }
}

export async function prescriptionAction(input: {
  patientId: string;
  visitId?: string;
  notes?: string;
  items: {
    medicationName: string;
    strength?: string;
    dose?: string;
    route?: string;
    frequency?: string;
    duration?: string;
    quantity?: string;
    instructions?: string;
    repeats?: number;
  }[];
}) {
  const user = await actor();
  try {
    const prescription = await createPrescription(user, input);
    redirect(`/prescriptions/${prescription.id}?auto=1`);
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not save the prescription." };
  }
}

export async function receiveAction(formData: FormData) {
  const user = await actor();
  const kind = text(formData, "kind");
  try {
    if (kind === "PRODUCT") {
      await receiveProduct(user, {
        productId: text(formData, "productId"),
        quantity: num(formData, "quantity") ?? 0,
        supplierId: text(formData, "supplierId"),
        costPrice: num(formData, "costPrice"),
        sellingPrice: num(formData, "sellingPrice"),
        reason: text(formData, "reason"),
      });
    } else {
      await receiveMedication(user, {
        medicationId: text(formData, "medicationId"),
        batchNumber: text(formData, "batchNumber"),
        expiryDate: text(formData, "expiryDate"),
        quantity: num(formData, "quantity") ?? 0,
        supplierId: text(formData, "supplierId"),
        costPrice: num(formData, "costPrice"),
        sellingPrice: num(formData, "sellingPrice"),
        reason: text(formData, "reason"),
      });
    }
    redirectToPos("stock");
  } catch (error) {
    bubble(error);
    redirectToPos("stock", error instanceof Error ? error.message : "Could not receive stock");
  }
}

export async function recordExpenseAction(formData: FormData) {
  const user = await actor();
  const amount = num(formData, "amount");
  const purpose = text(formData, "purpose");
  try {
    if (amount == null || amount < 0.01 || amount > 9999999999.99) {
      throw new Error("Enter an expense amount between 0.01 and 9,999,999,999.99.");
    }
    if (purpose.length < 1 || purpose.length > 250) {
      throw new Error("Describe the expense in 1 to 250 characters.");
    }
    const { error } = await supabaseAdmin().rpc("record_expense", {
      p_expense_id: id(),
      p_organization_id: user.organizationId,
      p_branch_id: user.branchId,
      p_user_id: user.id,
      p_amount: amount,
      p_purpose: purpose,
    });
    throwDatabaseError(error);
    revalidatePath("/pos");
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not record expense." };
  }
}

export async function stockTakeAction(input: {
  itemType: "MEDICATION" | "PRODUCT";
  itemId: string;
  batchId?: string | null;
  actual: number;
  reason?: string;
}) {
  const user = await actor();
  try {
    const result = await adjustStock(user, input);
    revalidatePath("/stock-take");
    revalidatePath("/inventory");
    return { ok: true as const, ...result };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not adjust stock." };
  }
}

export async function addInventoryCategoryAction(name: string) {
  const user = await actor();
  try {
    const category = await saveInventoryCategory(user, name);
    revalidatePath("/pos");
    return { ok: true as const, category: { value: category.name, label: category.name } };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not add the category." };
  }
}

export async function removeInventoryCategoryAction(name: string) {
  const user = await actor();
  try {
    await removeInventoryCategory(user, name);
    revalidatePath("/pos");
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not remove the category." };
  }
}

export async function syncNowAction() {
  await actor();
  const result = await checkSupabaseConnection();
  revalidatePath("/sync");
  revalidatePath("/admin/sync");
  return result;
}

export async function checkSupabaseConnectionAction() {
  await actor();
  return checkSupabaseConnection();
}

export async function syncOfflineCheckoutAction(input: {
  saleId: string;
  createdByUserId: string;
  patientId?: string;
  lines: {
    itemType: "SERVICE" | "MEDICATION" | "PRODUCT" | "CUSTOM";
    itemId?: string;
    batchId?: string;
    quantity: number;
    name?: string;
    unitPrice?: number;
  }[];
  method: string;
  received: number | null;
  reference: string;
}) {
  const user = await actor();
  if (!input.saleId || input.createdByUserId !== user.id) {
    return { ok: false as const, error: "This saved sale does not belong to your signed-in account." };
  }
  try {
    const custom = input.lines.filter((line) => line.itemType === "CUSTOM");
    if (custom.length && user.role !== "VET" && user.role !== "SUPER_ADMIN") {
      return { ok: false as const, error: "Only a veterinarian can add a custom consult." };
    }
    for (const line of custom) {
      if (!line.name?.trim() || line.unitPrice == null || line.unitPrice < 0) {
        return { ok: false as const, error: "A saved custom consult has invalid details." };
      }
    }
    const catalog = await buildDirectSaleLines(
      input.lines.filter((line) => line.itemType !== "CUSTOM").map((line) => ({
        itemType: line.itemType as "SERVICE" | "MEDICATION" | "PRODUCT",
        itemId: line.itemId || "",
        batchId: line.batchId,
        quantity: line.quantity,
      })),
    );
    const lines = [
      ...catalog,
      ...custom.map((line) => ({
        itemType: "CUSTOM" as const,
        itemId: "",
        name: line.name!.trim(),
        quantity: line.quantity,
        unitPrice: line.unitPrice!,
      })),
    ];
    let patient: { id: string; ownerId: string | null } | null = null;
    if (input.patientId) {
      const { data, error } = await supabaseAdmin().from("patients").select("id,owner_id")
        .eq("id", input.patientId).eq("organization_id", user.organizationId).maybeSingle();
      throwDatabaseError(error);
      patient = data ? fromDatabase<{ id: string; ownerId: string | null }>(data) : null;
      if (!patient) return { ok: false as const, error: "The patient on this saved sale is no longer available." };
    }
    const sale = await commitSale(user, {
      saleId: input.saleId,
      lines,
      method: input.method,
      received: input.received,
      reference: input.reference,
      patientId: patient?.id,
      ownerId: patient?.ownerId,
      veterinarianId: user.role === "VET" || user.role === "SUPER_ADMIN" ? user.id : null,
    });
    return { ok: true as const, receiptNumber: sale.receiptNumber };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not sync this saved sale." };
  }
}

export async function saveUserAction(formData: FormData) {
  const user = await actor();
  try {
    await saveUser(user, {
      userId: text(formData, "userId") || undefined,
      name: text(formData, "name"),
      role: text(formData, "role"),
      pin: text(formData, "pin") || undefined,
      registrationNumber: text(formData, "registrationNumber"),
      active: formData.get("active") === "on",
    });
    redirectToPos("users");
  } catch (error) {
    bubble(error);
    redirectToPos("users", error instanceof Error ? error.message : "Could not save staff");
  }
}

export async function saveSettingsAction(formData: FormData) {
  const user = await actor();
  try {
    await saveSettings(user, {
      clinicName: text(formData, "clinicName"),
      tagline: text(formData, "tagline"),
      address: text(formData, "address"),
      phone: text(formData, "phone"),
      email: text(formData, "email"),
      currencySymbol: text(formData, "currencySymbol") || "$",
      lockTimeoutMinutes: num(formData, "lockTimeoutMinutes") ?? 5,
      receiptFooter: text(formData, "receiptFooter"),
      whatsappReceiptsEnabled: formData.get("whatsappReceiptsEnabled") === "on",
    });
    redirectToPos("settings");
  } catch (error) {
    bubble(error);
    redirectToPos("settings", error instanceof Error ? error.message : "Could not save");
  }
}

export async function changeOwnPinAction(formData: FormData) {
  const user = await actor();
  const attemptKey = `pin-change:${user.organizationId}:${user.id}`;
  const locked = attempts.get(attemptKey);
  if (locked && locked.until > Date.now()) {
    redirectToPos("settings", "Too many incorrect PIN attempts. Wait 30 seconds.");
  }
  try {
    if (user.role !== "ADMIN") throw new Error("Only a general administrator can update a PIN here.");
    const currentPin = text(formData, "currentPin");
    const newPin = text(formData, "newPin");
    const confirmPin = text(formData, "confirmPin");
    if (!isFourDigitPin(currentPin) || !isFourDigitPin(newPin)) {
      throw new Error("Current and new PINs must each contain 4 digits.");
    }
    if (newPin !== confirmPin) throw new Error("The new PINs do not match.");

    const client = supabaseAdmin();
    const { data: currentData, error: currentError } = await client.from("users")
      .select("pin_hash").eq("id", user.id).eq("organization_id", user.organizationId)
      .eq("active", true).maybeSingle();
    throwDatabaseError(currentError);
    const currentUser = currentData ? fromDatabase<{ pinHash: string }>(currentData) : null;
    if (!currentUser || !verifyPin(currentPin, currentUser.pinHash)) {
      const count = locked?.until && locked.until <= Date.now() ? 1 : (locked?.count ?? 0) + 1;
      attempts.set(attemptKey, { count, until: count >= 5 ? Date.now() + 30_000 : 0 });
      throw new Error("The current PIN is incorrect.");
    }
    attempts.delete(attemptKey);
    if (verifyPin(newPin, currentUser.pinHash)) throw new Error("Choose a PIN different from your current PIN.");

    const { data: userRowsData, error: userRowsError } = await client.from("users")
      .select("id,pin_hash").eq("organization_id", user.organizationId);
    throwDatabaseError(userRowsError);
    const userRows = fromDatabase<{ id: string; pinHash: string }[]>(userRowsData ?? []);
    if (userRows.some((row) => row.id !== user.id && verifyPin(newPin, row.pinHash))) {
      throw new Error("That PIN is already assigned in this practice.");
    }

    const { data: updatedUser, error: updateError } = await client.from("users").update({ pin_hash: hashPin(newPin) })
      .eq("id", user.id).eq("organization_id", user.organizationId).eq("active", true).select("id").maybeSingle();
    throwDatabaseError(updateError);
    if (!updatedUser) throw new Error("Your staff account is no longer active. Sign in again.");
    attempts.delete(attemptKey);
    await writeAudit({
      organizationId: user.organizationId,
      branchId: user.branchId,
      userId: user.id,
      action: "SETTINGS_CHANGE",
      entity: "User",
      entityId: user.id,
      details: { pinChanged: true },
    });
    redirectToPos("settings");
  } catch (error) {
    bubble(error);
    redirectToPos("settings", error instanceof Error ? error.message : "Could not update your login PIN.");
  }
}

export async function savePrinterAction(formData: FormData) {
  const user = await actor();
  try {
    await savePrinter(user, {
      documentType: text(formData, "documentType"),
      name: text(formData, "name"),
      adapter: text(formData, "adapter"),
      target: text(formData, "target"),
    });
    redirect("/admin/printers?saved=1");
  } catch (error) {
    bubble(error);
    redirect(`/admin/printers?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not save")}`);
  }
}

export async function backupAction() {
  const user = await actor();
  try {
    const file = await backupDatabase(user);
    redirect(`/admin/backups?saved=${encodeURIComponent(file)}`);
  } catch (error) {
    bubble(error);
    redirect(`/admin/backups?error=${encodeURIComponent(error instanceof Error ? error.message : "Backup failed")}`);
  }
}

export async function removeDemoAction() {
  const user = await actor();
  await removeDemoData(user);
  redirect("/admin/settings?cleared=1");
}

export async function saveServiceAction(formData: FormData) {
  const user = await actor();
  try {
    await saveService(user, {
      id: text(formData, "id") || undefined,
      name: text(formData, "name"),
      printName: text(formData, "printName"),
      searchTags: text(formData, "searchTags").split(","),
      category: text(formData, "category"),
      price: num(formData, "price") ?? 0,
      taxable: formData.get("taxable") === "on",
      active: formData.get("active") === "on",
      durationMinutes: num(formData, "durationMinutes"),
      notes: text(formData, "notes"),
      medicationId: text(formData, "medicationId") || undefined,
    });
    redirectToPos("stock");
  } catch (error) {
    bubble(error);
    redirectToPos("stock", error instanceof Error ? error.message : "Could not save");
  }
}

export async function saveProductAction(formData: FormData) {
  const user = await actor();
  try {
    const stockCountSubmitted = formData.has("stockOnHand");
    const stockOnHand = stockCountSubmitted ? num(formData, "stockOnHand") : null;
    if (stockCountSubmitted && user.role !== "SUPER_ADMIN") {
      throw new Error("Only a Super Admin can update stock while editing a product.");
    }
    if (stockCountSubmitted && (stockOnHand === null || stockOnHand < 0)) {
      throw new Error("Enter a valid on-hand quantity.");
    }

    const product = await saveProduct(user, {
      id: text(formData, "id") || undefined,
      sku: text(formData, "sku"),
      barcode: text(formData, "barcode"),
      name: text(formData, "name"),
      printName: text(formData, "printName"),
      searchTags: text(formData, "searchTags").split(","),
      brand: text(formData, "brand"),
      category: text(formData, "category"),
      costPrice: num(formData, "costPrice") ?? 0,
      sellingPrice: num(formData, "sellingPrice") ?? 0,
      reorderLevel: num(formData, "reorderLevel") ?? 0,
      supplierId: text(formData, "supplierId"),
      active: formData.get("active") === "on",
    });
    if (stockCountSubmitted && stockOnHand !== null) {
      try {
        await adjustStock(user, {
          itemType: "PRODUCT",
          itemId: product.id,
          actual: stockOnHand,
          reason: text(formData, "stockReason"),
        });
        revalidatePath("/stock-take");
        revalidatePath("/inventory");
      } catch (error) {
        throw new Error(`Product details were saved, but inventory was not updated: ${error instanceof Error ? error.message : "Could not adjust stock."}`);
      }
    }
    redirectToPos("stock");
  } catch (error) {
    bubble(error);
    redirectToPos("stock", error instanceof Error ? error.message : "Could not save");
  }
}

export async function deleteProductAction(productId: string) {
  const user = await actor();
  try {
    await removeProduct(user, productId);
    revalidatePath("/pos");
    revalidatePath("/inventory");
    revalidatePath("/stock-take");
    return { ok: true as const };
  } catch (error) {
    bubble(error);
    return { ok: false as const, error: error instanceof Error ? error.message : "Could not delete the product." };
  }
}

export async function saveMedicationAction(formData: FormData) {
  const user = await actor();
  try {
    await saveMedication(user, {
      id: text(formData, "id") || undefined,
      name: text(formData, "name"),
      printName: text(formData, "printName"),
      searchTags: text(formData, "searchTags").split(","),
      genericName: text(formData, "genericName"),
      category: text(formData, "category"),
      manufacturer: text(formData, "manufacturer"),
      formulation: text(formData, "formulation"),
      strength: text(formData, "strength"),
      unit: text(formData, "unit") || "dose",
      packSize: text(formData, "packSize"),
      costPrice: num(formData, "costPrice") ?? 0,
      sellingPrice: num(formData, "sellingPrice") ?? 0,
      reorderLevel: num(formData, "reorderLevel") ?? 0,
      supplierId: text(formData, "supplierId"),
      prescriptionRequired: formData.get("prescriptionRequired") === "on",
      active: formData.get("active") === "on",
    });
    redirectToPos("stock");
  } catch (error) {
    bubble(error);
    redirectToPos("stock", error instanceof Error ? error.message : "Could not save");
  }
}

export async function saveSupplierAction(formData: FormData) {
  const user = await actor();
  try {
    await saveSupplier(user, {
      name: text(formData, "name"),
      contact: text(formData, "contact"),
      phone: text(formData, "phone"),
      email: text(formData, "email"),
      address: text(formData, "address"),
      notes: text(formData, "notes"),
    });
    redirect("/admin/suppliers");
  } catch (error) {
    bubble(error);
    redirect(`/admin/suppliers?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not save")}`);
  }
}

async function requirePlatformAdmin() {
  const session = await getSession();
  if (!session || session.role !== "PLATFORM_ADMIN") throw new Error("Platform admin access required.");
  const { data, error } = await supabaseAdmin().from("users")
    .select("id,organization_id,branch_id,role,active")
    .eq("id", session.id).eq("organization_id", session.organizationId).maybeSingle();
  throwDatabaseError(error);
  const user = data ? fromDatabase<{
    id: string; organizationId: string; branchId: string; role: string; active: boolean;
  }>(data) : null;
  if (!user?.active || user.role !== "PLATFORM_ADMIN") throw new Error("Platform admin access required.");
  return user;
}

export async function createSubscriptionVoucherAction(formData: FormData) {
  const admin = await requirePlatformAdmin();
  const code = normalizeVoucherCode(text(formData, "code"));
  if (!isValidVoucherCode(code)) redirect("/platform?voucherError=invalid");
  try {
    const { error } = await billingSupabaseAdmin().from("subscription_vouchers").insert({
      id: id(),
      code_hash: hashVoucherCode(code),
      code_suffix: code.slice(-4),
      status: "ACTIVE",
      max_redemptions: 1,
      redemption_count: 0,
      created_by_user_id: admin.id,
    });
    if (error?.code === "23505") redirect("/platform?voucherError=duplicate");
    throwDatabaseError(error);
    revalidatePath("/platform");
    redirect("/platform?voucherCreated=1");
  } catch (error) {
    bubble(error);
    redirect(`/platform?voucherError=${encodeURIComponent(error instanceof Error ? error.message : "create")}`);
  }
}

export async function revokeSubscriptionVoucherAction(formData: FormData) {
  await requirePlatformAdmin();
  const voucherId = text(formData, "voucherId");
  if (!voucherId) redirect("/platform?voucherError=unavailable");
  const { data, error } = await billingSupabaseAdmin().from("subscription_vouchers")
    .update({ status: "REVOKED" })
    .eq("id", voucherId).eq("status", "ACTIVE").select("id").maybeSingle();
  throwDatabaseError(error);
  if (!data) redirect("/platform?voucherError=unavailable");
  revalidatePath("/platform");
  redirect("/platform?voucherRevoked=1");
}

export async function renewSubscriptionAction(formData: FormData) {
  const user = await actor();
  if (user.role !== "SUPER_ADMIN") throw new Error("Only a practice administrator can renew the subscription.");
  const method = text(formData, "paymentMethod");
  const subscriptionClient = billingSupabaseAdmin();
  const { data: subscription, error: subscriptionError } = await subscriptionClient.from("subscriptions")
    .select("id").eq("organization_id", user.organizationId).maybeSingle();
  throwDatabaseError(subscriptionError);
  if (!subscription) redirect("/admin/billing?error=subscription");

  if (method === "VOUCHER") {
    const voucher = normalizeVoucherCode(text(formData, "voucherCode"));
    if (!isValidVoucherCode(voucher)) redirect("/admin/billing?error=voucher");
    const { data, error } = await subscriptionClient.rpc("redeem_subscription_voucher", {
      p_code_hash: hashVoucherCode(voucher),
      p_organization_id: user.organizationId,
    });
    throwDatabaseError(error);
    if (data !== true) redirect("/admin/billing?error=voucher");
    revalidatePath("/admin");
    redirect("/admin/billing?renewed=1");
  }
  if (method !== "PAYNOW") redirect("/admin/billing?error=payment");
  if (!process.env.PAYNOW_INTEGRATION_ID || !process.env.PAYNOW_INTEGRATION_KEY) {
    redirect("/admin/billing?error=unavailable");
  }
  const { data: settingsData, error: settingsError } = await supabaseAdmin().from("clinic_settings")
    .select("email").eq("organization_id", user.organizationId).maybeSingle();
  throwDatabaseError(settingsError);
  const settings = settingsData ? fromDatabase<{ email: string }>(settingsData) : null;
  if (!settings?.email) redirect("/admin/billing?error=email");

  const paymentId = id();
  const { error: insertError } = await subscriptionClient.from("subscription_payments").insert({
    id: paymentId,
    organization_id: user.organizationId,
    status: "PENDING",
    amount: 5,
  });
  throwDatabaseError(insertError);
  try {
    const paynow = getPaynow(`${appUrl()}/admin/billing?reference=${encodeURIComponent(paymentId)}`);
    const payment = paynow.createPayment(paymentId, settings.email);
    payment.add("VetKonnect P.O.S & Management monthly subscription", 5);
    const response = await paynow.send(payment);
    if (!response?.success || !response.redirectUrl || !response.pollUrl) {
      throw new Error(String(response?.error || "Paynow did not return a payment link."));
    }
    const { error: updateError } = await subscriptionClient.from("subscription_payments")
      .update({ paynow_poll_url: String(response.pollUrl) }).eq("id", paymentId);
    throwDatabaseError(updateError);
    redirect(String(response.redirectUrl));
  } catch (error) {
    bubble(error);
    const { error: updateError } = await subscriptionClient.from("subscription_payments")
      .update({ status: "FAILED" }).eq("id", paymentId).eq("status", "PENDING");
    throwDatabaseError(updateError);
    redirect("/admin/billing?error=payment");
  }
}
