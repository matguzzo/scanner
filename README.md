# Scanner

Pay less, buy fair. Scanner is a small web app: scan a product's barcode, or type a brand, and see the latest reported price for the product next to a sourced record of the company that owns the brand.

Status: experimental. Company records are written by an AI model with web search and are not reviewed by a person.

## How it works

**Product.** The barcode is looked up in [Open Food Facts](https://world.openfoodfacts.org) for the product's name, brand and image.

**Price.** Prices come from [Open Prices](https://prices.openfoodfacts.org), where people report what they paid. The app shows the latest price, or the closest one if the viewer shares their location, and the typical range over the past 12 months. These are past observations, not live shelf prices.

**Company record.** The brand is matched to the company that owns it. A model with web search then looks for documented evidence about that company in six areas:

1. Conflict and occupation
2. Political influence
3. Materials and supply chain
4. Labour and fair pay
5. Surveillance and data
6. Nature and climate

Each piece of evidence is labelled by status (finding, proceeding, allegation, positive, context) and by source tier: A for courts, regulators and official lists; B for UN reports, named investigations and benchmarks; C for company disclosures and news. Evidence is kept only if its source is a page the search returned or a page the server can open. Everything else is dropped.

**Levels.** Each area's level comes from fixed rules in `lib/levels.js`, not from the model:

| Level | Rule |
|---|---|
| High concern | An official finding (tier A) of harm that is still ongoing |
| Concern | An official finding that is historical or limited, or adverse evidence from a tier B source |
| Some concern | Other adverse evidence, such as open cases or tier C reports |
| No concerns found | The area was searched and nothing adverse turned up |
| Not enough evidence | Too little reliable evidence to say anything |

An allegation alone never reaches High concern. A company's overall answer is the strongest level found in any of the six areas.

Records are stored per company and reused for 30 days. The full research prompt is served by the app at `/api/prompt`.

## Running it

Requires Node 22.13 or later. There are no npm dependencies.

```
cp .env.example .env      # set PREVIEW_PASSWORD at least
npm start                 # http://localhost:8080
```

Offline demo with made-up data, password `demo`:

```
npm run dev               # http://localhost:8099
```

Tests: `npm test`

## Configuration

Settings are environment variables. Docker Compose reads them from `.env`.

| Variable | Purpose |
|---|---|
| `PREVIEW_PASSWORD` | Required. Password for the whole site; the server refuses to start without one. |
| `CONTACT_EMAIL` | Address behind "Report an error". |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Key for the research model; set one. OpenAI also needs `OPENAI_MODEL`. |
| `LLM_PROVIDER` | `gemini`, `anthropic`, `openai` or `mock`. Detected from the key when unset; `mock` runs without a model. |
| `GEMINI_MODEL`, `ANTHROPIC_MODEL` | Override the default model. |
| `MAX_RESEARCH_PER_DAY` | Daily cap on research runs. Default 40. |
| `RESEARCH_TTL_DAYS` | Days a stored record is reused. Default 30. |
| `OFF_USER_AGENT` | User-Agent sent to Open Food Facts and Open Prices. Include a contact. |
| `PORT`, `DATA_DIR` | Listening port and SQLite folder. Docker: 8080 and `/data`. |
| `SCANNER_PORT` | Host port used by Docker Compose. Default 8080. |
| `ALLOW_OPEN` | `1` skips the password. Local development only. |

## Self-hosting with Docker

```
docker compose up -d --build
```

The app listens on `127.0.0.1:8080` only. Put a reverse proxy with HTTPS in front of it; `deploy/Caddyfile.example` shows Caddy. The app needs the `X-Forwarded-Proto` and `X-Forwarded-For` headers, which Caddy sets itself. Data lives in the `scanner-data` volume. Health check: `GET /healthz`.

The container runs read-only on its own network, with no extra privileges and capped memory and processes.

`deploy/` also holds an optional pull-based updater: a script and a systemd timer that check the git remote every two minutes and rebuild when the branch has moved. Run it as an unprivileged user in the `docker` group, with a read-only deploy key. Anyone who can push to that branch controls what the server runs.

## Installing on a phone

Scanner is an installable web app. Chrome on Android and desktop offers "Install app"; on iPhone, use Share, then Add to Home Screen. The service worker caches only the app's own files, so the app opens offline. Prices, research and sign-in always go to the server.

## Privacy

- Location is used in the browser to pick the closest price. It is never sent to the server.
- The research model receives only the brand name, a possible owner and the date.
- The only cookie is the session (30 days). Language and theme choices stay in the browser.
- No analytics, ads or third-party scripts. Product images load from images.openfoodfacts.org.
- Pages are marked `noindex`.

## Data and credits

Product data: Open Food Facts contributors. Prices: Open Prices contributors. Both under the [Open Database License](https://opendatacommons.org/licenses/odbl/). Font: Inter, SIL Open Font License. Barcode reading: html5-qrcode, Apache 2.0.

## Licence

Copyright © 2026 Mateus Guzzo. Scanner is free software under the GNU Affero General Public License v3.0 or later; see `LICENSE`. Anyone who runs a modified version for others over a network must offer them its source code. Bundled third-party files keep their own licences, listed in `public/fonts/NOTICE.txt` and `public/vendor/NOTICE.txt`.
