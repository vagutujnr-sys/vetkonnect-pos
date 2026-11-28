export type TextAlignment = "left" | "center" | "right";
export type CharacterEncoding = "utf8" | "ascii";

export type PrinterConfig = {
  displayName: string;
  deviceId: string;
  paperWidth: "58mm";
  protocol: "ESC/POS";
  encoding: CharacterEncoding;
  codePage: number;
  alignment: TextAlignment;
  copies: number;
  autoPrint: boolean;
  supportsCut: boolean;
  densityEnabled: boolean;
  density: number;
  serviceUuids: string;
  characteristicUuids: string;
  lastConnectedAt: string | null;
};

export function getPrinterStorageKey(organizationId: string, branchId: string | null | undefined) {
  return `vetkonnect:printer:${organizationId}:${branchId || "default"}`;
}

export const DEFAULT_PRINTER_CONFIG: PrinterConfig = {
  displayName: "",
  deviceId: "",
  paperWidth: "58mm",
  protocol: "ESC/POS",
  encoding: "utf8",
  codePage: 0,
  alignment: "left",
  copies: 1,
  autoPrint: false,
  supportsCut: false,
  densityEnabled: false,
  density: 30,
  serviceUuids: [
    "000018f0-0000-1000-8000-00805f9b34fb",
    "0000ff00-0000-1000-8000-00805f9b34fb",
    "0000ffe0-0000-1000-8000-00805f9b34fb",
    "0000fff0-0000-1000-8000-00805f9b34fb",
    "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  ].join(", "),
  characteristicUuids: "",
  lastConnectedAt: null,
};

const PREVIOUS_DEFAULT_SERVICE_UUIDS = [
  "000018f0-0000-1000-8000-00805f9b34fb",
  "0000ff00-0000-1000-8000-00805f9b34fb",
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
].join(", ");

const PREVIOUS_DEFAULT_CHARACTERISTIC_UUIDS = [
  "00002af1-0000-1000-8000-00805f9b34fb",
  "0000ff02-0000-1000-8000-00805f9b34fb",
  "6e400002-b5a3-f393-e0a9-e50e24dcca9e",
].join(", ");

export function normalizeUuidList(value: string) {
  const normalized = value.split(",").map((part) => {
    const uuid = part.trim().toLowerCase().replace(/^0x/, "");
    if (/^[0-9a-f]{4}$/.test(uuid)) return `0000${uuid}-0000-1000-8000-00805f9b34fb`;
    if (/^[0-9a-f]{8}$/.test(uuid)) return `${uuid}-0000-1000-8000-00805f9b34fb`;
    return uuid;
  }).filter((uuid) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid));
  return [...new Set(normalized)];
}

function matchesUuidList(value: unknown, expected: string) {
  if (typeof value !== "string") return false;
  const actualUuids = normalizeUuidList(value);
  const expectedUuids = normalizeUuidList(expected);
  return actualUuids.length === expectedUuids.length &&
    expectedUuids.every((uuid) => actualUuids.includes(uuid));
}

export function loadPrinterConfig(storageKey: string): PrinterConfig {
  const raw = localStorage.getItem(storageKey);
  if (!raw) return { ...DEFAULT_PRINTER_CONFIG };
  try {
    const stored = JSON.parse(raw) as Partial<PrinterConfig>;
    return {
      ...DEFAULT_PRINTER_CONFIG,
      ...stored,
      serviceUuids: matchesUuidList(stored.serviceUuids, PREVIOUS_DEFAULT_SERVICE_UUIDS)
        ? DEFAULT_PRINTER_CONFIG.serviceUuids
        : typeof stored.serviceUuids === "string" ? stored.serviceUuids : DEFAULT_PRINTER_CONFIG.serviceUuids,
      characteristicUuids: matchesUuidList(stored.characteristicUuids, PREVIOUS_DEFAULT_CHARACTERISTIC_UUIDS)
        ? ""
        : typeof stored.characteristicUuids === "string" ? stored.characteristicUuids : DEFAULT_PRINTER_CONFIG.characteristicUuids,
      paperWidth: "58mm",
      protocol: "ESC/POS",
      copies: Math.min(5, Math.max(1, Number(stored.copies) || 1)),
      codePage: Math.min(255, Math.max(0, Number(stored.codePage) || 0)),
      density: Math.min(255, Math.max(0, Number(stored.density) || DEFAULT_PRINTER_CONFIG.density)),
      lastConnectedAt: typeof stored.lastConnectedAt === "string" ? stored.lastConnectedAt : null,
    };
  } catch {
    return { ...DEFAULT_PRINTER_CONFIG };
  }
}

export type GattCharacteristicLike = {
  uuid: string;
  properties: { write: boolean; writeWithoutResponse: boolean };
  writeValueWithResponse?: (value: ArrayBuffer) => Promise<void>;
  writeValueWithoutResponse?: (value: ArrayBuffer) => Promise<void>;
  writeValue?: (value: ArrayBuffer) => Promise<void>;
};

export type GattServiceLike = {
  uuid: string;
  getCharacteristics: () => Promise<GattCharacteristicLike[]>;
};

export type GattServerLike = {
  connected: boolean;
  connect: () => Promise<{
    connected: boolean;
    getPrimaryServices: () => Promise<GattServiceLike[]>;
    disconnect: () => void;
  }>;
};

export type BluetoothDeviceLike = {
  id: string;
  name?: string;
  gatt?: GattServerLike | null;
  addEventListener: (type: "gattserverdisconnected", listener: () => void) => void;
  removeEventListener: (type: "gattserverdisconnected", listener: () => void) => void;
};

export type BluetoothApiLike = {
  requestDevice: (options: { acceptAllDevices: true; optionalServices: string[] }) => Promise<BluetoothDeviceLike>;
  getDevices?: () => Promise<BluetoothDeviceLike[]>;
};

export type PrinterCharacteristicInfo = {
  uuid: string;
  serviceUuid: string;
  canWrite: boolean;
  canWriteWithoutResponse: boolean;
};

export type PrinterServiceInfo = {
  uuid: string;
  characteristics: PrinterCharacteristicInfo[];
};
