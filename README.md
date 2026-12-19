# Jakarta Society Shop — Static Agentic Shopfront

A professional, dependency-free static site built for the Open Agentic Web
Challenge. It presents a small real-world catalog — one RGB keyboard and nine
watches (Poljot Signal, Casio AW80, Swiss Army, Alexandre Christie, Emporio
Armani, Guess, Seiko, Casio Marine Gear, and a vintage Metic) — to both human
visitors and software agents.

## Honesty first

Prices are **published in Indonesian Rupiah** at fair new-item market levels in Indonesia, and
every item is the seller's own stock, available in store:

- Every item carries a numeric `price` in IDR and a `price_label` such as
  `Rp85.000` in `catalog.json`.
- Every item is labelled **in stock at the store** (`stock: 1`).
- Each watch and the keyboard carry a detailed description with brand new condition notes.
- Orders created here are **DEMO simulations only**. No payment is taken, no
  real order is placed, and nothing is reserved.
- The built-in agent runs in a clearly labelled **deterministic demo mode**
  with no API key and no network calls. It routes questions exactly the way
  the agent network declares, and it quotes prices and stock only from the catalog.

## What is in this folder

| File | Purpose |
| --- | --- |
| `index.html` | Responsive, accessible human UI: statically rendered catalog cards (readable without JavaScript, refreshed live from `catalog.json` when JavaScript is on), agent chat, BYOK panel, consent modal, FAQ, runtime log, Open Graph metadata, and schema.org structured data (Store, Product offers in IDR, FAQPage) matching `catalog.json`. No external assets. |
| `agent-manifest.json` | Discovery manifest: `networks` (name / front_man / hocon), router metadata, and the peer policy. |
| `jakarta_shop.network.json` | Neuro SAN-style agent network: `metadata` plus a `tools` array. The front agent `shop_assistant` delegates to `catalog_agent` and `order_agent`; every tool carries a function description, instructions, delegated tools, and JSON Schema inputs. |
| `catalog.json` | Structured catalog (10 items) with honest `price_label` / `stock_label` fields and an `image` per item (SVG in `images/`): three items show real photos of the actual item provided by the seller (Keyboard RGB K61, Guess, and Casio Marine Gear, `image_type: "photo"`), and the other seven show clearly labelled illustrations (`image_type: "illustration"` — not a photo of the actual item). |
| `actions.json` | Site actions with declared effects: `check_stock` (read), `get_price` (read), `create_demo_order` (write, consent required). |
| `links.json` | Machine-readable index of the site's documents. |
| `sitemap.xml` / `robots.txt` / `llms.txt` | Crawler and agent discovery: sitemap with catalog anchors, robots policy, and a plain-text site summary for LLM/agent readers. |
| `runtime/agentic-runtime.js` | Original client-side runtime (see below). |
| `LICENSE` | MIT License. |

## Agent architecture

```
visitor / peer agent
        │
        ▼
 shop_assistant          (front agent — routing only)
   ├── catalog_agent ──► check_stock (read)
   │                 └─► get_price   (read)
   └── order_agent   ──► create_demo_order (write, local demo, consent required)
```

The network definition lives in `jakarta_shop.network.json`. The runtime
parses and validates it at load time: metadata, unique tool names, function
descriptions, JSON Schema inputs, instructions, delegation targets, and the
existence of the front agent. The manifest, catalog, and actions documents
are validated the same way, and any problem is surfaced in the UI and log.

## Runtime guarantees

`runtime/agentic-runtime.js` is original code written for this site. It
provides:

- **Deterministic demo agent** — keyword/intent routing that mirrors the
  declared network (`shop_assistant → catalog_agent / order_agent`), works
  with no key, and always labels itself DEMO.
- **Consent before writes** — `create_demo_order` is a write action. The
  runtime throws `ConsentRequiredError` unless consent is explicit, and the
  UI obtains that consent through a confirmation modal before executing.
- **Execution limits** — maximum agent steps and action calls per turn,
  message length cap, demo quantity cap (1–5), and a BYOK request timeout.
- **Observable log** — every turn, action, consent request, and BYOK event is
  logged in the page, with secret redaction applied to all log details.
- **Optional BYOK** — bring your own key for any OpenAI-compatible
  `/chat/completions` endpoint. The key is stored **only in browser
  localStorage**, sent **only** to the endpoint you configure, **never sent
  to peers** (peer payloads are secret-stripped by construction), and
  **never written to logs**. Clear it any time from the BYOK panel.

## Peer policy (summary)

Peers may discover the site, read the public catalog, and invoke the read
actions (`check_stock`, `get_price`). Peers may not invoke write actions:
demo orders are local simulations that require explicit consent from the
local user. BYOK keys and user messages are never shared with peers. The
authoritative policy is in `agent-manifest.json` under `peer_policy`.

## Run it locally

Any static file server works. From this folder:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000/>. Opening `index.html` via `file://` will
not work because the page fetches its JSON documents.

## Verify it

- Validate every JSON document parses (for example with `python3 -m json.tool`).
- Serve the folder and confirm each file returns HTTP 200.
- The runtime is also loadable in Node (`require("./runtime/agentic-runtime.js")`)
  so its validation, demo routing, consent enforcement, redaction, and peer
  payload rules can be unit-tested without a browser.

## Limitations

- This is a static site: there is no backend, no accounts, no payments, and
  no real inventory. Demo receipts are kept only in the visitor's browser.
- BYOK quality depends entirely on the endpoint and model the visitor
  configures; demo mode remains the honest, offline default.
- Catalog descriptions intentionally avoid unverified specifics (exact
  references, condition, accessories) — those are for the seller to confirm.

## License

MIT — see [LICENSE](LICENSE).
