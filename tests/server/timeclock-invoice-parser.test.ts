import Excel from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseInvoice, parseInvoiceText } from "../../client/src/pages/timeclock-app/lib/invoice-parser";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("pdfjs-dist");
});

describe("local invoice parsing", () => {
  it("reads decimal and h:mm durations without inventing shift times", () => {
    expect(parseInvoiceText("12/14/2026 8.5\n2026-12-15 7:45\nDec 16, 2026 1h 30m\nDecember 17, 2026 Shop 3 hrs")).toEqual({
      rows: [
        { date: "2026-12-14", minutes: 510 },
        { date: "2026-12-15", minutes: 465 },
        { date: "2026-12-16", minutes: 90 },
        { date: "2026-12-17", project: "Shop", minutes: 180 },
      ], warnings: [],
    });
  });

  it("keeps explicit time ranges in local 24-hour notation", () => {
    expect(parseInvoiceText("2026-12-15 8:15 am – 4:45 pm 8.5 hrs\n12/16/2026 09:00-17:00\n12/17/2026 12pm to 3pm").rows).toEqual([
      { date: "2026-12-15", minutes: 510, start: "08:15", end: "16:45" },
      { date: "2026-12-16", minutes: 480, start: "09:00", end: "17:00" },
      { date: "2026-12-17", minutes: 180, start: "12:00", end: "15:00" },
    ]);
  });

  it("reads quoted CSV and warns once about U.S. dates, excluding totals and rates", async () => {
    const source = '\uFEFFDate,Project,Rate,Hours,Amount\r\n12/01/2026,"Shop, ""A""",$25,8,$200\r\n12/02/2026,Shop,$25,4:30,$112.50\r\n12/02/2026,Subtotal,,12.5,';
    const result = await parseInvoice(new File([source], "December.csv"));
    expect(result.rows).toEqual([
      { date: "2026-12-01", project: 'Shop, "A"', minutes: 480 },
      { date: "2026-12-02", project: "Shop", minutes: 270 },
    ]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("month/day/year");
  });

  it("handles TSV with separate start/end and preserves different jobs on the same date", () => {
    const result = parseInvoiceText("Work Date\tClock In\tClock Out\tJob\n12/14/2026\t8 am\t12 pm\tA\n12/14/2026\t13:00\t16:30\tB");
    expect(result.rows).toEqual([
      { date: "2026-12-14", project: "A", start: "08:00", end: "12:00", minutes: 240 },
      { date: "2026-12-14", project: "B", start: "13:00", end: "16:30", minutes: 210 },
    ]);
  });

  it("skips invalid calendar dates, ambiguous amounts, ranges, totals and unsupported durations", () => {
    const result = parseInvoiceText([
      "2025-02-29 8", "02/29/2024 7:15", "2026-04-31 6", "13/01/2026 8", "12/15/26 8",
      "2026-12-15 to 2026-12-19 40 hrs", "Total 12/14/2026 8", "12/13/2026 $10",
      "12/14/2026 8 hrs 4 hrs", "12/15/2026 8:65", "12/15/2026 -5", "12/15/2026 25", "12/15/2026 0",
    ].join("\n"));
    expect(result.rows).toEqual([{ date: "2024-02-29", minutes: 435 }]);
    expect(result.warnings[0]).toContain("Row 1 skipped");
    expect(result.warnings).toHaveLength(11);
  });

  it("never treats a price, ambiguous hours column, or shifted numeric column as worked time", () => {
    for (const source of [
      "Date,Amount\n12/15/2026,12",
      "Date,Hours,Hours\n12/15/2026,5,8",
      "Date,Project,Hours,Rate\n12/15/2026,8,20",
    ]) {
      const result = parseInvoiceText(source);
      expect(result.rows).toEqual([]);
      expect(result.warnings.join(" ")).toContain("column labels");
    }
  });

  it("rejects missing, reversed and inconsistent times", () => {
    const result = parseInvoiceText("Date,Start,End,Hours\n12/17/2026,08:00,,8\n12/18/2026,16:00,08:00,8\n12/19/2026,8am,4pm,7.5");
    expect(result.rows).toEqual([]);
    expect(result.warnings.join(" ")).toContain("disagree");
  });

  it("reads the first worksheet, including native Excel dates and time cells, without network requests", async () => {
    const book = new Excel.Workbook();
    const sheet = book.addWorksheet("Hours");
    sheet.addRow(["Date", "Start", "End", "Hours"]);
    const row = sheet.addRow([new Date("2026-12-15T00:00:00Z"), 8 / 24, 16.5 / 24, 8.5]);
    row.getCell(2).numFmt = row.getCell(3).numFmt = "hh:mm";
    book.addWorksheet("Notes");
    const file = new File([await book.xlsx.writeBuffer()], "time.xlsx");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await parseInvoice(file);
    expect(result.rows).toEqual([{ date: "2026-12-15", start: "08:00", end: "16:30", minutes: 510 }]);
    expect(result.warnings.join(" ")).toContain("first worksheet");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("orders PDF text by baseline and column, flags scanned pages, and releases the worker", async () => {
    const destroy = vi.fn();
    const item = (str: string, x: number, y: number) => ({ str, transform: [1, 0, 0, 1, x, y], height: 10, width: 60 });
    const items = [item("8:30", 200, 260), item("Date", 10, 280), item("Hours", 200, 280), item("12/14/2026", 10, 259)];
    const getDocument = vi.fn(() => ({ destroy, promise: Promise.resolve({
      numPages: 2, getPage: async (i: number) => ({ getTextContent: async () => ({ items: i === 1 ? items : [] }), cleanup() {} }),
    }) }));
    vi.doMock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
    const result = await parseInvoice(new File(["pdf"], "sheet.pdf"));
    expect(getDocument).toHaveBeenCalledWith({ data: expect.any(Uint8Array) });
    expect(result.rows).toEqual([{ date: "2026-12-14", minutes: 510 }]);
    expect(result.warnings[0]).toContain("no readable text");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("explains unsupported files and empty invoices", async () => {
    await expect(parseInvoice(new File(["unsupported"], "scan.png"))).rejects.toThrow("PDF");
    expect(parseInvoiceText("Total due: $200").warnings[0]).toContain("No daily entries");
  });
});
