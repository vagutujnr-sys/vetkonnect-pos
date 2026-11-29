import { redirect } from "next/navigation";
import { Activity, BadgeDollarSign, Building2, CalendarClock, CheckCircle2, CreditCard, TrendingUp, UsersRound } from "lucide-react";
import { PlatformShell } from "@/components/PlatformShell";
import { formatMoney } from "@/lib/money";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { billingSupabaseAdmin } from "@/lib/billing-supabase";

export const dynamic = "force-dynamic";

const MONTHLY_PLAN_PRICE = 5;
const MONTHS_TO_SHOW = 12;
const PAGE_SIZE = 1000;

type Month = { key: string; label: string };
type OrganizationRow = { id: string; status: string; createdAt: Date };
type SubscriptionRow = { organizationId: string; status: string; currentPeriodEnd: Date | null; paynowReference: string | null };
type RegistrationRow = { status: string; paymentMethod: string; createdAt: Date; completedAt: Date | null };
type PaymentRow = { status: string; amount: number; completedAt: Date | null };
type ActivityRow = { organizationId: string; createdAt: Date };

async function fetchAllPages<T>(
  loadPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await loadPage(from, from + PAGE_SIZE - 1);
    throwDatabaseError(error);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function dateIndex(date: Date, months: Month[]) {
  return months.findIndex((month) => month.key === monthKey(date));
}

function compact(value: number) {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function TrendChart({
  title,
  description,
  months,
  values,
  color,
  valueFormatter = compact,
}: {
  title: string;
  description: string;
  months: Month[];
  values: number[];
  color: string;
  valueFormatter?: (value: number) => string;
}) {
  const max = Math.max(...values, 1);
  return (
    <section className="analytics-chart">
      <header><div><h3>{title}</h3><p>{description}</p></div></header>
      <div className="analytics-chart-bars" role="img" aria-label={`${title}, monthly values for the last 12 months`}>
        {months.map((month, index) => {
          const value = values[index] ?? 0;
          const height = value ? Math.max(5, (value / max) * 100) : 0;
          return (
            <div className="analytics-chart-column" key={month.key} title={`${month.label}: ${valueFormatter(value)}`}>
              <span className="analytics-chart-value">{valueFormatter(value)}</span>
              <div className="analytics-chart-track"><i style={{ height: `${height}%`, backgroundColor: color }} /></div>
              <span className="analytics-chart-month">{month.label}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function StatCard({
  label,
  value,
  detail,
  icon,
  tone,
}: {
  label: string;
  value: string;
  detail: string;
  icon: React.ReactNode;
  tone: string;
}) {
  return (
    <article className="analytics-stat">
      <span className={`analytics-stat-icon ${tone}`}>{icon}</span>
      <span className="analytics-stat-label">{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

export default async function PlatformAnalyticsPage() {
  const session = await getSession();
  if (!session) redirect("/");
  if (session.role !== "PLATFORM_ADMIN") redirect("/home");

  const now = new Date();
  const firstMonth = new Date(now.getFullYear(), now.getMonth() - (MONTHS_TO_SHOW - 1), 1);
  const rangeStart = firstMonth.toISOString();
  const months = Array.from({ length: MONTHS_TO_SHOW }, (_, index) => {
    const date = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + index, 1);
    return {
      key: monthKey(date),
      label: new Intl.DateTimeFormat("en", { month: "short" }).format(date),
    };
  });
  const [organizationData, registrationData] = await Promise.all([
    fetchAllPages((from, to) => supabaseAdmin().from("organizations")
      .select("id,status,created_at")
      .neq("slug", "0000000")
      .order("created_at")
      .range(from, to)),
    fetchAllPages((from, to) => billingSupabaseAdmin().from("registration_intents")
      .select("status,payment_method,created_at,completed_at")
      .gte("created_at", rangeStart)
      .order("created_at")
      .range(from, to)),
  ]);

  const organizations = fromDatabase<OrganizationRow[]>(organizationData);
  const registrations = fromDatabase<RegistrationRow[]>(registrationData);
  const organizationIds = organizations.map((organization) => organization.id);
  const scopeIds = organizationIds.length ? organizationIds : ["__no_practices__"];
  const [
    subscriptionData,
    renewalPaymentData,
    voucherData,
    loginData,
    saleData,
    visitData,
    patientData,
    userData,
  ] = await Promise.all([
    fetchAllPages((from, to) => billingSupabaseAdmin().from("subscriptions")
      .select("organization_id,status,current_period_end,paynow_reference")
      .in("organization_id", scopeIds)
      .order("organization_id")
      .range(from, to)),
    fetchAllPages((from, to) => billingSupabaseAdmin().from("subscription_payments")
      .select("status,amount,completed_at")
      .in("organization_id", scopeIds)
      .eq("status", "COMPLETED")
      .gte("completed_at", rangeStart)
      .order("completed_at")
      .range(from, to)),
    fetchAllPages((from, to) => billingSupabaseAdmin().from("subscription_voucher_redemptions")
      .select("redeemed_at")
      .in("organization_id", scopeIds)
      .gte("redeemed_at", rangeStart)
      .order("redeemed_at")
      .range(from, to)),
    fetchAllPages((from, to) => supabaseAdmin().from("audit_logs")
      .select("organization_id,created_at")
      .in("organization_id", scopeIds)
      .eq("action", "LOGIN")
      .gte("created_at", rangeStart)
      .order("created_at")
      .range(from, to)),
    fetchAllPages((from, to) => supabaseAdmin().from("sales")
      .select("organization_id,created_at")
      .in("organization_id", scopeIds)
      .eq("status", "COMPLETED")
      .eq("is_demo", false)
      .gte("created_at", rangeStart)
      .order("created_at")
      .range(from, to)),
    fetchAllPages((from, to) => supabaseAdmin().from("visits")
      .select("organization_id,created_at")
      .in("organization_id", scopeIds)
      .eq("status", "COMPLETED")
      .eq("is_demo", false)
      .gte("created_at", rangeStart)
      .order("created_at")
      .range(from, to)),
    fetchAllPages((from, to) => supabaseAdmin().from("patients")
      .select("organization_id,created_at")
      .in("organization_id", scopeIds)
      .eq("is_demo", false)
      .gte("created_at", rangeStart)
      .order("created_at")
      .range(from, to)),
    fetchAllPages((from, to) => supabaseAdmin().from("users")
      .select("organization_id")
      .in("organization_id", scopeIds)
      .eq("active", true)
      .eq("is_demo", false)
      .order("organization_id")
      .range(from, to)),
  ]);

  const subscriptions = fromDatabase<SubscriptionRow[]>(subscriptionData);
  const renewalPayments = fromDatabase<PaymentRow[]>(renewalPaymentData);
  const voucherRedemptions = fromDatabase<{ redeemedAt: Date }[]>(voucherData);
  const loginEvents = fromDatabase<ActivityRow[]>(loginData);
  const sales = fromDatabase<ActivityRow[]>(saleData);
  const visits = fromDatabase<ActivityRow[]>(visitData);
  const newPatients = fromDatabase<ActivityRow[]>(patientData);
  const activeUsers = userData.length;
  const orgById = new Map(organizations.map((organization) => [organization.id, organization]));
  const liveSubscriptions = subscriptions.filter((subscription) => {
    const organization = orgById.get(subscription.organizationId);
    return organization?.status === "ACTIVE" &&
      subscription.status === "ACTIVE" &&
      Boolean(subscription.currentPeriodEnd && subscription.currentPeriodEnd.getTime() > now.getTime());
  });
  const expiringSubscriptions = liveSubscriptions.filter((subscription) => {
    const end = subscription.currentPeriodEnd?.getTime() ?? 0;
    return end <= now.getTime() + 30 * 86_400_000;
  });
  const overdueSubscriptions = subscriptions.filter((subscription) =>
    orgById.get(subscription.organizationId)?.status === "ACTIVE" &&
    (subscription.status !== "ACTIVE" || !subscription.currentPeriodEnd || subscription.currentPeriodEnd.getTime() <= now.getTime()),
  );
  const subscribedOrganizations = new Set(subscriptions.map((subscription) => subscription.organizationId));
  const organizationsWithoutSubscription = organizations.filter((organization) => !subscribedOrganizations.has(organization.id)).length;
  const activeOrganizations = organizations.filter((organization) => organization.status === "ACTIVE");
  const last30Days = now.getTime() - 30 * 86_400_000;
  const monthlyActivePracticeCount = new Set(
    loginEvents.filter((login) => login.createdAt.getTime() >= last30Days).map((login) => login.organizationId),
  ).size;
  const newOrganizations12m = organizations.filter((organization) => organization.createdAt.getTime() >= firstMonth.getTime());
  const retainedNewOrganizations = newOrganizations12m.filter((organization) => organization.status === "ACTIVE").length;
  const practiceRetention = newOrganizations12m.length ? Math.round((retainedNewOrganizations / newOrganizations12m.length) * 100) : 0;
  const completedRegistrations = registrations.filter((registration) => registration.status === "COMPLETED");
  const conversionRate = registrations.length ? Math.round((completedRegistrations.length / registrations.length) * 100) : 0;
  const paidRegistrations = completedRegistrations.filter((registration) =>
    registration.paymentMethod === "PAYNOW" && registration.completedAt,
  );
  const initialCash = paidRegistrations.length * MONTHLY_PLAN_PRICE;
  const renewalCash = renewalPayments.reduce((total, payment) => total + payment.amount, 0);
  const actualCashCollected = initialCash + renewalCash;
  const runRateMonthly = liveSubscriptions.length * MONTHLY_PLAN_PRICE;
  const voucherCount = voucherRedemptions.length;
  const loginByMonth = months.map(() => new Set<string>());
  const signupsByMonth = months.map(() => 0);
  const salesByMonth = months.map(() => 0);
  const visitsByMonth = months.map(() => 0);
  const patientsByMonth = months.map(() => 0);
  const cashByMonth = months.map(() => 0);
  const vouchersByMonth = months.map(() => 0);

  for (const login of loginEvents) {
    const index = dateIndex(login.createdAt, months);
    if (index >= 0) loginByMonth[index].add(login.organizationId);
  }
  for (const organization of organizations) {
    const index = dateIndex(organization.createdAt, months);
    if (index >= 0) signupsByMonth[index] += 1;
  }
  for (const sale of sales) {
    const index = dateIndex(sale.createdAt, months);
    if (index >= 0) salesByMonth[index] += 1;
  }
  for (const visit of visits) {
    const index = dateIndex(visit.createdAt, months);
    if (index >= 0) visitsByMonth[index] += 1;
  }
  for (const patient of newPatients) {
    const index = dateIndex(patient.createdAt, months);
    if (index >= 0) patientsByMonth[index] += 1;
  }
  for (const registration of paidRegistrations) {
    if (!registration.completedAt) continue;
    const index = dateIndex(registration.completedAt, months);
    if (index >= 0) cashByMonth[index] += MONTHLY_PLAN_PRICE;
  }
  for (const payment of renewalPayments) {
    if (!payment.completedAt) continue;
    const index = dateIndex(payment.completedAt, months);
    if (index >= 0) cashByMonth[index] += payment.amount;
  }
  for (const redemption of voucherRedemptions) {
    const index = dateIndex(redemption.redeemedAt, months);
    if (index >= 0) vouchersByMonth[index] += 1;
  }

  const activePercent = organizations.length ? Math.round((activeOrganizations.length / organizations.length) * 100) : 0;
  const currentMonthLabel = months[months.length - 1].label;
  return (
    <PlatformShell userName={session.name} activePage="analytics" title="Platform analytics">
      <section className="analytics-intro">
        <div>
          <span className="platform-kicker">INVESTOR-READY · ADMIN ONLY</span>
          <h1>Platform analytics</h1>
          <p>Growth, product usage, subscription performance, and verified payment activity.</p>
        </div>
        <span className="analytics-period"><Activity size={16} />Last 12 months · through {currentMonthLabel}</span>
      </section>

      <section className="analytics-stats" aria-label="Platform key performance indicators">
        <StatCard label="Registered practices" value={compact(organizations.length)} detail={`${compact(activeOrganizations.length)} active · ${activePercent}% of accounts`} icon={<Building2 size={18} />} tone="green" />
        <StatCard label="New practices" value={compact(newOrganizations12m.length)} detail="Created in the last 12 months" icon={<TrendingUp size={18} />} tone="blue" />
        <StatCard label="Monthly active practices" value={compact(monthlyActivePracticeCount)} detail="At least one recorded staff login in 30 days" icon={<UsersRound size={18} />} tone="purple" />
        <StatCard label="Subscription cash collected" value={formatMoney(actualCashCollected, "$")} detail="Completed Paynow payments · trailing 12 months" icon={<BadgeDollarSign size={18} />} tone="amber" />
      </section>

      <section className="analytics-grid analytics-grid-growth">
        <TrendChart title="Practice growth" description="New practice accounts created each month." months={months} values={signupsByMonth} color="#1d6b3a" />
        <TrendChart title="Active practice usage" description="Distinct practices with a recorded staff login each month." months={months} values={loginByMonth.map((set) => set.size)} color="#4d7fbd" />
      </section>
      <section className="analytics-grid analytics-grid-usage">
        <TrendChart title="Completed sales" description="Completed, non-demo transactions by month." months={months} values={salesByMonth} color="#1d6b3a" />
        <TrendChart title="Completed visits" description="Completed, non-demo clinical visits by month." months={months} values={visitsByMonth} color="#7b65b5" />
        <TrendChart title="New patient records" description="Non-demo patient records created by month." months={months} values={patientsByMonth} color="#3187a0" />
      </section>

      <section className="analytics-panel">
        <div className="analytics-panel-head"><div><h2>Subscription health</h2><p>Current account status and renewal outlook.</p></div><CreditCard size={19} /></div>
        <div className="analytics-subscription-grid">
          <div><span>Current active subscriptions</span><strong>{liveSubscriptions.length}</strong><small>Active organization and unexpired billing period</small></div>
          <div><span>Renewal due in 30 days</span><strong>{expiringSubscriptions.length}</strong><small>Based on recorded subscription end dates</small></div>
          <div><span>Expired or inactive</span><strong>{overdueSubscriptions.length}</strong><small>Active practice with inactive or ended subscription</small></div>
          <div><span>Missing subscription record</span><strong>{organizationsWithoutSubscription}</strong><small>Practice account without a subscription row</small></div>
        </div>
      </section>

      <section className="analytics-panel analytics-usage-summary">
        <div className="analytics-panel-head"><div><h2>Product usage snapshot</h2><p>Recorded adoption across live practice accounts.</p></div><Activity size={19} /></div>
        <div className="analytics-usage-metrics">
          <div><UsersRound size={17} /><span>Active staff accounts</span><strong>{activeUsers}</strong></div>
          <div><CheckCircle2 size={17} /><span>Staff logins · 12 months</span><strong>{loginEvents.length}</strong></div>
          <div><Building2 size={17} /><span>Active practices used · 30 days</span><strong>{monthlyActivePracticeCount}</strong></div>
          <div><CalendarClock size={17} /><span>New practice retention*</span><strong>{practiceRetention}%</strong></div>
        </div>
        <small className="analytics-definition">*Share of practices created in the last 12 months that are still marked active today.</small>
      </section>

      <section className="analytics-grid analytics-grid-revenue">
        <div className="analytics-panel analytics-financial-panel">
          <div className="analytics-panel-head"><div><h2>Subscription performance</h2><p>Cash collection and plan-value indicators, separated for clarity.</p></div><BadgeDollarSign size={19} /></div>
          <div className="analytics-financial-metrics">
            <div><span>Completed Paynow registrations</span><strong>{paidRegistrations.length}</strong><small>{formatMoney(initialCash, "$")} collected at initial sign-up</small></div>
            <div><span>Completed renewal payments</span><strong>{renewalPayments.length}</strong><small>{formatMoney(renewalCash, "$")} collected from renewals</small></div>
            <div><span>Voucher-sponsored months</span><strong>{voucherCount}</strong><small>Non-cash redemptions in the last 12 months</small></div>
            <div><span>Monthly list-price equivalent</span><strong>{formatMoney(runRateMonthly, "$")}</strong><small>{liveSubscriptions.length} current active subscriptions × $5</small></div>
          </div>
          <p className="analytics-disclaimer">List-price equivalent is an illustrative run-rate, not contracted recurring revenue: renewals are manual and vouchers are not cash. Cash totals include completed Paynow payments only; they exclude voucher value, fees, taxes, refunds, and operating costs.</p>
        </div>
        <div className="analytics-panel analytics-funnel-panel">
          <div className="analytics-panel-head"><div><h2>Registration funnel</h2><p>Registration intents created during the reporting period.</p></div><CalendarClock size={19} /></div>
          <div className="analytics-funnel">
            <div><span>All registration starts</span><strong>{registrations.length}</strong></div>
            <div><span>Completed registrations</span><strong>{completedRegistrations.length}</strong></div>
            <div className="analytics-funnel-rate"><span>Intent completion rate</span><strong>{conversionRate}%</strong></div>
          </div>
          <div className="analytics-funnel-foot">
            <span>Current active-account share</span><strong>{activePercent}%</strong>
            <small>{activeOrganizations.length} of {organizations.length} accounts currently marked active. This is a point-in-time measure, not cohort churn.</small>
          </div>
        </div>
      </section>

      <section className="analytics-grid analytics-grid-revenue">
        <TrendChart
          title="Verified subscription cash collections"
          description="Initial Paynow registrations plus completed renewal payments; voucher redemptions excluded."
          months={months}
          values={cashByMonth}
          color="#b7791f"
          valueFormatter={(value) => formatMoney(value, "$")}
        />
        <TrendChart
          title="Voucher-sponsored months"
          description="Subscription voucher redemptions. This is not cash revenue."
          months={months}
          values={vouchersByMonth}
          color="#7b65b5"
        />
      </section>
      <p className="analytics-footnote">Usage is calculated from recorded logins and non-demo records only. Current source data does not track cancellation reasons or historical subscription-status changes, so churn is not inferred.</p>
    </PlatformShell>
  );
}
