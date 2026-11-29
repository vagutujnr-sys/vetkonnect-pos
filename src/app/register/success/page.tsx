import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { billingSupabaseAdmin } from "@/lib/billing-supabase";
import { tenantUrl } from "@/lib/tenant-url";
import { getSession } from "@/lib/session";
import { confirmPaynowRegistration } from "@/server/paynow";
import { getRegistrationIntent } from "@/server/billing-db";
import { switchLinkedPracticeAction } from "@/server/actions";

export const dynamic = "force-dynamic";

export default async function RegistrationSuccessPage({ searchParams }: { searchParams: Promise<{ reference?: string }> }) {
  const { reference } = await searchParams;
  if (!reference) notFound();
  const intent = await getRegistrationIntent(reference);
  if (!intent) notFound();
  const session = await getSession();
  if (intent.paymentMethod === "PAYNOW") {
    if (!process.env.PAYNOW_INTEGRATION_ID || !process.env.PAYNOW_INTEGRATION_KEY) notFound();
    await confirmPaynowRegistration(intent.id).catch(() => false);
  }
  const updatedIntent = await getRegistrationIntent(intent.id);
  const { data: organizationData, error: organizationError } = updatedIntent?.status === "COMPLETED"
    ? await billingSupabaseAdmin().from("organizations").select("id,status").eq("slug", intent.slug).maybeSingle()
    : { data: null, error: null };
  if (organizationError) throw new Error(organizationError.message);
  const organization = organizationData;
  if (
    organization?.status === "ACTIVE" &&
    intent.parentUserId &&
    session?.id === intent.parentUserId &&
    session.role === "SUPER_ADMIN"
  ) {
    redirect("/pos?panel=practices&saved=1");
  }
  return (
    <main className="login">
      <section className="login-card register-card">
        <img className="logo" src={intent.logoUrl} alt={`${intent.practiceName} logo`} />
        {organization?.status === "ACTIVE" ? (
          <>
            <h1>{intent.parentOrganizationId ? "Practice added" : "Your practice is ready"}</h1>
            <p className="sub">{intent.parentOrganizationId
              ? `${intent.practiceName} has its own URL, data, and subscription. It is now linked to your Super Admin account.`
              : `${intent.practiceName} is set up. Your Super Admin can sign in and invite the rest of your team.`}</p>
            {intent.parentUserId && session?.id === intent.parentUserId && session.role === "SUPER_ADMIN" ? (
              <form action={switchLinkedPracticeAction}>
                <input type="hidden" name="direction" value="linked" />
                <input type="hidden" name="practiceOrganizationId" value={organizationData?.id ?? ""} />
                <button className="btn btn-primary btn-block" type="submit">Open {intent.practiceName}</button>
              </form>
            ) : (
              <Link className="btn btn-primary btn-block" href={tenantUrl(intent.slug)}>Open {intent.practiceName}</Link>
            )}
          </>
        ) : (
          <>
            <h1>{updatedIntent?.status === "COMPLETED" ? "Payment received" : "Payment pending"}</h1>
            <p className="sub">{updatedIntent?.status === "COMPLETED" ? "Your practice is being activated." : "Paynow has not confirmed this payment yet. Once payment is complete, refresh this page to check again."}</p>
            <Link className="btn btn-quiet btn-block" href={`/register/success?reference=${encodeURIComponent(reference)}`}>Check payment status</Link>
          </>
        )}
      </section>
    </main>
  );
}