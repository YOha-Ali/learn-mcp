# Step 13: test the yearly report in Claude and ChatGPT

Do this after you deploy. Connect `https://learn-mcp-step-13.<your-subdomain>.workers.dev/mcp` as your custom connector, sign in as the owner of your company, and start a **new chat**.

## 1. Start and follow

```text
Start the sales report for 2025, then check its status until it is waiting for approval. Show me the report's totals and top products. Do not approve it yet.
```

Expected: a run ID, then state `awaiting_approval` with the report.

## 2. Approve

```text
I have read the report. Approve it, then check the status until it is published.
```

Expected: state `published`.

## 3. A report that cannot be approved

```text
Approve report 00000000-0000-4000-8000-000000000000 and tell me exactly what the server answers.
```

Expected: no such report run.

## Watch the run

In PowerShell, in this step's folder:

    npx cf workflows instances list --workflow-name learn-mcp-step-13-sales-report
    npx cf workflows instances get <run-id> --workflow-name learn-mcp-step-13-sales-report

## A failed step is retried

`npm test` covers this: "runs the steps, retries a failed one, takes the approval and publishes".
