/**
 * W1 — enfa-inbound-router (reconciled with live)
 */

import { START, Workflow } from "@kapso/workflows";
import { CUSTOMER_AGENT_PROMPT_ES } from "../../prompts/customer-agent.es";
import { CARRIER_AGENT_PROMPT_ES } from "../../prompts/carrier-agent.es";

const MODEL = process.env.ENFA_PROVIDER_MODEL_ID!;

const ENFA = "${ENV:ENFA_BASE_URL}";
const AUTH = {
  Authorization: "token ${ENV:ENFA_API_TOKEN}",
  "Content-Type": "application/json",
};

const tool = (name: string, description: string, schema: object) => ({
  name,
  description,
  url: `${ENFA}/api/method/enfa_marketplace.api.whatsapp.${name}`,
  method: "POST",
  headers: AUTH,
  inputSchema: schema,
});

const CUSTOMER_TOOLS = [
  tool(
    "cotizar_y_crear_viaje",
    "Crea una Cotizacion Flete, calcula la ruta y devuelve precio_sugerido; la cotización crea el Viaje en estado Abierto. ÚNICA fuente de precios. origen y destino son texto libre (se resuelven contra Google Maps); tipo_de_unidad es obligatorio.",
    {
      type: "object",
      properties: {
        origen: { type: "string", description: "Ciudad y estado si se conoce, ej. 'Querétaro, Qro.'" },
        destino: { type: "string" },
        tipo_de_unidad: { type: "string", description: "Debe ser un Tipo de Unidad activo" },
        fecha: { type: "string", description: "YYYY-MM-DD, fecha del viaje" },
        peso_kg: { type: "number", description: "KILOGRAMOS. 18 toneladas = 18000" },
        carga: { type: "string", description: "Descripción libre de la carga" },
      },
      required: ["origen", "destino", "tipo_de_unidad", "fecha"],
    }
  ),
];

const CARRIER_TOOLS = [];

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

const wf = new Workflow("enfa-inbound-router", {
  name: "enfa-inbound-router",
  description: "Inbound WhatsApp router: resolves customer vs carrier, then quotes or records a bid.",
});

wf.addNode(START, { position: { x: 100, y: 100 } });

wf.addNode("seed_vars", {
  type: "set_variable",
  variableName: "marketplace_name",
  variableValue: "${ENV:ENFA_MARKETPLACE_NAME}",
});

wf.addNode("identify_contact", {
  type: "webhook",
  url: `${ENFA}/api/method/enfa_marketplace.api.whatsapp.identify_contact`,
  method: "POST",
  headers: AUTH,
  bodyTemplate: {
    phone: "{{context.contact.wa_id}}",
    phone_number_id: "{{system.whatsapp_config.phone_number_id}}",
  },
  saveResponseTo: "contact",
});

wf.addNode("route_role", {
  type: "decide",
  decisionType: "function",
  functionSlug: "route-role",
  conditions: [
    { label: "customer", description: "custom_whatsapp coincide con un Customer" },
    { label: "carrier", description: "custom_whatsapp coincide con un Supplier" },
    { label: "unknown", description: "Teléfono no reconocido" },
  ],
});

wf.addNode("agent_cotizar", {
  type: "agent",
  systemPrompt: CUSTOMER_AGENT_PROMPT_ES,
  providerModelId: MODEL,
  temperature: 0.0,
  maxIterations: 40,
  promptCacheTtl: "1h",
  enabledDefaultTools: BASE_TOOLS,
  flowAgentWebhooks: CUSTOMER_TOOLS,
});

wf.addNode("agent_bid_inbound", {
  type: "agent",
  systemPrompt: CARRIER_AGENT_PROMPT_ES,
  providerModelId: MODEL,
  temperature: 0.0,
  maxIterations: 30,
  promptCacheTtl: "1h",
  enabledDefaultTools: BASE_TOOLS,
  flowAgentWebhooks: CARRIER_TOOLS,
});

wf.addNode("unknown_ack", {
  type: "send_text",
  message: "¡Hola! Soy el asistente de fletes. Para cotizar necesito registrarte primero — en un momento te contacta una persona.",
});

wf.addNode("handoff", {
  type: "handoff",
  reason: "Teléfono no registrado (sin custom_whatsapp)",
});

wf.addEdge(START, "seed_vars");
wf.addEdge("seed_vars", "identify_contact");
wf.addEdge("identify_contact", "route_role");
wf.addEdge("route_role", "agent_cotizar", { label: "customer" });
wf.addEdge("route_role", "agent_bid_inbound", { label: "carrier" });
wf.addEdge("route_role", "unknown_ack", { label: "unknown" });
wf.addEdge("unknown_ack", "handoff");

export default wf;