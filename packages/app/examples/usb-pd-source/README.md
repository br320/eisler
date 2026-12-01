# First project: USB-PD source

`brief.md` is the owner's first project as a brief in the owner's words: a USB-C Power Delivery source, input 8 V
up to a 6S LiPo (25.2 V), outputs 5 V / 9 V / 15 V at 3 A and 20 V at 5 A, on a board with the footprint and
mounting of a "30x30" flight controller (30.5 mm M3 hole pattern). Nothing in Eisler's code refers to this
project; the harness derives the specification, the features and the parts from the brief.

**This run has not been executed.** No model was configured on the host Eisler was built on, and a design run
needs real models. What has been proven is the machinery, with scripted agents on a different, trivial design
(`eisler demo`, see `docs/notes/app.md`). Whether frontier models can design this board with these tools is the
capability assessment the first real run is for.

## What you must configure

**With a Claude subscription there is nothing to edit**: start the server, open the web UI, go to **Models** and
"Sign in with Claude". Every role then uses the most capable Claude model the subscription lists; the same page
changes the model per role. Sections 1 and 2 below are the API-key way, which stays supported (and is the only
way to give a role a model of another vendor).

### 1. Models: one provider and model per role

Edit `<workspace>/eisler.config.json` (the workspace is `$EISLER_WORKSPACE`, default `~/eisler-data`; `eisler
serve` writes the file with `"models": "faux"` when it does not exist). Replace `"faux"` with one entry per role:

```json
{
  "models": {
    "generator":            { "provider": "anthropic", "modelId": "claude-opus-5-5", "thinkingLevel": "high" },
    "blind-critic":         { "provider": "openai",    "modelId": "gpt-5.5-pro",     "thinkingLevel": "high" },
    "design-review-critic": { "provider": "anthropic", "modelId": "claude-opus-5-5", "thinkingLevel": "high" },
    "library-verifier":     { "provider": "openai",    "modelId": "gpt-5.5-pro",     "thinkingLevel": "high" },
    "report-critic":        { "provider": "anthropic", "modelId": "claude-sonnet-5-5" }
  },
  "limits": { "stageCostUsd": 40 },
  "server": { "bind": ["127.0.0.1", "tailscale"], "port": 8080 }
}
```

- `provider` is a provider id of pi-ai 1.7.0 (`anthropic`, `openai`, `google`, `openrouter`, … — `eisler doctor`
  lists them all when it meets an unknown one). `modelId` must be an id that provider's catalog has; the ids
  above are in the catalog shipped with the pinned pi-ai, but they are an example, not a recommendation that was
  tested. This is open decision D6 in `docs/PLAN.md`: **which model plays which role is yours to decide.**
- All five roles are required. `thinkingLevel` (`off`, `low`, `medium`, `high`) and `maxTurns` are optional.
- Two things worth deciding deliberately: the blind critic and the library verifier are the independent checks
  on the generator, so giving them a different model (or vendor) than the generator makes their independence
  more than procedural; and the generator carries almost all of the cost.

### 2. API keys: in the environment, never in the config file

Each provider reads its key from the environment of the process that runs `eisler serve`:

| Provider | Variable |
|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` |
| `openai` | `OPENAI_API_KEY` |
| `google` | `GEMINI_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |

The full table is in `node_modules/@earendil-works/pi-ai/README.md`, "Environment Variables". With the systemd
service of `deploy/`, put them in the service's environment file, not in a shell profile.

### 3. The server token, when the server is reachable from other machines

`EISLER_TOKEN` (environment). Required as soon as `server.bind` lists anything but `127.0.0.1` — `"tailscale"`
included — and `serve` refuses to start without it. `eisler url` prints the links with the token.

### 4. A cost limit per stage

`limits.stageCostUsd`: when the conversations of one stage have cost this much, the stage stops and escalates to
you (retry with guidance, accept as is, or stop). There is no measured figure to base it on yet. A starting
point of 40 USD per stage bounds a ten-stage run at a few hundred dollars in the worst case; routing is the
stage most likely to reach it (it has no autorouter by design, and six review iterations). Raise it after
looking at the first run's per-stage metrics rather than before.

### 5. Network access and supplier data (open decision D3)

Unlike the demo, this run fetches real pages: `source_fetch` and `datasheet_add` retrieve datasheets and
distributor pages by URL and store them as evidence. Two limits you should know before starting:

- There is **no search tool and no distributor API key**. The agent must know or construct each URL. Prices
  and stock are accepted only with a stored page that shows them; a distributor that refuses automated requests
  shows up as a failing `parts.bom` check, not as an invented price, and the run may escalate at
  `concept-integration` for that reason. A supplier API (Nexar, DigiKey, Mouser) is a small addition to the
  parts package behind the existing `SupplierProvider` interface; none is configured today.
- The fab profile is JLCPCB's normal-priced standard capabilities (`jlcpcb-standard`, `docs/PLAN.md` D8 and §11);
  cost is estimated as JLCPCB would charge (`design.fab-cost`). Its 4-layer 1.6 mm stackup JLC04161H-7628 is in
  the profile.

## Running it

```sh
eisler doctor                       # every line must be "ok"; the "models" line names the five models
eisler serve                        # or the systemd service installed by deploy/
eisler project create --name "USB-PD source" --brief-file packages/app/examples/usb-pd-source/brief.md
eisler url                          # open the link; the run is on the project's page
```

`eisler` is `node packages/app/dist/main.js` (after `npm run build` and `npm run build:web`). `project create`
talks to the running server on the port and with the token of the same config and environment.

The run stops for you exactly once, at the gate after the concept and BOM (the Gate page: approve, or change
items and send it back). After that it returns only if a stage cannot converge.

## What to expect that the demo did not show

- The spec, the feature split, every part, every symbol and footprint are made by the models from datasheets
  they fetch. Each new library item needs an independent verification before the schematic may use it; the
  first project creates many of them, so `concept` is long.
- Mounting holes are board features, not parts: a non-BOM symbol and a footprint, verified against a stored
  drawing (the schematic brief explains the procedure to the generator).
- Intake questions never block: each has a default and comes back as an item at the gate (decision D1).
