import { BluetoothPrinterTransport } from "./bluetooth-printer-transport";
import type { PrinterConfig } from "./printer-types";

const transports = new Map<string, BluetoothPrinterTransport>();
const reconnecting = new Map<string, Promise<BluetoothPrinterTransport>>();

function delay(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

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
  if (current?.isConnected && current.writableCharacteristic) return current;
  const existingReconnect = reconnecting.get(storageKey);
  if (existingReconnect) return existingReconnect;
  if (!config.deviceId) throw new Error("No Bluetooth printer is saved. Select one in Printer Setup first.");

  clearPrinterTransport(storageKey);
  const reconnect = (async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const transport = new BluetoothPrinterTransport();
      try {
        await transport.reconnectAuthorized(config.deviceId, config.characteristicUuids.split(","));
        if (!transport.isConnected || !transport.writableCharacteristic) {
          throw new Error("Connected, but no writable printer characteristic was found. Check the BLE UUID settings in Printer Setup.");
        }
        setPrinterTransport(storageKey, transport);
        return transport;
      } catch (error) {
        transport.disconnect();
        lastError = error;
        if (attempt === 0) await delay(350);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Could not reconnect to the saved Bluetooth printer.");
  })();
  reconnecting.set(storageKey, reconnect);
  try {
    return await reconnect;
  } finally {
    if (reconnecting.get(storageKey) === reconnect) reconnecting.delete(storageKey);
  }
}
