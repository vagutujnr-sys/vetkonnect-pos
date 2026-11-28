import Link from "next/link";
import { ArrowLeft, MessageCircle } from "lucide-react";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { getClinicSettings } from "@/lib/clinic";
import { getSession } from "@/lib/session";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { getPrinterStorageKey } from "@/lib/print/printer-types";

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ format?: string; auto?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const session = await getSession();
  if (!session) notFound();
  const client = supabaseAdmin();
  const { data: saleData, error: saleError } = await client.from("sales").select("*")
    .eq("organization_id", session.organizationId).eq("id", id).maybeSingle();
  throwDatabaseError(saleError);
  if (!saleData) notFound();
  const sale = fromDatabase<{
    id: string; receiptNumber: string; staffId: string; patientId: string | null; ownerId: string | null;
    createdAt: Date; total: number; status: string;
  }>(saleData);
  const [settings, itemsResult, paymentsResult, staffResult, patientResult, currentUserResult, organizationResult] = await Promise.all([
    getClinicSettings(),
    client.from("sale_items").select("*").eq("organization_id", session.organizationId).eq("sale_id", sale.id),
    client.from("payments").select("*").eq("organization_id", session.organizationId).eq("sale_id", sale.id),
    client.from("users").select("name").eq("organization_id", session.organizationId).eq("id", sale.staffId).maybeSingle(),
    sale.patientId ? client.from("patients").select("id,name,owner_id").eq("organization_id", session.organizationId).eq("id", sale.patientId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    client.from("users").select("branch_id").eq("organization_id", session.organizationId).eq("id", session.id).maybeSingle(),
    client.from("organizations").select("logo_url").eq("id", session.organizationId).maybeSingle(),
  ]);
  for (const result of [itemsResult, paymentsResult, staffResult, patientResult, currentUserResult, organizationResult]) throwDatabaseError(result.error);
  const items = fromDatabase<{ id: string; name: string; quantity: number; lineTotal: number }[]>(itemsResult.data ?? []);
  const payments = fromDatabase<{ method: string; received: number | null; changeGiven: number | null; reference: string | null }[]>(paymentsResult.data ?? []);
  const staff = staffResult.data ? fromDatabase<{ name: string }>(staffResult.data) : null;
  const patientRow = patientResult.data ? fromDatabase<{ id: string; name: string; ownerId: string | null }>(patientResult.data) : null;
  const ownerId = sale.ownerId ?? patientRow?.ownerId ?? null;
  const ownerResult = ownerId
    ? await client.from("owners").select("full_name").eq("organization_id", session.organizationId).eq("id", ownerId).maybeSingle()
    : { data: null, error: null };
  throwDatabaseError(ownerResult.error);
  const owner = ownerResult.data ? fromDatabase<{ fullName: string }>(ownerResult.data) : null;
  const clinicLogoUrl = organizationResult.data
    ? fromDatabase<{ logoUrl: string | null }>(organizationResult.data).logoUrl
    : null;
  const symbol = settings?.currencySymbol ?? "$";
  const payment = payments[0];
  const a4 = query.format === "a4";
  const receipt = {
    logoUrl: clinicLogoUrl || "/logo.png",
    clinicName: settings?.clinicName ?? "VetKonnect POS",
    address: settings?.address ?? "",
    phone: settings?.phone ?? "",
    receiptNumber: sale.receiptNumber,
    issuedAt: formatDateTime(sale.createdAt),
    clientName: owner?.fullName ?? "",
    patientName: patientRow?.name ?? "",
    items: items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      total: formatMoney(item.lineTotal, symbol),
    })),
    total: formatMoney(sale.total, symbol),
    paymentMethod: payment?.method ?? "",
    amountPaid: payment?.received == null ? "" : formatMoney(payment.received, symbol),
    change: payment?.changeGiven == null ? "" : formatMoney(payment.changeGiven, symbol),
    reference: payment?.reference ?? "",
    staffName: staff?.name ?? "",
    footer: settings?.receiptFooter ?? "",
  };
  const branchId = currentUserResult.data
    ? fromDatabase<{ branchId: string | null }>(currentUserResult.data).branchId
    : null;
  const printerStorageKey = getPrinterStorageKey(session.organizationId, branchId);
  return (
    <div>
      <div className="receipt-actions no-print">
        <Link className="btn btn-quiet" href="/pos"><ArrowLeft size={18} aria-hidden="true" />Back to POS</Link>
        <PrintButton
          kind="receipt"
          entityId={sale.id}
          auto={query.auto === "1"}
          receipt={a4 ? undefined : receipt}
          printerStorageKey={printerStorageKey}
          canConfigurePrinter={session.role === "SUPER_ADMIN"}
        />
        {settings?.whatsappReceiptsEnabled ? (
          <button
            className="whatsapp-receipt-button"
            type="button"
            disabled
            title="WhatsApp sending will be available after API integration is set up."
          >
            <MessageCircle size={15} aria-hidden="true" />
            WhatsApp
          </button>
        ) : null}
        <Link className="receipt-format-link" href={a4 ? `/receipts/${sale.id}` : `/receipts/${sale.id}?format=a4`}>{a4 ? "Thermal receipt" : "A4 receipt"}</Link>
        {!a4 ? <p className="receipt-printer-hint">Print and Reprint use Bluetooth. Use Connect printer to select and save a printer; system print options are below.</p> : null}
      </div>
      <article className={a4 ? "receipt a4" : "receipt"}>
        <img className="receipt-logo" src={clinicLogoUrl || "/logo.png"} alt="" />
        <h1 className="center receipt-clinic-name" style={{ fontSize: a4 ? "1.4rem" : "1rem" }}>{settings?.clinicName}</h1>
        <p className="center receipt-address">{settings?.address}{settings?.phone ? ` · ${settings.phone}` : ""}</p>
        <p>{sale.receiptNumber}<br />{formatDateTime(sale.createdAt)}</p>
        {owner || patientRow ? <p>{owner ? <>Client: {owner.fullName}</> : null}{patientRow ? <><br />Patient: {patientRow.name}</> : null}</p> : null}
        <hr />
        {items.map((item) => (
          <div className="split" key={item.id}>
            <span>{item.name} × {item.quantity}</span>
            <span>{item.lineTotal === 0 ? "" : formatMoney(item.lineTotal, symbol)}</span>
          </div>
        ))}
        <hr />
        <div className="split"><strong>Total</strong><strong>{formatMoney(sale.total, symbol)}</strong></div>
        {payment ? (
          <p>
            {payment.method}
            {payment.received != null ? payment.method === "Cash"
              ? <><br />Received {formatMoney(payment.received, symbol)}<br />Change {formatMoney(payment.changeGiven ?? 0, symbol)}</>
              : <><br />Paid {formatMoney(payment.received, symbol)}</>
              : null}
            {payment.reference ? <><br />Ref {payment.reference}</> : null}
          </p>
        ) : null}
        <p>Served by {staff?.name}</p>
        <p>{settings?.receiptFooter}</p>
      </article>
    </div>
  );
}
