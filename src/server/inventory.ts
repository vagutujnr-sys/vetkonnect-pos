import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";
import type { Actor } from "./commerce";

type LotReceipt = { id: string; batchId: string | null; itemName: string };

export async function receiveMedication(
  actor: Actor,
  input: {
    medicationId: string; batchNumber: string; expiryDate: string; quantity: number;
    supplierId?: string; costPrice: number | null; sellingPrice: number | null; reason?: string;
  },
) {
  const batchNumber = input.batchNumber.trim();
  if (!input.medicationId.trim()) throw new Error("Choose a medicine.");
  if (!batchNumber) throw new Error("Enter the batch number.");
  if (!input.expiryDate) throw new Error("Enter the expiry date.");
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error("Quantity must be greater than zero.");
  if (input.costPrice == null || !Number.isFinite(input.costPrice) || input.costPrice < 0) {
    throw new Error("Enter a valid unit cost price.");
  }
  if (input.sellingPrice == null || !Number.isFinite(input.sellingPrice) || input.sellingPrice < 0) {
    throw new Error("Enter a valid unit selling price.");
  }
  const { data, error } = await supabaseAdmin().rpc("receive_inventory_lot", {
    p_organization_id: actor.organizationId,
    p_branch_id: actor.branchId,
    p_user_id: actor.id,
    p_item_type: "MEDICATION",
    p_item_id: input.medicationId,
    p_quantity: input.quantity,
    p_unit_cost_price: input.costPrice,
    p_unit_selling_price: input.sellingPrice,
    p_supplier_id: input.supplierId || null,
    p_batch_number: batchNumber,
    p_expiry_date: input.expiryDate,
    p_reason: input.reason?.trim() || null,
  });
  throwDatabaseError(error);
  return fromDatabase<LotReceipt>(data);
}

export async function receiveProduct(
  actor: Actor,
  input: {
    productId: string; quantity: number; supplierId?: string;
    costPrice: number | null; sellingPrice: number | null; reason?: string;
  },
) {
  if (!input.productId.trim()) throw new Error("Choose a product.");
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error("Quantity must be greater than zero.");
  if (input.costPrice == null || !Number.isFinite(input.costPrice) || input.costPrice < 0) {
    throw new Error("Enter a valid unit cost price.");
  }
  if (input.sellingPrice == null || !Number.isFinite(input.sellingPrice) || input.sellingPrice < 0) {
    throw new Error("Enter a valid unit selling price.");
  }
  const { data, error } = await supabaseAdmin().rpc("receive_inventory_lot", {
    p_organization_id: actor.organizationId,
    p_branch_id: actor.branchId,
    p_user_id: actor.id,
    p_item_type: "PRODUCT",
    p_item_id: input.productId,
    p_quantity: input.quantity,
    p_unit_cost_price: input.costPrice,
    p_unit_selling_price: input.sellingPrice,
    p_supplier_id: input.supplierId || null,
    p_batch_number: null,
    p_expiry_date: null,
    p_reason: input.reason?.trim() || null,
  });
  throwDatabaseError(error);
  return fromDatabase<LotReceipt>(data);
}

export async function adjustStock(
  actor: Actor,
  input: {
    itemType: "MEDICATION" | "PRODUCT"; itemId: string; batchId?: string | null; actual: number; reason: string;
  },
) {
  if (actor.role !== "VET" && actor.role !== "SUPER_ADMIN") throw new Error("Stock taking is done by a veterinarian.");
  if (input.itemType !== "MEDICATION" && input.itemType !== "PRODUCT") throw new Error("Choose a valid stock item.");
  if (!Number.isFinite(input.actual) || input.actual < 0) throw new Error("Enter a valid actual quantity.");
  if (!input.itemId.trim()) throw new Error("Choose a stock item.");
  const reason = input.reason.trim();
  if (!reason) throw new Error("Enter a reason for the variance.");
  if (input.itemType === "MEDICATION" && !input.batchId) throw new Error("Choose a batch.");
  const { data, error } = await supabaseAdmin().rpc("adjust_inventory_lot_stock", {
    p_organization_id: actor.organizationId,
    p_branch_id: actor.branchId,
    p_user_id: actor.id,
    p_item_type: input.itemType,
    p_item_id: input.itemId,
    p_batch_id: input.batchId || null,
    p_actual: input.actual,
    p_reason: reason,
  });
  throwDatabaseError(error);
  return { ...fromDatabase<{ expected: number; actual: number; variance: number }>(data), movementId: null };
}
