import { roundMoney } from "@/lib/money";

type SaleItemForReceipt = {
  id: string;
  itemType: string;
  itemId: string | null;
  name: string;
  printName: string | null;
  quantity: number;
  lineTotal: number;
};

export type ReceiptDisplayItem = {
  id: string;
  name: string;
  quantity: number;
  lineTotal: number;
  showQuantity?: boolean;
};

function isInjection(item: SaleItemForReceipt) {
  return (item.itemType === "MEDICATION" || item.itemType === "PRODUCT") &&
    [item.name, item.printName ?? ""].some((name) => name.trim().toUpperCase().startsWith("INJ-"));
}

export function receiptDisplayItems(items: SaleItemForReceipt[]): ReceiptDisplayItem[] {
  const hasConsultation = items.some((item) =>
    (item.itemType === "SERVICE" || item.itemType === "CUSTOM") &&
    /\bconsultation\b/i.test(`${item.name} ${item.printName ?? ""}`),
  );
  const injectionItems = items.filter(isInjection);
  const injectionCatalogItems = new Set(injectionItems.map((item) => `${item.itemType}:${item.itemId ?? item.name}`));
  const shouldBundle = hasConsultation && injectionCatalogItems.size > 1;
  const firstInjection = items.findIndex(isInjection);
  const treatmentTotal = roundMoney(injectionItems.reduce((sum, item) => sum + item.lineTotal, 0));

  const result: ReceiptDisplayItem[] = [];
  items.forEach((item, index) => {
    if (shouldBundle && isInjection(item)) {
      if (index === firstInjection) {
        result.push({
          id: "injection-treatment",
          name: "Treatment",
          quantity: 1,
          lineTotal: treatmentTotal,
          showQuantity: false,
        });
      }
      return;
    }
    result.push({
      id: item.id,
      name: item.printName?.trim() || item.name,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    });
  });
  return result;
}
