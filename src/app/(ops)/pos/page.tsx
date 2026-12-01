import { PosScreen } from "@/components/PosScreen";
import { getSession } from "@/lib/session";
import { ageLabel, endOfDay, startOfDay, toDateInput } from "@/lib/dates";
import { categoryLabel } from "@/lib/constants";
import { formatDate, isExpired } from "@/lib/dates";
import { getClinicSettings } from "@/lib/clinic";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import { billingSupabaseAdmin } from "@/lib/billing-supabase";
import { getPrinterStorageKey } from "@/lib/print/printer-types";

function dateFromQuery(value?: string) {
  const date = value ? new Date(`${value}T00:00:00`) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function countFromQuery(value?: string) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

async function loadLinkedPractices(session: NonNullable<Awaited<ReturnType<typeof getSession>>>) {
  const [{ data: ownerData, error: ownerError }, { data: linkedData, error: linkedError }] = await Promise.all([
    billingSupabaseAdmin().from("linked_practices").select("*").eq("owner_organization_id", session.organizationId),
    billingSupabaseAdmin().from("linked_practices").select("*").eq("practice_organization_id", session.organizationId),
  ]);
  throwDatabaseError(ownerError);
  throwDatabaseError(linkedError);
  const owned = fromDatabase<{
    ownerOrganizationId: string;
    practiceOrganizationId: string;
  }[]>(ownerData ?? []);
  const linked = fromDatabase<{
    ownerOrganizationId: string;
    practiceOrganizationId: string;
  }[]>(linkedData ?? []);
  const practiceIds = [...new Set([
    session.organizationId,
    ...owned.map((item) => item.practiceOrganizationId),
    ...linked.map((item) => item.ownerOrganizationId),
  ])];
  const [{ data: organizationData, error: organizationError }, { data: subscriptionData, error: subscriptionError }] = await Promise.all([
    billingSupabaseAdmin().from("organizations").select("id,name,slug,status").in("id", practiceIds),
    billingSupabaseAdmin().from("subscriptions").select("organization_id,status,current_period_end").in("organization_id", practiceIds),
  ]);
  throwDatabaseError(organizationError);
  throwDatabaseError(subscriptionError);
  const organizations = fromDatabase<{ id: string; name: string; slug: string; status: string }[]>(organizationData ?? []);
  const subscriptions = fromDatabase<{ organizationId: string; status: string; currentPeriodEnd: string | null }[]>(subscriptionData ?? []);
  const practices = [
    ...owned.map((item) => ({ organizationId: item.practiceOrganizationId, direction: "linked" as const })),
    ...linked.map((item) => ({ organizationId: item.ownerOrganizationId, direction: "owner" as const })),
  ].flatMap(({ organizationId, direction }) => {
    const practice = organizations.find((item) => item.id === organizationId);
    if (!practice) return [];
    const subscription = subscriptions.find((item) => item.organizationId === organizationId);
    return [{
      ...practice,
      direction,
      subscriptionStatus: subscription?.status ?? "Unavailable",
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
    }];
  });
  const currentOrganization = organizations.find((item) => item.id === session.organizationId);
  return {
    currentPractice: currentOrganization
      ? { id: currentOrganization.id, name: currentOrganization.name, slug: currentOrganization.slug }
      : { id: session.organizationId, name: "Current practice", slug: session.organizationSlug },
    practices,
  };
}

export default async function PosPage({
  searchParams,
}: {
  searchParams: Promise<{
    panel?: string;
    saleId?: string;
    clientId?: string;
    error?: string;
    saved?: string;
    from?: string;
    to?: string;
    expensePage?: string;
    catalogImport?: string;
    productsCopied?: string;
    productsSkipped?: string;
    medicinesCopied?: string;
    medicinesSkipped?: string;
  }>;
}) {
  const session = await getSession();
  if (!session) return null;
  const organizationId = session.organizationId;
  const query = await searchParams;
  const panels = ["stock", "patients", "users", "settings", "categories", "printers", "sales", "practices", "clients", "expenses", "notifications"] as const;
  const initialPanel = panels.find((panel) => panel === query.panel);
  const salesFrom = startOfDay(dateFromQuery(query.from));
  const salesTo = endOfDay(dateFromQuery(query.to));
  const [servicesResult, medicinesResult, productsResult, patientsResult, allPatientsResult, methodsResult, settings, lotsResult, ownersResult, clientDetailsResult, staffResult, suppliersResult, categoriesResult, subscriptionResult, salesResult, notificationsResult] = await Promise.all([
    supabaseAdmin().from("services").select("id,name,print_name,search_tags,price,category,taxable,duration_minutes,notes").eq("organization_id", organizationId).eq("active", true).order("name"),
    supabaseAdmin().from("medications").select("id,name,print_name,search_tags,category,generic_name,manufacturer,formulation,strength,unit,pack_size,cost_price,selling_price,reorder_level,supplier_id,prescription_required,medication_batches(*)").eq("organization_id", organizationId).eq("active", true).order("name"),
    supabaseAdmin().from("products").select("id,sku,barcode,brand,name,print_name,search_tags,category,cost_price,selling_price,reorder_level,supplier_id").eq("organization_id", organizationId).eq("active", true).order("name"),
    supabaseAdmin().from("patients").select("id,name,dob,estimated_age,owner_id,owner:owners(id,full_name)").eq("organization_id", organizationId).eq("status", "ACTIVE").order("name").limit(500),
    supabaseAdmin().from("patients").select("id,name,patient_number,species,breed,owner_id,owner:owners(id,full_name)").eq("organization_id", organizationId).eq("status", "ACTIVE").order("name").limit(500),
    supabaseAdmin().from("payment_methods").select("name,sort_order").eq("organization_id", organizationId).or("active.eq.true,name.eq.VKWallet").order("sort_order"),
    getClinicSettings(organizationId),
    supabaseAdmin().from("inventory_lots").select("id,branch_id,item_type,item_id,medication_batch_id,received_at,quantity_remaining,unit_cost_price,unit_selling_price,is_opening_balance").eq("organization_id", organizationId),
    supabaseAdmin().from("owners").select("id,full_name,mobile").eq("organization_id", organizationId).order("full_name").limit(500),
    initialPanel === "clients"
      ? supabaseAdmin().from("owners").select("id,alt_mobile,email,address,notes").eq("organization_id", organizationId).limit(500)
      : Promise.resolve({ data: null, error: null }),
    supabaseAdmin().from("users").select("id,name,role,active,branch_id,registration_number").eq("organization_id", organizationId).order("name"),
    supabaseAdmin().from("suppliers").select("id,name").eq("organization_id", organizationId).order("name"),
    supabaseAdmin().from("inventory_categories").select("id,name").eq("organization_id", organizationId).order("name"),
    billingSupabaseAdmin().from("subscriptions").select("status,current_period_end").eq("organization_id", organizationId).maybeSingle(),
    initialPanel === "sales"
      ? supabaseAdmin().from("sales").select("id,receipt_number,folio_number,total,created_at,status,items:sale_items(id,name,quantity,line_total),payments(method,received,change_given)")
        .eq("organization_id", organizationId).gte("created_at", salesFrom.toISOString()).lte("created_at", salesTo.toISOString())
        .order("created_at", { ascending: false })
      : Promise.resolve({ data: null, error: null }),
    initialPanel === "notifications"
      ? supabaseAdmin().from("notifications").select("id,title,body,created_at,read_at")
        .eq("organization_id", organizationId).eq("user_id", session.id)
        .order("created_at", { ascending: false }).limit(40)
      : Promise.resolve({ data: null, error: null }),
  ]);
  for (const result of [servicesResult, medicinesResult, productsResult, patientsResult, allPatientsResult, methodsResult, lotsResult, ownersResult, clientDetailsResult, staffResult, suppliersResult, categoriesResult, subscriptionResult, salesResult, notificationsResult]) {
    throwDatabaseError(result.error);
  }
  const dailySales = fromDatabase<{
    id: string;
    branchId: string;
    receiptNumber: string;
    folioNumber: string | null;
    total: number;
    createdAt: Date;
    status: string;
    items: { id: string; name: string; quantity: number; lineTotal: number }[];
    payments: { method: string; received: number | null; changeGiven: number | null }[];
  }[]>(salesResult.data ?? []);
  const notifications = fromDatabase<{
    id: string;
    title: string;
    body: string;
    createdAt: Date;
    readAt: Date | null;
  }[]>(notificationsResult.data ?? []);
  const linkedPractices = initialPanel === "practices" && session.role === "SUPER_ADMIN"
    ? await loadLinkedPractices(session)
    : null;
  const services = fromDatabase<{
    id: string; name: string; printName: string | null; searchTags: string[]; price: number; category: string;
    taxable: boolean; durationMinutes: number | null; notes: string | null;
  }[]>(servicesResult.data ?? []);
  const medicines = fromDatabase<{
    id: string;
    name: string;
    printName: string | null;
    searchTags: string[];
    category: string;
    genericName: string | null;
    manufacturer: string | null;
    formulation: string | null;
    strength: string | null;
    sellingPrice: number;
    costPrice: number;
    reorderLevel: number;
    supplierId: string | null;
    prescriptionRequired: boolean;
    packSize: string | null;
    unit: string;
    medicationBatches: { id: string; batchNumber: string; expiryDate: Date }[];
  }[]>(medicinesResult.data ?? []);
  const products = fromDatabase<{
    id: string; sku: string; barcode: string | null; brand: string | null; name: string; printName: string | null;
    searchTags: string[]; category: string; costPrice: number; sellingPrice: number; reorderLevel: number; supplierId: string | null;
  }[]>(productsResult.data ?? []);
  const patients = fromDatabase<{
    id: string;
    name: string;
    dob: Date | null;
    estimatedAge: string | null;
    ownerId: string | null;
    owner: { id: string; fullName: string } | null;
  }[]>(patientsResult.data ?? []);
  const allPatients = fromDatabase<{
    id: string;
    name: string;
    patientNumber: string;
    species: string;
    breed: string | null;
    ownerId: string | null;
    owner: { id: string; fullName: string } | null;
  }[]>(allPatientsResult.data ?? []);
  const staff = fromDatabase<{ id: string; name: string; role: string; active: boolean; branchId: string; registrationNumber: string | null }[]>(staffResult.data ?? []);
  const branchId = staff.find((user) => user.id === session.id)?.branchId;
  if (!branchId) throw new Error("The current staff member has no assigned practice branch.");
  const requestedExpensePage = Number.parseInt(query.expensePage ?? "1", 10);
  const expensePage = Number.isFinite(requestedExpensePage) && requestedExpensePage > 0 ? requestedExpensePage : 1;
  const expenseResult = initialPanel === "expenses"
    ? await supabaseAdmin().from("expenses").select("*", { count: "exact" })
      .eq("organization_id", organizationId).eq("branch_id", branchId)
      .order("expense_date", { ascending: false }).order("created_at", { ascending: false })
      .range((expensePage - 1) * 30, expensePage * 30 - 1)
    : null;
  if (expenseResult) throwDatabaseError(expenseResult.error);
  const { data: popularityData, error: popularityError } = await supabaseAdmin().rpc("get_pos_catalog_popularity", {
    p_organization_id: organizationId,
    p_branch_id: branchId,
    p_since: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(),
  });
  throwDatabaseError(popularityError);
  const catalogPopularity = Object.fromEntries(fromDatabase<{
    itemType: string;
    itemId: string;
    unitsSold: number;
    searchSelections: number;
  }[]>(popularityData ?? []).map((item) => [
    `${item.itemType}:${item.itemId}`,
    { unitsSold: item.unitsSold, searchSelections: item.searchSelections },
  ]));
  const expenses = fromDatabase<{
    id: string;
    amount: number;
    purpose: string;
    expenseDate: Date;
    createdByUserId: string;
    createdAt: Date;
  }[]>(expenseResult?.data ?? []);
  const expenseTotalCount = expenseResult?.count ?? 0;
  const expensePageCount = Math.max(1, Math.ceil(expenseTotalCount / 30));
  const kennelStayColumns = "id,patient_id,kennel_name,admission_notes,checked_in_by_user_id,checked_in_at,discharge_notes,checked_out_by_user_id,checked_out_at,patient:patients(name,patient_number)";
  const [activeKennelStaysResult, recentKennelStaysResult] = await Promise.all([
    supabaseAdmin().from("kennel_stays").select(kennelStayColumns)
      .eq("organization_id", organizationId).eq("branch_id", branchId).is("checked_out_at", null)
      .order("checked_in_at", { ascending: false }),
    supabaseAdmin().from("kennel_stays").select(kennelStayColumns)
      .eq("organization_id", organizationId).eq("branch_id", branchId).not("checked_out_at", "is", null)
      .order("checked_out_at", { ascending: false }).limit(10),
  ]);
  throwDatabaseError(activeKennelStaysResult.error);
  throwDatabaseError(recentKennelStaysResult.error);
  const kennelStayRows = [
    ...(activeKennelStaysResult.data ?? []),
    ...(recentKennelStaysResult.data ?? []),
  ];
  const kennelStays = fromDatabase<{
    id: string;
    patientId: string;
    kennelName: string | null;
    admissionNotes: string | null;
    checkedInByUserId: string | null;
    checkedInAt: Date;
    dischargeNotes: string | null;
    checkedOutByUserId: string | null;
    checkedOutAt: Date | null;
    patient: { name: string; patientNumber: string } | null;
  }[]>(kennelStayRows);
  const methods = fromDatabase<{ name: string }[]>(methodsResult.data ?? []);
  const inventoryLots = fromDatabase<{
    id: string;
    branchId: string;
    itemType: "MEDICATION" | "PRODUCT";
    itemId: string;
    medicationBatchId: string | null;
    receivedAt: Date;
    quantityRemaining: number;
    unitCostPrice: number;
    unitSellingPrice: number;
    isOpeningBalance: boolean;
  }[]>(lotsResult.data ?? []).filter((lot) => lot.branchId === branchId);
  const owners = fromDatabase<{ id: string; fullName: string; mobile: string | null }[]>(ownersResult.data ?? []);
  const clientDetails = fromDatabase<{
    id: string;
    altMobile: string | null;
    email: string | null;
    address: string | null;
    notes: string | null;
  }[]>(clientDetailsResult.data ?? []);
  const clients = initialPanel === "clients" ? owners.map((owner) => {
    const details = clientDetails.find((item) => item.id === owner.id);
    return {
      ...owner,
      altMobile: details?.altMobile ?? null,
      email: details?.email ?? null,
      address: details?.address ?? null,
      notes: details?.notes ?? null,
      patients: allPatients.filter((patient) => patient.ownerId === owner.id)
        .map((patient) => ({ id: patient.id, name: patient.name, patientNumber: patient.patientNumber, species: patient.species, breed: patient.breed })),
    };
  }) : [];
  const suppliers = fromDatabase<{ id: string; name: string }[]>(suppliersResult.data ?? []);
  const categories = fromDatabase<{ id: string; name: string }[]>(categoriesResult.data ?? []);
  const subscription = subscriptionResult.data ? {
    status: subscriptionResult.data.status,
    currentPeriodEnd: subscriptionResult.data.current_period_end,
  } : null;
  const stockFor = (itemType: string, itemId: string, batchId?: string | null) =>
    inventoryLots.reduce((total, lot) => {
      if (lot.itemType !== itemType || lot.itemId !== itemId) return total;
      if (batchId !== undefined && lot.medicationBatchId !== batchId) return total;
      return total + lot.quantityRemaining;
    }, 0);
  const medicationBatchExpiry = new Map(
    medicines.flatMap((medicine) => medicine.medicationBatches.map((batch) => [batch.id, batch.expiryDate.getTime()] as const)),
  );
  const priceLotsFor = (itemType: "MEDICATION" | "PRODUCT", itemId: string) =>
    inventoryLots.filter((lot) => lot.itemType === itemType && lot.itemId === itemId && lot.quantityRemaining > 0)
      .sort((a, b) => {
        if (itemType === "MEDICATION") {
          const expiryA = medicationBatchExpiry.get(a.medicationBatchId ?? "") ?? Number.MAX_SAFE_INTEGER;
          const expiryB = medicationBatchExpiry.get(b.medicationBatchId ?? "") ?? Number.MAX_SAFE_INTEGER;
          if (expiryA !== expiryB) return expiryA - expiryB;
        }
        if (a.isOpeningBalance !== b.isOpeningBalance) return a.isOpeningBalance ? -1 : 1;
        const receivedDifference = new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime();
        return receivedDifference || a.id.localeCompare(b.id);
      })
      .map((lot) => ({
        id: lot.id,
        batchId: lot.medicationBatchId,
        quantity: lot.quantityRemaining,
        costPrice: lot.unitCostPrice,
        sellingPrice: lot.unitSellingPrice,
      }));
  const items = [
    ...services.map((service) => ({
      key: `s-${service.id}`,
      itemType: "SERVICE" as const,
      itemId: service.id,
      name: service.name,
      printName: service.printName,
      searchTags: service.searchTags,
      price: service.price,
      detail: service.category,
      category: service.category,
      taxable: service.taxable,
      durationMinutes: service.durationMinutes,
      notes: service.notes,
      searchText: [service.printName, service.category, ...service.searchTags].filter(Boolean).join(" "),
    })),
    ...medicines.map((medicine) => ({
      key: `m-${medicine.id}`,
      itemType: "MEDICATION" as const,
      itemId: medicine.id,
      name: medicine.name,
      printName: medicine.printName,
      searchTags: medicine.searchTags,
      price: medicine.sellingPrice,
      costPrice: medicine.costPrice,
      reorderLevel: medicine.reorderLevel,
      supplierId: medicine.supplierId,
      genericName: medicine.genericName,
      manufacturer: medicine.manufacturer,
      formulation: medicine.formulation,
      strength: medicine.strength,
      unit: medicine.unit,
      packSize: medicine.packSize,
      prescriptionRequired: medicine.prescriptionRequired,
      searchText: [
        medicine.printName, medicine.genericName, medicine.manufacturer, medicine.formulation, medicine.strength, ...medicine.searchTags,
      ].filter(Boolean).join(" "),
      stockOnHand: stockFor("MEDICATION", medicine.id),
      lots: priceLotsFor("MEDICATION", medicine.id),
      detail: `${categoryLabel(medicine.category)} · ${stockFor("MEDICATION", medicine.id)} ${medicine.unit}`,
      category: medicine.category,
      batches: medicine.medicationBatches.map((batch) => ({
        id: batch.id,
        batchNumber: batch.batchNumber,
        onHand: stockFor("MEDICATION", medicine.id, batch.id),
        expired: isExpired(batch.expiryDate),
        expiry: formatDate(batch.expiryDate),
      })),
    })),
    ...products.map((product) => ({
      key: `p-${product.id}`,
      itemType: "PRODUCT" as const,
      itemId: product.id,
      name: product.name,
      printName: product.printName,
      searchTags: product.searchTags,
      price: product.sellingPrice,
      sku: product.sku,
      barcode: product.barcode,
      brand: product.brand,
      costPrice: product.costPrice,
      reorderLevel: product.reorderLevel,
      supplierId: product.supplierId,
      stockOnHand: stockFor("PRODUCT", product.id, null),
      lots: priceLotsFor("PRODUCT", product.id),
      detail: `${categoryLabel(product.category)} · ${stockFor("PRODUCT", product.id, null)} in stock`,
      category: product.category,
      searchText: [product.printName, product.sku, product.barcode, product.brand, ...product.searchTags].filter(Boolean).join(" "),
    })),
  ];
  return (
    <PosScreen
      canCustom={session?.role === "VET" || session?.role === "SUPER_ADMIN"}
      userName={session?.name ?? ""}
      clinicName={settings?.clinicName ?? "VetKonnect P.O.S"}
      printerStorageKey={getPrinterStorageKey(organizationId, branchId)}
      symbol={settings?.currencySymbol ?? "$"}
      taxRate={settings?.taxRate ?? 0}
      methods={methods.map((method) => method.name)}
      items={items}
      patients={patients.map((patient) => ({
        id: patient.id,
        name: patient.name,
        ownerId: patient.ownerId,
        label: `${patient.name} / ${patient.owner?.fullName ?? "No client"} · ${ageLabel(patient.dob, patient.estimatedAge)}`,
      }))}
      canManage={session.role === "SUPER_ADMIN"}
      canAccessPrinterSettings={session.role === "ADMIN" || session.role === "SUPER_ADMIN"}
      isGeneralAdmin={session.role === "ADMIN"}
      categories={categories.map((category) => ({
        value: category.name,
        label: categoryLabel(category.name),
      }))}
      subscription={subscription}
      management={{
        initialPanel,
        error: query.error,
        saved: query.saved === "1",
        catalogPopularity,
        catalogImportSummary: query.catalogImport === "1"
          ? `Catalog copied: ${countFromQuery(query.productsCopied)} products and ${countFromQuery(query.medicinesCopied)} medicines added; ${countFromQuery(query.productsSkipped)} products and ${countFromQuery(query.medicinesSkipped)} medicines already existed and were skipped. No stock quantities or medicine batches were copied.`
          : undefined,
        dailySales,
        notifications,
        expenses: expenses.map((expense) => ({
          ...expense,
          createdByName: staff.find((user) => user.id === expense.createdByUserId)?.name ?? "Practice staff",
        })),
        expensePage,
        expensePageCount,
        expenseTotalCount,
        selectedSaleId: query.saleId,
        linkedPractices,
        selectedClientId: query.clientId,
        clients,
        salesFrom: toDateInput(salesFrom),
        salesTo: toDateInput(salesTo),
        canStockTake: session.role === "VET" || session.role === "SUPER_ADMIN",
        owners,
        patients: allPatients.map((patient) => ({
          id: patient.id,
          name: patient.name,
          label: `${patient.name} / ${patient.owner?.fullName ?? "No client"} · ${patient.patientNumber}`,
        })),
        kennelStays: kennelStays.map((stay) => ({
          ...stay,
          patientName: stay.patient?.name ?? "Patient record unavailable",
          patientNumber: stay.patient?.patientNumber ?? "",
          checkedInByName: staff.find((user) => user.id === stay.checkedInByUserId)?.name ?? "Practice staff",
          checkedOutByName: staff.find((user) => user.id === stay.checkedOutByUserId)?.name ?? null,
        })),
        staff,
        suppliers,
        settings,
      }}
    />
  );
}
