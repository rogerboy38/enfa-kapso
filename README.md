# `enfa-kapso` — Kapso workflow project

Three workflows, two Spanish system prompts, one routing function, three Meta templates.
Authored for review without a bench, per Victoria's 2026-12-14 approval of D-013 / D-018 / D-019.

```
enfa-kapso/
├── kapso.yaml
├── package.json            scripts: build · check · dry-run · deploy
├── tsconfig.json
├── .gitignore              NB: .kapso/remote-map.json must be COMMITTED
├── workflows/
│   ├── enfa-inbound-router/workflow.ts     W1 — the only WhatsApp message trigger
│   ├── enfa-carrier-bid/workflow.ts        W2 — API-triggered, one per invited carrier
│   └── enfa-carrier-award/workflow.ts      W3 — API-triggered, winner only
├── prompts/
│   ├── customer-agent.es.ts
│   └── carrier-agent.es.ts
├── functions/route-role/index.js
└── templates/meta-templates.json
```

## Changelog

**2026-12-14 (third pass — v2, corrected against the real repo)**

Read `rogerboy38/enfa_marketplace` at `27d29a8` (tag `v0.3.0-phase3-portals`). See
`HANDOFF_CORRECTIONS_V2.md` for the full audit. Applied here:

| Change | Detail |
|---|---|
| Field names | `cliente`, `fecha`, `tipo_de_unidad`, `tarifa`, `observaciones`, `peso_kg`, `VIA-.YYYY.-.#####` |
| `crear_viaje` → **`cotizar_y_crear_viaje`** | `Cotizacion Flete` is the pricing engine and *it* creates the `Viaje`. `precio_estimado` does not exist — the number is `precio_sugerido`. |
| **`buscar_ruta` retired** | `origen`/`destino` are free-text `Data`. No closed-world geography; Google Maps resolves them. The customer prompt now asks openly instead of offering city options. |
| **`mis_vehiculos` added** | `vehiculo` is REQD on `Cotizacion Transportista` and validated against `Vehicle.custom_transportista`. One vehicle → pick it silently; none → cannot bid. |
| **W3 cut to a notification** | Confirm/decline dropped — the bid is the commitment. `confirmar_adjudicacion` and `rechazar_adjudicacion` retired. No agent node in W3 at all. |
| **`datos_carga` added** | Pickup details come from `Carta Porte`, server-preformatted, sent as plain `send_text`. Addresses and phone numbers must not pass through a model. |
| Weight | `peso_kg` in **kilograms** (D-016 restated). The agent talks tonnes to people and sends kilograms to the API. |
| Statuses | Real values everywhere, including the new `Cerrado`. |
| Templates | `enfa_nueva_carga` now 7 params (was 6), `enfa_adjudicacion` 5 (was 4) with buttons changed. **Resubmit if v1 already went in.** |

**2026-12-14 (second pass)** — D-020 approved. Three fixes:

1. **Closed the opt-out hole.** `enfa_nueva_carga`'s footer promises "Responde NO para
   dejar de recibir cargas" and nothing could honour it. Added the `baja_notificaciones`
   tool to W1's carrier branch and to W2, plus an explicit branch in the carrier prompt —
   including disambiguation, because a bare "no" after the template is an opt-out but
   "no, mejor 27 mil" is a price. **This is a number-survival issue, not politeness:** an
   unhonoured opt-out gets the number reported and Meta drops its quality rating, which
   silently degrades template delivery for every carrier.
2. **Fixed `marketplace_name`.** All three prompts interpolate
   `{{vars.marketplace_name}}` and nothing set it — the agents would have introduced
   themselves as the assistant of nothing. Added a `set_variable` node seeding it from
   `${ENV:ENFA_MARKETPLACE_NAME}` at the head of each workflow.
3. **Made the project buildable** — `package.json`, `tsconfig.json`, `.gitignore`.

## Build and push

```bash
npm init -y
npm install -g @kapso/cli
npm install --save-dev @kapso/workflows
kapso login
kapso link --project <project-id>
kapso pull                      # ← DO THIS FIRST, see "API-shape caveat"
kapso build
kapso push --dry-run
kapso push
```

Commit `.kapso/remote-map.json`. `kapso pull` refuses to overwrite dirty remote-owned files;
`kapso push` checks last-pulled versions to prevent conflicts.

### Environment variables

Referenced as `${ENV:NAME}` inside node configs (project or workflow scope, separate dev/prod values):

| Name | Value |
|---|---|
| `ENFA_BASE_URL` | `https://<frappe-site>` |
| `ENFA_API_KEY` | the shared key `enfa_marketplace.api.whatsapp.*` checks |
| `ENFA_MARKETPLACE_NAME` | the brand name the agents use when they introduce themselves |
| `ENFA_PHONE_NUMBER_ID` | the operator WhatsApp number W1's trigger binds to |

Plus a build-time variable for the model UUID:

| Name | Value |
|---|---|
| `ENFA_PROVIDER_MODEL_ID` | a `provider_models.id` UUID that accepts `tool_only` — see below |

## ⚠ API-shape caveat — read before reviewing the code

The `@kapso/workflows` builder calls below (`new Workflow({...})`, `addNode`, `addEdge`,
camelCase keys) are modelled on the **single example** in
[Build locally](https://docs.kapso.ai/docs/workflows/build-locally):

```js
workflow.addNode("classify", { type: "decide", decisionType: "ai",
                               providerModel: "gpt-5-mini", conditions: [...] });
workflow.addEdge("intro", "wait_reply");
```

The library's real typings are not published in the docs. **Run `kapso pull` on a scaffold
first** and reconcile these files against the generated shapes. Expect to fix:

- the constructor/export shape (`new Workflow(...)` + `export default` vs a factory)
- edge-label syntax (`addEdge(a, b, { label })` vs a third positional argument)
- `wait_for_response` timeout field name and its edge labels (`response` / `timeout`)
- `send_template` parameter field names (`bodyParameters`, `languageCode`)
- whether agent webhook tools use `inputSchema` or a snake_case equivalent

The *logic* — node graph, routing, tool boundaries, guardrails, prompts — is what I'm asking
you to review. The field names are a mechanical reconciliation against `kapso pull`.

Known mixed convention: the Platform API takes **snake_case** payload keys, the JS library
example uses **camelCase** (`bodyTemplate`, `saveResponseTo`). These files use camelCase
throughout on the assumption the library translates.

## D-014 — which model accepts `tool_only`

**I could not answer this, and the docs cannot answer it either.** Checked today:

`GET https://api.kapso.ai/platform/v1/provider_models` (note the **underscore**, not a hyphen),
header `X-API-Key`. Returns `{ "data": [ ... ] }` where each entry has:

`id` (uuid) · `name` · `provider` · `reasoning_model` · `thinking_mode` ·
`supports_custom_sampling` · `supported_reasoning_efforts` · `supported_prompt_cache_ttls` ·
`default_prompt_cache_ttl` · `api_surface`

**There is no field for `tool_only` or delivery-mode support.** The endpoint cannot tell you.
The doc page publishes no example response and no model ids, and it needs your project key,
which I don't have.

What the Agent node page does say, verbatim:

> "`tool_only` needs forced tool calls, which some Anthropic models do not accept.
> `claude-fable-5-1`, `claude-opus-5-5` and `claude-sonnet-5-5` are rejected with a
> `provider_model` validation error when the node uses `tool_only`. Use
> `auto_send_assistant_text` with those models."

So: three Anthropic models are excluded by name, there is **no positive list**, and "some
Anthropic models" implies others work without saying which. Discovery is empirical.

**Two things this changes for you:**

1. `provider_model_id` is a **UUID**, not a model name like `"claude-sonnet-5-5"`. You must
   call `provider_models` and map name → id regardless. Pin the UUID in `ENFA_PROVIDER_MODEL_ID`.
2. Your §11 check #3 becomes: pull the list, pick a model that is **not** one of the three
   named, set `tool_only`, and `kapso push --dry-run`. A `provider_model` validation error
   means try the next one. Report back which id works and I'll pin it.

Until that lands, all three workflows carry `messageDeliveryMode: "tool_only"` and **will fail
validation on push** if `ENFA_PROVIDER_MODEL_ID` points at an excluded model. That's deliberate
— per your instruction, mechanical enforcement is non-negotiable, so I'd rather the push fail
loudly than silently degrade to `auto_send_assistant_text`.

Also confirmed: `tool_only` requires both `send_notification_to_user` **and** `enter_waiting`
in `enabledDefaultTools`. All three agents enable them.

## The open question, still open

Does an inbound WhatsApp reply **resume a waiting API-started execution**, or **fire W1's
message trigger and start a new execution**?

Four pages read today — Agent node, Triggers, Start/resume via API, and the resume endpoint
spec — and **none of them say.** The closest evidence is the `enter_waiting` description
("the conversation can resume when the user sends a new message"), which is stated for an
agent waiting on its own `enter_waiting`, not for an API-started execution on a number that
also has a message trigger.

Both paths are covered in this code:

- **If inbound resumes W2** — `agent_bid` in W2 handles the reply, and `agent_bid_inbound` in
  W1 is dead code you can delete.
- **If inbound hits W1** — `identify_contact` returns `open_bid_request` with the
  `kapso_execution_id`, `route-role` sends it to `agent_bid_inbound`, and that agent records
  the bid directly. (The alternative — W1 calling `POST /workflow_executions/{id}/resume` —
  is worse: it needs a webhook node mid-flow and a 409/422 retry dance.)

Your §11 check #1 settles it. Useful endpoints found today for running that test:

- `GET /platform/v1/workflow_executions/{execution_id}` — status lookup. **Can 404 immediately
  after the 202**; retry.
- `GET /platform/v1/workflows/{workflow_id}/executions?status=waiting` — lists waiting
  executions. This is how you check whether W2 advanced or a second execution appeared.
- `resumable_execution_id` on the GET shows where input goes next in call-workflow chains;
  always resume with the **original** execution id.

## Design notes worth your review

**Routing is a Function, not an AI Decide.** Role comes back as a known string from
`identify_contact`. An AI Decide node there would bill a model call to read a field and
introduce nondeterminism into authorization. `functions/route-role` is 30 lines.

**"both" is handled.** A phone that is both a Customer and a Supplier is normal for small
Mexican 3PLs buying and selling capacity on one number. `route-role` disambiguates on
`open_bid_request` and sets `role_ambiguous: true` so you can audit how often it happens.

**Losing carriers get no workflow execution.** A rejection is one-way. One execution per loser
burns the 5 req/s burst budget — 29 wasted executions on a 30-carrier Viaje. Send
`enfa_cotizacion_no_adjudicada` directly from the same queued job.

**W3 needs two endpoints that aren't in the handoff's §6:** `confirmar_adjudicacion` and
`rechazar_adjudicacion`. Contracts are at the bottom of `enfa-carrier-award/workflow.ts`.
The important bit: **`contacto_carga` is released only by `confirmar_adjudicacion`** — the
agent has no access to the pickup contact until the carrier commits.

**D-020 — APPROVED 2026-12-14.** The customer agent owns quote, bid-selection, acceptance and
status directly; hand-off is reserved for billing, complaints, and changes to an awarded Viaje.
D-010 superseded. The customer prompt was already written this way, so no code changed — the
difference is that it is now locked rather than proposed.

Everything in these files sits inside approved decisions. Nothing here is awaiting a product call.

## Endpoints `enfa_marketplace` must expose

The full contracts are in `HANDOFF_WHATSAPP_INTEGRATION.md` §6 and in the footer of
`workflows/enfa-carrier-award/workflow.ts`. Consolidated list, with what's new since the handoff:

| Endpoint | Called by | Status |
|---|---|---|
| `identify_contact` | W1 node 2 | handoff §6.1 |
| `crear_viaje` | W1 customer agent | handoff §6.2 |
| `listar_cotizaciones` | W1 customer agent | handoff §6.4 |
| `aceptar_cotizacion` | W1 customer agent | handoff §6.5 |
| `estado_viaje` | W1 customer agent | handoff §6.6 |
| `registrar_cotizacion` | W1 carrier branch, W2 | handoff §6.3 |
| ~~`confirmar_adjudicacion`~~ | — | **RETIRED** — confirm/decline dropped 2026-12-14 |
| ~~`rechazar_adjudicacion`~~ | — | **RETIRED** — same |
| ~~`buscar_ruta`~~ | — | **RETIRED** — no closed-world geography |
| `datos_carga` | W3 | **new** — contract in W3's footer; reads `Carta Porte` |
| `mis_vehiculos` | W1 carrier branch, W2 | **new** — `vehiculo` is REQD on every bid |
| `baja_notificaciones` | W1 carrier branch, W2 | **new** — contract below |

Note `aceptar_cotizacion` is a thin phone-auth wrapper: it resolves the phone to a Customer via
its Contact Phone (custom_whatsapp fallback), checks `Viaje.cliente` ownership, then calls
`CotizacionTransportista.aceptar()` with `ignore_permissions`. **It must not reimplement the
acceptance logic** — `aceptar()` already rejects the other bids, sets `Asignado`, and creates
the PO and SO, and `Viaje.validate_asignacion` throws unless `flags.via_aceptar` is set.
`portal.aceptar_cotizacion` cannot be reused: it authenticates by website session, which
WhatsApp has none of.

### `baja_notificaciones` — new, needed for the opt-out

```json
// POST /api/method/enfa_marketplace.api.whatsapp.baja_notificaciones
{ "phone": "+5218112345678", "supplier": "SUP-0013",
  "motivo": "ya no cubro esa ruta",        // optional, free text
  "reactivar": false,
  "conversation_id": "<idempotency key>" }
```
```json
// 200
{ "supplier": "SUP-0013", "whatsapp_opt_out": true,
  "efectivo_desde": "2026-12-14T19:02:00Z" }
```

Two things this requires on the `enfa_marketplace` side, both for VM3:

1. **A `whatsapp_opt_out` check field on `Supplier`** — Victoria has flagged this as critical
   and assigned it. Correct.
2. **The fan-out job must filter on it.** Writing the field and not checking it before
   `POST /workflows/{W2}/executions` is worse than not having it: the carrier is told they
   opted out, and the invitations keep coming. Add it to the fan-out query, not just the schema.

Reactivation (`reactivar: true`) is handled because carriers do come back — the confirmation
message tells them to write `ALTA`.
