import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { billingSupabaseAdmin } from "@/lib/billing-supabase";
import { createSubscriptionVoucherAction, revokeSubscriptionVoucherAction } from "@/server/actions";
import { Building2, CheckCircle2, PauseCircle, Ticket, UsersRound } from "lucide-react";
import { PlatformShell } from "@/components/PlatformShell";

export const dynamic = "force-dynamic";

export default async function PlatformPage({
  searchParams,
}: {
  searchParams: Promise<{ voucherCreated?: string; voucherRevoked?: string; voucherError?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/");
  if (session.role !== "PLATFORM_ADMIN") redirect("/home");
  const query = await searchParams;
  const [
    { count: totalPractices, error: totalPracticesError },
    { count: activePractices, error: activePracticesError },
    { count: suspendedPractices, error: suspendedPracticesError },
    { count: practiceUserCount, error: practiceUserCountError },
    { data: voucherData, error: voucherError },
  ] = await Promise.all([
    supabaseAdmin().from("organizations").select("id", { count: "exact", head: true }).neq("slug", "0000000"),
    supabaseAdmin().from("organizations").select("id", { count: "exact", head: true }).neq("slug", "0000000").eq("status", "ACTIVE"),
    supabaseAdmin().from("organizations").select("id", { count: "exact", head: true }).neq("slug", "0000000").eq("status", "SUSPENDED"),
    supabaseAdmin().from("users").select("id", { count: "exact", head: true }).eq("is_demo", false).neq("role", "PLATFORM_ADMIN"),
    billingSupabaseAdmin().from("subscription_vouchers").select("*").order("created_at", { ascending: false }),
  ]);
  for (const error of [totalPracticesError, activePracticesError, suspendedPracticesError, practiceUserCountError, voucherError]) {
    throwDatabaseError(error);
  }
  const activeVouchers = (voucherData ?? []).filter((voucher) => voucher.status === "ACTIVE").length;
  return (
    <PlatformShell userName={session.name} activePage="overview" title="Platform management">
          <section className="platform-intro" id="overview">
            <div>
              <span className="platform-kicker">OVERVIEW</span>
              <h1>Good to see you, {session.name.split(" ")[0]}</h1>
              <p>Monitor practice access and manage subscription vouchers from one place.</p>
            </div>
          </section>

          <section className="platform-stats" aria-label="Platform summary">
            <article className="platform-stat-card">
              <span className="platform-stat-icon"><Building2 size={19} /></span>
              <span className="platform-stat-label">Total practices</span>
              <strong>{totalPractices ?? 0}</strong>
              <small>Registered on the platform</small>
            </article>
            <article className="platform-stat-card">
              <span className="platform-stat-icon is-green"><CheckCircle2 size={19} /></span>
              <span className="platform-stat-label">Active practices</span>
              <strong>{activePractices ?? 0}</strong>
              <small>Approved and available</small>
            </article>
            <article className="platform-stat-card">
              <span className="platform-stat-icon is-amber"><PauseCircle size={19} /></span>
              <span className="platform-stat-label">Suspended practices</span>
              <strong>{suspendedPractices ?? 0}</strong>
              <small>Access currently paused</small>
            </article>
            <article className="platform-stat-card">
              <span className="platform-stat-icon is-blue"><UsersRound size={19} /></span>
              <span className="platform-stat-label">Practice users</span>
              <strong>{practiceUserCount ?? 0}</strong>
              <small>Across all practice accounts</small>
            </article>
          </section>

          <section className="platform-voucher-area" id="subscription-vouchers">
            <div className="platform-panel platform-voucher-create">
              <div className="platform-panel-head">
                <div><h2>Create a voucher</h2><p>Generate a subscription code for one month ($5 USD).</p></div>
                <span className="platform-voucher-icon"><Ticket size={19} /></span>
              </div>
              <p className="platform-voucher-note">Voucher codes are stored securely. Copy and share the code you enter; it cannot be retrieved later.</p>
              {query.voucherCreated ? <p className="banner">Voucher created.</p> : null}
              {query.voucherRevoked ? <p className="banner">Voucher revoked.</p> : null}
              {query.voucherError ? (
                <p className="banner danger">
                  {query.voucherError === "duplicate" ? "That voucher code already exists." :
                    query.voucherError === "invalid" ? "Use 8–32 letters, numbers, or hyphens." :
                      "That voucher is no longer available to revoke."}
                </p>
              ) : null}
              <form action={createSubscriptionVoucherAction} className="platform-voucher-form">
                <label className="field">
                  <span>Voucher code</span>
                  <input name="code" minLength={8} maxLength={32} pattern="[A-Za-z0-9-]{8,32}" required autoComplete="off" placeholder="e.g. WELCOME-2026" />
                  <small>8–32 letters, numbers, or hyphens</small>
                </label>
                <button className="btn btn-primary" type="submit">Create voucher</button>
              </form>
            </div>

            <div className="platform-panel platform-voucher-list">
              <div className="platform-panel-head">
                <div><h2>Subscription vouchers</h2><p>Track usage and revoke active codes.</p></div>
                <span className="platform-count">{activeVouchers} active</span>
              </div>
              <div className="platform-table-wrap">
                <table className="data platform-table">
                  <thead><tr><th>Code ending</th><th>Status</th><th>Created</th><th>Uses</th><th>Action</th></tr></thead>
                  <tbody>
                    {voucherData?.map((voucher) => (
                      <tr key={voucher.id}>
                        <td><code>•••• {voucher.code_suffix}</code></td>
                        <td><span className={`account-status ${voucher.status.toLowerCase()}`}>{voucher.status}</span></td>
                        <td>{new Date(voucher.created_at).toLocaleDateString()}</td>
                        <td>{voucher.redemption_count} / {voucher.max_redemptions}</td>
                        <td>
                          {voucher.status === "ACTIVE" ? (
                            <form action={revokeSubscriptionVoucherAction}>
                              <input type="hidden" name="voucherId" value={voucher.id} />
                              <button className="btn btn-small platform-suspend" type="submit">Revoke</button>
                            </form>
                          ) : "—"}
                        </td>
                      </tr>
                    ))}
                    {!voucherData?.length ? <tr><td colSpan={5} className="platform-empty">No vouchers created yet.</td></tr> : null}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
    </PlatformShell>
  );
}