"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Banknote, Bell, Boxes, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, FileText, Grid2X2, List, Package, PawPrint, Pill, Search, Stethoscope, UserPlus, UserRound, X } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { toDateInput } from "@/lib/dates";
import { checkoutAction, recordCatalogSearchSelectionAction, recordExpenseAction, savePatientPosNoteAction } from "@/server/actions";
import { PrinterService } from "@/lib/print/printer-service";
import { getConnectedPrinterTransport } from "@/lib/print/printer-session";
import { loadPrinterConfig } from "@/lib/print/printer-types";
import type { EscPosReceipt } from "@/lib/print/escpos-builder";
import { LocalStatus } from "./LocalStatus";
import { ManagementDrawer } from "./ManagementDrawer";
import { ClientsOnboardingForm } from "./ClientsOnboardingForm";
import { VisitAudioNotes } from "./VisitAudioNotes";

type Item = {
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
  searchText?: string;
  batches?: { id: string; batchNumber: string; onHand: number; expired: boolean; expiry: string }[];
  lots?: { id: string; batchId: string | null; quantity: number; costPrice: number; sellingPrice: number }[];
};

type PriceTier = { quantity: number; sellingPrice: number };

type CartLine = {
  key: string;
  itemType: Item["itemType"] | "CUSTOM";
  itemId: string;
  batchId?: string;
  name: string;
  printName?: string | null;
  price: number;
  priceOverride?: number;
  quantity: number;
  max?: number;
  taxable?: boolean;
  pricingTiers?: PriceTier[];
  isTreatmentItem?: boolean;
};

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function priceForQuantity(tiers: PriceTier[] | undefined, quantity: number, fallbackPrice: number) {
  if (!tiers?.length) return roundMoney(fallbackPrice * quantity);
  let remaining = quantity;
  let total = 0;
  for (const tier of tiers) {
    if (remaining <= 0) break;
    const allocated = Math.min(remaining, tier.quantity);
    total += roundMoney(allocated * tier.sellingPrice);
    remaining -= allocated;
  }
  if (remaining > 0) throw new Error("Not enough priced stock is available. Refresh inventory and try again.");
  return roundMoney(total);
}

function cartLineTotal(line: CartLine) {
  return line.priceOverride == null
    ? priceForQuantity(line.pricingTiers, line.quantity, line.price)
    : roundMoney(line.priceOverride * line.quantity);
}

function isInjectionItem(item: Item) {
  return (item.itemType === "MEDICATION" || item.itemType === "PRODUCT") &&
    [item.name, item.printName ?? ""].some((name) => name.trim().toUpperCase().startsWith("INJ-"));
}

function normalizeCatalogText(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

type PosCategory = { value: string; label: string };
type Subscription = { status: string; currentPeriodEnd: string | null } | null;

export function PosScreen({
  symbol,
  taxRate,
  methods,
  items,
  patients,
  canCustom,
  userName,
  clinicName,
  printerStorageKey,
  canManage,
  canAccessPrinterSettings,
  isGeneralAdmin,
  categories,
  subscription,
  management,
}: {
  symbol: string;
  taxRate: number;
  methods: string[];
  items: Item[];
  patients: { id: string; label: string; name?: string; ownerId: string | null }[];
  canCustom?: boolean;
  userName: string;
  clinicName: string;
  printerStorageKey: string;
  canManage: boolean;
  canAccessPrinterSettings: boolean;
  isGeneralAdmin: boolean;
  categories: PosCategory[];
  subscription: Subscription;
  management: {
    initialPanel?: "stock" | "patients" | "users" | "settings" | "categories" | "printers" | "sales" | "practices" | "clients" | "expenses" | "notifications";
    selectedSaleId?: string;
    selectedClientId?: string;
    error?: string;
    saved?: boolean;
    catalogImportSummary?: string;
    catalogPopularity: Record<string, { unitsSold: number; searchSelections: number }>;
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
    clients: {
      id: string;
      fullName: string;
      mobile: string | null;
      altMobile: string | null;
      email: string | null;
      address: string | null;
      notes: string | null;
      patients: { id: string; name: string; patientNumber: string; species: string; breed: string | null }[];
    }[];
    salesFrom: string;
    salesTo: string;
    owners: { id: string; fullName: string; mobile: string | null }[];
    patients: { id: string; name: string; label: string }[];
    kennelStays: {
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
    }[];
    canStockTake: boolean;
    staff: { id: string; name: string; role: string; active: boolean; registrationNumber: string | null }[];
    suppliers: { id: string; name: string }[];
    settings: {
      clinicName: string;
      tagline: string;
      address: string;
      phone: string;
      email: string;
      currencySymbol: string;
      lockTimeoutMinutes: number;
      receiptFooter: string | null;
      whatsappReceiptsEnabled: boolean;
    } | null;
  };
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("ALL");
  const [page, setPage] = useState(0);
  const [catalogView, setCatalogView] = useState<"grid" | "list">("grid");
  const [catalogSort, setCatalogSort] = useState<"popular" | "name">("popular");
  const [catalogPopularity, setCatalogPopularity] = useState(management.catalogPopularity);
  const [catalogNotice, setCatalogNotice] = useState("");
  const [patientId, setPatientId] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [clientPickerOpen, setClientPickerOpen] = useState(false);
  const [clientPickerQuery, setClientPickerQuery] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [treatmentPriceDraft, setTreatmentPriceDraft] = useState("");
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [patientNotesOpen, setPatientNotesOpen] = useState(false);
  const [patientNoteBusy, setPatientNoteBusy] = useState(false);
  const [patientRecording, setPatientRecording] = useState(false);
  const [patientAudioPending, setPatientAudioPending] = useState(false);
  const [patientNoteError, setPatientNoteError] = useState("");
  const [patientNoteText, setPatientNoteText] = useState("");
  const [patientChargeName, setPatientChargeName] = useState("");
  const [patientChargePrice, setPatientChargePrice] = useState("");
  const [method, setMethod] = useState(methods.includes("Cash") ? "Cash" : methods.find((item) => item !== "VKWallet") ?? "Cash");
  const [received, setReceived] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const [customName, setCustomName] = useState("Consultation");
  const [customFee, setCustomFee] = useState("");
  const [drawerSection, setDrawerSection] = useState<"stock" | "patients" | "users" | "settings" | "categories" | "printers" | "sales" | "practices" | "clients" | "expenses" | "notifications">(management.initialPanel ?? "stock");
  const [drawerOpen, setDrawerOpen] = useState(Boolean(management.initialPanel));
  const [newNotificationCount, setNewNotificationCount] = useState(0);
  const [clientelleOpen, setClientelleOpen] = useState(false);
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseBusy, setExpenseBusy] = useState(false);
  const [expenseError, setExpenseError] = useState("");
  const [expenseSaved, setExpenseSaved] = useState("");
  const [online, setOnline] = useState(true);
  const [saleError, setSaleError] = useState("");
  const [saleMessage, setSaleMessage] = useState("");
  const [saleToast, setSaleToast] = useState<{ receiptNumber: string; total: number; method: string } | null>(null);
  const [saleRecordLink, setSaleRecordLink] = useState("");
  const [receiptLink, setReceiptLink] = useState("");
  const [savingSale, setSavingSale] = useState(false);
  const router = useRouter();

  useEffect(() => {
    setDrawerSection(management.initialPanel ?? "stock");
    setDrawerOpen(Boolean(management.initialPanel));
  }, [management.initialPanel]);

  useEffect(() => {
    setCatalogPopularity(management.catalogPopularity);
  }, [management.catalogPopularity]);

  useEffect(() => {
    const handleNewNotifications = (event: Event) => {
      const count = (event as CustomEvent<{ count?: number }>).detail?.count ?? 0;
      if (count < 1) return;
      setNewNotificationCount((current) => current + count);
      if (drawerOpen && drawerSection === "notifications") router.refresh();
    };
    window.addEventListener("vetkonnect:admin-notifications", handleNewNotifications);
    return () => window.removeEventListener("vetkonnect:admin-notifications", handleNewNotifications);
  }, [drawerOpen, drawerSection, router]);

  useEffect(() => {
    try {
      const savedView = localStorage.getItem(`${printerStorageKey}:catalog-view`);
      if (savedView === "grid" || savedView === "list") setCatalogView(savedView);
    } catch (storageError) {
      setCatalogNotice(storageError instanceof Error ? `Could not load catalog layout preference: ${storageError.message}` : "Could not load catalog layout preference.");
    }
  }, [printerStorageKey]);

  useEffect(() => {
    if (!saleToast) return;
    const timer = window.setTimeout(() => setSaleToast(null), 6500);
    return () => window.clearTimeout(timer);
  }, [saleToast]);

  useEffect(() => {
    if (!expenseSaved) return;
    const timer = window.setTimeout(() => setExpenseSaved(""), 5000);
    return () => window.clearTimeout(timer);
  }, [expenseSaved]);

  useEffect(() => {
    async function handlePrinterMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      if (!event.data || typeof event.data !== "object") return;
      const data = event.data as {
        type?: string;
        requestId?: string;
        printerStorageKey?: string;
        receipt?: EscPosReceipt;
      };
      if (
        data.type !== "VETKONNECT_PRINT_RECEIPT" ||
        typeof data.requestId !== "string" ||
        data.printerStorageKey !== printerStorageKey ||
        !data.receipt ||
        !event.source ||
        !("postMessage" in event.source)
      ) return;
      const source = event.source as Window;
      const respond = (response: { error?: string; copies?: number; sentBytes?: number }) => {
        source.postMessage({
          type: "VETKONNECT_PRINTER_RESULT",
          requestId: data.requestId,
          ...response,
        }, event.origin);
      };
      try {
        const config = loadPrinterConfig(printerStorageKey);
        const transport = await getConnectedPrinterTransport(printerStorageKey, config);
        const result = await PrinterService.receipt(transport, data.receipt, config);
        respond(result);
      } catch (printError) {
        respond({ error: printError instanceof Error ? printError.message : "Bluetooth printing failed." });
      }
    }
    window.addEventListener("message", handlePrinterMessage);
    return () => window.removeEventListener("message", handlePrinterMessage);
  }, [printerStorageKey]);

  useEffect(() => {
    let active = true;
    async function checkConnection() {
      if (!navigator.onLine) {
        if (active) setOnline(false);
        return;
      }
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        if (active) setOnline(response.ok);
      } catch {
        if (active) setOnline(false);
      }
    }
    const wentOnline = () => { void checkConnection(); };
    const wentOffline = () => setOnline(false);
    window.addEventListener("online", wentOnline);
    window.addEventListener("offline", wentOffline);
    void checkConnection();
    const timer = window.setInterval(checkConnection, 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", wentOnline);
      window.removeEventListener("offline", wentOffline);
    };
  }, []);

  useEffect(() => {
    if (!drawerOpen && !cartDrawerOpen && !customOpen && !patientNotesOpen && !expenseModalOpen && !clientelleOpen && !clientPickerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        setCartDrawerOpen(false);
        setCustomOpen(false);
        setPatientNotesOpen(false);
        setClientelleOpen(false);
        setClientPickerOpen(false);
        if (!expenseBusy) setExpenseModalOpen(false);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [cartDrawerOpen, clientelleOpen, clientPickerOpen, customOpen, drawerOpen, expenseBusy, expenseModalOpen, patientNotesOpen]);

  useEffect(() => {
    if (category !== "ALL" && category !== "SERVICES" && !categories.some((item) => item.value === category)) {
      setCategory("ALL");
    }
  }, [categories, category]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = items.filter((item) => {
      const matchesCategory =
        category === "ALL" ||
        (category === "SERVICES" && item.itemType === "SERVICE") ||
        (category !== "SERVICES" && item.itemType !== "SERVICE" && item.category === category);
      return matchesCategory && (!q || `${item.name} ${item.detail ?? ""} ${item.searchText ?? ""}`.toLowerCase().includes(q));
    });
    return matches.sort((a, b) => {
      if (catalogSort === "popular") {
        const popularityA = catalogPopularity[`${a.itemType}:${a.itemId}`] ?? { unitsSold: 0, searchSelections: 0 };
        const popularityB = catalogPopularity[`${b.itemType}:${b.itemId}`] ?? { unitsSold: 0, searchSelections: 0 };
        return popularityB.unitsSold - popularityA.unitsSold ||
          popularityB.searchSelections - popularityA.searchSelections ||
          a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [catalogPopularity, catalogSort, category, items, query]);
  const noteItemMatches = useMemo(() => {
    const note = ` ${normalizeCatalogText(patientNoteText)} `;
    if (!patientNotesOpen || !patientNoteText.trim()) return [];
    return items.filter((item) => {
      if (item.itemType === "SERVICE") return false;
      const aliases = item.itemType === "MEDICATION"
        ? [item.name, item.printName, item.genericName, ...(item.searchTags ?? [])]
        : [item.name, item.printName, item.brand, ...(item.searchTags ?? [])];
      const hasExactMention = aliases
        .filter((alias): alias is string => Boolean(alias))
        .map(normalizeCatalogText)
        .filter((alias) => alias.length >= 4)
        .some((alias) => note.includes(` ${alias} `));
      if (!hasExactMention || (item.stockOnHand ?? 0) <= 0) return false;
      return item.itemType !== "MEDICATION" || Boolean(item.batches?.some((batch) => !batch.expired && batch.onHand > 0));
    }).slice(0, 8);
  }, [items, patientNoteText, patientNotesOpen]);

  const pageCount = Math.max(1, Math.ceil(results.length / 8));
  const activePage = Math.min(page, pageCount - 1);
  const pageItems = results.slice(activePage * 8, activePage * 8 + 8);
  const displayItems = catalogView === "grid"
    ? Array.from({ length: 8 }, (_, slot) => pageItems[slot] ?? null)
    : pageItems;

  function changeCatalogView(view: "grid" | "list") {
    setCatalogView(view);
    try {
      localStorage.setItem(`${printerStorageKey}:catalog-view`, view);
      setCatalogNotice("");
    } catch (storageError) {
      setCatalogNotice(storageError instanceof Error ? `Layout changed, but could not save the preference: ${storageError.message}` : "Layout changed, but could not save the preference.");
    }
  }

  function trackSearchSelection(item: Item) {
    if (!query.trim()) return;
    void recordCatalogSearchSelectionAction({ itemType: item.itemType, itemId: item.itemId }).then((result) => {
      if (!result.ok) {
        setCatalogNotice(`Item added, but search popularity could not be updated: ${result.error}`);
        return;
      }
      setCatalogPopularity((current) => {
        const key = `${item.itemType}:${item.itemId}`;
        const existing = current[key] ?? { unitsSold: 0, searchSelections: 0 };
        return { ...current, [key]: { ...existing, searchSelections: existing.searchSelections + 1 } };
      });
      setCatalogNotice("");
    }).catch((trackingError: unknown) => {
      setCatalogNotice(`Item added, but search popularity could not be updated: ${trackingError instanceof Error ? trackingError.message : "request failed"}`);
    });
  }

  const treatmentLines = cart.filter((line) => line.isTreatmentItem);
  const treatmentCatalogItems = new Set(treatmentLines.map((line) => `${line.itemType}:${line.itemId}`));
  const hasConsultation = cart.some((line) =>
    (line.itemType === "SERVICE" || line.itemType === "CUSTOM") &&
    /\bconsultation\b/i.test(`${line.name} ${line.printName ?? ""}`),
  );
  const canAdjustTreatment = Boolean(canCustom && hasConsultation && treatmentCatalogItems.size > 1);
  const treatmentTotal = roundMoney(treatmentLines.reduce((sum, line) => sum + cartLineTotal(line), 0));

  useEffect(() => {
    setTreatmentPriceDraft(treatmentTotal.toFixed(2));
  }, [treatmentTotal]);

  useEffect(() => {
    if (canAdjustTreatment || !cart.some((line) => line.priceOverride != null)) return;
    setCart((lines) => lines.map((line) => ({ ...line, priceOverride: undefined })));
  }, [canAdjustTreatment, cart]);

  function applyTreatmentTotal() {
    if (!treatmentPriceDraft.trim()) {
      setSaleError("Enter a Treatment total.");
      return;
    }
    const requestedTotal = Number(treatmentPriceDraft);
    if (!Number.isFinite(requestedTotal) || requestedTotal < 0) {
      setSaleError("Enter a valid Treatment total.");
      return;
    }

    const targetCents = Math.round(requestedTotal * 100);
    const weights = treatmentLines.map((line) => Math.round(
      priceForQuantity(line.pricingTiers, line.quantity, line.price) * 100,
    ));
    const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
    const allocationWeights = weightTotal > 0
      ? weights
      : treatmentLines.map((line) => line.quantity);
    const allocationWeightTotal = allocationWeights.reduce((sum, weight) => sum + weight, 0);
    let remainingCents = targetCents;
    const allocations = treatmentLines.map((line, index) => {
      const cents = index === treatmentLines.length - 1
        ? remainingCents
        : Math.floor(targetCents * allocationWeights[index] / allocationWeightTotal);
      remainingCents -= cents;
      return { key: line.key, priceOverride: cents / 100 / line.quantity };
    });

    setCart((lines) => lines.map((line) => {
      const allocation = allocations.find((entry) => entry.key === line.key);
      return allocation ? { ...line, priceOverride: allocation.priceOverride } : line;
    }));
    setSaleError("");
    setSaleMessage("");
  }

  const subtotal = roundMoney(cart.reduce((sum, line) => sum + cartLineTotal(line), 0));
  const tax = roundMoney(cart.reduce(
    (sum, line) => sum + (line.taxable ? cartLineTotal(line) * taxRate : 0),
    0,
  ));
  const total = roundMoney(subtotal + tax);
  const change = Number(received || 0) - total;

  async function checkout() {
    if (!online) {
      setSaleError("A connection is required to save this sale online.");
      setCartDrawerOpen(true);
      return;
    }
    if (!Number.isFinite(Number(received)) || Number(received) < total) {
      setSaleError(`${method === "Cash" ? "Amount received" : "Amount paid"} must cover the total.`);
      setCartDrawerOpen(true);
      return;
    }
    setSaleError("");
    setSaleMessage("");
    setSaleToast(null);
    setSaleRecordLink("");
    setReceiptLink("");
    const paymentAmount = Number(received);
    let printWindow: Window | null = null;
    try {
      printWindow = window.open("about:blank", "_blank");
    } catch {
      printWindow = null;
    }
    setSavingSale(true);
    let result: Awaited<ReturnType<typeof checkoutAction>>;
    try {
      result = await checkoutAction({
        ownerId: ownerId || undefined,
        patientId: patientId || undefined,
        method,
        received: Number(received),
        reference,
        expectedTotal: total,
        lines: cart.map((line) => ({
          itemType: line.itemType,
          itemId: line.itemId || undefined,
          batchId: line.batchId,
          quantity: line.quantity,
          name: line.itemType === "CUSTOM" ? line.name : undefined,
          unitPrice: line.itemType === "CUSTOM" ? line.price : undefined,
          unitPriceOverride: line.priceOverride,
        })),
      });
    } catch (checkoutError) {
      printWindow?.close();
      setSaleError(checkoutError instanceof Error ? checkoutError.message : "Could not save this sale online.");
      setSavingSale(false);
      return;
    }
    setSavingSale(false);
    if (!result.ok) {
      printWindow?.close();
      setSaleError(result.error);
      return;
    }

    const receiptUrl = `/receipts/${result.saleId}?auto=1`;
    setSaleMessage(
      `${formatMoney(paymentAmount, symbol)} ${method === "Cash" ? "received" : "paid"} via ${method} recorded for ${result.receiptNumber}.`,
    );
    if (canManage) {
      setSaleToast({ receiptNumber: result.receiptNumber, total, method });
    }
    const saleDate = toDateInput(new Date());
    setSaleRecordLink(`/pos?panel=sales&saleId=${encodeURIComponent(result.saleId)}&from=${saleDate}&to=${saleDate}`);
    setCart([]);
    setReceived("");
    setReference("");
    setPatientId("");
    setOwnerId("");
    setCartDrawerOpen(true);
    let receiptOpened = false;
    try {
      if (printWindow && !printWindow.closed) {
        printWindow.location.href = receiptUrl;
        receiptOpened = true;
      }
    } catch {
      printWindow?.close();
    }
    if (!receiptOpened) setReceiptLink(`/receipts/${result.saleId}`);
  }

  function changeQty(key: string, next: number) {
    const line = cart.find((row) => row.key === key);
    if (!line) return;
    if (line.max != null && next > line.max) {
      setError(`Only ${line.max} left of ${line.name}.`);
      return;
    }
    setError("");
    setSaleError("");
    setSaleMessage("");
    setSaleRecordLink("");
    setCart((lines) => {
      if (next <= 0) return lines.filter((row) => row.key !== key);
      return lines.map((row) => (row.key === key ? {
        ...row,
        quantity: next,
        price: row.pricingTiers?.length
          ? priceForQuantity(row.pricingTiers, next, row.price) / next
          : row.price,
      } : row));
    });
  }

  function add(item: Item, fromNote = false) {
    setError("");
    setSaleError("");
    setSaleMessage("");
    setSaleRecordLink("");
    if (item.itemType === "MEDICATION") {
      const batch = item.batches?.find((row) => !row.expired && row.onHand > 0);
      if (!batch) {
        setError(`${item.name} has no usable batch.`);
        return;
      }
      const key = `${item.itemId}-${batch.id}`;
      const pricingTiers = item.lots
        ?.filter((lot) => lot.batchId === batch.id && lot.quantity > 0)
        .map((lot) => ({ quantity: lot.quantity, sellingPrice: lot.sellingPrice }));
      const existing = cart.find((line) => line.key === key);
      if (existing && existing.quantity + 1 > batch.onHand) {
        setError(`Only ${batch.onHand} left in batch ${batch.batchNumber}.`);
        return;
      }
      setCart((lines) => {
        const current = lines.find((line) => line.key === key);
        if (current) {
          const quantity = current.quantity + 1;
          return lines.map((line) => (line.key === key ? {
            ...line,
            quantity,
            price: pricingTiers?.length ? priceForQuantity(pricingTiers, quantity, item.price) / quantity : line.price,
          } : line));
        }
        return [
          ...lines,
          {
            key,
            itemType: item.itemType,
            itemId: item.itemId,
            batchId: batch.id,
            name: `${item.name} · ${batch.batchNumber}`,
            price: pricingTiers?.length ? priceForQuantity(pricingTiers, 1, item.price) : item.price,
            quantity: 1,
            max: batch.onHand,
            pricingTiers,
            isTreatmentItem: isInjectionItem(item),
          },
        ];
      });
      if (!fromNote) trackSearchSelection(item);
      return;
    }
    if (item.itemType === "PRODUCT") {
      const max = item.stockOnHand ?? 0;
      const pricingTiers = item.lots
        ?.filter((lot) => lot.batchId == null && lot.quantity > 0)
        .map((lot) => ({ quantity: lot.quantity, sellingPrice: lot.sellingPrice }));
      const existing = cart.find((line) => line.key === item.key);
      if (existing && existing.quantity + 1 > max) {
        setError(`Only ${max} left of ${item.name}.`);
        return;
      }
      if (!existing && max <= 0) {
        setError(`${item.name} is out of stock.`);
        return;
      }
      setCart((lines) => {
        const current = lines.find((line) => line.key === item.key);
        if (current) {
          const quantity = current.quantity + 1;
          return lines.map((line) => (line.key === item.key ? {
            ...line,
            quantity,
            price: pricingTiers?.length ? priceForQuantity(pricingTiers, quantity, item.price) / quantity : line.price,
          } : line));
        }
        return [...lines, {
          key: item.key, itemType: item.itemType, itemId: item.itemId, name: item.name,
          price: pricingTiers?.length ? priceForQuantity(pricingTiers, 1, item.price) : item.price,
          quantity: 1, max, pricingTiers,
          isTreatmentItem: isInjectionItem(item),
        }];
      });
      if (!fromNote) trackSearchSelection(item);
      return;
    }
    setCart((lines) => {
      const existing = lines.find((line) => line.key === item.key);
      if (existing) return lines.map((line) => (line.key === item.key ? { ...line, quantity: line.quantity + 1 } : line));
      return [...lines, {
        key: item.key, itemType: item.itemType, itemId: item.itemId, name: item.name,
        printName: item.printName, price: item.price, quantity: 1, taxable: item.taxable,
      }];
    });
    if (!fromNote) trackSearchSelection(item);
  }

  function addCustom() {
    const fee = Number(customFee);
    const name = customName.trim();
    if (!name) {
      setError("Name the consult.");
      return;
    }
    if (!Number.isFinite(fee) || fee < 0) {
      setError("Enter the consult fee.");
      return;
    }
    setError("");
    setSaleError("");
    setSaleMessage("");
    setSaleRecordLink("");
    setCart((lines) => [
      ...lines,
      {
        key: `custom-${Date.now()}`,
        itemType: "CUSTOM",
        itemId: "",
        name,
        price: fee,
        quantity: 1,
      },
    ]);
    setCustomFee("");
    setCustomOpen(false);
  }

  async function savePatientNote() {
    if (!patientId) {
      setPatientNoteError("Select a patient first.");
      return;
    }
    const chargePrice = patientChargePrice.trim() ? Number(patientChargePrice) : null;
    if (chargePrice !== null && (!Number.isFinite(chargePrice) || chargePrice < 0)) {
      setPatientNoteError("Enter a valid optional charge price.");
      return;
    }
    if (chargePrice !== null && !patientChargeName.trim()) {
      setPatientNoteError("Name the optional POS charge.");
      return;
    }
    setPatientNoteBusy(true);
    setPatientNoteError("");
    try {
      const result = await savePatientPosNoteAction({
        patientId,
        notes: patientNoteText,
      });
      if (!result.ok) {
        setPatientNoteError(result.error);
        return;
      }
      if (chargePrice !== null) {
        setCart((lines) => [
          ...lines,
          {
            key: `patient-note-charge-${result.noteId}`,
            itemType: "CUSTOM",
            itemId: "",
            name: patientChargeName.trim(),
            price: chargePrice,
            quantity: 1,
          },
        ]);
        setCartDrawerOpen(true);
      }
      setPatientNoteText("");
      setPatientChargeName("");
      setPatientChargePrice("");
      setPatientNotesOpen(false);
    } catch (saveError) {
      setPatientNoteError(saveError instanceof Error ? saveError.message : "Could not save the patient note.");
    } finally {
      setPatientNoteBusy(false);
    }
  }

  async function saveExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setExpenseError("");
    setExpenseSaved("");
    setExpenseBusy(true);
    try {
      const result = await recordExpenseAction(new FormData(event.currentTarget));
      if (!result.ok) {
        setExpenseError(result.error);
        return;
      }
      setExpenseModalOpen(false);
      setExpenseSaved("Expense recorded.");
      router.refresh();
    } catch (saveError) {
      setExpenseError(saveError instanceof Error ? saveError.message : "Could not record the expense.");
    } finally {
      setExpenseBusy(false);
    }
  }

  const cartCount = cart.reduce((count, line) => count + line.quantity, 0);
  const selectedOwner = management.owners.find((owner) => owner.id === ownerId);
  const filteredClientOptions = management.owners.filter((owner) => {
    const filter = clientPickerQuery.trim().toLowerCase();
    return !filter || `${owner.fullName} ${owner.mobile ?? ""}`.toLowerCase().includes(filter);
  });
  return (
    <div className="pos-screen">
      {canManage && saleToast ? (
        <div className="pos-sale-toast" role="status" aria-live="polite">
          <CheckCircle2 size={20} aria-hidden="true" />
          <span className="pos-sale-toast-copy">
            <strong>Sale recorded in this practice</strong>
            <span>{saleToast.receiptNumber} · {formatMoney(saleToast.total, symbol)} via {saleToast.method}</span>
          </span>
          <button type="button" aria-label="Dismiss sale notification" onClick={() => setSaleToast(null)}><X size={17} aria-hidden="true" /></button>
        </div>
      ) : null}
      <div className="pos-toolbar">
        <div className="pos-brand">
          <img src="/vetkonnect-logo.png" alt="" />
          <span><strong>VetKonnect <b>POS</b></strong><small>{clinicName}</small></span>
        </div>
        <label className="pos-search">
          <Search size={19} aria-hidden="true" />
          <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Search products, SKUs, or services..." aria-label="Search products and services" />
        </label>
        <button type="button" className="pos-patient-link" onClick={() => {
          setDrawerSection("patients");
          setDrawerOpen(true);
        }}>
          <PawPrint size={17} aria-hidden="true" />
          <span>Kennel management</span>
        </button>
        <div className="pos-toolbar-actions">
          <button type="button" className="pos-icon" title="Open Clientelle registration" aria-label="Open Clientelle registration" aria-controls="clientelle-registration" aria-expanded={clientelleOpen} onClick={() => setClientelleOpen(true)}><UserPlus size={21} /></button>
          <button type="button" className="pos-icon" title="Record an expense" aria-label="Record an expense" onClick={() => {
            setExpenseError("");
            setExpenseSaved("");
            setExpenseModalOpen(true);
          }}><Banknote size={21} /></button>
          <button type="button" className="pos-icon" title={newNotificationCount ? `${newNotificationCount} new notifications` : "Notifications"} aria-label={newNotificationCount ? `Notifications, ${newNotificationCount} new` : "Notifications"} aria-controls="management-drawer" aria-expanded={drawerOpen && drawerSection === "notifications"} onClick={() => {
            setDrawerSection("notifications");
            setDrawerOpen(true);
            setNewNotificationCount(0);
            router.push("/pos?panel=notifications");
          }}><Bell size={21} />{newNotificationCount ? <span className="pos-notification-count" aria-hidden="true">{newNotificationCount > 9 ? "9+" : newNotificationCount}</span> : null}</button>
          <button
            type="button"
            className="pos-avatar"
            aria-label={`Open practice menu for ${userName}`}
            aria-expanded={drawerOpen}
            aria-controls="management-drawer"
            onClick={() => setDrawerOpen((open) => !open)}
          >
            <UserRound size={19} aria-hidden="true" />
          </button>
        </div>
      </div>

      <ManagementDrawer
        open={drawerOpen}
        section={drawerSection}
        printerStorageKey={printerStorageKey}
        dailySales={management.dailySales}
        notifications={management.notifications}
        expenses={management.expenses}
        expensePage={management.expensePage}
        expensePageCount={management.expensePageCount}
        expenseTotalCount={management.expenseTotalCount}
        selectedSaleId={management.selectedSaleId}
        selectedClientId={management.selectedClientId}
        linkedPractices={management.linkedPractices}
        clients={management.clients}
        salesFrom={management.salesFrom}
        salesTo={management.salesTo}
        onClose={() => setDrawerOpen(false)}
        onOpen={(section) => {
          setDrawerSection(section);
          setDrawerOpen(true);
          if (section === "notifications") setNewNotificationCount(0);
        }}
        onOpenClientelle={() => { setDrawerOpen(false); setClientelleOpen(true); }}
        canManage={canManage}
        canAccessPrinterSettings={canAccessPrinterSettings}
        isGeneralAdmin={isGeneralAdmin}
        canStockTake={management.canStockTake}
        categories={categories}
        subscription={subscription}
        items={items}
        patients={management.patients}
        kennelStays={management.kennelStays}
        owners={management.owners}
        staff={management.staff}
        suppliers={management.suppliers}
        settings={management.settings}
        userName={userName}
        error={management.error}
        saved={management.saved}
        catalogImportSummary={management.catalogImportSummary}
      />

      {clientelleOpen ? (
        <div className="clientelle-sheet-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setClientelleOpen(false);
        }}>
          <section id="clientelle-registration" className="clientelle-sheet" role="dialog" aria-modal="true" aria-label="Clientelle registration">
            <ClientsOnboardingForm
              organizationName={clinicName}
              logoUrl={null}
              staffName={userName}
              embedded
              onClose={() => setClientelleOpen(false)}
            />
          </section>
        </div>
      ) : null}

      {expenseSaved ? <p className="banner ok pos-error" role="status">{expenseSaved}</p> : null}
      {expenseModalOpen ? (
        <div className="expense-modal-overlay" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !expenseBusy) setExpenseModalOpen(false);
        }}>
          <section className="pos-admin-dialog" role="dialog" aria-modal="true" aria-labelledby="expense-modal-title">
            <button type="button" className="pos-admin-close" aria-label="Close expense form" disabled={expenseBusy} onClick={() => setExpenseModalOpen(false)}><X size={20} /></button>
            <h2 id="expense-modal-title">Record an expense</h2>
            <p>Keep this separate from sales and receipts.</p>
            <form onSubmit={saveExpense}>
              <label htmlFor="expense-amount">Amount ({symbol})</label>
              <input id="expense-amount" name="amount" type="number" min="0.01" max="9999999999.99" step="0.01" inputMode="decimal" required />
              <label htmlFor="expense-purpose">What was it for?</label>
              <input id="expense-purpose" name="purpose" maxLength={250} required />
              {expenseError ? <p className="pos-admin-error" role="alert">{expenseError}</p> : null}
              <button type="submit" className="btn btn-primary" disabled={expenseBusy}>
                <Banknote size={16} />{expenseBusy ? "Saving..." : "Save expense"}
              </button>
            </form>
          </section>
        </div>
      ) : null}

      <nav className="pos-categories" aria-label="Product categories">
        <div className="pos-category-tabs">
          {[{ value: "ALL", label: "All" }, ...categories, { value: "SERVICES", label: "Services" }].map((tab) => (
            <button key={tab.value} type="button" className={category === tab.value ? "active" : ""} onClick={() => { setCategory(tab.value); setPage(0); }}>
              {tab.value === "ALL" ? <Grid2X2 size={17} aria-hidden="true" /> : tab.value === "SERVICES" ? <Stethoscope size={17} aria-hidden="true" /> : <Boxes size={17} aria-hidden="true" />}{tab.label}
            </button>
          ))}
        </div>
      </nav>

      {error ? <p className="banner danger pos-error">{error}</p> : null}
      {!online ? <p className="banner pos-error">Offline · sales must be saved online. Reconnect before taking payment.</p> : null}
      {receiptLink ? <p className="banner ok pos-error" role="status">Sale saved. <Link href={receiptLink} target="_blank">Print receipt</Link></p> : null}

      <div className="pos-workspace">
        <section className="pos-catalog" aria-labelledby="pos-catalog-title">
          <header className="pos-catalog-head">
            <h1 id="pos-catalog-title">Products &amp; Services</h1>
            <div className="pos-catalog-tools">
              <span>{results.length} items</span>
              <label className="pos-catalog-sort">
                <span>Sort</span>
                <select value={catalogSort} onChange={(event) => {
                  setCatalogSort(event.currentTarget.value === "name" ? "name" : "popular");
                  setPage(0);
                }}>
                  <option value="popular">Most popular · 90 days</option>
                  <option value="name">Name · A–Z</option>
                </select>
              </label>
              <div className="pos-catalog-layout" role="group" aria-label="Catalog layout">
                <button type="button" className={catalogView === "grid" ? "active" : ""} aria-label="Show products as a grid" aria-pressed={catalogView === "grid"} onClick={() => changeCatalogView("grid")}><Grid2X2 size={17} aria-hidden="true" /></button>
                <button type="button" className={catalogView === "list" ? "active" : ""} aria-label="Show products as a list" aria-pressed={catalogView === "list"} onClick={() => changeCatalogView("list")}><List size={17} aria-hidden="true" /></button>
              </div>
            </div>
          </header>
          {catalogNotice ? <p className="banner" role="status">{catalogNotice}</p> : null}
          <div className={`pos-product-grid${catalogView === "list" ? " is-list" : ""}`}>
              {displayItems.map((item, slot) => {
                if (!item) return <div key={`empty-${slot}`} className="pos-product-empty" aria-hidden="true" />;
                const inCart = cart.filter((line) => line.itemId === item.itemId && line.itemType === item.itemType);
                const qty = inCart.reduce((sum, line) => sum + line.quantity, 0);
                const Icon = item.itemType === "SERVICE" ? Stethoscope : item.itemType === "MEDICATION" ? Pill : Package;
                return (
                  <button key={item.key} type="button" className="pos-product" onClick={() => add(item)}>
                    <span className={`product-art ${item.itemType.toLowerCase()}`}><Icon size={34} strokeWidth={1.7} aria-hidden="true" /></span>
                    <strong>{item.name}</strong>
                    <span className="product-price">{formatMoney(item.price, symbol)}</span>
                    <span className="product-meta">{qty ? `${qty} in order` : item.detail || item.category}</span>
                    {qty > 0 ? <span className="product-count">{qty}</span> : null}
                  </button>
                );
              })}
          </div>
          {results.length === 0 ? <p className="pos-no-results"><Package size={17} /> No matching items</p> : null}
          <nav className="pos-pagination" aria-label="Product pages">
            <button type="button" aria-label="Previous page" disabled={activePage === 0} onClick={() => setPage(activePage - 1)}><ChevronLeft size={23} /></button>
            <span>{activePage + 1} / {pageCount}</span>
            <button type="button" aria-label="Next page" disabled={activePage + 1 >= pageCount} onClick={() => setPage(activePage + 1)}><ChevronRight size={23} /></button>
          </nav>
          {canCustom ? <button className="pos-custom-trigger" type="button" onClick={() => setCustomOpen(true)}>Custom service</button> : null}
        </section>

        <aside className={`pos-cart${cartDrawerOpen ? " drawer-open" : ""}`} aria-label="Current order">
          <header className="pos-cart-head">
            <button type="button" className="pos-cart-toggle" title={`${cartDrawerOpen ? "Close" : "Open"} cart and payment details`} aria-label={`${cartDrawerOpen ? "Close" : "Open"} cart and payment details, ${cartCount} ${cartCount === 1 ? "item" : "items"}`} aria-expanded={cartDrawerOpen} aria-controls="pos-cart-details" onClick={() => setCartDrawerOpen((open) => !open)}>
              <span className="pos-cart-title"><Banknote size={21} aria-hidden="true" /><h2>Cart</h2></span>
              <span className="pos-cart-count">{cartCount}<span className="pos-cart-count-label">{cartCount === 1 ? "item" : "items"}</span></span>
              <ChevronDown className="pos-cart-chevron" size={19} aria-hidden="true" />
            </button>
          </header>
          <div id="pos-cart-details" className={`pos-cart-details${cartDrawerOpen ? " open" : ""}`}>
            <div className="pos-cart-details-panel">
              <header className="pos-mobile-drawer-head">
                <h2>Order details</h2>
                <button type="button" aria-label="Close cart details" onClick={() => setCartDrawerOpen(false)}><X size={21} /></button>
              </header>
              <div className="pos-client-pet-row">
                <div className="pos-client-picker" onBlur={(event) => {
                  const nextFocus = event.relatedTarget;
                  if (!(nextFocus instanceof Node) || !event.currentTarget.contains(nextFocus)) {
                    setClientPickerOpen(false);
                  }
                }}>
                  <button
                    type="button"
                    className="pos-client-picker-trigger"
                    aria-label={selectedOwner ? `Client: ${selectedOwner.fullName}. Change client` : "Choose client"}
                    aria-expanded={clientPickerOpen}
                    aria-haspopup="dialog"
                    onClick={() => {
                      setClientPickerQuery("");
                      setClientPickerOpen((open) => !open);
                    }}
                  >
                    <UserRound size={17} aria-hidden="true" />
                    <span>{selectedOwner?.fullName ?? "Walk-in"}</span>
                  </button>
                  {clientPickerOpen ? (
                    <div className="pos-client-picker-popover" role="dialog" aria-label="Choose a client">
                      <input
                        type="search"
                        value={clientPickerQuery}
                        onChange={(event) => setClientPickerQuery(event.target.value)}
                        placeholder="Search clients"
                        aria-label="Search clients"
                      />
                      <div className="pos-client-picker-options" role="listbox" aria-label="Clients">
                        <button
                          type="button"
                          role="option"
                          aria-selected={!ownerId}
                          onClick={() => {
                            setOwnerId("");
                            setPatientId("");
                            setClientPickerOpen(false);
                          }}
                        >
                          Walk-in / no client
                        </button>
                        {filteredClientOptions.map((owner) => (
                          <button
                            key={owner.id}
                            type="button"
                            role="option"
                            aria-selected={ownerId === owner.id}
                            onClick={() => {
                              setOwnerId(owner.id);
                              if (patientId && patients.find((patient) => patient.id === patientId)?.ownerId !== owner.id) {
                                setPatientId("");
                              }
                              setClientPickerOpen(false);
                            }}
                          >
                            <span>{owner.fullName}</span>
                            {owner.mobile ? <small>{owner.mobile}</small> : null}
                          </button>
                        ))}
                        {!filteredClientOptions.length ? <p className="pos-client-picker-empty">No matching clients.</p> : null}
                      </div>
                    </div>
                  ) : null}
                </div>
                <label className="pos-pet-select pos-pet-inline-select">
                  <select value={patientId} aria-label="Select pet" onChange={(event) => {
                    const nextPatientId = event.target.value;
                    setPatientId(nextPatientId);
                    const nextPatient = patients.find((patient) => patient.id === nextPatientId);
                    if (nextPatient?.ownerId) setOwnerId(nextPatient.ownerId);
                  }}>
                    <option value="">Select pet</option>
                    {patients.filter((patient) => !ownerId || patient.ownerId === ownerId).map((patient) => <option key={patient.id} value={patient.id}>{patient.label}</option>)}
                  </select>
                </label>
                {canCustom ? (
                  <button
                    type="button"
                    className="pos-patient-notes-button"
                    title={patientId ? "Add patient notes" : "Select a pet to add patient notes"}
                    aria-label="Patient notes"
                    disabled={!patientId}
                    onClick={() => { setPatientNoteError(""); setPatientNotesOpen(true); }}
                  >
                    <FileText size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <div className="pos-cart-lines">
                {cart.length ? cart.map((line) => {
                  const Icon = line.itemType === "MEDICATION" ? Pill : line.itemType === "PRODUCT" ? Package : Stethoscope;
                  const kind = line.itemType === "MEDICATION" ? "Medication" : line.itemType === "PRODUCT" ? "Product" : "Service";
                  return (
                    <div key={line.key} className="cart-line">
                      <div className="cart-line-heading">
                        <span className="cart-line-icon"><Icon size={17} aria-hidden="true" /></span>
                        <span className="cart-line-copy">
                          <span className="row-title">{line.name}</span>
                          <span className="row-meta">
                            {line.priceOverride == null
                              ? `${kind} · ${formatMoney(line.price, symbol)} each`
                              : `${kind} · Treatment bundle price`}
                          </span>
                        </span>
                        <strong className="cart-line-total">{formatMoney(cartLineTotal(line), symbol)}</strong>
                      </div>
                      <span className="stepper">
                        <button type="button" aria-label={`Decrease ${line.name}`} onClick={() => changeQty(line.key, line.quantity - 1)}>−</button>
                        <b>{line.quantity}</b>
                        <button type="button" aria-label={`Increase ${line.name}`} onClick={() => changeQty(line.key, line.quantity + 1)}>+</button>
                      </span>
                    </div>
                  );
                }) : <p className="pos-cart-empty">Your order is empty.</p>}
              </div>
              {canAdjustTreatment ? (
                <div className="pos-treatment-adjust">
                  <div>
                    <strong>Treatment bundle</strong>
                    <small>Adjust the combined price for the injection items.</small>
                  </div>
                  <label>
                    <span>Treatment total</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={treatmentPriceDraft}
                      onChange={(event) => setTreatmentPriceDraft(event.target.value)}
                      aria-label="Treatment total"
                    />
                  </label>
                  <button type="button" className="btn btn-primary" onClick={applyTreatmentTotal}>Apply</button>
                </div>
              ) : null}
              <div className="pos-payment-details">
                <div className="seg pos-payment-methods" aria-label="Payment method">
                  {methods.map((item) => (
                    <button key={item} className={`${method === item ? "on" : ""}${item === "VKWallet" ? " disabled-method" : ""}`} type="button" disabled={item === "VKWallet"} aria-label={item === "VKWallet" ? "VKWallet, coming soon" : item} onClick={() => setMethod(item)}>
                      {item}{item === "VKWallet" ? <small>Coming soon</small> : null}
                    </button>
                  ))}
                </div>
                <label className="field">
                  <span>{method === "Cash" ? "Amount received" : "Amount paid"}</span>
                  <input type="number" inputMode="decimal" min={total} step="0.01" value={received} onChange={(event) => setReceived(event.target.value)} required />
                </label>
                {method !== "Cash" ? (
                  <>
                    <label className="field"><span>{method} reference (optional)</span><input value={reference} onChange={(event) => setReference(event.target.value)} /></label>
                    <p className="payment-note">Record the EcoCash payment here. VetKonnect does not process the funds.</p>
                  </>
                ) : null}
                {method === "Cash" ? <div className="pos-change"><span>Change</span><strong>{formatMoney(Math.max(0, change), symbol)}</strong></div> : null}
              </div>
            </div>
          </div>
          <div className="pos-cart-bottom">
            <div className="pos-cart-summary">
              {tax > 0 ? (
                <>
                  <div className="totals"><span>Subtotal</span><span>{formatMoney(subtotal, symbol)}</span></div>
                  <div className="totals"><span>Tax</span><span>{formatMoney(tax, symbol)}</span></div>
                </>
              ) : null}
              <div className="totals"><span>Total</span><span>{formatMoney(total, symbol)}</span></div>
            </div>
            {saleError ? <p className="pos-cart-error" role="alert">{saleError}</p> : null}
            {saleMessage ? (
              <p className="pos-cart-success" role="status">
                {saleMessage}{" "}
                {saleRecordLink ? <Link href={saleRecordLink}>View transaction</Link> : null}
              </p>
            ) : null}
            <div className="pos-checkout-actions">
              <button className="pos-clear" type="button" title="Clear order" aria-label="Clear order" disabled={!cart.length} onClick={() => { setSaleMessage(""); setSaleRecordLink(""); setCart([]); }}><span>Clear</span></button>
              <button className="btn btn-primary" type="button" disabled={savingSale || !online || !cart.length} onClick={() => void checkout()}>
                {savingSale ? "Saving…" : `Record payment · ${formatMoney(total, symbol)}`}
              </button>
            </div>
          </div>
        </aside>
      </div>
      {customOpen ? (
        <div className="pos-sheet-overlay" onClick={() => setCustomOpen(false)}>
          <section className="pos-custom-sheet" role="dialog" aria-modal="true" aria-labelledby="pos-custom-title" onClick={(event) => event.stopPropagation()}>
            <header className="pos-mobile-drawer-head">
              <h2 id="pos-custom-title">Custom service</h2>
              <button type="button" aria-label="Close custom service" onClick={() => setCustomOpen(false)}><X size={21} /></button>
            </header>
            <form onSubmit={(event) => { event.preventDefault(); addCustom(); }}>
              <label className="field"><span>Service name</span><input value={customName} onChange={(event) => setCustomName(event.target.value)} aria-label="Custom service name" placeholder="Service name" /></label>
              <label className="field"><span>Fee</span><input inputMode="decimal" value={customFee} onChange={(event) => setCustomFee(event.target.value)} aria-label="Custom service fee" placeholder="Fee" /></label>
              <button className="btn btn-primary" type="submit">Add to cart</button>
            </form>
          </section>
        </div>
      ) : null}
      {patientNotesOpen && patientId ? (
        <div className="pos-sheet-overlay" onClick={() => {
          if (!patientNoteBusy && !patientRecording && !patientAudioPending) setPatientNotesOpen(false);
        }}>
          <section className="pos-custom-sheet pos-patient-note-sheet" role="dialog" aria-modal="true" aria-labelledby="pos-patient-note-title" onClick={(event) => event.stopPropagation()}>
            <header className="pos-mobile-drawer-head">
              <div>
                <h2 id="pos-patient-note-title">Patient notes</h2>
                <p className="row-meta">{patients.find((patient) => patient.id === patientId)?.label}</p>
              </div>
              <button
                type="button"
                aria-label="Close patient notes"
                disabled={patientNoteBusy || patientRecording || patientAudioPending}
                onClick={() => setPatientNotesOpen(false)}
              ><X size={21} /></button>
            </header>
            {patientNoteError ? <p className="banner danger" role="alert">{patientNoteError}</p> : null}
            <label className="field"><span>Clinical note and transcript</span><textarea value={patientNoteText} onChange={(event) => setPatientNoteText(event.target.value)} maxLength={20000} /></label>
            <VisitAudioNotes
              visitId={null}
              patientId={patientId}
              initialNotes={[]}
              transcript={patientNoteText}
              onTranscriptChange={setPatientNoteText}
              onRecordingChange={setPatientRecording}
              onAudioPendingChange={setPatientAudioPending}
            />
            {noteItemMatches.length ? (
              <section className="pos-note-matches" aria-label="Catalog matches">
                <h3>Catalog matches mentioned</h3>
                <p className="sub">Review each match before adding it. Medication quantities start at one and available batches are chosen by the POS.</p>
                {noteItemMatches.map((item) => {
                  const alreadyInCart = cart.some((line) => line.itemId === item.itemId && line.itemType === item.itemType);
                  return (
                    <div className="row" key={`${item.itemType}:${item.itemId}`}>
                      <span className="stack">
                        <span className="row-title">{item.name}</span>
                        <span className="row-meta">{item.itemType === "MEDICATION" ? "Medication" : "Product"} · {item.detail}</span>
                      </span>
                      <button className="btn" type="button" disabled={alreadyInCart} onClick={() => add(item, true)}>
                        {alreadyInCart ? "In cart" : "Add"}
                      </button>
                    </div>
                  );
                })}
              </section>
            ) : patientNoteText.trim() ? (
              <p className="sub">No exact in-stock medication or product names matched this note. Search the catalog manually if needed.</p>
            ) : null}
            <details className="pos-note-charge">
              <summary>Optional POS charge</summary>
              <label className="field"><span>Charge name</span><input value={patientChargeName} onChange={(event) => setPatientChargeName(event.target.value)} /></label>
              <label className="field"><span>Price</span><input type="number" inputMode="decimal" min="0" step="0.01" value={patientChargePrice} onChange={(event) => setPatientChargePrice(event.target.value)} /></label>
            </details>
            <Link className="receipt-format-link" href={`/prescriptions/new?patientId=${patientId}`} target="_blank">Create a formal prescription</Link>
            {patientAudioPending ? <p className="sub">Save or discard the recording before submitting this note.</p> : null}
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={patientNoteBusy || patientRecording || patientAudioPending}
              onClick={() => void savePatientNote()}
            >
              {patientNoteBusy ? "Saving…" : "Save clinical note"}
            </button>
          </section>
        </div>
      ) : null}
      <footer className="pos-footer"><LocalStatus /><span>A VetKonnect Integrated Service</span></footer>
    </div>
  );
}
