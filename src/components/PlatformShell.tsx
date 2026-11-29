import Image from "next/image";
import Link from "next/link";
import { Building2, CheckCircle2, LayoutDashboard, Ticket } from "lucide-react";
import { signOut } from "@/server/actions";

export function PlatformShell({
  children,
  userName,
  activePage,
  title,
}: {
  children: React.ReactNode;
  userName: string;
  activePage: "overview" | "analytics" | "practices";
  title: string;
}) {
  return (
    <main className="platform-shell">
      <aside className="platform-sidebar">
        <Link className="platform-brand" href="/platform">
          <Image src="/vetkonnect-logo.png" alt="" width={40} height={40} />
          <span>VetKonnect<strong>Platform</strong></span>
        </Link>
        <span className="platform-nav-label">WORKSPACE</span>
        <nav className="platform-nav" aria-label="Platform navigation">
          <Link className={activePage === "overview" ? "active" : ""} href="/platform"><LayoutDashboard size={18} />Overview</Link>
          <Link className={activePage === "analytics" ? "active" : ""} href="/platform/analytics"><CheckCircle2 size={18} />Analytics</Link>
          <Link className={activePage === "practices" ? "active" : ""} href="/platform/practices"><Building2 size={18} />Surgeries</Link>
          <Link href="/platform#subscription-vouchers"><Ticket size={18} />Subscription vouchers</Link>
        </nav>
        <div className="platform-sidebar-footer">
          <div className="platform-user">
            <span className="platform-avatar">{userName.slice(0, 1).toUpperCase()}</span>
            <span><strong>{userName}</strong><small>Platform admin</small></span>
          </div>
          <form action={signOut}><button className="platform-signout" type="submit">Sign out</button></form>
        </div>
      </aside>
      <div className="platform-workspace">
        <header className="platform-topbar">
          <div><span className="platform-breadcrumb">VetKonnect <span>/</span> Platform</span><strong>{title}</strong></div>
          <span className="platform-secure"><CheckCircle2 size={16} />Admin-only · aggregated data</span>
        </header>
        <div className="platform-content">{children}</div>
      </div>
    </main>
  );
}
