import type { CharacterEncoding, PrinterConfig, TextAlignment } from "./printer-types";

export type EscPosReceipt = {
  clinicName: string;
  logoUrl?: string;
  address: string;
  phone: string;
  receiptNumber: string;
  issuedAt: string;
  clientName: string;
  patientName: string;
  items: { name: string; quantity: number; total: string }[];
  total: string;
  paymentMethod: string;
  amountPaid: string;
  change: string;
  reference: string;
  staffName: string;
  footer: string;
};

const WIDTH = 32;

function encoded(text: string, encoding: CharacterEncoding) {
  if (encoding === "ascii") {
    return Uint8Array.from(Array.from(text, (character) => {
      const code = character.codePointAt(0) ?? 63;
      return code <= 0x7f ? code : 63;
    }));
  }
  return new TextEncoder().encode(text);
}

function wrap(text: string, width = WIDTH) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (word.length > width) {
      if (line) lines.push(line);
      line = "";
      for (let offset = 0; offset < word.length; offset += width) lines.push(word.slice(offset, offset + width));
    } else if (!line) {
      line = word;
    } else if (`${line} ${word}`.length <= width) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function alignBytes(alignment: TextAlignment) {
  return [0x1b, 0x61, alignment === "center" ? 1 : alignment === "right" ? 2 : 0];
}

export class EscPosBuilder {
  private readonly output: number[] = [];

  constructor(private readonly config: PrinterConfig) {}

  initialize() {
    this.raw([0x1b, 0x40]);
    if (this.config.encoding === "ascii") this.raw([0x1b, 0x74, this.config.codePage]);
    if (this.config.densityEnabled) this.raw([0x1b, 0x37, 30, this.config.density, 4]);
    this.align(this.config.alignment);
    return this;
  }

  align(alignment: TextAlignment) {
    this.raw(alignBytes(alignment));
    return this;
  }

  bold(enabled: boolean) {
    this.raw([0x1b, 0x45, enabled ? 1 : 0]);
    return this;
  }

  text(value: string) {
    this.raw(Array.from(encoded(value, this.config.encoding)));
    return this;
  }

  line(value = "") {
    this.text(value);
    this.raw([0x0a]);
    return this;
  }

  wrapped(value: string) {
    for (const line of wrap(value)) this.line(line);
    return this;
  }

  separator() {
    this.line("-".repeat(WIDTH));
    return this;
  }

  feed(lines = 3) {
    this.raw([0x1b, 0x64, Math.min(255, Math.max(0, lines))]);
    return this;
  }

  raster(width: number, height: number, bytes: Uint8Array) {
    const rowBytes = Math.ceil(width / 8);
    this.raw([
      0x1d, 0x76, 0x30, 0x00,
      rowBytes & 0xff, (rowBytes >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff,
    ]);
    for (const byte of bytes) this.output.push(byte);
    return this;
  }

  qr(value: string) {
    const data = encoded(value, this.config.encoding);
    const length = data.length + 3;
    this.raw([0x1d, 0x28, 0x6b, 4, 0, 49, 65, 50, 0]);
    this.raw([0x1d, 0x28, 0x6b, 3, 0, 49, 67, 6]);
    this.raw([0x1d, 0x28, 0x6b, 3, 0, 49, 69, 48]);
    this.raw([0x1d, 0x28, 0x6b, length & 0xff, (length >> 8) & 0xff, 49, 80, 48]);
    this.raw(Array.from(data));
    this.raw([0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48]);
    this.raw([0x0a]);
    return this;
  }

  finish(supportsCut: boolean) {
    this.feed();
    if (supportsCut) this.raw([0x1d, 0x56, 0]);
    return Uint8Array.from(this.output);
  }

  private raw(bytes: number[]) {
    for (const byte of bytes) this.output.push(byte);
  }
}

export function buildTestReceipt(config: PrinterConfig) {
  return new EscPosBuilder(config)
    .initialize()
    .align("center")
    .bold(true)
    .line("VETKONNECT POS")
    .bold(false)
    .separator()
    .bold(true)
    .line("PRINTER CONNECTION TEST")
    .bold(false)
    .line("Paper: 58mm")
    .line("Protocol: ESC/POS")
    .line("Bluetooth connection: Successful")
    .line("Test printing: Sent; verify output")
    .line()
    .line("Thank you.")
    .finish(config.supportsCut);
}

async function addLogo(builder: EscPosBuilder, logoUrl: string) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = logoUrl;
  try {
    await image.decode();
  } catch {
    throw new Error("Could not load the clinic logo for thermal printing. Check that the logo is publicly accessible.");
  }

  const scale = Math.min(1, 384 / image.naturalWidth, 256 / image.naturalHeight);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not prepare the clinic logo for thermal printing.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  let pixels: Uint8ClampedArray;
  try {
    pixels = context.getImageData(0, 0, width, height).data;
  } catch {
    throw new Error("The clinic logo cannot be converted for thermal printing. Check its image permissions.");
  }
  const rowBytes = Math.ceil(width / 8);
  const raster = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = (y * width + x) * 4;
      const luminance = pixels[pixel] * 0.299 + pixels[pixel + 1] * 0.587 + pixels[pixel + 2] * 0.114;
      if (luminance < 160) raster[y * rowBytes + Math.floor(x / 8)] |= 0x80 >> (x % 8);
    }
  }
  builder.raster(width, height, raster).line();
}

export async function buildReceipt(receipt: EscPosReceipt, config: PrinterConfig) {
  const builder = new EscPosBuilder(config).initialize();
  if (receipt.logoUrl) {
    builder.align("center");
    await addLogo(builder, receipt.logoUrl);
  }
  builder.align("center").bold(true).line("VETKONNECT POS").bold(false);
  builder.wrapped(receipt.clinicName);
  if (receipt.address) builder.wrapped(receipt.address);
  if (receipt.phone) builder.line(receipt.phone);
  builder.separator().align(config.alignment).bold(true).line(receipt.receiptNumber).bold(false);
  builder.line(receipt.issuedAt);
  if (receipt.clientName) builder.wrapped(`Client: ${receipt.clientName}`);
  if (receipt.patientName) builder.wrapped(`Patient: ${receipt.patientName}`);
  builder.separator();
  for (const item of receipt.items) {
    builder.wrapped(`${item.quantity} x ${item.name}`);
    const amount = item.total.slice(0, WIDTH);
    builder.line(amount.padStart(WIDTH));
  }
  builder.separator().bold(true).line(`TOTAL ${receipt.total}`.slice(0, WIDTH)).bold(false);
  if (receipt.paymentMethod) builder.line(`Payment: ${receipt.paymentMethod}`);
  if (receipt.amountPaid) builder.line(`Paid: ${receipt.amountPaid}`);
  if (receipt.change) builder.line(`Change: ${receipt.change}`);
  if (receipt.reference) builder.wrapped(`Ref: ${receipt.reference}`);
  if (receipt.staffName) builder.wrapped(`Served by ${receipt.staffName}`);
  if (receipt.footer) builder.wrapped(receipt.footer);
  builder.align("center").line("Thank you.");
  return builder.finish(config.supportsCut);
}
