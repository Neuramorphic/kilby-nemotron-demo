# Kilby Docs Agent

An assistant for [Kilby](https://onkilby.com)'s documentation, running as a Kilby web service and powered by three NVIDIA Nemotron models through NVIDIA's API:

- **Retrieval:** `nvidia/nemotron-3.5-embed-1b` embeds the documentation ([llms-full.txt](https://onkilby.com/llms-full.txt)) at start, and each question.
- **Answer:** `nvidia/nemotron-3.5-lightning-30b-a3b` answers from the closest passages, citing them.
- **Safety:** `nvidia/llama-3.1-nemotron-safety-guard-8b-v3` checks each question first.

No dependencies: Node 20's own HTTP server and `fetch`.

## Run it

```
NVIDIA_API_KEY=nvapi-... npm start
```

On Kilby: deploy this repository as a web service and set `NVIDIA_API_KEY` as a variable. The models can be changed with `CHAT_MODEL`, `EMBED_MODEL` and `SAFETY_MODEL`, and `NVIDIA_API_BASE` points it at a self-hosted NVIDIA NIM instead of NVIDIA's API.

## License

MIT
