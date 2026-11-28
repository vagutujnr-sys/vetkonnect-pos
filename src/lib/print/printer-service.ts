import { buildReceipt, buildTestReceipt, type EscPosReceipt } from "./escpos-builder";
import type { PrinterConfig } from "./printer-types";
import { BluetoothPrinterTransport } from "./bluetooth-printer-transport";

export type PrintTransport = Pick<BluetoothPrinterTransport, "write">;

export const PrinterService = {
  async test(transport: PrintTransport, config: PrinterConfig) {
    const bytes = buildTestReceipt(config);
    const sentBytes = await transport.write(bytes);
    return { sentBytes, copies: 1 };
  },

  async receipt(transport: PrintTransport, receipt: EscPosReceipt, config: PrinterConfig) {
    const bytes = await buildReceipt(receipt, config);
    let sentBytes = 0;
    for (let copy = 0; copy < config.copies; copy += 1) {
      sentBytes += await transport.write(bytes);
    }
    return { sentBytes, copies: config.copies };
  },
};
