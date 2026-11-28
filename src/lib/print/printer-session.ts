import { BluetoothPrinterTransport } from "./bluetooth-printer-transport";
import type { PrinterConfig } from "./printer-types";

const transports = new Map<string, BluetoothPrinterTransport>();

export function getPrinterTransport(storageKey: string) {
  return transports.get(storageKey) ?? null;
}

export function setPrinterTransport(storageKey: string, transport: BluetoothPrinterTransport) {
  transports.set(storageKey, transport);
}

export function clearPrinterTransport(storageKey: string, transport?: BluetoothPrinterTransport) {
  const current = transports.get(storageKey);
  if (!current || (transport && current !== transport)) return;
  current.disconnect();
  transports.delete(storageKey);
}

export async function getConnectedPrinterTransport(storageKey: string, config: PrinterConfig) {
  const current = getPrinterTransport(storageKey);
  if (current?.connected && current.writableCharacteristic) return current;
  if (!config.deviceId) throw new Error("No Bluetooth printer is saved. Select one in Printer Setup first.");

  clearPrinterTransport(storageKey);
  const transport = new BluetoothPrinterTransport();
  try {
    await transport.reconnectAuthorized(config.deviceId, config.characteristicUuids.split(","));
    if (!transport.writableCharacteristic) {
      throw new Error("Connected, but no writable printer characteristic was found. Check the BLE UUID settings in Printer Setup.");
    }
    setPrinterTransport(storageKey, transport);
    return transport;
  } catch (error) {
    transport.disconnect();
    throw error;
  }
}
