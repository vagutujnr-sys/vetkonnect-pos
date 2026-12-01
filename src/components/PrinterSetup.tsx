"use client";

import { useEffect, useRef, useState } from "react";
import { Bluetooth, Check, Clipboard, Printer, Search, Unplug } from "lucide-react";
import { BluetoothPrinterTransport } from "@/lib/print/bluetooth-printer-transport";
import { PrinterService } from "@/lib/print/printer-service";
import { clearPrinterTransport, getPrinterTransport, setPrinterTransport } from "@/lib/print/printer-session";
import {
  DEFAULT_PRINTER_CONFIG,
  loadPrinterConfig,
  type PrinterConfig,
  type PrinterServiceInfo,
} from "@/lib/print/printer-types";

export function PrinterSetup({ storageKey }: { storageKey: string }) {
  const [config, setConfig] = useState<PrinterConfig>(DEFAULT_PRINTER_CONFIG);
  const [ready, setReady] = useState(false);
  const [apiAvailable, setApiAvailable] = useState(false);
  const [secureContext, setSecureContext] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printerName, setPrinterName] = useState("");
  const [services, setServices] = useState<PrinterServiceInfo[]>([]);
  const [discoveryResult, setDiscoveryResult] = useState("No BLE discovery attempted.");
  const [connectionError, setConnectionError] = useState("");
  const [printResult, setPrintResult] = useState("No print attempt yet.");
  const [copyResult, setCopyResult] = useState("");
  const [storageError, setStorageError] = useState("");
  const transportRef = useRef<BluetoothPrinterTransport | null>(null);

  useEffect(() => {
    setApiAvailable(BluetoothPrinterTransport.isAvailable());
    setSecureContext(window.isSecureContext);
    try {
      const saved = loadPrinterConfig(storageKey);
      setConfig(saved);
      setPrinterName(saved.displayName);
      const activeTransport = getPrinterTransport(storageKey);
      if (activeTransport?.isConnected) {
        transportRef.current = activeTransport;
        activeTransport.setConnectionChangeHandler(setConnected);
        setConnected(true);
        setServices(activeTransport.services);
      }
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Could not load local printer settings.");
    }
    setReady(true);
    return () => {
      transportRef.current?.setConnectionChangeHandler();
      transportRef.current = null;
    };
  }, [storageKey]);

  function persistConfig(updated: PrinterConfig) {
    setConfig(updated);
    try {
      localStorage.setItem(storageKey, JSON.stringify(updated));
      setStorageError("");
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Could not save printer settings on this device.");
    }
  }

  function updateConfig<K extends keyof PrinterConfig>(key: K, value: PrinterConfig[K]) {
    persistConfig({ ...config, [key]: value });
  }

  function newTransport() {
    return new BluetoothPrinterTransport(setConnected);
  }

  async function connectToSelectedPrinter(reconnect: boolean) {
    setConnecting(true);
    setConnectionError("");
    setCopyResult("");
    setDiscoveryResult(reconnect ? "Reconnecting to the saved BLE printer…" : "Waiting for Bluetooth device selection…");
    clearPrinterTransport(storageKey);
    transportRef.current = null;
    setConnected(false);
    const transport = newTransport();
    try {
      const result = reconnect
        ? await transport.reconnectAuthorized(config.deviceId, config.characteristicUuids.split(","))
        : await transport.requestAndConnect(config.serviceUuids, config.characteristicUuids.split(","));
      transportRef.current = transport;
      transport.setConnectionChangeHandler(setConnected);
      setPrinterTransport(storageKey, transport);
      setConnected(transport.connected);
      setPrinterName(result.name);
      setServices(result.services);
      persistConfig({
        ...config,
        deviceId: result.id,
        displayName: config.displayName || result.name,
        lastConnectedAt: new Date().toISOString(),
      });
      setDiscoveryResult(result.services.length
        ? `Connected and inspected ${result.services.length} authorized GATT service(s).`
        : "GATT connected, but the browser exposed no authorized services.");
    } catch (error) {
      transport.disconnect();
      setConnected(false);
      setServices([]);
      setConnectionError(error instanceof Error ? error.message : "Bluetooth discovery or connection failed.");
      setDiscoveryResult("Discovery or connection failed.");
    } finally {
      setConnecting(false);
    }
  }

  function disconnectPrinter() {
    clearPrinterTransport(storageKey, transportRef.current ?? undefined);
    transportRef.current = null;
    setConnected(false);
    setServices([]);
    setDiscoveryResult("Disconnected by administrator.");
  }

  async function printTestReceipt() {
    const transport = transportRef.current;
    if (!transport?.isConnected) {
      setPrintResult("Not sent: connect to a BLE printer first.");
      return;
    }
    if (!transport.writableCharacteristic) {
      setPrintResult("Not sent: no writable GATT characteristic was found.");
      return;
    }
    setPrinting(true);
    setPrintResult("Sending ESC/POS test data…");
    try {
      const result = await PrinterService.test(transport, config);
      setPrintResult(
        `${result.sentBytes} bytes accepted by the GATT write operation. Bluetooth cannot confirm paper output; check the printer before treating this as a successful print.`,
      );
    } catch (error) {
      setPrintResult(error instanceof Error ? `Print write failed: ${error.message}` : "Print write failed.");
    } finally {
      setPrinting(false);
    }
  }

  async function copyDiagnostics() {
    const report = {
      webBluetoothAvailable: apiAvailable,
      secureContext,
      discoveryResult,
      selectedPrinter: printerName || config.displayName || "None",
      connectionMethod: "Web Bluetooth BLE / GATT",
      gattConnection: connected ? "Connected" : "Disconnected",
      services,
      lastConnectionError: connectionError || null,
      lastPrintAttempt: printResult,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopyResult("Diagnostics copied.");
    } catch (error) {
      setCopyResult(error instanceof Error ? `Could not copy diagnostics: ${error.message}` : "Could not copy diagnostics.");
    }
  }

  const writableCount = services.reduce(
    (count, service) => count + service.characteristics.filter((item) => item.canWrite || item.canWriteWithoutResponse).length,
    0,
  );
  const lastConnectedLabel = config.lastConnectedAt
    ? new Date(config.lastConnectedAt).toLocaleString()
    : "Never";

  return (
    <div className="printer-setup">
      <section className="printer-section" aria-labelledby="printer-status-title">
        <div className="printer-section-heading">
          <div>
            <h2 id="printer-status-title">Printer connection</h2>
            <p className="sub">Status reflects the live Bluetooth GATT connection, not Android pairing alone.</p>
          </div>
          <span className={`printer-status${connected ? " is-connected" : ""}`}>
            <i aria-hidden="true" />{connected ? "Connected" : "Disconnected"}
          </span>
        </div>
        <dl className="printer-details">
          <div><dt>Printer</dt><dd>{printerName || config.displayName || "Not selected"}</dd></div>
          <div><dt>Connection method</dt><dd>Web Bluetooth BLE</dd></div>
          <div><dt>Model</dt><dd>{printerName || "Not reported by device"}</dd></div>
          <div><dt>Paper width</dt><dd>58mm</dd></div>
          <div><dt>Protocol</dt><dd>ESC/POS</dd></div>
          <div><dt>Last successful connection</dt><dd>{lastConnectedLabel}</dd></div>
        </dl>
        <div className="printer-actions">
          <button className="btn btn-primary" type="button" disabled={!ready || !apiAvailable || !secureContext || connecting} onClick={() => void connectToSelectedPrinter(false)}>
            <Search size={17} aria-hidden="true" />{connecting ? "Searching…" : "Search for Printers"}
          </button>
          {config.deviceId && !connected ? (
            <button className="btn" type="button" disabled={!apiAvailable || !secureContext || connecting} onClick={() => void connectToSelectedPrinter(true)}>
              <Bluetooth size={17} aria-hidden="true" />Reconnect saved printer
            </button>
          ) : null}
          {connected ? <button className="btn" type="button" onClick={disconnectPrinter}><Unplug size={17} aria-hidden="true" />Disconnect</button> : null}
        </div>
        {!secureContext ? <p className="banner danger">Web Bluetooth requires HTTPS. Localhost is treated as secure by supported browsers.</p> : null}
        {!apiAvailable ? <p className="banner">This browser does not expose Web Bluetooth. Bluetooth Classic SPP printers cannot be controlled by this web app; use a native Android Bluetooth bridge or Capacitor integration.</p> : null}
        <p className="row-meta">If Android asks for the generic printer pairing PIN, enter 0000 in the system prompt. VetKonnect never requests or stores it.</p>
        <p className="row-meta">After the first connection, POS receipts reconnect to this authorized printer automatically when possible. Keep the POS/browser open; Android may suspend Bluetooth in background tabs or disconnect an idle printer.</p>
        {connectionError ? <p className="banner danger" role="alert">{connectionError}</p> : null}
        {storageError ? <p className="banner danger" role="alert">{storageError}</p> : null}
      </section>

      <section className="printer-section" aria-labelledby="printer-config-title">
        <h2 id="printer-config-title">Printer configuration</h2>
        <p className="sub">Settings save automatically in this browser for this device and practice branch; POS receipts use this same profile. Bluetooth PINs and credentials are never saved.</p>
        <label className="field"><span>Printer display name</span><input value={config.displayName} onChange={(event) => updateConfig("displayName", event.target.value)} maxLength={80} /></label>
        <div className="grid-2">
          <label className="field"><span>Paper width</span><input value="58mm" disabled /></label>
          <label className="field"><span>Printing mode</span><input value="ESC/POS" disabled /></label>
          <label className="field">
            <span>Character encoding</span>
            <select value={config.encoding} onChange={(event) => updateConfig("encoding", event.target.value as PrinterConfig["encoding"])}>
              <option value="utf8">UTF-8</option>
              <option value="ascii">ASCII / selected ESC/POS code page</option>
            </select>
          </label>
          <label className="field"><span>ESC/POS code page</span><input type="number" min="0" max="255" value={config.codePage} disabled={config.encoding !== "ascii"} onChange={(event) => updateConfig("codePage", Number(event.target.value))} /></label>
          <label className="field">
            <span>Default text alignment</span>
            <select value={config.alignment} onChange={(event) => updateConfig("alignment", event.target.value as PrinterConfig["alignment"])}>
              <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
            </select>
          </label>
          <label className="field"><span>Default copies</span><input type="number" min="1" max="5" value={config.copies} onChange={(event) => updateConfig("copies", Math.min(5, Math.max(1, Number(event.target.value) || 1)))} /></label>
        </div>
        <label className="management-checkbox printer-check">
          <input type="checkbox" checked={config.autoPrint} onChange={(event) => updateConfig("autoPrint", event.target.checked)} />
          <span><strong>Automatically print receipts</strong><small>Applies only after this BLE printer has been authorized and while the PWA is open.</small></span>
        </label>
        <label className="management-checkbox printer-check">
          <input type="checkbox" checked={config.supportsCut} onChange={(event) => updateConfig("supportsCut", event.target.checked)} />
          <span><strong>Printer has a paper cutter</strong><small>Cut commands are omitted unless you enable this.</small></span>
        </label>
        <label className="management-checkbox printer-check">
          <input type="checkbox" checked={config.densityEnabled} onChange={(event) => updateConfig("densityEnabled", event.target.checked)} />
          <span><strong>Use ESC/POS ESC 7 print-density command</strong><small>Enable only if this printer model documents support for ESC 7.</small></span>
        </label>
        <label className="field"><span>ESC 7 heating time (0–255)</span><input type="number" min="0" max="255" value={config.density} disabled={!config.densityEnabled} onChange={(event) => updateConfig("density", Math.min(255, Math.max(0, Number(event.target.value) || 0)))} /></label>
        <label className="field">
          <span>BLE service UUIDs (comma-separated)</span>
          <textarea value={config.serviceUuids} onChange={(event) => updateConfig("serviceUuids", event.target.value)} placeholder="Enter UUIDs from the printer documentation" />
        </label>
        <label className="field">
          <span>Writable characteristic UUIDs (optional, comma-separated)</span>
          <textarea value={config.characteristicUuids} onChange={(event) => updateConfig("characteristicUuids", event.target.value)} placeholder="Leave blank to use the first discovered writable characteristic" />
        </label>
      </section>

      <section className="printer-section" aria-labelledby="printer-test-title">
        <h2 id="printer-test-title">Test printing</h2>
        <p className="sub">The test writes ESC/POS bytes over GATT in small chunks. A successful write is not proof that paper came out.</p>
        <button className="btn btn-primary" type="button" disabled={!connected || printing || writableCount === 0} onClick={() => void printTestReceipt()}>
          <Printer size={17} aria-hidden="true" />{printing ? "Sending test…" : "Print Test Receipt"}
        </button>
        <p className={printResult.startsWith("Print write failed") ? "banner danger" : "banner"} role="status">{printResult}</p>
      </section>

      <details className="printer-section printer-diagnostics">
        <summary>Printer diagnostics</summary>
        <dl className="printer-details">
          <div><dt>Web Bluetooth API</dt><dd>{apiAvailable ? "Available" : "Unavailable"}</dd></div>
          <div><dt>Secure context</dt><dd>{secureContext ? "Yes" : "No"}</dd></div>
          <div><dt>Discovery</dt><dd>{discoveryResult}</dd></div>
          <div><dt>Selected device</dt><dd>{printerName || "None"}</dd></div>
          <div><dt>GATT connection</dt><dd>{connected ? "Connected" : "Disconnected"}</dd></div>
          <div><dt>Writable characteristics</dt><dd>{writableCount}</dd></div>
          <div><dt>Last connection error</dt><dd>{connectionError || "None"}</dd></div>
          <div><dt>Last print attempt</dt><dd>{printResult}</dd></div>
        </dl>
        {services.length ? (
          <ul className="printer-service-list">
            {services.map((service) => (
              <li key={service.uuid}>
                <strong>Service {service.uuid}</strong>
                <ul>
                  {service.characteristics.map((characteristic) => (
                    <li key={`${service.uuid}-${characteristic.uuid}`}>
                      {characteristic.uuid} · {characteristic.canWrite ? "write" : ""}{characteristic.canWrite && characteristic.canWriteWithoutResponse ? " / " : ""}{characteristic.canWriteWithoutResponse ? "write without response" : ""}{!characteristic.canWrite && !characteristic.canWriteWithoutResponse ? "read/notify only" : ""}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="printer-actions">
          <button className="btn" type="button" onClick={() => void copyDiagnostics()}><Clipboard size={16} aria-hidden="true" />Copy diagnostics</button>
          {copyResult ? <span role="status">{copyResult}</span> : null}
        </div>
        <p className="row-meta">Diagnostics exclude authentication tokens and Bluetooth pairing credentials.</p>
      </details>
      {ready && !storageError ? <p className="printer-saved"><Check size={15} aria-hidden="true" />Settings auto-save for POS receipts on this device.</p> : null}
    </div>
  );
}
