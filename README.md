# Jakarta Society Shop — Static Agentic Shopfront

A professional, dependency-free static site built for the Open Agentic Web
Challenge. It presents a small real-world catalog — one RGB keyboard and nine
watches (Poljot Signal, Casio AW80, Swiss Army, Alexandre Christie, Emporio
Armani, Guess, Seiko, Casio Marine Gear, and a vintage Metic) — to both human
visitors and software agents.

## Honesty first

Prices are **published in Indonesian Rupiah**. Condition is labelled per item;
the seven used watches (Poljot Signal, Casio AW80, Swiss Army, Alexandre Christie, Emporio Armani, Seiko, and Metic Antik) are used (the Casio AW80 has scratches and a
replaced strap; its stock is confirmed with the seller):

- Every item carries a numeric `price` in IDR and a `price_label` such as
  `Rp85.000` in `catalog.json`.
- Items are labelled **in stock at the store**, except the Casio AW80 whose
  stock is to confirm with the seller.
- Each watch and the keyboard carry a detailed description with per-item
  condition notes (the seven used watches (Poljot Signal, Casio AW80, Swiss Army, Alexandre Christie, Emporio Armani, Seiko, and Metic Antik) are used; see above).
- **Real orders go to the seller on WhatsApp**
  (https://wa.me/628139445956). Every product card has an *Order via WhatsApp*
  button prefilled with the product name, Rupiah price, and condition, and the
  shop agent prepares the same link after explicit consent. No payment is
  taken on this site; payment and delivery are arranged between buyer and
  seller on WhatsApp.
- The built-in agent is **deterministic and zero-key** — no API key and no
  network calls. It routes questions exactly the way the agent network
  declares, and it quotes prices, condition, and stock only from the catalog.

## What is in this folder

| File | Purpose |
| --- | --- |
| `index.html` | Responsive, accessible human UI: statically rendered catalog cards (readable without JavaScript, refreshed live from `catalog.json` when JavaScript is on), agent chat, BYOK panel, consent modal, FAQ, runtime log, Open Graph metadata, and schema.org structured data (Store, Product offers in IDR, FAQPage) matching `catalog.json`. No external assets. |
| `agent-manifest.json` | Discovery manifest: `networks` (name / front_man / hocon), router metadata, and the peer policy. |
| `jakarta_shop.network.json` | Neuro SAN-style agent network: `metadata` plus a `tools` array. The front agent `shop_assistant` delegates to `catalog_agent` and `order_agent`; every tool carries a function description, instructions, delegated tools, and JSON Schema inputs. |
| `catalog.json` | Structured catalog (10 items) with honest `price_label` / `stock_label` fields and an `image` per item (SVG in `images/`): nine items show real photos of the actual item (`image_type: "photo"`), and only the Seiko Watch shows a clearly labelled illustration (`image_type: "illustration"` — not a photo of the actual item). |
| `actions.json` | Site actions with declared effects: `check_stock` (read), `get_price` (read), `prepare_whatsapp_order` (write, WhatsApp order link, consent required). |
| `links.json` | Machine-readable index of the site's documents. |
| `discovery.json` | Cross-origin peer discovery document: endpoints, CORS note, read-only peer policy (write actions are never exposed to peers), and the zero-key built-in agent note. Consistent with `agent-manifest.json` `peer_policy` and `jakarta_shop.network.json`. |
| `peer-check.html` | Live cross-origin peer check, served from a CDN origin (https://raw.githack.com/Cindyoswald17/jakarta-society-shop/main/peer-check.html): fetches `discovery.json` → manifest → catalog from the shop origin and renders live products/prices. Read-only, no key. |
| `peer-discovery.html` | Human/agent guide to discovering this shop from another origin: fetch `discovery.json` → manifest → catalog → actions; peers may invoke only read actions. |
| `verify.html` | "Verify in 2 minutes" judge checklist (shop agent, agentic files, catalog, WhatsApp ordering with consent, zero-key mode) with live checks that run the real runtime in the browser. |
| `tools/validate_agentic_site.py` | Reusable, dependency-free validator for this site's agentic documents (see below). |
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
   └── order_agent   ──► prepare_whatsapp_order (write, WhatsApp order link, consent required)
```

The network definition lives in `jakarta_shop.network.json`. The runtime
parses and validates it at load time: metadata, unique tool names, function
descriptions, JSON Schema inputs, instructions, delegation targets, and the
existence of the front agent. The manifest, catalog, and actions documents
are validated the same way, and any problem is surfaced in the UI and log.

## Runtime guarantees

`runtime/agentic-runtime.js` is original code written for this site. It
provides:

- **Zero-key deterministic built-in agent** — keyword/intent routing that mirrors
  the declared network (`shop_assistant → catalog_agent / order_agent`).
  Judges can try the shop agent with **no API key at all**: answers are
  deterministic and computed locally from `catalog.json` and `actions.json`.
  BYOK remains an optional upgrade.
- **Consent before writes** — `prepare_whatsapp_order` is a write action. The
  runtime throws `ConsentRequiredError` unless consent is explicit, and the
  UI obtains that consent through a confirmation modal before executing.
- **Execution limits** — maximum agent steps and action calls per turn,
  message length cap, order quantity cap (1–5), and a BYOK request timeout.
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
ordering is done by a human buyer with the seller on WhatsApp, and the local
`prepare_whatsapp_order` action requires explicit consent from the local
user. BYOK keys and user messages are never shared with peers. The
authoritative policy is in `agent-manifest.json` under `peer_policy`.

## Run it locally

Any static file server works. From this folder:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000/>. Opening `index.html` via `file://` will
not work because the page fetches its JSON documents.

## Verify it

Fastest path for judges: open
[verify.html](https://cindyoswald17.github.io/jakarta-society-shop/verify.html)
— a 2-minute checklist whose live panel fetches the agentic files, runs the
real runtime, proves the zero-key built-in agent is deterministic, and shows that
`prepare_whatsapp_order` refuses to execute without consent.

### Manifest validator (reusable)

`tools/validate_agentic_site.py` is a dependency-free Python 3 tool that
checks any site with this layout — reuse it on your own agentic site:

```sh
python3 tools/validate_agentic_site.py .          # human-readable report
python3 tools/validate_agentic_site.py path/to/site --json
```

It verifies: every agentic JSON document parses; manifest networks resolve
and their `front_man`/delegation targets exist; the peer policy is read-only
(no peer write actions, BYOK keys never shared, writes require local
consent); write actions require consent and exist as network leaf tools;
catalog ids/prices/stock/condition/image labelling; `links.json` and
`discovery.json` targets exist; and `index.html` JSON-LD prices match
`catalog.json`. Exit code is non-zero on any failure.

Actual result against this shop (20 Dec 2026):

```text
$ python3 tools/validate_agentic_site.py .
[PASS] agent-manifest.json is valid JSON
[PASS] catalog.json is valid JSON
[PASS] actions.json is valid JSON
[PASS] links.json is valid JSON
[PASS] discovery.json is valid JSON
[PASS] jakarta_shop.network.json front_man is a declared tool — shop_assistant
[PASS] peer policy: no peer write actions — []
[PASS] peer policy: BYOK keys never shared
[PASS] router default mode is zero-key deterministic built-in agent — local_deterministic
[PASS] write action prepare_whatsapp_order requires consent
[PASS] catalog has items — 10 items
[PASS] catalog image labelling summary — 9 real photos, 1 labelled illustration
[PASS] discovery peer policy: writes not exposed to peers — []
[PASS] index.html JSON-LD prices match catalog.json — 10 products checked
Result: 125 passed, 0 failed, 0 warnings
```

- Serve the folder and confirm each file returns HTTP 200.
- The runtime is also loadable in Node (`require("./runtime/agentic-runtime.js")`)
  so its validation, built-in routing, consent enforcement, redaction, and peer
  payload rules can be unit-tested without a browser.

## Limitations

- This is a static site: there is no backend, no accounts, and no on-site
  payments. Orders are placed with the seller on WhatsApp; payment and
  delivery are arranged there.
- BYOK quality depends entirely on the endpoint and model the visitor
  configures; the built-in agent remains the honest, offline default.
- Catalog descriptions intentionally avoid unverified specifics (exact
  references, condition, accessories) — those are for the seller to confirm.

## License

MIT — see [LICENSE](LICENSE).
