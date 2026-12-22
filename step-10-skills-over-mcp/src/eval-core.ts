// Scoring for the retrieval question set (evals/retrieval.json). Pure code,
// shared by the CI test and by npm run eval:retrieval, so both count the same way.

export type Expect = { document: string; line: number } | "abstain";
export type PolicyQuestion = { id: string; set: "standard" | "strict"; question: string; expect: Expect };
export type ProductQuestion = { id: string; kind: "meaning" | "code"; question: string; expect: string };
export type EvalFile = { questions: PolicyQuestion[]; product_questions: ProductQuestion[] };

export type Hit = { document: string; line: number };
export type Metrics = { foundInTopThree: number; abstainedCorrectly: number; productsFound: number };

// foundInTopThree: of the questions the policies answer, the share whose
// expected document and line is among the (up to three) returned passages.
// abstainedCorrectly: of the questions they do not answer, the share where
// nothing was returned.
export function scorePolicies(rows: Array<{ question: PolicyQuestion; hits: Hit[] }>) {
  const answerable = rows.filter((r) => r.question.expect !== "abstain");
  const unanswerable = rows.filter((r) => r.question.expect === "abstain");
  const found = answerable.filter((r) => {
    const want = r.question.expect as { document: string; line: number };
    return r.hits.some((h) => h.document === want.document && h.line === want.line);
  });
  const abstained = unanswerable.filter((r) => r.hits.length === 0);
  return {
    foundInTopThree: answerable.length === 0 ? 1 : found.length / answerable.length,
    abstainedCorrectly: unanswerable.length === 0 ? 1 : abstained.length / unanswerable.length,
    missed: answerable.filter((r) => !found.includes(r)).map((r) => r.question.id),
    wronglyAnswered: unanswerable.filter((r) => !abstained.includes(r)).map((r) => r.question.id),
  };
}

export function scoreProducts(rows: Array<{ question: ProductQuestion; names: string[] }>) {
  const found = rows.filter((r) => r.names.includes(r.question.expect));
  return {
    productsFound: rows.length === 0 ? 1 : found.length / rows.length,
    missed: rows.filter((r) => !found.includes(r)).map((r) => r.question.id),
  };
}

// The names of the metrics that are lower than the baseline. Empty means fine.
export function worseThan(metrics: Metrics, baseline: Metrics): string[] {
  return (Object.keys(baseline) as Array<keyof Metrics>)
    .filter((key) => metrics[key] + 1e-9 < baseline[key])
    .map((key) => `${key} is ${metrics[key].toFixed(2)}, baseline is ${baseline[key].toFixed(2)}`);
}

// Cosine similarity of two vectors, for scoring in memory without a database.
export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}
