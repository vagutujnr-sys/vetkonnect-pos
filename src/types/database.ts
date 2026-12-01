type SupabaseTable = {
  Row: Record<string, unknown>;
  Insert: Record<string, unknown>;
  Update: Record<string, unknown>;
  Relationships: [];
};

type Tables = Record<
  | "organizations"
  | "registration_intents"
  | "subscriptions"
  | "branches"
  | "users"
  | "owners"
  | "patients"
  | "suppliers"
  | "services"
  | "service_suggestions"
  | "medications"
  | "medication_batches"
  | "products"
  | "stock_movements"
  | "inventory_lots"
  | "expenses"
  | "visits"
  | "visit_services"
  | "visit_medications"
  | "diagnoses"
  | "vaccinations"
  | "prescriptions"
  | "prescription_items"
  | "sales"
  | "sale_items"
  | "payments"
  | "payment_methods"
  | "timeline_events"
  | "kennel_stays"
  | "audio_notes"
  | "notifications"
  | "audit_logs"
  | "sync_queue"
  | "sequences"
  | "clinic_settings"
  | "printer_configs"
  | "subscription_payments"
  | "subscription_vouchers"
  | "linked_practices",
  SupabaseTable
>;

export type Database = {
  public: {
    Tables: Tables;
    Views: Record<string, never>;
    Functions: {
      copy_linked_catalog: {
        Args: {
          p_actor_user_id: string;
          p_actor_organization_id: string;
          p_source_organization_id: string;
          p_target_organization_id: string;
        };
        Returns: Record<string, unknown>;
      };
      get_pos_catalog_popularity: {
        Args: {
          p_organization_id: string;
          p_branch_id: string;
          p_since: string;
        };
        Returns: {
          item_type: string;
          item_id: string;
          units_sold: number;
          search_selections: number;
        }[];
      };
      record_pos_catalog_search_selection: {
        Args: {
          p_user_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_item_type: string;
          p_item_id: string;
        };
        Returns: undefined;
      };
      next_sequence: {
        Args: { p_organization_id: string; p_key: string };
        Returns: number;
      };
      remove_demo_data: {
        Args: { p_organization_id: string; p_branch_id: string };
        Returns: undefined;
      };
      create_sale: {
        Args: {
          p_sale_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_staff_id: string;
          p_veterinarian_id: string | null;
          p_patient_id: string | null;
          p_owner_id: string | null;
          p_visit_id: string | null;
          p_lines: unknown;
          p_method: string;
          p_received: number | null;
          p_reference: string | null;
          p_notes: string | null;
          p_timeline_title: string | null;
          p_timeline_summary: string | null;
          p_expected_total: number | null;
        };
        Returns: Record<string, unknown>;
      };
      receive_inventory_lot: {
        Args: {
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_item_type: string;
          p_item_id: string;
          p_quantity: number;
          p_unit_cost_price: number;
          p_unit_selling_price: number;
          p_supplier_id: string | null;
          p_batch_number: string | null;
          p_expiry_date: string | null;
          p_reason: string | null;
        };
        Returns: Record<string, unknown>;
      };
      adjust_inventory_lot_stock: {
        Args: {
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_item_type: string;
          p_item_id: string;
          p_batch_id: string | null;
          p_actual: number;
          p_reason: string;
        };
        Returns: Record<string, unknown>;
      };
      consume_medication_lot_stock: {
        Args: {
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_medication_id: string;
          p_batch_id: string;
          p_quantity: number;
          p_related_type: string;
          p_related_id: string;
          p_reason: string;
        };
        Returns: number;
      };
      record_expense: {
        Args: {
          p_expense_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_amount: number;
          p_purpose: string;
        };
        Returns: Record<string, unknown>;
      };
      refund_sale: {
        Args: {
          p_sale_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_reason: string;
        };
        Returns: Record<string, unknown>;
      };
      delete_sale_transaction: {
        Args: {
          p_sale_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
        };
        Returns: undefined;
      };
      set_sale_folio_number: {
        Args: {
          p_sale_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_folio_number: string;
        };
        Returns: string | null;
      };
      set_sale_transaction_date: {
        Args: {
          p_sale_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
          p_transaction_date: string;
        };
        Returns: string;
      };
      delete_catalog_product: {
        Args: {
          p_product_id: string;
          p_organization_id: string;
          p_branch_id: string;
          p_user_id: string;
        };
        Returns: undefined;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
