// Reading the CSV a user pastes (step 12). Only the SHAPE is checked here: the
// header and the size. The values in each row are checked by the queue consumer,
// which records a reason for every row it refuses.

export const MAX_CSV_BYTES = 50_000;
export const MAX_ROWS = 500;
export const COLUMNS = ["customer_email", "product_name", "quantity", "order_date", "ship_city"] as const;
const REQUIRED = ["customer_email", "product_name", "quantity"] as const;

// One data line: its number (the first line under the header is 1) and its
// values in COLUMNS order. `bad` marks a line that could not be read.
export type CsvRow = { n: number; v: string[]; bad?: boolean };

// Splits CSV text into lines of cells. A cell in "quotes" may hold commas,
// line breaks and doubled quotes. Null means a quote was never closed.
function cells(text: string): string[][] | null {
  const lines: string[][] = [];
  let line: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (c === ",") {
      line.push(cell);
      cell = "";
    } else if (c === "\n") {
      line.push(cell);
      lines.push(line);
      line = [];
      cell = "";
    } else if (c !== "\r") cell += c;
  }
  if (quoted) return null;
  line.push(cell);
  lines.push(line);
  // blank lines are not rows
  return lines.filter((l) => l.some((v) => v.trim() !== ""));
}

export function parseCsv(text: string): { error: string } | { rows: CsvRow[] } {
  if (new TextEncoder().encode(text).length > MAX_CSV_BYTES) {
    return { error: `The CSV is too large. The limit is ${MAX_CSV_BYTES} bytes and ${MAX_ROWS} rows: split the file and import the parts.` };
  }
  const lines = cells(text.replace(/^\uFEFF/, ""));
  if (lines === null) return { error: 'A quoted value is never closed. Check the " characters in the CSV.' };
  if (lines.length === 0) return { error: "The CSV is empty." };

  const header = lines[0].map((h) => h.trim().toLowerCase());
  const known: readonly string[] = COLUMNS;
  if (!header.every((h) => known.includes(h)) || new Set(header).size !== header.length || !REQUIRED.every((r) => header.includes(r))) {
    return {
      error: `The first line must be the header. It needs ${REQUIRED.join(", ")}, may also have order_date and ship_city, and nothing else.`,
    };
  }
  const data = lines.slice(1);
  if (data.length === 0) return { error: "The CSV has a header but no rows." };
  if (data.length > MAX_ROWS) return { error: `The CSV has ${data.length} rows. The limit is ${MAX_ROWS}: split the file and import the parts.` };

  const rows = data.map((line, i): CsvRow => {
    if (line.length !== header.length) return { n: i + 1, v: [], bad: true };
    return { n: i + 1, v: COLUMNS.map((c) => (header.includes(c) ? line[header.indexOf(c)].trim() : "")) };
  });
  return { rows };
}
