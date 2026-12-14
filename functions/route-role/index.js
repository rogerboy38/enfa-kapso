/**
 * functions/route-role — Kapso Function (Cloudflare Worker)
 *
 * Deterministic routing for W1's Decide node. Role is a KNOWN FIELD returned by
 * identify_contact, so this must not be an AI decision — an AI Decide node here
 * would be slower, non-deterministic, and would bill a model call to read a string.
 *
 * Kapso Function contract:
 *   - Kapso wraps your code and calls handler(request, env). Do NOT use export default.
 *   - Must return a Response with JSON and Content-Type.
 *   - Function-mode Decide must return { next_edge: "<label>" }, optionally with { vars }.
 *   - Agent TOOL args arrive at body.input; FUNCTION NODE args arrive at the payload root.
 *     A Decide node is a function node, so read the root.
 *
 * Deploy: `kapso push function route-role`
 */

async function handler(request, env) {
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  let payload = {};
  try {
    payload = await request.json();
  } catch {
    // Unparseable body — fail to the human path rather than guessing.
    return json({ next_edge: "unknown", vars: { route_error: "bad_payload" } });
  }

  const vars = payload.vars || payload.variables || {};
  const contact = vars.contact || {};

  // identify_contact returns: customer | carrier | both | unknown
  const role = String(contact.role || "unknown").toLowerCase();

  // A phone that is BOTH a Customer and a Supplier is common in Mexican freight —
  // small 3PLs buy and sell capacity on the same number. Disambiguate by open work:
  // an open bid request means they are acting as a carrier right now.
  if (role === "both") {
    const actingAsCarrier = Boolean(contact.open_bid_request);
    return json({
      next_edge: actingAsCarrier ? "carrier" : "customer",
      vars: { role_resolved: actingAsCarrier ? "carrier" : "customer", role_ambiguous: true },
    });
  }

  if (role === "customer" || role === "carrier") {
    return json({ next_edge: role, vars: { role_resolved: role } });
  }

  return json({ next_edge: "unknown", vars: { role_resolved: "unknown" } });
}
