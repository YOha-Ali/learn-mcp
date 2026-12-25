import { describe, expect, it } from "vitest";
import { MAX_CSV_BYTES, MAX_ROWS, parseCsv } from "../src/csv";

const HEADER = "customer_email,product_name,quantity";
const rows = (result: ReturnType<typeof parseCsv>) => ("rows" in result ? result.rows : []);
const error = (result: ReturnType<typeof parseCsv>) => ("error" in result ? result.error : "");

describe("reading the CSV", () => {
  it("numbers the lines under the header from 1 and puts values in a fixed order", () => {
    const out = rows(parseCsv("quantity,ship_city,product_name,customer_email\n2,Lahore,Pen,a@b.test\r\n\n3,,Ink,c@d.test\n"));
    expect(out).toEqual([
      { n: 1, v: ["a@b.test", "Pen", "2", "", "Lahore"] },
      { n: 2, v: ["c@d.test", "Ink", "3", "", ""] },
    ]);
  });

  it("reads quoted values with commas, quotes and a byte order mark", () => {
    const out = rows(parseCsv(`\uFEFF${HEADER}\na@b.test,"Box, ""large""",1`));
    expect(out[0].v.slice(0, 3)).toEqual(["a@b.test", 'Box, "large"', "1"]);
  });

  it("marks a line with the wrong number of values instead of refusing the file", () => {
    const out = rows(parseCsv(`${HEADER}\na@b.test,Pen\na@b.test,Pen,1`));
    expect(out.map((r) => Boolean(r.bad))).toEqual([true, false]);
  });

  it("refuses a header that is missing a column, repeats one or has an extra one", () => {
    for (const header of ["customer_email,quantity", `${HEADER},quantity`, `${HEADER},company`, `${HEADER},org_id`]) {
      expect(error(parseCsv(`${header}\na,b,c`)), header).toMatch(/header/);
    }
  });

  it("refuses an empty file, a header with no rows and an unclosed quote", () => {
    expect(error(parseCsv("\n\n"))).toMatch(/empty/);
    expect(error(parseCsv(HEADER))).toMatch(/no rows/);
    expect(error(parseCsv(`${HEADER}\na@b.test,"Pen,1`))).toMatch(/never closed/);
  });

  it("limits the number of rows and the size", () => {
    const line = "\na@b.test,Pen,1";
    expect(rows(parseCsv(HEADER + line.repeat(MAX_ROWS)))).toHaveLength(MAX_ROWS);
    expect(error(parseCsv(HEADER + line.repeat(MAX_ROWS + 1)))).toMatch(/limit is 500/);
    // counted in bytes, so letters that take several bytes cannot slip past
    expect(error(parseCsv(`${HEADER}\na@b.test,${"ü".repeat(MAX_CSV_BYTES / 2)},1`))).toMatch(/too large/);
  });
});
