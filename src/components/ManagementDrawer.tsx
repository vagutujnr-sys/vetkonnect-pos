"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Boxes, PawPrint, Plus, Printer, Search, Settings, Tags, Trash2, UsersRound, X } from "lucide-react";
import {
  addInventoryCategoryAction,
  addLinkedPracticeAction,
  changeOwnPinAction,
  checkInKennelPatientAction,
  checkOutKennelPatientAction,
  copyLinkedCatalogAction,
  createOwnerAction,
  deleteProductAction,
  deleteSaleAction,
  markNotificationReadAction,
  removeInventoryCategoryAction,
  saveSaleDateAction,
  saveSaleFolioAction,
  signOut,
  switchLinkedPracticeAction,
} from "@/server/actions";
import { SEXES, SPECIES } from "@/lib/constants";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime, toDateInput } from "@/lib/dates";
import { IntegrationIdField } from "./IntegrationIdField";
import { PrinterSetup } from "./PrinterSetup";
import {
  createPatientAction,
  receiveAction,
  saveMedicationAction,
  saveProductAction,
  saveServiceAction,
  saveSettingsAction,
  saveUserAction,
  stockTakeAction,
} from "@/server/actions";

type PosItem = {
  key: string;
  itemType: "SERVICE" | "MEDICATION" | "PRODUCT";
  itemId: string;
  name: string;
  printName?: string | null;
  searchTags?: string[];
  price: number;
  detail?: string;
  category?: string;
  sku?: string;
  barcode?: string | null;
  brand?: string | null;
  costPrice?: number;
  reorderLevel?: number;
  supplierId?: string | null;
  genericName?: string | null;
  manufacturer?: string | null;
  formulation?: string | null;
  strength?: string | null;
  unit?: string;
  packSize?: string | null;
  prescriptionRequired?: boolean;
  taxable?: boolean;
  durationMinutes?: number | null;
  notes?: string | null;
  stockOnHand?: number;
  batches?: { id: string; batchNumber: string; onHand: number }[];
};

type Patient = { id: string; name: string; label: string };
type KennelStay = {
  id: string;
  patientId: string;
  patientName: string;
  patientNumber: string;
  kennelName: string | null;
  admissionNotes: string | null;
  checkedInAt: Date;
  checkedInByName: string;
  dischargeNotes: string | null;
  checkedOutAt: Date | null;
  checkedOutByName: string | null;
};
type Owner = { id: string; fullName: string; mobile: string | null };
type ClientRecord = {
  id: string;
  fullName: string;
  mobile: string | null;
  altMobile: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  patients: { id: string; name: string; patientNumber: string; species: string; breed: string | null }[];
};
type Staff = { id: string; name: string; role: string; active: boolean; registrationNumber: string | null };
type Supplier = { id: string; name: string };
type Category = { value: string; label: string };
type Subscription = { status: string; currentPeriodEnd: string | null } | null;
type Settings = {
  clinicName: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  integrationId?: string | null;
  currencySymbol: string;
  lockTimeoutMinutes: number;
  receiptFooter: string | null;
  whatsappReceiptsEnabled: boolean;
};
type Section = "stock" | "patients" | "users" | "settings" | "categories" | "printers" | "sales" | "practices" | "clients" | "expenses" | "notifications";

export function ManagementDrawer({
  open,
  section,
  onClose,
  onOpen,
  onOpenClientelle,
  canManage,
  canAccessPrinterSettings,
  isGeneralAdmin,
  printerStorageKey,
  dailySales,
  notifications,
  expenses,
  expensePage,
  expensePageCount,
  expenseTotalCount,
  selectedSaleId: initialSaleId,
  selectedClientId: initialClientId,
  linkedPractices,
  clients,
  salesFrom,
  salesTo,
  canStockTake,
  categories,
  subscription,
  items,
  patients,
  kennelStays,
  owners,
  staff,
  suppliers,
  settings,
  userName,
  error,
  saved,
  catalogImportSummary,
}: {
  open: boolean;
  section: Section;
  onClose: () => void;
  onOpen: (section: Section) => void;
  onOpenClientelle: () => void;
  canManage: boolean;
  canAccessPrinterSettings: boolean;
  isGeneralAdmin: boolean;
  printerStorageKey: string;
  selectedSaleId?: string;
  selectedClientId?: string;
  dailySales: {
    id: string;
    receiptNumber: string;
    folioNumber: string | null;
    total: number;
    createdAt: Date;
    status: string;
    items: { id: string; name: string; quantity: number; lineTotal: number }[];
    payments: { method: string; received: number | null; changeGiven: number | null }[];
  }[];
  notifications: {
    id: string;
    title: string;
    body: string;
    createdAt: Date;
    readAt: Date | null;
  }[];
  expenses: {
    id: string;
    amount: number;
    purpose: string;
    expenseDate: Date;
    createdAt: Date;
    createdByName: string;
  }[];
  expensePage: number;
  expensePageCount: number;
  expenseTotalCount: number;
  linkedPractices: {
    currentPractice: { id: string; name: string; slug: string };
    practices: {
      id: string;
      name: string;
      slug: string;
      status: string;
      direction: "linked" | "owner";
      subscriptionStatus: string;
      currentPeriodEnd: string | null;
    }[];
  } | null;
  clients: ClientRecord[];
  salesFrom: string;
  salesTo: string;
  canStockTake: boolean;
  categories: Category[];
  subscription: Subscription;
  items: PosItem[];
  patients: Patient[];
  kennelStays: KennelStay[];
  owners: Owner[];
  staff: Staff[];
  suppliers: Supplier[];
  settings: Settings | null;
  userName: string;
  error?: string;
  saved?: boolean;
  catalogImportSummary?: string;
}) {
  const [patientQuery, setPatientQuery] = useState("");
  const [stockSearch, setStockSearch] = useState("");
  const [stockTab, setStockTab] = useState<"receive" | "count" | "catalog">("receive");
  const [catalogType, setCatalogType] = useState<"medication" | "product" | "service">("product");
  const [editingItem, setEditingItem] = useState<PosItem | null>(null);
  const [countItem, setCountItem] = useState("");
  const [countActual, setCountActual] = useState("");
  const [countError, setCountError] = useState("");
  const [countSaved, setCountSaved] = useState("");
  const [countBusy, setCountBusy] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [categoryError, setCategoryError] = useState("");
  const [categoryMessage, setCategoryMessage] = useState("");
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(initialSaleId ?? null);
  const [saleFolioNumber, setSaleFolioNumber] = useState("");
  const [saleFolioError, setSaleFolioError] = useState("");
  const [saleFolioSaved, setSaleFolioSaved] = useState("");
  const [saleFolioBusy, setSaleFolioBusy] = useState(false);
  const [saleDate, setSaleDate] = useState("");
  const [saleDateError, setSaleDateError] = useState("");
  const [saleDateSaved, setSaleDateSaved] = useState("");
  const [saleDateBusy, setSaleDateBusy] = useState(false);
  const [saleDeleteError, setSaleDeleteError] = useState("");
  const [saleDeleteBusy, setSaleDeleteBusy] = useState(false);
  const [productDeleteError, setProductDeleteError] = useState("");
  const [productDeleteBusy, setProductDeleteBusy] = useState(false);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(initialClientId ?? null);
  const [clientQuery, setClientQuery] = useState("");
  const [newClientOpen, setNewClientOpen] = useState(false);
  const [notificationBusyId, setNotificationBusyId] = useState<string | null>(null);
  const [notificationError, setNotificationError] = useState("");
  const router = useRouter();
  async function markNotificationRead(notificationId: string) {
    setNotificationError("");
    setNotificationBusyId(notificationId);
    try {
      const result = await markNotificationReadAction(notificationId);
      if (!result.ok) {
        setNotificationError(result.error);
        return;
      }
      router.refresh();
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : "Could not update notification.");
    } finally {
      setNotificationBusyId(null);
    }
  }
  const filteredPatients = useMemo(() => {
    const query = patientQuery.trim().toLowerCase();
    return query ? patients.filter((patient) => `${patient.name} ${patient.label}`.toLowerCase().includes(query)) : patients;
  }, [patientQuery, patients]);
  const filteredStockItems = useMemo(() => {
    const stockItems = items.filter((item) => item.itemType !== "SERVICE");
    const query = stockSearch.trim().toLowerCase();
    return query
      ? stockItems.filter((item) => [
        item.name, item.detail, item.category, item.sku, item.barcode, item.brand, ...(item.searchTags ?? []),
      ].some((value) => value?.toLowerCase().includes(query)))
      : stockItems;
  }, [items, stockSearch]);
  const completedSales = dailySales.filter((sale) => sale.status === "COMPLETED");
  const salesSymbol = settings?.currencySymbol ?? "$";
  useEffect(() => {
    setSelectedSaleId(initialSaleId ?? null);
  }, [initialSaleId]);
  useEffect(() => {
    setSelectedClientId(initialClientId ?? null);
  }, [initialClientId]);
  const filteredClients = useMemo(() => {
    const query = clientQuery.trim().toLowerCase();
    return query
      ? clients.filter((client) => `${client.fullName} ${client.mobile ?? ""} ${client.altMobile ?? ""} ${client.email ?? ""}`.toLowerCase().includes(query))
      : clients;
  }, [clientQuery, clients]);

  const title = {
    stock: "Stock management",
    patients: "Kennel management",
    users: "Staff access",
    settings: "Practice settings",
    categories: "Stock categories",
    printers: "Printer Setup",
    sales: "Daily sales",
    practices: "Linked practices",
    clients: "Clients",
    expenses: "Expenses",
    notifications: "Notifications",
  }[section];
  const selectedSale = dailySales.find((sale) => sale.id === selectedSaleId);
  const selectedClient = clients.find((client) => client.id === selectedClientId);
  useEffect(() => {
    setSaleFolioNumber(selectedSale?.folioNumber ?? "");
    setSaleFolioError("");
    setSaleFolioSaved("");
    setSaleDeleteError("");
  }, [selectedSale?.id, selectedSale?.folioNumber]);
  useEffect(() => {
    setSaleDate(toDateInput(selectedSale?.createdAt));
    setSaleDateError("");
  }, [selectedSale?.id, selectedSale?.createdAt]);
  useEffect(() => {
    setSaleDateSaved("");
  }, [selectedSale?.id]);

  if (!open) return null;

  async function saveSelectedSaleFolio(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSale) return;
    setSaleFolioError("");
    setSaleFolioSaved("");
    setSaleFolioBusy(true);
    try {
      const result = await saveSaleFolioAction(selectedSale.id, saleFolioNumber);
      setSaleFolioNumber(result.folioNumber);
      setSaleFolioSaved(result.folioNumber ? "Folio number saved." : "Folio number cleared.");
      router.refresh();
    } catch (error) {
      setSaleFolioError(error instanceof Error ? error.message : "Could not save the Folio number.");
    } finally {
      setSaleFolioBusy(false);
    }
  }

  async function saveSelectedSaleDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSale) return;
    setSaleDateError("");
    setSaleDateSaved("");
    setSaleDateBusy(true);
    try {
      await saveSaleDateAction(selectedSale.id, saleDate);
      setSaleDateSaved("Transaction date updated. The original time was preserved.");
      router.replace(`/pos?panel=sales&saleId=${encodeURIComponent(selectedSale.id)}&from=${encodeURIComponent(saleDate)}&to=${encodeURIComponent(saleDate)}`);
      router.refresh();
    } catch (error) {
      setSaleDateError(error instanceof Error ? error.message : "Could not update the transaction date.");
    } finally {
      setSaleDateBusy(false);
    }
  }

  async function deleteSelectedSale() {
    if (!selectedSale || !window.confirm(
      `Permanently delete transaction ${selectedSale.receiptNumber}? Its payment and line items will be removed. Tracked stock will be restored unless the sale was already refunded. This cannot be undone.`,
    )) return;
    setSaleDeleteError("");
    setSaleDeleteBusy(true);
    try {
      await deleteSaleAction(selectedSale.id);
      setSelectedSaleId(null);
      router.replace(`/pos?panel=sales&from=${encodeURIComponent(salesFrom)}&to=${encodeURIComponent(salesTo)}`);
      router.refresh();
    } catch (error) {
      setSaleDeleteError(error instanceof Error ? error.message : "Could not delete the transaction.");
    } finally {
      setSaleDeleteBusy(false);
    }
  }

  async function deleteEditedProduct() {
    if (editingItem?.itemType !== "PRODUCT" || !window.confirm(
      `Delete product "${editingItem.name}" from this practice's catalogue? Existing sale records will retain their saved item descriptions.`,
    )) return;
    setProductDeleteError("");
    setProductDeleteBusy(true);
    try {
      const result = await deleteProductAction(editingItem.itemId);
      if (!result.ok) {
        setProductDeleteError(result.error);
        return;
      }
      setEditingItem(null);
      router.refresh();
    } catch (error) {
      setProductDeleteError(error instanceof Error ? error.message : "Could not delete the product.");
    } finally {
      setProductDeleteBusy(false);
    }
  }

  return (
    <div className="management-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside id="management-drawer" className="management-drawer" role="dialog" aria-modal="true" aria-labelledby="management-title">
        <header className="management-head">
          <div>
            <span className="management-eyebrow">PRACTICE MANAGEMENT</span>
            <h2 id="management-title">{title}</h2>
          </div>
          <button type="button" className="management-close" aria-label="Close management drawer" onClick={onClose}><X size={20} /></button>
        </header>
        <section className="management-subscription" aria-label="Practice subscription">
          <span className="management-subscription-icon"><Tags size={17} /></span>
          <span className="management-subscription-copy">
            <strong>Practice plan · $5 / month</strong>
            <small>
              {subscription
                ? `${subscription.status.replace(/_/g, " ")}${subscription.currentPeriodEnd ? ` · Expires ${new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(subscription.currentPeriodEnd))}` : ""}`
                : "Subscription details unavailable"}
            </small>
          </span>
        </section>
        <nav className="management-tabs" aria-label="Management sections">
          <button type="button" className={section === "stock" ? "active" : ""} onClick={() => onOpen("stock")}><Boxes size={16} />Stock</button>
          {canManage ? <button type="button" className={section === "categories" ? "active" : ""} onClick={() => onOpen("categories")}><Tags size={16} />Categories</button> : null}
          <button type="button" className={section === "patients" ? "active" : ""} onClick={() => onOpen("patients")}><PawPrint size={16} />Kennel</button>
          <button type="button" className={section === "users" ? "active" : ""} onClick={() => onOpen("users")}><UsersRound size={16} />Staff</button>
          <button type="button" className={section === "settings" ? "active" : ""} onClick={() => onOpen("settings")}><Settings size={16} />Settings</button>
          {canManage ? <button type="button" className={section === "printers" ? "active" : ""} onClick={() => onOpen("printers")}><Printer size={16} />Printer</button> : null}
        </nav>
        <nav className="management-quicklinks" aria-label="Practice overview">
          <Link href="/pos?panel=sales" onClick={() => onOpen("sales")}>Daily sales</Link>
          <Link href="/pos?panel=clients" onClick={() => onOpen("clients")}>Clients</Link>
          <Link href="/pos?panel=expenses" onClick={() => onOpen("expenses")}>Expenses</Link>
          <button type="button" onClick={onOpenClientelle}>Clientelle</button>
          {canManage ? <Link href="/pos?panel=practices" onClick={() => onOpen("practices")}>Linked practices</Link> : null}
        </nav>
        <div className="management-content">
          {error ? <p className="banner danger">{error}</p> : null}
          {saved ? <p className="banner ok">Saved successfully.</p> : null}
          {catalogImportSummary ? <p className="banner ok" role="status">{catalogImportSummary}</p> : null}

          {section === "stock" ? (
            <section>
              <div className="management-subtabs">
                <button type="button" className={stockTab === "receive" ? "active" : ""} onClick={() => { setEditingItem(null); setStockTab("receive"); }}>Stock on hand</button>
                <button type="button" className={stockTab === "count" ? "active" : ""} onClick={() => { setEditingItem(null); setStockTab("count"); }}>Count stock</button>
                <button type="button" className={stockTab === "catalog" ? "active" : ""} onClick={() => { setEditingItem(null); setStockTab("catalog"); }}>Add stock item</button>
              </div>
              {stockTab === "receive" ? (
                <>
                  <label className="management-filter">
                    <Search size={17} aria-hidden="true" />
                    <input
                      type="search"
                      value={stockSearch}
                      onChange={(event) => setStockSearch(event.target.value)}
                      placeholder="Search products and medicines"
                      aria-label="Search stock items"
                    />
                  </label>
                  <div className="management-list">
                    {filteredStockItems.map((item) => (
                      <div className="management-row" key={item.key}>
                        <span><strong>{item.name}</strong><small>{item.detail || item.category}</small></span>
                        <span className="management-row-actions">
                          <b>{formatMoney(item.price)}</b>
                          {canManage ? <button type="button" className="management-edit-button" onClick={() => {
                            setEditingItem(item);
                            setCatalogType(item.itemType === "MEDICATION" ? "medication" : "product");
                            setStockTab("catalog");
                          }}>Edit</button> : null}
                        </span>
                      </div>
                    ))}
                    {!items.some((item) => item.itemType !== "SERVICE")
                      ? <p className="management-empty">No stock items in the catalogue yet.</p>
                      : !filteredStockItems.length ? <p className="management-empty">No stock items match your search.</p> : null}
                  </div>
                  <details className="management-form-disclosure">
                    <summary>Receive medicine or product stock</summary>
                    <div className="management-form-stack">
                      <form action={receiveAction} className="management-form">
                        <input type="hidden" name="kind" value="MEDICATION" />
                        <input type="hidden" name="returnTo" value="pos" />
                        <strong>Medicine batch</strong>
                        <label className="field"><span>Medicine</span><select name="medicationId" required defaultValue=""><option value="" disabled>Select medicine</option>{items.filter((item) => item.itemType === "MEDICATION").map((item) => <option key={item.key} value={item.itemId}>{item.name}</option>)}</select></label>
                        <div className="grid-2">
                          <label className="field"><span>Batch number</span><input name="batchNumber" required /></label>
                          <label className="field"><span>Expiry date</span><input name="expiryDate" type="date" required /></label>
                        </div>
                        <div className="grid-2">
                          <label className="field"><span>Quantity received</span><input name="quantity" type="number" min="0.001" step="any" required /></label>
                          <label className="field"><span>Cost per unit</span><input name="costPrice" type="number" min="0" step="0.01" required /></label>
                        </div>
                        <label className="field"><span>Selling price per unit</span><input name="sellingPrice" type="number" min="0" step="0.01" required /></label>
                        <label className="field"><span>Supplier</span><select name="supplierId" defaultValue=""><option value="">No supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
                        <button className="btn btn-primary" type="submit">Receive medicine</button>
                      </form>
                      <form action={receiveAction} className="management-form">
                        <input type="hidden" name="kind" value="PRODUCT" />
                        <input type="hidden" name="returnTo" value="pos" />
                        <strong>Food or accessories</strong>
                        <label className="field"><span>Product</span><select name="productId" required defaultValue=""><option value="" disabled>Select product</option>{items.filter((item) => item.itemType === "PRODUCT").map((item) => <option key={item.key} value={item.itemId}>{item.name}</option>)}</select></label>
                        <div className="grid-2">
                          <label className="field"><span>Quantity received</span><input name="quantity" type="number" min="0.001" step="any" required /></label>
                          <label className="field"><span>Cost per unit</span><input name="costPrice" type="number" min="0" step="0.01" required /></label>
                        </div>
                        <label className="field"><span>Selling price per unit</span><input name="sellingPrice" type="number" min="0" step="0.01" required /></label>
                        <label className="field"><span>Supplier</span><select name="supplierId" defaultValue=""><option value="">No supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
                        <button className="btn btn-primary" type="submit">Receive product</button>
                      </form>
                    </div>
                  </details>
                </>
              ) : stockTab === "count" ? (
                canStockTake ? (
                  <form className="management-form" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
                    event.preventDefault();
                    setCountError("");
                    setCountSaved("");
                    const [itemType, itemId, batchId] = countItem.split("|");
                    if ((itemType !== "PRODUCT" && itemType !== "MEDICATION") || !itemId || (itemType === "MEDICATION" && !batchId)) {
                      setCountError("Select a product or medicine batch.");
                      return;
                    }
                    setCountBusy(true);
                    try {
                      const result = await stockTakeAction({
                        itemType,
                        itemId,
                        batchId,
                        actual: Number(countActual),
                        reason: String(new FormData(event.currentTarget).get("reason") ?? ""),
                      });
                      if (!result.ok) {
                        setCountError(result.error);
                        return;
                      }
                      setCountSaved(result.variance ? `Count saved. Stock adjusted by ${result.variance}.` : "Count saved. Stock matches the recorded quantity.");
                      router.refresh();
                    } catch (error) {
                      setCountError(error instanceof Error ? error.message : "Could not save the stock count.");
                    } finally {
                      setCountBusy(false);
                    }
                  }}>
                    <p className="management-empty">Choose the item or medicine batch and enter the physical count. A reason is optional.</p>
                    <label className="field"><span>Item / batch</span><select value={countItem} onChange={(event) => {
                      const option = event.currentTarget.selectedOptions[0];
                      setCountItem(event.target.value);
                      setCountActual(option?.dataset.onHand ?? "");
                      setCountError("");
                      setCountSaved("");
                    }} required>
                      <option value="" disabled>Select stock item</option>
                      {items.filter((item) => item.itemType === "PRODUCT").map((item) => <option key={item.key} value={`PRODUCT|${item.itemId}`} data-on-hand={item.stockOnHand ?? 0}>{item.name} · {item.detail}</option>)}
                      {items.filter((item) => item.itemType === "MEDICATION").flatMap((item) => (item.batches ?? []).map((batch) => (
                        <option key={batch.id} value={`MEDICATION|${item.itemId}|${batch.id}`} data-on-hand={batch.onHand}>{item.name} · {batch.batchNumber} · {batch.onHand} on hand</option>
                      )))}
                    </select></label>
                    <label className="field"><span>Physical quantity</span><input name="actual" type="number" min="0" step="any" value={countActual} onChange={(event) => setCountActual(event.target.value)} required /></label>
                    <label className="field"><span>Reason for variance (optional)</span><input name="reason" placeholder="Optional context" /></label>
                    {countError ? <p className="management-inline-error" role="alert">{countError}</p> : null}
                    {countSaved ? <p className="management-inline-success" role="status">{countSaved}</p> : null}
                    <button className="btn btn-primary" type="submit" disabled={countBusy}>{countBusy ? "Saving count..." : "Save stock count"}</button>
                  </form>
                ) : <p className="management-empty">Stock counts and adjustments are available to veterinarians and Super Admins.</p>
              ) : (
                <>
                  <div className="management-subtabs">
                    <button type="button" className={catalogType === "medication" ? "active" : ""} onClick={() => { setEditingItem(null); setCatalogType("medication"); }}>Medicine</button>
                    <button type="button" className={catalogType === "product" ? "active" : ""} onClick={() => { setEditingItem(null); setCatalogType("product"); }}>Product</button>
                    <button type="button" className={catalogType === "service" ? "active" : ""} onClick={() => { setEditingItem(null); setCatalogType("service"); }}>Service</button>
                  </div>
                  {editingItem ? <p className="management-empty">Editing {editingItem.name}. Update its details and save to stay on the POS.</p> : null}
                  {canManage && catalogType === "service" && items.some((item) => item.itemType === "SERVICE") ? (
                    <details className="management-form-disclosure">
                      <summary>Existing services</summary>
                      <div className="management-list">
                        {items.filter((item) => item.itemType === "SERVICE").map((item) => (
                          <div className="management-row" key={item.key}>
                            <span><strong>{item.name}</strong><small>{item.category}</small></span>
                            <span className="management-row-actions">
                              <b>{formatMoney(item.price)}</b>
                              <button type="button" className="management-edit-button" onClick={() => setEditingItem(item)}>Edit</button>
                            </span>
                          </div>
                        ))}
                      </div>
                    </details>
                  ) : null}
                  {productDeleteError ? <p className="management-inline-error" role="alert">{productDeleteError}</p> : null}
                  {!canManage ? <p className="management-empty">Only a Super Admin can change stock items.</p> : null}
                  {canManage && catalogType === "medication" ? (
                    <form action={saveMedicationAction} className="management-form">
                      <input type="hidden" name="returnTo" value="pos" />
                      {editingItem?.itemType === "MEDICATION" ? <input type="hidden" name="id" value={editingItem.itemId} /> : null}
                      <input type="hidden" name="active" value="on" />
                      <label className="field"><span>Medicine name</span><input name="name" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.name : ""} required /></label>
                      <label className="field"><span>Print-friendly name (optional)</span><input name="printName" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.printName ?? "" : ""} maxLength={120} /></label>
                      <small className="management-field-note">Shown on receipts; prescriptions continue to show the actual medicine name.</small>
                      <label className="field"><span>Search tags</span><input name="searchTags" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.searchTags?.join(", ") ?? "" : ""} maxLength={1000} placeholder="vaccine, dipping, treatment" /></label>
                      <small className="management-field-note">Comma-separated search terms used to find this medicine in the POS.</small>
                      <div className="grid-2">
                        <label className="field"><span>Category</span><select name="category" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.category : categories[0]?.value ?? ""} required disabled={!categories.length}>
                          <option value="" disabled>{categories.length ? "Select category" : "Add a category first"}</option>
                          {categories.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
                        </select></label>
                        <label className="field"><span>Strength</span><input name="strength" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.strength ?? "" : ""} /></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Generic name</span><input name="genericName" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.genericName ?? "" : ""} /></label>
                        <label className="field"><span>Manufacturer</span><input name="manufacturer" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.manufacturer ?? "" : ""} /></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Formulation</span><input name="formulation" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.formulation ?? "" : ""} /></label>
                        <label className="field"><span>Pack size</span><input name="packSize" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.packSize ?? "" : ""} /></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Unit</span><input name="unit" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.unit : "dose"} required /></label>
                        <label className="field"><span>Selling price</span><input name="sellingPrice" type="number" min="0" step="0.01" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.price : ""} required /></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Cost price</span><input name="costPrice" type="number" min="0" step="0.01" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.costPrice : ""} required /></label>
                        <label className="field"><span>Reorder level</span><input name="reorderLevel" type="number" min="0" step="any" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.reorderLevel : 0} required /></label>
                      </div>
                      <label className="field"><span>Supplier</span><select name="supplierId" defaultValue={editingItem?.itemType === "MEDICATION" ? editingItem.supplierId ?? "" : ""}><option value="">No supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
                      <label className="management-checkbox"><input type="checkbox" name="prescriptionRequired" defaultChecked={editingItem?.itemType === "MEDICATION" ? editingItem.prescriptionRequired : false} />Prescription required</label>
                      <button className="btn btn-primary" type="submit" disabled={!categories.length}>{editingItem?.itemType === "MEDICATION" ? "Save medicine" : "Add medicine"}</button>
                    </form>
                  ) : null}
                  {canManage && catalogType === "product" ? (
                    <form action={saveProductAction} className="management-form">
                      <input type="hidden" name="returnTo" value="pos" />
                      <input type="hidden" name="id" value={editingItem?.itemType === "PRODUCT" ? editingItem.itemId : ""} />
                      <input type="hidden" name="sku" value={editingItem?.itemType === "PRODUCT" ? editingItem.sku ?? "" : ""} />
                      <input type="hidden" name="barcode" value={editingItem?.itemType === "PRODUCT" ? editingItem.barcode ?? "" : ""} />
                      <input type="hidden" name="brand" value={editingItem?.itemType === "PRODUCT" ? editingItem.brand ?? "" : ""} />
                      <input type="hidden" name="active" value="on" />
                      <label className="field"><span>Product name</span><input name="name" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.name : ""} required /></label>
                      <label className="field"><span>Print-friendly name (optional)</span><input name="printName" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.printName ?? "" : ""} maxLength={120} /></label>
                      <small className="management-field-note">Shown on receipts; the item name remains unchanged for staff.</small>
                      <label className="field"><span>Search tags</span><input name="searchTags" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.searchTags?.join(", ") ?? "" : ""} maxLength={1000} placeholder="vaccine, dipping, treatment" /></label>
                      <small className="management-field-note">Comma-separated search terms used to find this item in the POS.</small>
                      <div className="grid-2">
                        <label className="field"><span>Category</span><select name="category" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.category : categories[0]?.value ?? ""} required disabled={!categories.length}>
                          <option value="" disabled>{categories.length ? "Select category" : "Add a category first"}</option>
                          {categories.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
                        </select></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Cost price</span><input name="costPrice" type="number" min="0" step="0.01" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.costPrice : ""} required /></label>
                        <label className="field"><span>Selling price</span><input name="sellingPrice" type="number" min="0" step="0.01" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.price : ""} required /></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Reorder level</span><input name="reorderLevel" type="number" min="0" step="any" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.reorderLevel : 0} required /></label>
                        <label className="field"><span>Supplier</span><select name="supplierId" defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.supplierId ?? "" : ""}><option value="">No supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
                      </div>
                      <label className="field">
                        <span>{editingItem?.itemType === "PRODUCT" ? "On-hand quantity" : "Initial on-hand quantity"}</span>
                        <input
                          name="stockOnHand"
                          type="number"
                          min="0"
                          step="any"
                          defaultValue={editingItem?.itemType === "PRODUCT" ? editingItem.stockOnHand ?? 0 : 0}
                          required
                        />
                      </label>
                      <label className="field"><span>Reason for stock change (optional)</span><input name="stockReason" placeholder="Optional context" /></label>
                      <p className="management-empty">The entered quantity is recorded as a stock adjustment.</p>
                      <div className="management-product-actions">
                        <button className="btn btn-primary" type="submit" disabled={!categories.length}>{editingItem?.itemType === "PRODUCT" ? "Save stock item" : "Add stock item"}</button>
                        {editingItem?.itemType === "PRODUCT" ? (
                          <button className="management-remove-button" type="button" disabled={productDeleteBusy} onClick={() => void deleteEditedProduct()}>
                            <Trash2 size={16} /><span>{productDeleteBusy ? "Deleting…" : "Delete product"}</span>
                          </button>
                        ) : null}
                      </div>
                    </form>
                  ) : null}
                  {canManage && catalogType === "service" ? (
                    <form action={saveServiceAction} className="management-form">
                      <input type="hidden" name="returnTo" value="pos" />
                      {editingItem?.itemType === "SERVICE" ? <input type="hidden" name="id" value={editingItem.itemId} /> : null}
                      <label className="field"><span>Service name</span><input name="name" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.name : ""} required /></label>
                      <label className="field"><span>Print-friendly name (optional)</span><input name="printName" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.printName ?? "" : ""} maxLength={120} /></label>
                      <small className="management-field-note">Shown on receipts; the service name remains unchanged for staff.</small>
                      <label className="field"><span>Search tags</span><input name="searchTags" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.searchTags?.join(", ") ?? "" : ""} maxLength={1000} placeholder="vaccine, dipping, treatment" /></label>
                      <small className="management-field-note">Comma-separated search terms used to find this service in the POS.</small>
                      <div className="grid-2">
                        <label className="field"><span>Category</span><input name="category" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.category ?? "General" : "General"} /></label>
                        <label className="field"><span>Price</span><input name="price" type="number" min="0" step="0.01" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.price : ""} required /></label>
                      </div>
                      <div className="grid-2">
                        <label className="field"><span>Duration in minutes</span><input name="durationMinutes" type="number" min="0" step="1" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.durationMinutes ?? "" : ""} /></label>
                        <label className="management-checkbox"><input type="checkbox" name="taxable" defaultChecked={editingItem?.itemType === "SERVICE" ? editingItem.taxable : false} />Taxable</label>
                      </div>
                      <label className="field"><span>Notes</span><textarea name="notes" defaultValue={editingItem?.itemType === "SERVICE" ? editingItem.notes ?? "" : ""} rows={2} /></label>
                      <input type="hidden" name="active" value="on" />
                      <button className="btn btn-primary" type="submit">{editingItem?.itemType === "SERVICE" ? "Save service" : "Add service"}</button>
                    </form>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          {section === "patients" ? (
            <section>
              <h3 className="kennel-section-title">Current kennel stays</h3>
              <div className="management-list">
                {kennelStays.filter((stay) => !stay.checkedOutAt).map((stay) => (
                  <form action={checkOutKennelPatientAction} className="kennel-stay-form" key={stay.id}>
                    <input type="hidden" name="stayId" value={stay.id} />
                    <div className="kennel-stay-heading">
                      <span><strong>{stay.patientName}</strong><small>{stay.patientNumber}{stay.kennelName ? ` · ${stay.kennelName}` : ""}</small></span>
                      <span className="kennel-stay-active">Checked in</span>
                    </div>
                    <small className="kennel-stay-meta">Since {formatDateTime(stay.checkedInAt)} · {stay.checkedInByName}</small>
                    {stay.admissionNotes ? <p className="kennel-stay-notes">{stay.admissionNotes}</p> : null}
                    <label className="field"><span>Discharge notes (optional)</span><textarea name="dischargeNotes" rows={2} maxLength={2000} /></label>
                    <button className="btn btn-primary" type="submit">Check out patient</button>
                  </form>
                ))}
                {!kennelStays.some((stay) => !stay.checkedOutAt) ? <p className="management-empty">No patients are currently checked into the kennel.</p> : null}
              </div>
              <details className="management-form-disclosure">
                <summary>Check in a patient</summary>
                <form action={checkInKennelPatientAction} className="management-form">
                  <label className="field"><span>Patient</span><select name="patientId" defaultValue="" required>
                    <option value="" disabled>Select patient</option>
                    {patients.map((patient) => <option key={patient.id} value={patient.id}>{patient.label}</option>)}
                  </select></label>
                  <label className="field"><span>Kennel / cage (optional)</span><input name="kennelName" maxLength={100} /></label>
                  <label className="field"><span>Admission notes (optional)</span><textarea name="admissionNotes" rows={3} maxLength={2000} /></label>
                  <button className="btn btn-primary" type="submit" disabled={!patients.length}>Check in patient</button>
                </form>
              </details>
              {kennelStays.some((stay) => stay.checkedOutAt) ? (
                <details className="management-form-disclosure">
                  <summary>Recent kennel discharges</summary>
                  <div className="management-list">
                    {kennelStays.filter((stay) => stay.checkedOutAt).slice(0, 10).map((stay) => (
                      <div className="kennel-stay-history" key={stay.id}>
                        <strong>{stay.patientName}</strong>
                        <small>{stay.patientNumber}{stay.kennelName ? ` · ${stay.kennelName}` : ""}</small>
                        <small>{formatDateTime(stay.checkedInAt)} – {formatDateTime(stay.checkedOutAt)} · {stay.checkedOutByName ?? "Practice staff"}</small>
                        {stay.dischargeNotes ? <p>{stay.dischargeNotes}</p> : null}
                      </div>
                    ))}
                  </div>
                </details>
              ) : null}
              <h3 className="kennel-section-title">Patient directory</h3>
              <label className="field"><span>Search patients</span><input value={patientQuery} onChange={(event) => setPatientQuery(event.target.value)} placeholder="Name, owner or patient number" /></label>
              <div className="management-list">
                {filteredPatients.map((patient) => <a className="management-row" href={`/patients/${patient.id}`} key={patient.id}><span><strong>{patient.name}</strong><small>{patient.label}</small></span><b>View</b></a>)}
                {!filteredPatients.length ? <p className="management-empty">No patients found.</p> : null}
              </div>
              <details className="management-form-disclosure">
                <summary>Register a patient</summary>
                <form action={createPatientAction} className="management-form">
                  <input type="hidden" name="returnTo" value="pos" />
                  <label className="field"><span>Existing owner (optional)</span><select name="ownerId" defaultValue=""><option value="">Create new owner below</option>{owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.fullName}{owner.mobile ? ` · ${owner.mobile}` : ""}</option>)}</select></label>
                  <div className="grid-2">
                    <label className="field"><span>Owner name</span><input name="ownerName" /></label>
                    <label className="field"><span>Owner mobile</span><input name="ownerMobile" inputMode="tel" /></label>
                  </div>
                  <label className="field"><span>Patient name</span><input name="name" required /></label>
                  <div className="grid-2">
                    <label className="field"><span>Species</span><select name="species" defaultValue="Dog">{SPECIES.map((species) => <option key={species}>{species}</option>)}</select></label>
                    <label className="field"><span>Sex</span><select name="sex" defaultValue="Unknown">{SEXES.map((sex) => <option key={sex}>{sex}</option>)}</select></label>
                  </div>
                  <div className="grid-2">
                    <label className="field"><span>Breed</span><input name="breed" /></label>
                    <label className="field"><span>Date of birth</span><input name="dob" type="date" /></label>
                  </div>
                  <button className="btn btn-primary" type="submit">Save patient</button>
                </form>
              </details>
            </section>
          ) : null}

          {section === "users" ? (
            <section>
              {!canManage ? <p className="management-empty">Only a Super Admin can manage staff accounts.</p> : (
                <>
                  <div className="management-list">
                    {staff.map((user) => (
                      <div className="management-row staff-user-row" key={user.id}>
                        <span><strong>{user.name}</strong><small>{user.role.replace("_", " ")} · {user.active ? "Active" : "Inactive"}</small></span>
                        <form action={saveUserAction} className="staff-access-form" onSubmit={(event) => {
                          const role = new FormData(event.currentTarget).get("role");
                          if (role === "SUPER_ADMIN" && user.role !== "SUPER_ADMIN"
                            && !window.confirm("Grant this user full Super Admin access to this practice? This does not grant platform-admin access.")) {
                            event.preventDefault();
                          }
                        }}>
                          <input type="hidden" name="returnTo" value="pos" />
                          <input type="hidden" name="userId" value={user.id} />
                          <input type="hidden" name="name" value={user.name} />
                          <input type="hidden" name="registrationNumber" value={user.registrationNumber ?? ""} />
                          <input type="hidden" name="active" value={user.active ? "on" : "off"} />
                          <select name="role" aria-label={`Role for ${user.name}`} defaultValue={user.role}>
                            <option value="VET">Veterinarian</option>
                            <option value="ADMIN">General staff</option>
                            <option value="SUPER_ADMIN">Practice Super Admin</option>
                          </select>
                          <button className="btn btn-quiet" type="submit">Save role</button>
                        </form>
                      </div>
                    ))}
                    {!staff.length ? <p className="management-empty">No staff accounts found.</p> : null}
                  </div>
                  <details className="management-form-disclosure" open>
                    <summary>Add staff member</summary>
                    <form action={saveUserAction} className="management-form" onSubmit={(event) => {
                      if (new FormData(event.currentTarget).get("role") === "SUPER_ADMIN"
                        && !window.confirm("Create this user as a Practice Super Admin? This does not grant platform-admin access.")) {
                        event.preventDefault();
                      }
                    }}>
                      <input type="hidden" name="returnTo" value="pos" />
                      <label className="field"><span>Name</span><input name="name" required minLength={2} /></label>
                      <div className="grid-2">
                        <label className="field"><span>Role</span><select name="role"><option value="VET">Veterinarian</option><option value="ADMIN">General staff</option><option value="SUPER_ADMIN">Practice Super Admin</option></select></label>
                        <label className="field"><span>4-digit PIN</span><input name="pin" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required /></label>
                      </div>
                      <label className="field"><span>Registration number (vets)</span><input name="registrationNumber" /></label>
                      <input type="hidden" name="active" value="on" />
                      <button className="btn btn-primary" type="submit">Add staff</button>
                    </form>
                  </details>
                </>
              )}
            </section>
          ) : null}

          {section === "settings" ? (
            <section>
              {!settings ? <p className="management-empty">Practice settings are unavailable.</p> : isGeneralAdmin ? (
                <>
                  <p className="management-empty">Practice settings are read-only for general administrators.</p>
                  <div className="management-list">
                    <div className="management-row"><span><strong>Integration ID</strong><small>{settings.integrationId || "Not set"}</small></span></div>
                    <div className="management-row"><span><strong>Practice name</strong><small>{settings.clinicName}</small></span></div>
                    <div className="management-row"><span><strong>Tagline</strong><small>{settings.tagline || "Not set"}</small></span></div>
                    <div className="management-row"><span><strong>Address</strong><small>{settings.address || "Not set"}</small></span></div>
                    <div className="management-row"><span><strong>Phone</strong><small>{settings.phone || "Not set"}</small></span></div>
                    <div className="management-row"><span><strong>Email</strong><small>{settings.email || "Not set"}</small></span></div>
                    <div className="management-row"><span><strong>Currency</strong><small>{settings.currencySymbol}</small></span></div>
                    <div className="management-row"><span><strong>Lock after</strong><small>{settings.lockTimeoutMinutes} minutes</small></span></div>
                    <div className="management-row"><span><strong>WhatsApp receipts</strong><small>{settings.whatsappReceiptsEnabled ? "Enabled" : "Disabled"}</small></span></div>
                    <div className="management-row"><span><strong>Receipt footer</strong><small>{settings.receiptFooter || "Not set"}</small></span></div>
                  </div>
                  <form action={changeOwnPinAction} className="management-form">
                    <h3>Update your login PIN</h3>
                    <p className="management-empty">Confirm your current PIN before choosing a new 4-digit PIN.</p>
                    <label className="field"><span>Current PIN</span><input name="currentPin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="current-password" required /></label>
                    <div className="grid-2">
                      <label className="field"><span>New PIN</span><input name="newPin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="new-password" required /></label>
                      <label className="field"><span>Confirm new PIN</span><input name="confirmPin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="new-password" required /></label>
                    </div>
                    <button className="btn btn-primary" type="submit">Update login PIN</button>
                  </form>
                </>
              ) : canManage ? (
                <form action={saveSettingsAction} className="management-form">
                  <input type="hidden" name="returnTo" value="pos" />
                  <IntegrationIdField integrationId={settings.integrationId} />
                  <label className="field"><span>Practice name</span><input name="clinicName" defaultValue={settings.clinicName} required /></label>
                  <label className="field"><span>Tagline</span><input name="tagline" defaultValue={settings.tagline} /></label>
                  <label className="field"><span>Address</span><input name="address" defaultValue={settings.address} /></label>
                  <div className="grid-2">
                    <label className="field"><span>Phone</span><input name="phone" defaultValue={settings.phone} /></label>
                    <label className="field"><span>Email</span><input name="email" type="email" defaultValue={settings.email} /></label>
                  </div>
                  <div className="grid-2">
                    <label className="field"><span>Currency</span><input name="currencySymbol" defaultValue={settings.currencySymbol} /></label>
                    <label className="field"><span>Lock after (min)</span><input name="lockTimeoutMinutes" type="number" min="1" max="60" defaultValue={settings.lockTimeoutMinutes} /></label>
                  </div>
                  <label className="management-checkbox whatsapp-receipt-setting">
                    <input type="checkbox" name="whatsappReceiptsEnabled" defaultChecked={settings.whatsappReceiptsEnabled} />
                    <span>
                      <strong>Enable WhatsApp receipts</strong>
                      <small>Receipt sending will be available after WhatsApp API integration is set up.</small>
                    </span>
                  </label>
                  <label className="field"><span>Receipt footer</span><textarea name="receiptFooter" defaultValue={settings.receiptFooter ?? ""} /></label>
                  <button className="btn btn-primary" type="submit">Save settings</button>
                </form>
              ) : <p className="management-empty">Only a general administrator or Super Admin can view practice settings.</p>}
            </section>
          ) : null}

          {section === "categories" ? (
            <section>
              <p className="management-empty">Categories organize medicine and product filters on the POS. A category in use cannot be removed.</p>
              {categoryError ? <p className="management-inline-error" role="alert">{categoryError}</p> : null}
              {categoryMessage ? <p className="management-inline-success" role="status">{categoryMessage}</p> : null}
              <form className="management-form category-add-form" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                setCategoryError("");
                setCategoryMessage("");
                setCategoryBusy(true);
                try {
                  const result = await addInventoryCategoryAction(categoryName);
                  if (!result.ok) {
                    setCategoryError(result.error);
                    return;
                  }
                  setCategoryName("");
                  setCategoryMessage(`${result.category.label} added.`);
                  router.refresh();
                } catch (error) {
                  setCategoryError(error instanceof Error ? error.message : "Could not add the category.");
                } finally {
                  setCategoryBusy(false);
                }
              }}>
                <label className="field"><span>New category</span><input value={categoryName} onChange={(event) => setCategoryName(event.target.value)} minLength={2} maxLength={40} required placeholder="e.g. Bird food" /></label>
                <button className="btn btn-primary" type="submit" disabled={categoryBusy}><Plus size={17} />{categoryBusy ? "Adding…" : "Add category"}</button>
              </form>
              <div className="management-list">
                {categories.map((category) => (
                  <div className="management-row" key={category.value}>
                    <span><strong>{category.label}</strong><small>POS category</small></span>
                    <button type="button" className="management-remove-button" disabled={categoryBusy} aria-label={`Remove ${category.label}`} onClick={async () => {
                      if (!window.confirm(`Remove the "${category.label}" category? Categories currently assigned to products or medicine cannot be removed.`)) return;
                      setCategoryError("");
                      setCategoryMessage("");
                      setCategoryBusy(true);
                      try {
                        const result = await removeInventoryCategoryAction(category.value);
                        if (!result.ok) {
                          setCategoryError(result.error);
                          return;
                        }
                        setCategoryMessage(`${category.label} removed.`);
                        router.refresh();
                      } catch (error) {
                        setCategoryError(error instanceof Error ? error.message : "Could not remove the category.");
                      } finally {
                        setCategoryBusy(false);
                      }
                    }}><Trash2 size={16} /><span>Remove</span></button>
                  </div>
                ))}
                {!categories.length ? <p className="management-empty">No categories yet. Add one above.</p> : null}
              </div>
            </section>
          ) : null}

          {section === "printers" ? (
            canAccessPrinterSettings ? (
              <>
                <p className="management-empty">The POS receipt printer profile is saved on this device for this practice branch.</p>
                <PrinterSetup storageKey={printerStorageKey} />
              </>
            ) : <p className="management-empty">Only a general administrator or Super Admin can configure printers.</p>
          ) : null}

          {section === "sales" ? (
            <section>
              {selectedSale ? (
                <>
                  <button type="button" className="btn btn-quiet" onClick={() => setSelectedSaleId(null)}><ArrowLeft size={16} />Back to daily sales</button>
                  <h3>{selectedSale.receiptNumber}</h3>
                  <p className="management-empty">
                    {formatDateTime(selectedSale.createdAt)} · {selectedSale.status}
                    {selectedSale.folioNumber ? ` · Folio # ${selectedSale.folioNumber}` : ""}
                  </p>
                  {saleDeleteError ? <p className="management-inline-error" role="alert">{saleDeleteError}</p> : null}
                  {canManage ? (
                    <>
                      <form className="management-form management-folio-form" onSubmit={(event) => void saveSelectedSaleFolio(event)}>
                        <label className="field">
                          <span>Folio # from the physical receipt book</span>
                          <input
                            value={saleFolioNumber}
                            onChange={(event) => { setSaleFolioNumber(event.target.value); setSaleFolioError(""); setSaleFolioSaved(""); }}
                            maxLength={40}
                            placeholder="Optional"
                          />
                        </label>
                        <small className="management-field-note">Internal transaction reference only; it is not printed on the receipt.</small>
                        {saleFolioError ? <p className="management-inline-error" role="alert">{saleFolioError}</p> : null}
                        {saleFolioSaved ? <p className="management-inline-success" role="status">{saleFolioSaved}</p> : null}
                        <button className="btn" type="submit" disabled={saleFolioBusy}>{saleFolioBusy ? "Saving…" : "Save Folio #"}</button>
                      </form>
                      <form className="management-form management-date-form" onSubmit={(event) => void saveSelectedSaleDate(event)}>
                        <label className="field">
                          <span>Transaction date</span>
                          <input type="date" value={saleDate} onChange={(event) => { setSaleDate(event.target.value); setSaleDateError(""); setSaleDateSaved(""); }} required />
                        </label>
                        <small className="management-field-note">Changes the date used in sales history and reports. The original time is preserved.</small>
                        {saleDateError ? <p className="management-inline-error" role="alert">{saleDateError}</p> : null}
                        {saleDateSaved ? <p className="management-inline-success" role="status">{saleDateSaved}</p> : null}
                        <button className="btn" type="submit" disabled={saleDateBusy}>{saleDateBusy ? "Saving…" : "Save transaction date"}</button>
                      </form>
                    </>
                  ) : null}
                  <div className="management-list">
                    {selectedSale.items.map((item) => (
                      <div className="management-row" key={item.id}>
                        <span><strong>{item.name} × {item.quantity}</strong></span>
                        <b>{formatMoney(item.lineTotal, salesSymbol)}</b>
                      </div>
                    ))}
                    {!selectedSale.items.length ? <p className="management-empty">No line items are available for this transaction.</p> : null}
                  </div>
                  <p className="totals"><span>Total</span><span>{formatMoney(selectedSale.total, salesSymbol)}</span></p>
                  {selectedSale.payments.map((payment, index) => (
                    <p className="management-empty" key={`${payment.method}-${index}`}>
                      {payment.method}{payment.received != null ? ` · Paid ${formatMoney(payment.received, salesSymbol)}` : ""}
                      {payment.changeGiven != null && payment.changeGiven > 0 ? ` · Change ${formatMoney(payment.changeGiven, salesSymbol)}` : ""}
                    </p>
                  ))}
                  {canManage ? (
                    <button className="management-remove-button management-delete-transaction" type="button" disabled={saleDeleteBusy} onClick={() => void deleteSelectedSale()}>
                      <Trash2 size={16} /><span>{saleDeleteBusy ? "Deleting transaction…" : "Delete transaction"}</span>
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <h3>Daily sales</h3>
                  <form action="/pos" method="get" className="grid-2" style={{ marginBottom: 16 }}>
                    <input type="hidden" name="panel" value="sales" />
                    <label className="field"><span>From</span><input type="date" name="from" defaultValue={salesFrom} /></label>
                    <label className="field"><span>To</span><input type="date" name="to" defaultValue={salesTo} /></label>
                    <button className="btn" type="submit">Apply</button>
                  </form>
                  <p className="totals">
                    <span>Completed · {completedSales.length}</span>
                    <span>{formatMoney(completedSales.reduce((total, sale) => total + sale.total, 0), salesSymbol)}</span>
                  </p>
                  <div className="management-list">
                    {dailySales.map((sale) => (
                      <button type="button" className="management-row" key={sale.id} onClick={() => setSelectedSaleId(sale.id)}>
                        <span><strong>{sale.receiptNumber}</strong><small>{formatDateTime(sale.createdAt)} · {sale.status}{sale.folioNumber ? ` · Folio # ${sale.folioNumber}` : ""}</small></span>
                        <b>{formatMoney(sale.total, salesSymbol)}</b>
                      </button>
                    ))}
                    {!dailySales.length ? <p className="management-empty">No sales for this date range.</p> : null}
                  </div>
                </>
              )}
            </section>
          ) : null}

          {section === "expenses" ? (
            <section>
              <h3>Expense history <span className="management-empty">({expenseTotalCount})</span></h3>
              <p className="management-empty">Branch expenses are visible to staff. Use the expense icon beside Notifications to record one.</p>
              <div className="management-list">
                {expenses.map((expense) => (
                  <div className="management-row" key={expense.id}>
                    <span>
                      <strong>{expense.purpose}</strong>
                      <small>{formatDate(expense.expenseDate)} · Recorded {formatDateTime(expense.createdAt)} · {expense.createdByName}</small>
                    </span>
                    <b>{formatMoney(expense.amount, salesSymbol)}</b>
                  </div>
                ))}
                {!expenses.length ? <p className="management-empty">No expenses recorded yet.</p> : null}
              </div>
              {expensePageCount > 1 ? (
                <nav className="btn-row" aria-label="Expense history pages">
                  {expensePage > 1 ? <Link className="btn" href={`/pos?panel=expenses&expensePage=${expensePage - 1}`} onClick={() => onOpen("expenses")}>Previous</Link> : null}
                  <span className="management-empty">Page {expensePage} of {expensePageCount}</span>
                  {expensePage < expensePageCount ? <Link className="btn" href={`/pos?panel=expenses&expensePage=${expensePage + 1}`} onClick={() => onOpen("expenses")}>Next</Link> : null}
                </nav>
              ) : null}
            </section>
          ) : null}

          {section === "notifications" ? (
            <section>
              <h3>Recent notifications</h3>
              <p className="management-empty">Read notices here without leaving the POS screen.</p>
              {notificationError ? <p className="banner danger" role="alert">{notificationError}</p> : null}
              <div className="management-list">
                {notifications.map((notification) => (
                  <div className="management-row" key={notification.id}>
                    <span>
                      <strong>{notification.title}{notification.readAt ? "" : " · New"}</strong>
                      <small>{notification.body}</small>
                      <small>{formatDateTime(notification.createdAt)}</small>
                    </span>
                    {!notification.readAt ? (
                      <button
                        type="button"
                        className="management-edit-button"
                        disabled={notificationBusyId === notification.id}
                        onClick={() => void markNotificationRead(notification.id)}
                      >
                        {notificationBusyId === notification.id ? "Saving…" : "Mark read"}
                      </button>
                    ) : <span className="management-empty">Read</span>}
                  </div>
                ))}
                {!notifications.length ? <p className="management-empty">No notifications yet.</p> : null}
              </div>
            </section>
          ) : null}

          {section === "practices" ? (
            <section>
              {linkedPractices ? (
                <>
                  <p className="management-empty">Each practice has separate records and a subscription. Switch practices here without leaving the management drawer.</p>
                  <div className="management-list">
                    <div className="management-row">
                      <span><strong>{linkedPractices.currentPractice.name}</strong><small>Current practice · {linkedPractices.currentPractice.slug}</small></span>
                    </div>
                    {linkedPractices.practices.map((practice) => (
                      <div className="management-row" key={practice.id}>
                        <span>
                          <strong>{practice.name}</strong>
                          <small>{practice.slug} · {practice.status} · Subscription: {practice.subscriptionStatus}</small>
                          {practice.currentPeriodEnd ? <small>Renews {formatDate(practice.currentPeriodEnd)}</small> : null}
                        </span>
                        <form action={switchLinkedPracticeAction}>
                          <input type="hidden" name="direction" value={practice.direction} />
                          {practice.direction === "linked" ? <input type="hidden" name="practiceOrganizationId" value={practice.id} /> : null}
                          <button className="btn btn-quiet" type="submit">Switch</button>
                        </form>
                      </div>
                    ))}
                    {!linkedPractices.practices.length ? <p className="management-empty">No linked practices yet.</p> : null}
                  </div>
                  {linkedPractices.practices.some((practice) => practice.status === "ACTIVE") ? (
                    <>
                      <h3>Copy products and medicines</h3>
                      <p className="management-empty">Copy catalog details, prices, categories, and linked supplier details between active linked practices. Existing product SKUs and matching medicines are skipped. Stock quantities, inventory lots, and medicine batches are not copied; create local medicine batches in Receive Stock before counting them.</p>
                      <form action={copyLinkedCatalogAction} className="management-form">
                        <div className="grid-2">
                          <label className="field">
                            <span>Copy from</span>
                            <select name="sourceOrganizationId" defaultValue={linkedPractices.currentPractice.id} required>
                              {[linkedPractices.currentPractice, ...linkedPractices.practices.filter((practice) => practice.status === "ACTIVE")].map((practice) => (
                                <option key={practice.id} value={practice.id}>{practice.name}</option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            <span>Copy into</span>
                            <select name="targetOrganizationId" defaultValue={linkedPractices.practices.find((practice) => practice.status === "ACTIVE")?.id} required>
                              {[linkedPractices.currentPractice, ...linkedPractices.practices.filter((practice) => practice.status === "ACTIVE")].map((practice) => (
                                <option key={practice.id} value={practice.id}>{practice.name}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <button className="btn btn-primary" type="submit">Copy catalog items</button>
                      </form>
                    </>
                  ) : null}
                  <h3>Add another practice</h3>
                  <p className="management-empty">The new practice will use the same Super Admin account and have its own subscription.</p>
                  <form action={addLinkedPracticeAction}>
                    <label className="field"><span>Practice name</span><input name="practiceName" required minLength={2} /></label>
                    <div className="grid-2">
                      <label className="field"><span>Practice phone</span><input name="phone" defaultValue={settings?.phone ?? ""} required minLength={5} /></label>
                      <label className="field"><span>Practice address</span><input name="address" defaultValue={settings?.address ?? ""} required minLength={5} /></label>
                    </div>
                    <label className="field">
                      <span>Payment method</span>
                      <select name="paymentMethod" defaultValue="PAYNOW">
                        <option value="PAYNOW">Paynow · $5/month</option>
                        <option value="VOUCHER">Subscription voucher · one month</option>
                      </select>
                    </label>
                    <label className="field"><span>Voucher code (for voucher payment)</span><input name="voucherCode" autoComplete="off" maxLength={32} /></label>
                    <button className="btn btn-primary" type="submit">Create practice and subscribe</button>
                  </form>
                </>
              ) : <p className="management-empty">Linked practices are only available to Super Admins.</p>}
            </section>
          ) : null}

          {section === "clients" ? (
            <section>
              {selectedClient ? (
                <>
                  <button type="button" className="btn btn-quiet" onClick={() => setSelectedClientId(null)}><ArrowLeft size={16} />Back to clients</button>
                  <h3>{selectedClient.fullName}</h3>
                  {[selectedClient.mobile, selectedClient.altMobile, selectedClient.email, selectedClient.address]
                    .filter(Boolean)
                    .map((detail) => <p className="management-empty" key={detail}>{detail}</p>)}
                  {selectedClient.notes ? <p>{selectedClient.notes}</p> : null}
                  <h4>Animals</h4>
                  <div className="management-list">
                    {selectedClient.patients.map((patient) => (
                      <div className="management-row" key={patient.id}>
                        <span><strong>{patient.name}</strong><small>{patient.breed || patient.species} · {patient.patientNumber}</small></span>
                      </div>
                    ))}
                    {!selectedClient.patients.length ? <p className="management-empty">No active animals are registered to this client.</p> : null}
                  </div>
                </>
              ) : (
                <>
                  <h3>Clients</h3>
                  <button type="button" className="btn btn-primary" onClick={() => setNewClientOpen((open) => !open)}>
                    {newClientOpen ? "Cancel" : "Add client"}
                  </button>
                  {newClientOpen ? (
                    <form action={createOwnerAction} style={{ marginTop: 16 }}>
                      <label className="field"><span>Full name</span><input name="fullName" required minLength={2} /></label>
                      <label className="field"><span>Mobile</span><input name="mobile" inputMode="tel" /></label>
                      <label className="field"><span>Alternative mobile</span><input name="altMobile" /></label>
                      <label className="field"><span>Email</span><input name="email" type="email" /></label>
                      <label className="field"><span>Address</span><input name="address" /></label>
                      <label className="field"><span>Notes</span><textarea name="notes" /></label>
                      <button className="btn btn-primary" type="submit">Save client</button>
                    </form>
                  ) : null}
                  <label className="field"><span>Find a client</span><input value={clientQuery} onChange={(event) => setClientQuery(event.target.value)} /></label>
                  <div className="management-list">
                    {filteredClients.map((client) => (
                      <button type="button" className="management-row" key={client.id} onClick={() => setSelectedClientId(client.id)}>
                        <span><strong>{client.fullName}</strong><small>{client.mobile || "No mobile"} · {client.patients.length} active animals</small></span>
                      </button>
                    ))}
                    {!filteredClients.length ? <p className="management-empty">No matching clients.</p> : null}
                  </div>
                </>
              )}
            </section>
          ) : null}
        </div>
        <footer className="management-account">
          <div className="management-account-copy">
            <span>Signed in as</span>
            <strong>{userName}</strong>
          </div>
          <form action={signOut}>
            <button type="submit" className="btn btn-quiet">Sign out / switch user</button>
          </form>
        </footer>
      </aside>
    </div>
  );
}
