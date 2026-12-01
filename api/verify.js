async function getPayPalToken(base, clientId, secret) {
  const auth = Buffer.from(`${clientId}:${secret}`).toString("base64");
  const resp = await fetch(`${base}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!resp.ok) throw new Error("PayPal auth failed");
  const data = await resp.json();
  return data.access_token;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const sessionId = req.query && req.query.session_id;
  const subId = req.query && (req.query.subscription_id || req.query.ba_token);

  try {
    // Verify Stripe Checkout Session
    if (sessionId) {
      const stripeKey = process.env.STRIPE_SECRET_KEY;
      if (!stripeKey) {
        return res.status(200).json({ unlocked: false, reason: "missing_stripe_key" });
      }
      const resp = await fetch(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
        {
          headers: { Authorization: `Bearer ${stripeKey}` },
        }
      );
      const data = await resp.json();
      const ok =
        resp.ok &&
        data.id === sessionId &&
        (data.status === "complete" ||
          data.payment_status === "paid" ||
          data.payment_status === "no_payment_required");
      return res.status(200).json({ unlocked: !!ok, provider: "stripe" });
    }

    // Verify PayPal Subscription
    if (subId) {
      const paypalClientId = process.env.PAYPAL_CLIENT_ID;
      const paypalSecret = process.env.PAYPAL_SECRET;
      if (!paypalClientId || !paypalSecret) {
        return res.status(200).json({ unlocked: false, reason: "missing_paypal_keys" });
      }
      const base =
        process.env.PAYPAL_MODE === "sandbox"
          ? "https://api-m.sandbox.paypal.com"
          : "https://api-m.paypal.com";
      const token = await getPayPalToken(base, paypalClientId, paypalSecret);
      const resp = await fetch(
        `${base}/v1/billing/subscriptions/${encodeURIComponent(subId)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await resp.json();
      const ok =
        resp.ok && (data.status === "ACTIVE" || data.status === "APPROVED");
      return res.status(200).json({ unlocked: !!ok, provider: "paypal" });
    }

    return res.status(400).json({ unlocked: false, error: "Missing verification parameter" });
  } catch (err) {
    return res.status(500).json({ unlocked: false, error: err.message || "Verify error" });
  }
};
