/**
 * W1 — enfa-inbound-router    (v2, corrected against enfa_marketplace @ 27d29a8)
 *
 * The ONLY workflow with a WhatsApp message trigger on the operator number.
 * Kapso allows one message trigger per number, and customers and carriers arrive
 * on the same number — so inbound is split by WHO IS CALLING, not by trigger.
 *
 * start → seed_vars → identify_contact → route_role → { customer | carrier | unknown }
 *
 * v2 changes:
 *   · identify_contact keys on the Contact Phone of a Contact linked to the Customer/Supplier (digits only; custom_whatsapp fallback)
 *   · crear_viaje → cotizar_y_crear_viaje (Cotizacion Flete is the pricing engine)
 *   · buscar_ruta RETIRED — origen/destino are free-text Data, resolved by Google Maps
 *   · registrar_cotizacion gains `vehiculo` (REQUIRED), `precio`→`tarifa`, `notas`→`observaciones`
 *   · mis_vehiculos added — the carrier must pick one of their own units
 *   · peso_kg in KILOGRAMS (D-016 restated 2026-12-14)
 *
 * API-SHAPE CAVEAT: the @kapso/workflows builder calls are modelled on the single
 * example in docs.kapso.ai/docs/workflows/build-locally. Run `kapso pull` on a
 * scaffold and reconcile before trusting any field name here.
 */

import { Workflow } from "@kapso/workflows";
import { CUSTOMER_AGENT_PROMPT_ES } from "../../prompts/customer-agent.es";
import { CARRIER_AGENT_PROMPT_ES } from "../../prompts/carrier-agent.es";

// provider_model_id is a UUID, not a model name. Resolve from
// GET https://api.kapso.ai/platform/v1/provider_models and pin it.
// MUST accept message_delivery_mode: "tool_only".
// Rejected for tool_only: claude-fable-5-1, claude-opus-5-5, claude-sonnet-5-5.
const MODEL = process.env.ENFA_PROVIDER_MODEL_ID!;

const ENFA = "${ENV:ENFA_BASE_URL}";
// K3: token of the dedicated API user (role "ENFA WhatsApp Bot"): ENFA_API_TOKEN = "<api_key>:<api_secret>".
// If ENFA Settings.whatsapp_secreto_firma is set, each call also needs X-ENFA-Timestamp + X-ENFA-Signature.
const AUTH = { "Authorization": "token ${ENV:ENFA_API_TOKEN}", "Content-Type": "application/json" };

const tool = (name: string, description: string, schema: object) => ({
  name,
  description,
  url: `${ENFA}/api/method/enfa_marketplace.api.whatsapp.${name}`,
  method: "POST",
  headers: AUTH,
  inputSchema: schema,
});

const CUSTOMER_TOOLS = [
  tool("cotizar_y_crear_viaje",
    "Crea una Cotizacion Flete, calcula la ruta y devuelve precio_sugerido; la cotización crea el Viaje en estado Abierto. ÚNICA fuente de precios. origen y destino son texto libre (se resuelven contra Google Maps); tipo_de_unidad es obligatorio.",
    { type: "object",
      properties: {
        origen:  { type: "string", description: "Ciudad y estado si se conoce, ej. 'Querétaro, Qro.'" },
        destino: { type: "string" },
        tipo_de_unidad: { type: "string", description: "Debe ser un Tipo de Unidad activo" },
        fecha:   { type: "string", description: "YYYY-MM-DD, fecha del viaje" },
        peso_kg: { type: "number", description: "KILOGRAMOS. 18 toneladas = 18000" },
        carga:   { type: "string", description: "Descripción libre de la carga" },
      },
      required: ["origen", "destino", "tipo_de_unidad", "fecha"] }),

  tool("listar_cotizaciones",
    "Mejores cotizaciones de un Viaje, ordenadas por precio_cliente ascendente. Devuelve nombre comercial y calificación — nunca datos de contacto del transportista.",
    { type: "object",
      properties: { viaje: { type: "string" }, limite: { type: "integer", default: 3 } },
      required: ["viaje"] }),

  tool("aceptar_cotizacion",
    "Adjudica el Viaje a una Cotizacion Transportista. Llama a CotizacionTransportista.aceptar(): marca Aceptada, rechaza las demás y pone el Viaje en Asignado; Marketplace crea la OV de seguimiento y la factura de comisión, Reseller la OC y la OV en borrador. Idempotente.",
    { type: "object",
      properties: { viaje: { type: "string" }, cotizacion: { type: "string" } },
      required: ["viaje", "cotizacion"] }),

  tool("estado_viaje",
    "Estatus de un Viaje (Borrador|Abierto|Cerrado|Asignado|En Transito|Entregado|Cancelado). Si devuelve puede_ver:false, NO reveles nada.",
    { type: "object", properties: { viaje: { type: "string" } }, required: ["viaje"] }),
];

const CARRIER_TOOLS = [
  // Vehicle is REQD on Cotizacion Transportista and validate_vehiculo checks
  // Vehicle.custom_transportista == transportista. The carrier must pick one.
  tool("mis_vehiculos",
    "Vehículos registrados a nombre de este transportista, como opciones {value,label}. Llámala ANTES de registrar una cotización. Si devuelve sin_vehiculos, el transportista no puede cotizar.",
    { type: "object", properties: {}, required: [] }),

  tool("registrar_cotizacion",
    "Registra la cotización del transportista. Requiere tarifa Y vehiculo. Solo funciona si el Viaje está en estado Abierto.",
    { type: "object",
      properties: {
        viaje:    { type: "string" },
        tarifa:   { type: "number", description: "Monto en MXN que cobra el transportista" },
        vehiculo: { type: "string", description: "Nombre del Vehicle, de mis_vehiculos. OBLIGATORIO." },
        tarifa_incluye_iva: { type: "boolean" },
        observaciones: { type: "string" },
      },
      required: ["viaje", "tarifa", "vehiculo"] }),

  tool("baja_notificaciones",
    "Da de baja al transportista de los avisos de cargas (reactivar:true lo reactiva). Llámala de inmediato cuando pida dejar de recibir avisos — no preguntes por qué.",
    { type: "object",
      properties: { motivo: { type: "string" }, reactivar: { type: "boolean", default: false } },
      required: [] }),
];

/** tool_only requires send_notification_to_user AND enter_waiting enabled. */
const BASE_TOOLS = [
  "send_notification_to_user",
  "enter_waiting",
  "complete_task",
  "save_variable",
  "get_variable",
  "get_whatsapp_context",
  "get_current_datetime",
  "handoff_to_human",
];

const wf = new Workflow({
  name: "enfa-inbound-router",
  description: "Inbound WhatsApp router: resolves customer vs carrier, then quotes or records a bid.",
});

wf.addNode("start", { type: "start" });

// The prompts interpolate {{vars.marketplace_name}}; nothing else sets it.
wf.addNode("seed_vars", {
  type: "set_variable",
  variables: { marketplace_name: "${ENV:ENFA_MARKETPLACE_NAME}" },
});

// Resolve identity BEFORE any AI runs. Keys on Contact Phone → Contact links
// on Customer and Supplier — portal.py's session auth cannot be reused here,
// WhatsApp has no logged-in user.
wf.addNode("identify_contact", {
  type: "webhook",
  url: `${ENFA}/api/method/enfa_marketplace.api.whatsapp.identify_contact`,
  method: "POST",
  headers: AUTH,
  bodyTemplate: JSON.stringify({
    phone: "{{context.phone_number}}",
    phone_number_id: "{{context.phone_number_id}}",
  }),
  saveResponseTo: "contact",
});

// Deterministic routing on a known field — must NOT be an AI decision.
wf.addNode("route_role", {
  type: "decide",
  decisionType: "function",
  functionName: "route-role",
  conditions: [
    { label: "customer", description: "El teléfono coincide con un Contacto de un Customer" },
    { label: "carrier",  description: "El teléfono coincide con un Contacto de un Supplier" },
    { label: "unknown",  description: "Teléfono no reconocido" },
  ],
});

wf.addNode("agent_cotizar", {
  type: "agent",
  systemPrompt: CUSTOMER_AGENT_PROMPT_ES,
  providerModelId: MODEL,
  temperature: 0.0,
  maxIterations: 40,
  promptCacheTtl: "1h",
  messageDeliveryMode: "tool_only",   // D-017 mechanical enforcement
  enabledDefaultTools: BASE_TOOLS,
  flowAgentWebhooks: CUSTOMER_TOOLS,
});

// Carrier reply landed here instead of resuming W2. See README "the open question".
wf.addNode("agent_bid_inbound", {
  type: "agent",
  systemPrompt: CARRIER_AGENT_PROMPT_ES,
  providerModelId: MODEL,
  temperature: 0.0,
  maxIterations: 30,
  promptCacheTtl: "1h",
  messageDeliveryMode: "tool_only",
  enabledDefaultTools: BASE_TOOLS,
  flowAgentWebhooks: CARRIER_TOOLS,
});

wf.addNode("unknown_ack", {
  type: "send_text",
  text: "¡Hola! Soy el asistente de fletes. Para cotizar necesito registrarte primero — en un momento te contacta una persona.",
});

wf.addNode("handoff", { type: "handoff", reason: "Teléfono no registrado (sin Contacto con ese número)" });

wf.addEdge("start", "seed_vars");
wf.addEdge("seed_vars", "identify_contact");
wf.addEdge("identify_contact", "route_role");
wf.addEdge("route_role", "agent_cotizar",     { label: "customer" });
wf.addEdge("route_role", "agent_bid_inbound", { label: "carrier" });
wf.addEdge("route_role", "unknown_ack",       { label: "unknown" });
wf.addEdge("unknown_ack", "handoff");

export default wf;
