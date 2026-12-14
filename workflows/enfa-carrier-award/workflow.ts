/**
 * W3 — enfa-carrier-award    (v2 — PURE NOTIFICATION, per Victoria 2026-12-14)
 *
 * Confirm/decline is DROPPED. The bid is the commitment: a carrier who submitted
 * a Cotizacion Transportista already offered to haul at that tarifa, and
 * CAMPOS_BLOQUEADOS freezes an accepted quote precisely because it is binding.
 * `aceptar()` goes Abierto/Cerrado → Asignado AND creates a draft PO + SO in the
 * same call, so there is no clean state to park an "awaiting confirmation" in and
 * no clean undo. `confirmar_adjudicacion` and `rechazar_adjudicacion` are retired.
 *
 * API-triggered, WINNING carrier only:
 *   POST https://api.kapso.ai/platform/v1/workflows/{W3}/executions
 *   { "workflow_execution": { "phone_number": "+52...", "phone_number_id": "...",
 *       "variables": { viaje, cotizacion, tarifa, origen, destino, fecha, vehiculo } } }
 *
 * ⚠ LOSING CARRIERS GET NO EXECUTION.
 * A rejection is one-way. One execution per loser burns the 5 req/s burst budget
 * (29 wasted on a 30-carrier Viaje). Send `enfa_cotizacion_no_adjudicada`
 * directly from the same queued job, with the same backoff.
 *
 * THE 24-HOUR WINDOW, and why there is still one wait node:
 * The award arrives as a template (the carrier is out of window). Pickup details
 * — address, time, contact, phone — live on Carta Porte and are too long and too
 * volatile to pass as template parameters, and a template carrying a phone number
 * needs Meta re-approval every time the format changes. So the template offers a
 * "Ver datos de carga" quick reply. The tap is an inbound message, which opens the
 * 24h window, and the details then go out as free text.
 *
 * That tap is NOT a confirm/decline gate: it is never refused, never times out
 * into an escalation, and the award stands whether or not they tap it.
 */

import { Workflow } from "@kapso/workflows";

const ENFA = "${ENV:ENFA_BASE_URL}";
// K3: token of the dedicated API user (role "ENFA WhatsApp Bot"): ENFA_API_TOKEN = "<api_key>:<api_secret>".
// If ENFA Settings.whatsapp_secreto_firma is set, each call also needs X-ENFA-Timestamp + X-ENFA-Signature.
const AUTH = { "Authorization": "token ${ENV:ENFA_API_TOKEN}", "Content-Type": "application/json" };

const wf = new Workflow({
  name: "enfa-carrier-award",
  description: "Notifies the winning carrier and delivers pickup details on request.",
});

wf.addNode("start", { type: "start" });

// Param order must match enfa_adjudicacion in templates/meta-templates.json.
wf.addNode("avisar", {
  type: "send_template",
  templateName: "enfa_adjudicacion",
  languageCode: "es_MX",
  bodyParameters: [
    "{{vars.origen}}",
    "{{vars.destino}}",
    "{{vars.tarifa}}",
    "{{vars.fecha}}",
    "{{vars.vehiculo}}",
  ],
});

// They tapped "Ver datos de carga" (or replied anything) → window is open.
wf.addNode("esperar_tap", {
  type: "wait_for_response",
  timeoutSeconds: 86400,
});

// Carta Porte holds carga_domicilio / carga_ciudad / carga_fecha / carga_hora /
// carga_contacto / carga_telefono and the descarga_* set. It may not exist yet at
// award time — the endpoint says so rather than inventing details.
wf.addNode("datos_carga", {
  type: "webhook",
  url: `${ENFA}/api/method/enfa_marketplace.api.whatsapp.datos_carga`,
  method: "POST",
  headers: AUTH,
  bodyTemplate: JSON.stringify({
    viaje: "{{vars.viaje}}",
    cotizacion: "{{vars.cotizacion}}",
    phone: "{{context.phone_number}}",
  }),
  saveResponseTo: "carga",
});

// Plain send_text, no agent. There is nothing to decide here — the endpoint
// returns a preformatted block and an agent would only risk paraphrasing an
// address. Keeping it dumb is the point.
wf.addNode("enviar_datos", {
  type: "send_text",
  text: "{{vars.carga.mensaje}}",
});

// No reply within the window. The award stands; nothing to chase.
wf.addNode("sin_tap", {
  type: "emit_event",
  eventName: "carrier_award_details_not_requested",
  payload: { viaje: "{{vars.viaje}}", cotizacion: "{{vars.cotizacion}}" },
});

wf.addEdge("start", "avisar");
wf.addEdge("avisar", "esperar_tap");
wf.addEdge("esperar_tap", "datos_carga", { label: "response" });
wf.addEdge("esperar_tap", "sin_tap",     { label: "timeout" });
wf.addEdge("datos_carga", "enviar_datos");

export default wf;

/* ───────────────────────────────────────────────────────────────────────────
 * CONTRACT — enfa_marketplace.api.whatsapp.datos_carga
 *
 * Replaces the retired confirmar_adjudicacion / rechazar_adjudicacion.
 *
 * in : { viaje, cotizacion, phone }
 *
 * out (Carta Porte exists):
 *   { "existe": true,
 *     "mensaje": "📍 CARGA\nAv. Industrial 450, Bodega 7\nQuerétaro, Qro.\n
 *                 20/12/2026 · 07:00\nContacto: Luis Márquez · 442 123 4567\n\n
 *                 📍 DESCARGA\n…" }
 *
 * out (no Carta Porte yet):
 *   { "existe": false,
 *     "mensaje": "Todavía estamos preparando los datos de carga de VIA-2026-00042.
 *                 Te los mandamos antes de la fecha de carga." }
 *
 * err: { "error": "no_autorizado" }   ← phone is not the awarded carrier
 *
 * AUTHORIZE SERVER-SIDE. The phone must resolve (via custom_whatsapp) to the
 * Supplier on Viaje.transportista. Never let the workflow decide who may see a
 * pickup address and a contact's mobile number.
 *
 * `mensaje` is preformatted by the server on purpose: addresses and phone numbers
 * must not pass through a language model that might normalise them.
 * ─────────────────────────────────────────────────────────────────────────── */
