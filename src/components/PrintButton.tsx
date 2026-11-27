"use client";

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
}: {
  kind: "receipt" | "prescription" | "vaccination-certificate";
  entityId: string;
  auto?: boolean;
  receipt?: EscPosReceipt;
  printerStorageKey?: string;
}) {
  const [error, setError] = useState("");
  const [bluetoothMessage, setBluetoothMessage] = useState("");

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
    let transport: BluetoothPrinterTransport | null = null;
    try {
      const config = loadPrinterConfig(printerStorageKey);
      if (!config.deviceId) throw new Error("No BLE printer is saved on this device. Ask a Super Admin to set one up.");
      transport = new BluetoothPrinterTransport();
      await transport.reconnectAuthorized(config.deviceId, config.characteristicUuids.split(","));
      if (!transport.writableCharacteristic) {
        throw new Error("The printer has no selected writable GATT characteristic. Check Printer Setup.");
      }
      const result = await PrinterService.receipt(transport, receipt, config);
      let auditNotice = "";
      try {
        await recordPrint(reprint, false);
      } catch {
        auditNotice = " Print event could not be synced; the sale was not changed.";
      }
      setBluetoothMessage(
        `${result.copies} receipt copy/copies; ${result.sentBytes} BLE bytes were accepted. Physical paper output cannot be verified.${auditNotice}`,
      );
    } catch (printError) {
      setError(printError instanceof Error ? printError.message : "Bluetooth printing failed.");
    } finally {
      transport?.disconnect();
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
        <button className="btn btn-primary" type="button" onClick={() => print(false)}>Print</button>
        <button className="btn" type="button" onClick={() => print(true)}>Reprint</button>
        {receipt && printerStorageKey ? (
          <button className="btn" type="button" onClick={() => void printBluetooth(true)}>Print via Bluetooth BLE</button>
        ) : null}
      </div>
      {error ? <p className="no-print banner danger" role="alert">{error}</p> : null}
      {bluetoothMessage ? <p className="no-print banner" role="status">{bluetoothMessage}</p> : null}
    </>
  );
}
