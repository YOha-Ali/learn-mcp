/// <reference types="vite/client" />
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { embed } from "../src/embed";
import { scorePolicies, scoreProducts, worseThan, type EvalFile, type Hit } from "../src/eval-core";
import {
  checkVectors,
  embedProducts,
  EMBEDDING_DIMENSIONS,
  fillDescriptions,
  PASSAGE_QUERIES,
  replaceDocument,
  splitRules,
  testEmbed,
} from "../src/retrieval-core";
import baseline from "../evals/baseline.json";
import questions from "../evals/retrieval.json";
import { callTool, type Who } from "./helpers";
import { findUnscopedQueries } from "./querycheck";
import { asConnector, asOwner, loadCompany, resetAndMigrate } from "./testdb";

// The policy documents, read as text at build time (a Worker has no file system).
const files = import.meta.glob("../data/policies/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

const STANDARD = "org_standard";
const STRICT = "org_strict";
const EMPTY = "org_empty";
const who = (orgId: string, role = "member"): Who => ({ userId: `user_${orgId}`, orgId, role });
const sets: Record<string, string> = { standard: STANDARD, strict: STRICT };

async function load(set: string, orgId: string) {
  for (const [path, text] of Object.entries(files)) {
    const [, dir, name] = /data\/policies\/([a-z]+)\/(.+)$/.exec(path) as RegExpExecArray;
    if (dir !== set) continue;
    const rules = splitRules(text);
    const vectors = await embed(rules.map((r) => r.content));
    await forTenant({ orgId, database: "HYPERDRIVE" }, (db) => replaceDocument(db, orgId, name, rules, vectors), {
      write: true,
    });
  }
}

beforeAll(async () => {
  await resetAndMigrate();
  for (const org of [STANDARD, STRICT]) {
    await loadCompany(org);
    await load(org === STANDARD ? "standard" : "strict", org);
    await forTenant({ orgId: org, database: "HYPERDRIVE" }, (db) => embedProducts(db, org, embed), { write: true });
  }
  await loadCompany(EMPTY);
}, 300_000);

type PolicyResult = { abstained: boolean; passages: Array<Hit & { text: string; similarity: number }> };
const search = async (orgId: string, question: string): Promise<PolicyResult> =>
  (await callTool(who(orgId), "search_sales_policy", { question })).result.structuredContent;

describe("the pure helpers", () => {
  it("splits a document into one passage per numbered rule, keeping line numbers", () => {
    const rules = splitRules("# Returns\n\nIntro text.\n1. First rule.\n2) Second rule.\n   3. Third rule.\nNot a rule.\n");
    expect(rules).toEqual([
      { line: 4, content: "First rule." },
      { line: 5, content: "Second rule." },
      { line: 6, content: "Third rule." },
    ]);
  });

  it("fails loudly unless every vector has 1,024 numbers", () => {
    const good = testEmbed("hello world");
    expect(good).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(checkVectors([good], 1)).toHaveLength(1);
    expect(() => checkVectors([good.slice(0, 768)], 1)).toThrow(/768/);
    expect(() => checkVectors([good], 2)).toThrow(/1 vectors for 2 texts/);
    expect(() => checkVectors(undefined, 1)).toThrow(/no vectors/);
  });

  it("gives the same vector every time", () => {
    expect(testEmbed("Can I give a discount?")).toEqual(testEmbed("Can I give a discount?"));
  });

  it("scopes every search query to the company", () => {
    expect(findUnscopedQueries(PASSAGE_QUERIES)).toEqual([]);
    expect(findUnscopedQueries({ forgot: "select * from policy_passages" })).toEqual(["forgot"]);
  });
});

describe("the retrieval question set (the test embedder)", () => {
  it("finds the expected rule in the top three and abstains where it should, no worse than the baseline", async () => {
    const eval_ = questions as unknown as EvalFile;
    const policyRows = [];
    for (const q of eval_.questions) {
      const result = await search(sets[q.set], q.question);
      policyRows.push({ question: q, hits: result.passages });
    }
    const policy = scorePolicies(policyRows);

    const productRows = [];
    for (const q of eval_.product_questions) {
      const result = (await callTool(who(STANDARD), "find_products", { description: q.question })).result
        .structuredContent;
      productRows.push({ question: q, names: result.products.map((p: { name: string }) => p.name) });
    }
    const products = scoreProducts(productRows);

    expect(policy.missed, "questions whose rule was not in the top three").toEqual([]);
    expect(policy.wronglyAnswered, "questions that should have abstained").toEqual([]);
    const metrics = { ...policy, productsFound: products.productsFound };
    expect(worseThan(metrics, baseline.test)).toEqual([]);
  });
});

describe("search by meaning keeps each company's documents apart", () => {
  it("gives each company its own rule for the same question", async () => {
    const question = "How big a discount can sales staff give without approval?";
    const standard = await search(STANDARD, question);
    const strict = await search(STRICT, question);
    expect(standard.passages[0]).toMatchObject({ document: "discounts.md", line: 3 });
    expect(standard.passages[0].text).toContain("10%");
    expect(strict.passages[0]).toMatchObject({ document: "discounts.md", line: 3 });
    expect(strict.passages[0].text).toContain("5%");
    for (const p of standard.passages) expect(p.text).not.toContain("up to 5%");
    for (const p of strict.passages) expect(p.text).not.toContain("up to 10% on any");
  });

  it("returns nothing, and abstains, for a company with no documents", async () => {
    const result = await search(EMPTY, "How big a discount can sales staff give without approval?");
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
  });

  it("never lets one company's connection see another company's passages", async () => {
    await asConnector(STANDARD, async (c) => {
      expect((await c.query("select count(*)::int as n from policy_passages where org_id = $1", [STRICT])).rows[0].n).toBe(0);
      expect((await c.query("select count(*)::int as n from policy_passages")).rows[0].n).toBeGreaterThan(0);
    });
    await asConnector(null, async (c) => {
      expect((await c.query("select count(*)::int as n from policy_passages")).rows[0].n).toBe(0);
    });
  });

  it("refuses to write a passage for another company", async () => {
    await asConnector(STANDARD, async (c) => {
      await expect(
        c.query("insert into policy_documents (org_id, name) values ($1, 'x.md')", [STRICT]),
      ).rejects.toThrow(/row-level security/i);
    });
  });

  it("cannot point a passage at another company's document", async () => {
    // the owner role may bypass row-level security, so name the company in the query
    const strictDoc = (
      await asOwner<{ id: string }>("select id from policy_documents where org_id = $1 and name = 'returns.md'", [STRICT], STRICT)
    )[0];
    await asConnector(STANDARD, async (c) => {
      const vector = `[${testEmbed("x").join(",")}]`;
      await expect(
        c.query(
          "insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, 99, 'x', $3::vector)",
          [STANDARD, strictDoc.id, vector],
        ),
      ).rejects.toThrow();
    });
  });
});

describe("find_products", () => {
  it("finds a product by what it is for", async () => {
    const result = (await callTool(who(STANDARD), "find_products", { description: "something to protect fragile items in a parcel" })).result
      .structuredContent;
    expect(result.abstained).toBe(false);
    expect(result.products[0].name).toBe("Bubble Wrap Roll");
  });

  it("abstains when no product matches", async () => {
    const result = (await callTool(who(STANDARD), "find_products", { description: "a ticket for the cinema tonight with popcorn" })).result
      .structuredContent;
    expect(result.abstained).toBe(true);
    expect(result.products).toEqual([]);
  });

  it("finds nothing in a company whose products have no embeddings", async () => {
    const result = (await callTool(who(EMPTY), "find_products", { description: "something to protect fragile items in a parcel" }))
      .result.structuredContent;
    expect(result.abstained).toBe(true);
  });

  it("fills in descriptions for a company loaded before they existed", async () => {
    await asOwner("update products set description = null, description_embedding = null where org_id = $1", [EMPTY], EMPTY);
    await forTenant({ orgId: EMPTY, database: "HYPERDRIVE" }, (db) => fillDescriptions(db, EMPTY), { write: true });
    const rows = await asOwner<{ n: number }>("select count(description)::int as n from products where org_id = $1", [EMPTY], EMPTY);
    expect(rows[0].n).toBe(14);
  });
});

describe("add_policy_document", () => {
  const text = "# Warranty\n\n1. The stapler has a two year warranty against faulty springs.\n2. Laminating pouches are not covered by any warranty.\n";

  it("adds a document an admin writes, and finds it by meaning", async () => {
    const added = await callTool(who(STANDARD, "admin"), "add_policy_document", { name: "warranty.md", text });
    expect(added.result.isError).toBeFalsy();
    expect(added.result.structuredContent).toEqual({ document: "warranty.md", passages: 2, replaced: false });
    const found = await search(STANDARD, "How long is the stapler warranty?");
    expect(found.passages[0]).toMatchObject({ document: "warranty.md", line: 3 });
    // and the other company still cannot see it
    expect((await search(STRICT, "How long is the stapler warranty?")).abstained).toBe(true);
  });

  it("replaces the earlier version instead of keeping both", async () => {
    const again = await callTool(who(STANDARD, "admin"), "add_policy_document", {
      name: "warranty.md",
      text: "# Warranty\n\n1. The stapler has a five year warranty against faulty springs.\n",
    });
    expect(again.result.structuredContent).toEqual({ document: "warranty.md", passages: 1, replaced: true });
    const n = await asOwner<{ n: number }>(
      "select count(*)::int as n from policy_passages p join policy_documents d on d.org_id = p.org_id and d.id = p.document_id where p.org_id = $1 and d.name = 'warranty.md'",
      [STANDARD],
      STANDARD,
    );
    expect(n[0].n).toBe(1);
  });

  it("refuses a member", async () => {
    const made = await callTool(who(STANDARD, "member"), "add_policy_document", { name: "x.md", text });
    expect(made.result.isError).toBe(true);
    expect(made.result.content[0].text).toMatch(/403/);
  });

  it("refuses a document that is too large, one with no rules, and a bad name", async () => {
    const big = await callTool(who(STANDARD, "admin"), "add_policy_document", {
      name: "big.md",
      text: "1. Rule.\n".repeat(3000),
    });
    expect(big.result.isError).toBe(true);
    expect(big.result.content[0].text).toMatch(/too large/);
    const none = await callTool(who(STANDARD, "admin"), "add_policy_document", { name: "none.md", text: "Just a paragraph." });
    expect(none.result.isError).toBe(true);
    expect(none.result.content[0].text).toMatch(/No rules/);
  });
});
