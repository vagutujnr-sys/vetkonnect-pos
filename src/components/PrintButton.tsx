"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BluetoothPrinterTransport } from "@/lib/print/bluetooth-printer-transport";
import { PrinterService } from "@/lib/print/printer-service";
import type { EscPosReceipt } from "@/lib/print/escpos-builder";
import { loadPrinterConfig } from "@/lib/print/printer-types";
import { clearPrinterTransport, getConnectedPrinterTransport, getPrinterTransport, setPrinterTransport } from "@/lib/print/printer-session";

export function PrintButton({
  kind,
  entityId,
  auto,
  receipt,
  printerStorageKey,
  canConfigurePrinter,
}: {
  kind: "receipt" | "prescription" | "vaccination-certificate";
  entityId: string;
  auto?: boolean;
  receipt?: EscPosReceipt;
  printerStorageKey?: string;
  canConfigurePrinter?: boolean;
}) {
  const [error, setError] = useState("");
  const [bluetoothMessage, setBluetoothMessage] = useState("");
  const [bluetoothPrinting, setBluetoothPrinting] = useState(false);
  const [hasSavedPrinter, setHasSavedPrinter] = useState(false);

  useEffect(() => {
    if (!printerStorageKey) return;
    try {
      setHasSavedPrinter(Boolean(loadPrinterConfig(printerStorageKey).deviceId));
    } catch (configError) {
      setError(configError instanceof Error ? configError.message : "Could not read the local printer settings.");
    }
  }, [printerStorageKey]);

  async function recordPrint(reprint: boolean, announce = true) {
    const response = await fetch(`/api/print/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entityId, reprint }),
    });
    const data = await response.json() as { error?: string; message?: string };
    if (!response.ok) throw new Error(data.error ?? "Could not record this print.");
    if (announce && data.message) window.alert(data.message);
  }

  async function connectPrinter() {
    if (!printerStorageKey) return;
    setError("");
    setBluetoothMessage("");
    setBluetoothPrinting(true);
    let transport: BluetoothPrinterTransport | null = null;
    try {
      const config = loadPrinterConfig(printerStorageKey);
      clearPrinterTransport(printerStorageKey);
      transport = new BluetoothPrinterTransport();
      setBluetoothMessage("Choose your BLE printer in the Bluetooth device chooser…");
      const device = await transport.requestAndConnect(config.serviceUuids, config.characteristicUuids.split(","));
      setPrinterTransport(printerStorageKey, transport);
      const updatedConfig = {
        ...config,
        deviceId: device.id,
        displayName: config.displayName || device.name,
        lastConnectedAt: new Date().toISOString(),
      };
      try {
        localStorage.setItem(printerStorageKey, JSON.stringify(updatedConfig));
        setHasSavedPrinter(true);
        setBluetoothMessage(`${device.name} connected. Printer settings saved on this device.`);
      } catch (storageError) {
        const reason = storageError instanceof Error ? ` ${storageError.message}` : "";
        setError(`Connected to ${device.name}, but printer settings could not be saved on this device.${reason}`);
      }
    } catch (connectError) {
      transport?.disconnect();
      setError(connectError instanceof Error ? connectError.message : "Could not connect to the Bluetooth printer.");
      setBluetoothMessage("");
    } finally {
      setBluetoothPrinting(false);
    }
  }

  function printThroughOpener(receiptData: EscPosReceipt) {
    const opener = window.opener;
    if (!opener || opener.closed) return Promise.resolve(null);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return new Promise<{ copies: number; sentBytes: number }>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener("message", onMessage);
        reject(new Error("The POS window did not respond to the printer request."));
      }, 10000);
      function onMessage(event: MessageEvent) {
        if (event.origin !== window.location.origin || event.source !== opener) return;
        const data = event.data as { type?: string; requestId?: string; error?: string; copies?: number; sentBytes?: number };
        if (data.type !== "VETKONNECT_PRINTER_RESULT" || data.requestId !== requestId) return;
        window.clearTimeout(timeout);
        window.removeEventListener("message", onMessage);
        if (data.error) {
          reject(new Error(data.error));
          return;
        }
        resolve({ copies: data.copies ?? 0, sentBytes: data.sentBytes ?? 0 });
      }
      window.addEventListener("message", onMessage);
      opener.postMessage({
        type: "VETKONNECT_PRINT_RECEIPT",
        requestId,
        printerStorageKey,
        receipt: receiptData,
      }, window.location.origin);
    });
  }

  async function printBluetooth(reprint: boolean) {
    if (!receipt || !printerStorageKey) return;
    setError("");
    setBluetoothMessage("");
    setBluetoothPrinting(true);
    try {
      let config = loadPrinterConfig(printerStorageKey);
      const sharedResult = config.deviceId ? await printThroughOpener(receipt) : null;
      let saveWarning = "";
      let result = sharedResult;
      if (!result) {
        let transport = getPrinterTransport(printerStorageKey);
        let connectedDevice: { id: string; name: string };
        if (!transport?.connected) {
          transport = new BluetoothPrinterTransport();
          if (config.deviceId) {
            await transport.reconnectAuthorized(config.deviceId, config.characteristicUuids.split(","));
            connectedDevice = {
              id: config.deviceId,
              name: transport.device?.name || config.displayName || "Bluetooth printer",
            };
          } else {
            setBluetoothMessage("Choose your BLE printer in the Bluetooth device chooser…");
            connectedDevice = await transport.requestAndConnect(config.serviceUuids, config.characteristicUuids.split(","));
          }
          setPrinterTransport(printerStorageKey, transport);
        } else {
          connectedDevice = {
            id: config.deviceId,
            name: transport.device?.name || config.displayName || "Bluetooth printer",
          };
        }
        config = {
          ...config,
          deviceId: connectedDevice.id,
          displayName: config.displayName || connectedDevice.name,
          lastConnectedAt: new Date().toISOString(),
        };
        try {
          localStorage.setItem(printerStorageKey, JSON.stringify(config));
          setHasSavedPrinter(true);
        } catch (storageError) {
          const reason = storageError instanceof Error ? ` ${storageError.message}` : "";
          saveWarning = ` The printer connection could not be saved on this device.${reason}`;
        }
        if (!transport.writableCharacteristic) {
          throw new Error("Connected, but no writable printer characteristic was found. Check the BLE UUID settings in Printer Setup.");
        }
        const connectedTransport = await getConnectedPrinterTransport(printerStorageKey, config);
        result = await PrinterService.receipt(connectedTransport, receipt, config);
      }
      let auditNotice = "";
      try {
        await recordPrint(reprint, false);
      } catch {
        auditNotice = " Print event could not be synced; the sale was not changed.";
      }
      setBluetoothMessage(
        `${result.copies} receipt copy/copies; ${result.sentBytes} BLE bytes were accepted. Check the printer for paper output.${auditNotice}${saveWarning}`,
      );
    } catch (printError) {
      setError(printError instanceof Error ? printError.message : "Bluetooth printing failed.");
    } finally {
      setBluetoothPrinting(false);
    }
  }

  function print(reprint: boolean) {
    setError("");
    setBluetoothMessage("");
    window.print();
    void recordPrint(reprint).catch((printError: unknown) => {
      setError(printError instanceof Error ? printError.message : "Could not record this print.");
    });
  }

  useEffect(() => {
    if (!auto) return;
    setError("");
    if (receipt && printerStorageKey) {
      try {
        const config = loadPrinterConfig(printerStorageKey);
        if (config.autoPrint && config.deviceId) {
          void printBluetooth(false);
          return;
        }
        if (!config.deviceId) {
          setError("No Bluetooth printer is saved. Tap Print or Connect printer to select one.");
          return;
        }
      } catch (configError) {
        setError(configError instanceof Error ? configError.message : "Could not read the local printer settings.");
        return;
      }
    }
    void recordPrint(false).then(() => window.print()).catch((printError: unknown) => {
      setError(printError instanceof Error ? printError.message : "Could not record this print.");
    });
    // Print automatically only when the page is opened with an explicit auto-print request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);

  return (
    <>
      <div className="no-print btn-row" style={{ marginBottom: 12 }}>
        {receipt && printerStorageKey ? (
          <div className="receipt-print-controls">
            <div className="receipt-print-primary">
              <button className="btn btn-primary" type="button" disabled={bluetoothPrinting} onClick={() => void printBluetooth(false)}>Print</button>
              <button className="btn" type="button" disabled={bluetoothPrinting} onClick={() => void printBluetooth(true)}>Reprint</button>
              <button className="receipt-printer-connect" type="button" disabled={bluetoothPrinting} onClick={() => void connectPrinter()}>
                {hasSavedPrinter ? "Change printer" : "Connect printer"}
              </button>
            </div>
            <details className="receipt-system-controls">
              <summary>System print options</summary>
              <div>
                <button className="btn" type="button" onClick={() => print(false)}>Print using system dialog</button>
                <button className="btn" type="button" onClick={() => print(true)}>Reprint using system dialog</button>
              </div>
            </details>
          </div>
        ) : (
          <>
            <button className="btn btn-primary" type="button" onClick={() => print(false)}>Print</button>
            <button className="btn" type="button" onClick={() => print(true)}>Reprint</button>
          </>
        )}
      </div>
      {error ? (
        <p className="no-print banner danger" role="alert">
          {error}
          {canConfigurePrinter ? <> <Link href="/admin/printers">Open Printer Setup</Link>.</> : null}
        </p>
      ) : null}
      {bluetoothMessage ? <p className="no-print banner" role="status">{bluetoothMessage}</p> : null}
    </>
  );
}
