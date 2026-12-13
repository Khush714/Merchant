/**
 * PDF builder for the Savour Restaurant Partner Agreement using pdf-lib (MIT,
 * pure JS, runs in Next.js API routes — no paid service).
 *
 * Renders AGREEMENT_BLOCKS plus per-restaurant details into a multi-page A4 PDF,
 * with a header/footer on every page and the agreement hash printed on page 1
 * so the signed copy is self-identifying for the audit trail.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { AGREEMENT_BLOCKS } from "./agreement-content";
import { sha256 } from "./server";

const PAGE: [number, number] = [595.28, 841.89]; // A4 in points
const MARGIN_X = 50;
const HEADER_TOP = 46;
const BODY_TOP = PAGE[1] - 76;
const BODY_BOTTOM = 70;
const LINE_HEIGHT = 13.6;
const SMALL_SIZE = 8.5;
const BODY_SIZE = 9.6;

type AgreementDetails = {
  agreementId: string;
  ownerName: string;
  restaurantName: string;
  tradingName: string;
  businessAddress: string;
  pan: string;
  gstin: string;
  fssaiNumber: string;
  email: string;
  mobile: string;
  bankAccountHolder: string;
  bankAccountNumber: string;
  ifsc: string;
  commissionRatePercent: number;
  settlementCycle: string;
  settlementMethod: string;
  deliveryModel: string;
  effectiveDate: string;
};

async function drawTextWrapped({
  page,
  font,
  size,
  x,
  y,
  maxWidth,
  lineHeight,
  text,
  color = rgb(0, 0, 0),
}: {
  page: any;
  font: any;
  size: number;
  x: number;
  y: number;
  maxWidth: number;
  lineHeight: number;
  text: string;
  color?: ReturnType<typeof rgb>;
}): Promise<number> {
  const words = text.split(/\s+/);
  let line = "";
  let currentY = y;
  for (const word of words) {
    const trial = (line ? line + " " : "") + word;
    if (font.widthOfTextAtSize(trial, size) > maxWidth && line !== "") {
      page.drawText(line, { x, y: currentY, size, font, color });
      currentY -= lineHeight;
      line = word;
    } else {
      line = trial;
    }
  }
  if (line !== "") {
    page.drawText(line, { x, y: currentY, size, font, color });
    currentY -= lineHeight;
  }
  return currentY;
}

function headerText(page: any, font: any, pageNumber: number, y: number) {
  page.drawText("SAVOUR", { x: MARGIN_X, y, size: SMALL_SIZE, font, color: rgb(0.2, 0.2, 0.2) });
  page.drawText("RESTAURANT MARKETPLACE | PARTNER DOCUMENT", {
    x: MARGIN_X + 55,
    y,
    size: SMALL_SIZE,
    font,
    color: rgb(0.2, 0.2, 0.2),
  });
  const right = `SAVOUR • RESTAURANT PARTNER AGREEMENT • VERSION 1.0   Page ${pageNumber}`;
  page.drawText(right, {
    x: PAGE[0] - MARGIN_X - font.widthOfTextAtSize(right, SMALL_SIZE),
    y,
    size: SMALL_SIZE,
    font,
    color: rgb(0.2, 0.2, 0.2),
  });
}

function footerText(page: any, font: any, y: number) {
  page.drawText("Execution draft — complete all blanks before signing · Not legal advice", {
    x: MARGIN_X,
    y,
    size: SMALL_SIZE,
    font,
    color: rgb(0.35, 0.35, 0.35),
  });
}

export async function buildAgreementPdf(details: AgreementDetails, contentHash: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const boldFont = await doc.embedFont(StandardFonts.HelveticaBold);

  const blocks = AGREEMENT_BLOCKS;
  let page = doc.addPage(PAGE);
  let pageNumber = 1;
  let y = BODY_TOP;
  const contentWidth = PAGE[0] - MARGIN_X * 2;

  // Header on page 1
  headerText(page, boldFont, pageNumber, PAGE[1] - HEADER_TOP);
  let cursor = PAGE[1] - HEADER_TOP - LINE_HEIGHT;

  // Agreement details block (filled-in Part 1)
  const detailLines = [
    `Agreement ID: ${details.agreementId}`,
    `Effective date: ${details.effectiveDate}`,
    `Operating territory: Bharuch, Gujarat (initial)  Version 1.0`,
    "",
    `Marketplace Operator — Legal name: Savour (trading/platform name)`,
    `Restaurant Partner — Legal/business name: ${details.restaurantName}`,
    `Owner / authorised signatory: ${details.ownerName}`,
    `Restaurant address: ${details.businessAddress}`,
    `PAN: ${details.pan || "—"}    GSTIN: ${details.gstin || "—"}    FSSAI: ${details.fssaiNumber || "—"}`,
    `Email: ${details.email}    Mobile: ${details.mobile}`,
    `Bank account holder: ${details.bankAccountHolder}`,
    `Bank account number: ${details.bankAccountNumber}    IFSC: ${details.ifsc || "—"}`,
    `Commission: ${details.commissionRatePercent}%    Settlement cycle: ${details.settlementCycle || "—"}    Settlement method: ${details.settlementMethod || "—"}`,
    `Delivery model: ${details.deliveryModel || "—"}`,
    `Content hash (audit): ${contentHash}`,
    "",
  ];

  for (const line of detailLines) {
    if (cursor < BODY_BOTTOM) { page = doc.addPage(PAGE); pageNumber++; cursor = BODY_TOP; headerText(page, boldFont, pageNumber, PAGE[1] - HEADER_TOP); cursor -= LINE_HEIGHT; }
    cursor = await drawTextWrapped({ page, font, size: BODY_SIZE, x: MARGIN_X, y: cursor, maxWidth: contentWidth, lineHeight: LINE_HEIGHT, text: line });
  }

  // Render agreement blocks
  for (const block of blocks) {
    if (block.kind === "pagebreak") {
      page = doc.addPage(PAGE);
      pageNumber++;
      cursor = BODY_TOP;
      headerText(page, boldFont, pageNumber, PAGE[1] - HEADER_TOP);
      cursor -= LINE_HEIGHT;
      continue;
    }

    const isSection = block.kind === "section";
    const text = isSection ? (block.num ? `${block.num}. ${block.title}` : block.title) : block.text;
    const size = isSection ? BODY_SIZE + 1.4 : BODY_SIZE;
    const fnt = isSection ? boldFont : font;

    if (cursor < BODY_BOTTOM + LINE_HEIGHT * 2) {
      page = doc.addPage(PAGE);
      pageNumber++;
      cursor = BODY_TOP;
      headerText(page, boldFont, pageNumber, PAGE[1] - HEADER_TOP);
      cursor -= LINE_HEIGHT;
    }

    cursor = await drawTextWrapped({ page, font: fnt, size, x: MARGIN_X, y: cursor, maxWidth: contentWidth, lineHeight: LINE_HEIGHT, text });

    // Extra spacing after sections
    if (isSection) cursor -= 4;
  }

  footerText(page, font, BODY_BOTTOM - 14);

  const pdfBytes = await doc.save();
  return Uint8Array.from(pdfBytes);
}

export function agreementFileName(details: AgreementDetails): string {
  const safe = (details.restaurantName || "agreement").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "agreement";
  return `savour-agreement-${safe}.pdf`;
}

export async function agreementHash(pdfBytes: Uint8Array): Promise<string> {
  return sha256(Buffer.from(pdfBytes).toString("binary"));
}
