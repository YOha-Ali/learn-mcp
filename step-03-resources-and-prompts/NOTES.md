Live server: https://learn-mcp-step-03.yoha.workers.dev/mcp

# Step 03: Resources and Prompts

## What I built

The Step 02 notes server, now with all three MCP primitives:

- **Tools** (unchanged): `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Resource template** `note://{id}`: every saved note can be listed (`resources/list`) and read (`resources/read`). The note text is the same text `get_note` returns.
- **Prompt** `summarize_notes` with an optional `tag` (call, meeting, email or other). Its message tells the model to use `list_notes` and `get_note`, or the attached `note://{id}` resource.
- **List-changed notification**: `create_note` and `delete_note` call `notesChanged()`, which calls the handler's `notify.resourcesChanged()`.

Storage is a new KV namespace, `learn-mcp-step-03-notes`, so Step 02's notes are untouched.

## Why the notification only reaches some clients

`notify.resourcesChanged()` publishes to the streams that clients opened with `subscriptions/listen` on this same handler. A client that never opens that stream hears nothing, and so does a client whose stream is on another Worker instance. That is fine here: a client that missed the message just calls `resources/list` again, so the data is never wrong, only refreshed later. I did not test the stream directly. My tests and live checks cover list, read, prompts and tools only, so the `listChanged` declaration itself is unchecked.

## Why MCP prompts are rarely used today, and how a skill differs

A prompt is a message template that a **person** picks, usually from a menu, and each client decides how (or whether) to show it. A skill served over MCP (step 10) is instructions that the **model** loads when the task needs them, so nobody has to find a menu entry, and it does not depend on how a client draws its menus. That is why skills work better across clients for repeatable procedures. I have not built a skill yet; this is from the step README.

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes`, `get_note` | Tool | The model decides when it needs notes. Also a path to the same data in clients that hide resources. |
| `create_note`, `delete_note` | Tool | They change data, so the model calls them on purpose and the host can show annotations. |
| `note://{id}` | Resource | Fixed data at an address that the app or user chooses to attach. |
| `summarize_notes` | Prompt | A task a person starts by picking it, with one optional argument. |

Nothing needs to move. `get_note` and `list_notes` overlap with the resource on purpose, because clients differ in showing resources.

## What I saw in Claude

- Tool: asking for the Karachi Foods notes returned the saved note.
- Resource: attaching the note and asking what it says gave back its exact text.
- Prompt: the form shows a Tag field. Leaving it empty first failed with "Failed to attach prompt", because Claude sends an empty string and my schema did not allow one. I fixed the schema to accept an empty tag as "all notes", added a test for it, and it then worked with and without `call`.

## What I saw in ChatGPT

TODO (yours): In ChatGPT, the custom connector (`YOha MCP step-03`) appears as a selectable plugin/tool in the `+` menu and successfully runs tools like `list_notes` (`Show me the Karachi Foods notes`), displaying the saved note card. However, unlike Claude, ChatGPT does not provide any UI menu to browse or attach individual MCP resources (`note://{id}`) or trigger MCP prompts (`summarize_notes`).

## Practice

TODO (yours): Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B

## Reflection

TODO (yours): 
- I learned how MCP separates Tools (model-driven actions), Resources (`note://{id}` user-attached data), and Prompts (`summarize_notes` user-triggered templates), and how `ServerNotifier` bridges stateless per-request servers with `listChanged` notifications.
- The trickiest issue was Claude sending an empty string `""` when the optional `tag` field was left blank in the prompt modal, which failed Zod enum validation until I transformed `""` into `undefined` and redeployed.
- Testing across both Claude and ChatGPT showed why keeping tools alongside resources and prompts is essential, since not all clients expose resource attachment or prompt menus in their UI.
