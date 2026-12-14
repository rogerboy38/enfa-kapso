/**
 * W2 — enfa-carrier-bid    (v2, corrected against enfa_marketplace @ 27d29a8)
 *
 * API-triggered. enfa_marketplace starts ONE execution per invited carrier when
 * a Viaje transitions into "Abierto":
 *
 *   POST https://api.kapso.ai/platform/v1/workflows/{W2}/executions
 *   X-API-Key: <project key>
 *   { "workflow_execution": { "phone_number": "+52...", "phone_number_id": "...",
 *       "variables": { viaje, origen, destino, distancia_km, tipo_de_unidad,
 *                      carga, peso_kg, fecha, fecha_limite_cotizacion,
 *                      segundos_para_cierre, transportista } } }
 *   → 202 { "data": { "id": "<uuid>", ... } }   ← persist as kapso_execution_id
 *
 * Viaje is NOT submittable, so there is no on_submit. The fan-out hangs off
 * Viaje.on_update detecting the transition into "Abierto", as a QUEUED job with
 * backoff: Kapso's burst limit is 5 req/s on free & legacy, 15 pro, 30 enterprise.
 * 429 carries Retry-After: 1.
 *
 * The fan-out MUST filter out Suppliers with whatsapp_opt_out = 1.
 *
 * The carrier is almost always OUTSIDE the 24h WhatsApp window, so the invitation
 * must be an approved Meta template — templates/meta-templates.json.
 */

import { Workflow } from "@kapso/workflows";
import { CARRIER_AGENT_PROMPT_ES } from "../../prompts/carrier-agent.es";

const MODEL = process.env.ENFA_PROVIDER_MODEL_ID!;
const ENFA = "${ENV:ENFA_BASE_URL}";
// K3: token of the dedicated API user (role "ENFA WhatsApp Bot"): ENFA_API_TOKEN = "<api_key>:<api_secret>".
// If ENFA Settings.whatsapp_secreto_firma is set, each call also needs X-ENFA-Timestamp + X-ENFA-Signature.
const AUTH = { "Authorization": "token ${ENV:ENFA_API_TOKEN}", "Content-Type": "application/json" };

const api = (name: string, description: string, schema: object) => ({
  name,
  description,
  url: `${ENFA}/api/method/enfa_marketplace.api.whatsapp.${name}`,
  method: "POST",
  headers: AUTH,
  inputSchema: schema,
});

const wf = new Workflow({
  name: "enfa-carrier-bid",
  description: "Invites one carrier to bid on a Viaje and records tarifa + vehiculo.",
});

wf.addNode("start", { type: "start" });

wf.addNode("seed_vars", {
  type: "set_variable",
  variables: { marketplace_name: "${ENV:ENFA_MARKETPLACE_NAME}" },
});

// Out-of-window → template, not free text.
// Param order must match enfa_nueva_carga in templates/meta-templates.json.
wf.addNode("invitar", {
  type: "send_template",
  templateName: "enfa_nueva_carga",
  languageCode: "es_MX",
  bodyParameters: [
    "{{vars.origen}}",
    "{{vars.destino}}",
    "{{vars.distancia_km}}",
    "{{vars.tipo_de_unidad}}",
    "{{vars.carga}}",
    "{{vars.fecha}}",
    "{{vars.fecha_limite_cotizacion}}",
  ],
});

wf.addNode("esperar_respuesta", {
  type: "wait_for_response",
  // Stop waiting at the bid deadline: enfa_marketplace sends segundos_para_cierre
  // (Viaje.fecha_limite_cotizacion - now). 86400 only if the builder needs a literal.
  timeoutSeconds: "{{vars.segundos_para_cierre}}",
});

// One agent handles price, vehicle choice, "no disponible" and the opt-out.
wf.addNode("agent_bid", {
  type: "agent",
  systemPrompt: CARRIER_AGENT_PROMPT_ES,
  providerModelId: MODEL,
  temperature: 0.0,
  maxIterations: 30,
  promptCacheTtl: "1h",
  messageDeliveryMode: "tool_only",
  enabledDefaultTools: [
    "send_notification_to_user",
    "enter_waiting",
    "complete_task",
    "save_variable",
    "get_variable",
    "get_whatsapp_context",
    "get_current_datetime",
    "handoff_to_human",
  ],
  flowAgentWebhooks: [
    api("mis_vehiculos",
      "Vehículos registrados a nombre de este transportista, como {value,label}. OBLIGATORIO antes de registrar: Cotizacion Transportista exige un Vehicle propio. sin_vehiculos = no puede cotizar.",
      { type: "object", properties: {}, required: [] }),

    api("registrar_cotizacion",
      "Registra la cotización. Requiere tarifa Y vehiculo. Solo si el Viaje está Abierto.",
      { type: "object",
        properties: {
          viaje:    { type: "string", description: "El Viaje de esta invitación: {{vars.viaje}}" },
          tarifa:   { type: "number", description: "Monto en MXN que cobra el transportista" },
          vehiculo: { type: "string", description: "Nombre del Vehicle, de mis_vehiculos. OBLIGATORIO." },
          tarifa_incluye_iva: { type: "boolean" },
          observaciones: { type: "string" },
        },
        required: ["viaje", "tarifa", "vehiculo"] }),

    api("baja_notificaciones",
      "Da de baja al transportista de los avisos de cargas (reactivar:true lo reactiva). Honra la promesa del pie de la plantilla.",
      { type: "object",
        properties: { motivo: { type: "string" }, reactivar: { type: "boolean", default: false } },
        required: [] }),
  ],
});

// Deadline passed with no reply. Nothing to say — the carrier is out of window
// and a second template to a silent carrier is spam.
wf.addNode("sin_respuesta", {
  type: "emit_event",
  eventName: "carrier_bid_no_response",
  payload: { viaje: "{{vars.viaje}}", transportista: "{{vars.transportista}}" },
});

wf.addEdge("start", "seed_vars");
wf.addEdge("seed_vars", "invitar");
wf.addEdge("invitar", "esperar_respuesta");
wf.addEdge("esperar_respuesta", "agent_bid",     { label: "response" });
wf.addEdge("esperar_respuesta", "sin_respuesta", { label: "timeout" });

export default wf;
