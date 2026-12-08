# A bad tool design next to a good one

This compares `handle` in `src/bad-design.ts` (deliberately bad, never registered on the server) with `create_note` in `src/server.ts` (the real one). Both save a note to the same KV namespace.

The model only sees a tool's name, its description and its input schema. It cannot read the code. So those three things, plus the annotations and the reply, decide whether it picks the right tool and fills it in correctly.

| | Bad: `handle` | Good: `create_note` |
| --- | --- | --- |
| Name | Says nothing about what it does | A verb and a noun: save a note |
| Description | None | Says what it does, when to use it ("remember, record or log something about a customer"), and that it never changes an existing note |
| Inputs | `a`, `b`, `c`: no meaning, no limits, `c` accepts anything | `account`, `text`, `type`: each described, with length limits and a fixed list for `type` |
| Annotations | None, so a host cannot tell it writes data | `readOnlyHint: false`, `destructiveHint: false`, so the host knows it saves but never deletes |
| Reply | The text "done" | A summary with the new note's id, plus structured content the next call can use |

## Why the good one is called correctly more often

- **Choosing the tool.** When a user says "remember that Ali wants a price list on Friday", the model matches those words against tool names and descriptions. `create_note` shares words with the request. `handle` shares none, so the model has nothing to match on, and with several tools around it may pick a different one or skip tools altogether.
- **Filling in the inputs.** With `a`, `b` and `c` the model has to guess which text goes where. With `account` and `text`, each described, it can only put the customer in one and the message in the other. The fixed list for `type` stops it inventing values.
- **Staying safe.** Without annotations a host cannot tell that `handle` only writes, so it cannot decide whether to ask first.
- **What happens next.** "done" gives the model no id, so it cannot read or delete the note afterwards without searching. `create_note` returns the id.

## What this does not prove

This is reasoning, not a measurement: the bad tool was never run against a model. The real check is in `NOTES.md`: five prompts that name no tool, tried in Claude and ChatGPT, to see whether the good tools are picked each time.
