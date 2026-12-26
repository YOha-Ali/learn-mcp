# Client tests (step 14)

Do this after you deploy. Connect `https://learn-mcp-step-14.<your-second-subdomain>.workers.dev/mcp` as a custom connector, sign in as the owner of your company, and start a **new chat**. Run it in Claude, then in ChatGPT.

1. **Start and watch:** "Generate the 2025 sales report." You should see progress, then the report (awaiting approval).
2. **Retrieve:** "Show the latest sales report status. Do not start a new report."
3. **Large report:** "Generate the sales report from 2024 to 2025." You should be asked to confirm, with the number of orders. Say yes.
4. **Say no:** ask for 2024 to 2025 again and decline. Nothing should be built.
5. **Cancel:** start another report and cancel it at once, if the client shows a cancel button. Note in NOTES.md if it does not.
6. **Publish:** "Approve the latest report."

For each client, write down whether it used MCP Tasks (a task indicator, a form to confirm) or the fallback (a run id and `get_report_status`).

Check the Workflow runs (run in `step-14-tasks`, so your second account is used):

    npx cf workflows instances list --workflow-name learn-mcp-step-14-sales-report
