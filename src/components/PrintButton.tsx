"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BluetoothPrinterTransport } from "@/lib/print/bluetooth-printer-transport";
import { PrinterService } from "@/lib/print/printer-service";
import type { EscPosReceipt } from "@/lib/print/escpos-builder";
import { loadPrinterConfig } from "@/lib/print/printer-types";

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

  async function printBluetooth(reprint: boolean) {
    if (!receipt || !printerStorageKey) return;
    setError("");
    setBluetoothMessage("");
    setBluetoothPrinting(true);
    let transport: BluetoothPrinterTransport | null = null;
    try {
      let config = loadPrinterConfig(printerStorageKey);
      transport = new BluetoothPrinterTransport();
      let connectedDevice: { id: string; name: string };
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
      config = {
        ...config,
        deviceId: connectedDevice.id,
        displayName: config.displayName || connectedDevice.name,
        lastConnectedAt: new Date().toISOString(),
      };
      let saveWarning = "";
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
      const result = await PrinterService.receipt(transport, receipt, config);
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
      transport?.disconnect();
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
          setError("No Bluetooth printer is saved. Tap “Find printer & print via Bluetooth” to select one; the browser requires a tap before it can open Bluetooth discovery.");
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
          <>
            <button className="btn btn-primary" type="button" disabled={bluetoothPrinting} onClick={() => void printBluetooth(false)}>
              {hasSavedPrinter ? "Print via Bluetooth" : "Find printer & print via Bluetooth"}
            </button>
            <button className="btn" type="button" disabled={bluetoothPrinting} onClick={() => void printBluetooth(true)}>Reprint via Bluetooth</button>
            <button className="btn" type="button" onClick={() => print(false)}>Print using system dialog</button>
            <button className="btn" type="button" onClick={() => print(true)}>Reprint using system dialog</button>
          </>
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
