import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { PlatformShell } from "@/components/PlatformShell";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { getSession } from "@/lib/session";
import { tenantUrl } from "@/lib/tenant-url";
import { setOrganizationStatusAction } from "@/server/actions";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;
const STATUS_FILTERS = ["ACTIVE", "SUSPENDED"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];
type PracticeRow = { id: string; name: string; slug: string; status: string };

function pageHref(page: number, search: string, status: string) {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (status !== "ALL") params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return `/platform/practices${query ? `?${query}` : ""}`;
}

export default async function PlatformPracticesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/");
  if (session.role !== "PLATFORM_ADMIN") redirect("/home");

  const params = await searchParams;
  const search = (params.q ?? "").trim().slice(0, 100);
  const status = STATUS_FILTERS.includes(params.status as StatusFilter) ? params.status as StatusFilter : "ALL";
  const parsedPage = Number.parseInt(params.page ?? "1", 10);
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  const request = supabaseAdmin()
    .from("organizations")
    .select("id,name,slug,status", { count: "exact" })
    .neq("slug", "0000000");
  const from = (page - 1) * PAGE_SIZE;
  const to = page * PAGE_SIZE - 1;
  const result = search && status !== "ALL"
    ? await request.ilike("name", `%${search}%`).eq("status", status).order("created_at", { ascending: false }).range(from, to)
    : search
      ? await request.ilike("name", `%${search}%`).order("created_at", { ascending: false }).range(from, to)
      : status !== "ALL"
        ? await request.eq("status", status).order("created_at", { ascending: false }).range(from, to)
        : await request.order("created_at", { ascending: false }).range(from, to);
  const { data, error, count } = result;
  throwDatabaseError(error);

  const total = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (page > totalPages) redirect(pageHref(totalPages, search, status));

  const practices = fromDatabase<PracticeRow[]>(data ?? []);
  const firstResult = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const lastResult = Math.min(page * PAGE_SIZE, total);

  return (
    <PlatformShell userName={session.name} activePage="practices" title="Surgery accounts">
      <section className="platform-intro">
        <div>
          <span className="platform-kicker">PRACTICE DIRECTORY</span>
          <h1>Surgeries</h1>
          <p>Search, filter, and manage veterinary surgery accounts.</p>
        </div>
      </section>

      <section className="platform-panel" aria-label="Surgery directory">
        <div className="platform-panel-head">
          <div><h2>All surgeries</h2><p>Manage account access and open each surgery’s POS.</p></div>
          <span className="platform-count">{total} {total === 1 ? "surgery" : "surgeries"}</span>
        </div>

        <form className="platform-practice-filters" method="get">
          <label>
            <span>Search by surgery name</span>
            <input type="search" name="q" value={search} placeholder="Enter a surgery name" maxLength={100} />
          </label>
          <label>
            <span>Account status</span>
            <select name="status" defaultValue={status}>
              <option value="ALL">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="SUSPENDED">Suspended</option>
            </select>
          </label>
          <button className="btn btn-primary" type="submit"><Search size={16} />Apply filters</button>
          {search || status !== "ALL" ? <Link className="platform-filter-clear" href="/platform/practices">Clear filters</Link> : null}
        </form>

        <div className="platform-table-wrap">
          <table className="data platform-table">
            <thead><tr><th>Surgery</th><th>Surgery URL</th><th>Status</th><th>Account access</th></tr></thead>
            <tbody>
              {practices.map((practice) => (
                <tr key={practice.id}>
                  <td><strong>{practice.name}</strong></td>
                  <td><a className="platform-practice-url" href={tenantUrl(practice.slug)} target="_blank" rel="noreferrer">{practice.slug}</a></td>
                  <td><span className={`account-status ${practice.status.toLowerCase()}`}>{practice.status}</span></td>
                  <td>
                    <form action={setOrganizationStatusAction}>
                      <input type="hidden" name="organizationId" value={practice.id} />
                      <input type="hidden" name="status" value={practice.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE"} />
                      <button className={`btn btn-small ${practice.status === "ACTIVE" ? "platform-suspend" : "platform-activate"}`} type="submit">
                        {practice.status === "ACTIVE" ? "Suspend" : "Activate"}
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
              {!practices.length ? (
                <tr><td colSpan={4} className="platform-empty">{search || status !== "ALL" ? "No surgeries match these filters." : "No surgery accounts yet."}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="platform-pagination">
          <span>Showing {firstResult}–{lastResult} of {total}</span>
          <nav aria-label="Surgery list pages">
            {page > 1 ? (
              <Link href={pageHref(page - 1, search, status)}><ChevronLeft size={16} />Previous</Link>
            ) : (
              <span className="is-disabled"><ChevronLeft size={16} />Previous</span>
            )}
            <span className="platform-page-number">Page {page} of {totalPages}</span>
            {page < totalPages ? (
              <Link href={pageHref(page + 1, search, status)}>Next<ChevronRight size={16} /></Link>
            ) : (
              <span className="is-disabled">Next<ChevronRight size={16} /></span>
            )}
          </nav>
        </div>
      </section>
    </PlatformShell>
  );
}
