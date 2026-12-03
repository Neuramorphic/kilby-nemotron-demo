# Kilby Docs Agent

An assistant that answers questions about a product from its documentation, running as a [Kilby](https://onkilby.com) web service and powered by three NVIDIA Nemotron models through NVIDIA's API. Out of the box it is Kilby's own docs agent:

- **Retrieval:** `nvidia/nemotron-3.5-embed-1b` embeds the documentation ([llms-full.txt](https://onkilby.com/llms-full.txt)) at start, and each question.
- **Answer:** `nvidia/nemotron-3.5-lightning-30b-a3b` answers from the closest passages, streamed and citing them.
- **Safety:** `nvidia/llama-3.1-nemotron-safety-guard-8b-v3` checks each question next to the answer, and a flagged question's answer is withdrawn.

No dependencies: Node 20's own HTTP server and `fetch`.

## Run it

```
NVIDIA_API_KEY=nvapi-... npm start
```

On Kilby: deploy this repository as a web service and set `NVIDIA_API_KEY` as a variable.

## Use it for your own documentation

With no other settings it answers about Kilby. Point it at your own documentation with variables:

| Variable | What it is |
|---|---|
| `NVIDIA_API_KEY` | Your NVIDIA API key (`nvapi-…`), from build.nvidia.com. Required. |
| `DOCS_URL` | One or more addresses of your documentation, separated by spaces or commas (up to 10): Markdown, plain text, an HTML page or an `llms-full.txt`. It is read once, when the service starts. |
| `SUBJECT` | What the documentation is about, as people call it: `Acme`. |
| `SUBJECT_ABOUT` | One line that says what it is: `a payments API for marketplaces`. Optional. |
| `SUGGESTIONS` | Up to four questions for the first screen, separated by `\|`. Optional. |
| `CHAT_MODEL`, `EMBED_MODEL`, `SAFETY_MODEL` | Other models of NVIDIA's API. Optional. |
| `NVIDIA_API_BASE` | Another endpoint with the same API, such as a self-hosted NVIDIA NIM. Optional. |

A question link opens the agent answering it: `/?q=How do I start?`.

## License

MIT
