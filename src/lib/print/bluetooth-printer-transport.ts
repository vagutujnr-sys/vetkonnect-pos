import {
  normalizeUuidList,
  type BluetoothApiLike,
  type BluetoothDeviceLike,
  type GattCharacteristicLike,
  type PrinterServiceInfo,
} from "./printer-types";

function bluetoothApi() {
  return (navigator as Navigator & { bluetooth?: BluetoothApiLike }).bluetooth;
}

function delay(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

export class BluetoothPrinterTransport {
  device: BluetoothDeviceLike | null = null;
  connected = false;
  services: PrinterServiceInfo[] = [];
  writableCharacteristic: GattCharacteristicLike | null = null;
  private server: Awaited<ReturnType<NonNullable<BluetoothDeviceLike["gatt"]>["connect"]>> | null = null;
  private onConnectionChange?: (connected: boolean) => void;

  get isConnected() {
    return this.connected && Boolean(this.server?.connected);
  }

  constructor(onConnectionChange?: (connected: boolean) => void) {
    this.onConnectionChange = onConnectionChange;
  }

  setConnectionChangeHandler(handler?: (connected: boolean) => void) {
    this.onConnectionChange = handler;
  }

  private readonly onDisconnected = () => {
    this.connected = false;
    this.server = null;
    this.services = [];
    this.writableCharacteristic = null;
    this.onConnectionChange?.(false);
  };

  static isAvailable() {
    return typeof navigator !== "undefined" && Boolean(bluetoothApi());
  }

  async requestAndConnect(serviceList: string, characteristicList: string[]) {
    const api = bluetoothApi();
    if (!api) throw new Error("Web Bluetooth is unavailable in this browser.");
    if (!window.isSecureContext) throw new Error("Bluetooth access requires a secure HTTPS context (localhost is also allowed).");
    const serviceUuids = normalizeUuidList(serviceList);
    if (!serviceUuids.length) {
      throw new Error("Enter at least one service UUID before searching. A generic Bluetooth chooser cannot safely expose every GATT service.");
    }
    const device = await api.requestDevice({ acceptAllDevices: true, optionalServices: serviceUuids });
    return this.connect(device, characteristicList);
  }

  async reconnectAuthorized(deviceId: string, characteristicList: string[]) {
    const api = bluetoothApi();
    if (!api?.getDevices) throw new Error("This browser cannot reconnect to previously authorized Bluetooth devices. Open Printer Setup and connect again.");
    if (!window.isSecureContext) throw new Error("Bluetooth access requires a secure HTTPS context (localhost is also allowed).");
    const device = (await api.getDevices()).find((candidate) => candidate.id === deviceId);
    if (!device) throw new Error("The printer is not authorized in this browser. Reconnect it from Printer Setup.");
    return this.connect(device, characteristicList);
  }

  private async connect(device: BluetoothDeviceLike, characteristicList: string[]) {
    if (!device.gatt) throw new Error("The selected device does not expose a Bluetooth LE GATT server. Bluetooth Classic SPP needs a native Android bridge.");
    this.disconnect();
    this.device = device;
    device.removeEventListener("gattserverdisconnected", this.onDisconnected);
    device.addEventListener("gattserverdisconnected", this.onDisconnected);
    try {
      this.server = await device.gatt.connect();
      this.connected = this.server.connected;
      this.onConnectionChange?.(this.connected);
      if (!this.connected || !this.server) throw new Error("The printer did not establish a GATT connection.");
      const allowedCharacteristics = normalizeUuidList(characteristicList.join(","));
      const services = await this.server.getPrimaryServices();
      const discovered: PrinterServiceInfo[] = [];
      const writable: { characteristic: GattCharacteristicLike; serviceUuid: string }[] = [];
      for (const service of services) {
        const characteristics = await service.getCharacteristics();
        const entries = characteristics.map((characteristic) => {
          const canWrite = characteristic.properties.write;
          const canWriteWithoutResponse = characteristic.properties.writeWithoutResponse;
          if (
            (canWrite || canWriteWithoutResponse) &&
            (!allowedCharacteristics.length || allowedCharacteristics.includes(characteristic.uuid.toLowerCase()))
          ) {
            writable.push({ characteristic, serviceUuid: service.uuid });
          }
          return {
            uuid: characteristic.uuid,
            serviceUuid: service.uuid,
            canWrite,
            canWriteWithoutResponse,
          };
        });
        discovered.push({ uuid: service.uuid, characteristics: entries });
      }
      this.services = discovered;
      this.writableCharacteristic = writable[0]?.characteristic ?? null;
      return {
        name: device.name || "Unnamed Bluetooth LE device",
        id: device.id,
        services: discovered,
        writableCharacteristic: writable[0]
          ? { uuid: writable[0].characteristic.uuid, serviceUuid: writable[0].serviceUuid }
          : null,
      };
    } catch (error) {
      this.disconnect();
      throw error;
    }
  }

  async write(bytes: Uint8Array) {
    const characteristic = this.writableCharacteristic;
    if (!this.isConnected) throw new Error("The GATT connection is no longer active.");
    if (!characteristic) throw new Error("No writable printer characteristic was discovered. Check the printer's BLE service and characteristic UUIDs.");
    const chunkSize = 20;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const buffer = bytes.slice(offset, offset + chunkSize).buffer as ArrayBuffer;
      try {
        if (characteristic.properties.write && characteristic.writeValueWithResponse) {
          await characteristic.writeValueWithResponse(buffer);
        } else if (characteristic.properties.writeWithoutResponse && characteristic.writeValueWithoutResponse) {
          await characteristic.writeValueWithoutResponse(buffer);
          await delay(20);
        } else if (characteristic.writeValue) {
          await characteristic.writeValue(buffer);
        } else {
          throw new Error("The selected characteristic reports no supported write operation.");
        }
      } catch (error) {
        const detail = error instanceof Error ? ` ${error.message}` : "";
        throw new Error(`Printing was interrupted after approximately ${offset} of ${bytes.length} bytes. Check whether a partial receipt printed before trying again.${detail}`);
      }
    }
    return bytes.length;
  }

  disconnect() {
    if (this.device) this.device.removeEventListener("gattserverdisconnected", this.onDisconnected);
    if (this.server?.connected) this.server.disconnect();
    this.connected = false;
    this.server = null;
    this.services = [];
    this.writableCharacteristic = null;
    this.device = null;
  }
}
