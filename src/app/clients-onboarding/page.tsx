import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { ClientsOnboardingForm } from "@/components/ClientsOnboardingForm";
import { ClientsOnboardingLogin } from "@/components/ClientsOnboardingLogin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Clientelle | Client Onboarding",
  description: "Register a client and their pets with your veterinary practice.",
  applicationName: "Clientelle",
  appleWebApp: { capable: true, title: "Clientelle", statusBarStyle: "default" },
};

export default async function ClientsOnboardingPage() {
  const requestHeaders = await headers();
  const practiceCode = requestHeaders.get("x-practice-code");
  if (!practiceCode || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(practiceCode)) notFound();

  const { data: organizationData, error } = await supabaseAdmin()
    .from("organizations")
    .select("id,slug,name,logo_url,status")
    .eq("slug", practiceCode)
    .maybeSingle();
  throwDatabaseError(error);
  const organization = organizationData
    ? fromDatabase<{ id: string; slug: string; name: string; logoUrl: string | null; status: string }>(organizationData)
    : null;
  if (!organization) notFound();

  const session = await getSession();
  let staffName: string | null = null;
  if (session?.organizationId === organization.id && session.role !== "PLATFORM_ADMIN") {
    const { data: userData, error: userError } = await supabaseAdmin()
      .from("users")
      .select("name")
      .eq("id", session.id)
      .eq("organization_id", organization.id)
      .eq("active", true)
      .maybeSingle();
    throwDatabaseError(userError);
    if (userData) staffName = fromDatabase<{ name: string }>(userData).name;
  }

  if (organization.status !== "ACTIVE") {
    return (
      <main className="client-onboarding-page">
        <section className="client-onboarding-card">
          <img className="client-onboarding-logo" src={organization.logoUrl || "/vetkonnect-logo.png"} alt="" />
          <h1>{organization.name}</h1>
          <p>This practice account is not currently active. Please contact VetKonnect support.</p>
        </section>
      </main>
    );
  }

  return staffName ? (
    <ClientsOnboardingForm organizationName={organization.name} logoUrl={organization.logoUrl} staffName={staffName} />
  ) : (
    <ClientsOnboardingLogin
      practiceCode={organization.slug}
      organizationName={organization.name}
      logoUrl={organization.logoUrl}
    />
  );
}
