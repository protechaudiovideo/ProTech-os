import Papa from "papaparse";

export interface CsvRecord {
  values: string[];
  rowNumber: number;
}

export interface MappedCsvItem {
  itemData: Record<string, unknown>;
  skipReason: string | null;
}

function parsedRecordStartRows(csvContent: string): number[] {
  const records: { raw: string; rowNumber: number }[] = [];
  let inQuotes = false;
  let recordStart = 0;
  let recordStartRow = 1;
  let currentRow = 1;

  for (let i = 0; i < csvContent.length; i++) {
    const char = csvContent[i];
    if (char === '"') {
      if (inQuotes && csvContent[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char !== "\n" && char !== "\r") continue;
    const isCrLf = char === "\r" && csvContent[i + 1] === "\n";
    if (!inQuotes) {
      records.push({
        raw: csvContent.slice(recordStart, i),
        rowNumber: recordStartRow,
      });
      recordStart = i + (isCrLf ? 2 : 1);
      recordStartRow = currentRow + 1;
    }
    if (isCrLf) i++;
    currentRow++;
  }

  records.push({
    raw: csvContent.slice(recordStart),
    rowNumber: recordStartRow,
  });

  // Match Papa Parse's skipEmptyLines: true behavior exactly: only a parsed
  // single empty cell is omitted. Whitespace-only and delimiter-only records
  // remain data rows, while both a blank record and `""` are omitted.
  return records.flatMap(({ raw, rowNumber }) => {
    const parsed = Papa.parse<string[]>(raw, {
      header: false,
      skipEmptyLines: false,
      quoteChar: '"',
      escapeChar: '"',
    });
    const row = parsed.data[0] ?? [];
    return row.length === 0 || (row.length === 1 && row[0] === "")
      ? []
      : [rowNumber];
  });
}

/**
 * Parse CSV records while retaining the physical source line on which each
 * record starts. The lightweight line scan honors quoted and escaped quotes,
 * while Papa Parse remains responsible for producing the actual cell values.
 */
export function parseCsvRecords(csvContent: string): {
  records: CsvRecord[];
  errors: Papa.ParseError[];
} {
  const records: CsvRecord[] = [];
  const errors: Papa.ParseError[] = [];
  const sourceRows = parsedRecordStartRows(csvContent);
  let recordIndex = 0;

  Papa.parse<string[]>(csvContent, {
    header: false,
    skipEmptyLines: true,
    quoteChar: '"',
    escapeChar: '"',
    step: (result) => {
      errors.push(...result.errors);
      records.push({
        values: result.data,
        rowNumber: sourceRows[recordIndex] ?? recordIndex + 1,
      });
      recordIndex++;
    },
  });

  return { records, errors };
}

export function mapCsvItemRow(
  headers: string[],
  row: string[],
  columnMapping: Record<string, string>,
): MappedCsvItem {
  const itemData: Record<string, unknown> = {};

  headers.forEach((header, colIndex) => {
    let cellValue: unknown = row[colIndex];
    if (cellValue === undefined || cellValue === null || cellValue === "") return;

    const fieldName = columnMapping[header];
    if (!fieldName || fieldName === "_projectName") return;

    if (fieldName === "system" && String(cellValue).toLowerCase() === "entertainment") {
      cellValue = "Audio & Video";
    }
    if (fieldName === "system" && String(cellValue).toLowerCase() === "extra parts & materials") {
      cellValue = "Sundries";
    }

    if (["qtyRequired", "qtyOrdered", "qtyFromLocker"].includes(fieldName)) {
      itemData[fieldName] = parseInt(String(cellValue)) || 0;
    } else if (fieldName === "costPerUnit" || fieldName === "discount") {
      itemData[fieldName] = String(parseFloat(String(cellValue).replace(/[$,%]/g, "")) || 0);
    } else {
      itemData[fieldName] = String(cellValue);
    }
  });

  const tempModel = itemData._model;
  const brand = itemData.brand;
  const nameParts = [brand, tempModel].filter(
    (value) => value !== undefined && String(value).trim().length > 0,
  );
  if (nameParts.length > 0) {
    itemData.itemName = nameParts.join(" ");
  }
  delete itemData._model;

  const itemName = String(itemData.itemName ?? "").trim();
  return {
    itemData,
    skipReason: itemName ? null : "No item name, brand, or model",
  };
}