function getOrigin(req) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "my-ai-doctor-gamma.vercel.app";
  return `${proto}://${host}`;
}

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
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  let provider = (req.query && req.query.provider) || "stripe";
  if (req.method === "POST" && req.body) {
    try {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      if (body.provider) provider = body.provider;
    } catch (_) {}
  }

  const origin = getOrigin(req);

  try {
    // ── PAYPAL ──────────────────────────────────────────────────
    if (provider === "paypal") {
      const paypalClientId = process.env.PAYPAL_CLIENT_ID;
      const paypalSecret = process.env.PAYPAL_SECRET;
      const paypalPlanId = process.env.PAYPAL_PLAN_ID;
      const paypalLink = process.env.PAYPAL_LINK;

      if (paypalClientId && paypalSecret && paypalPlanId) {
        const base =
          process.env.PAYPAL_MODE === "sandbox"
            ? "https://api-m.sandbox.paypal.com"
            : "https://api-m.paypal.com";
        const token = await getPayPalToken(base, paypalClientId, paypalSecret);
        const subResp = await fetch(`${base}/v1/billing/subscriptions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            plan_id: paypalPlanId,
            application_context: {
              brand_name: "My AI Doctor",
              user_action: "SUBSCRIBE_NOW",
              return_url: `${origin}/?paypal_ok=1`,
              cancel_url: `${origin}/?pay_cancel=1`,
            },
          }),
        });
        const subData = await subResp.json();
        const approve = (subData.links || []).find((l) => l.rel === "approve");
        if (subResp.ok && approve && approve.href) {
          return res.status(200).json({ url: approve.href, mode: "paypal_api" });
        }
        return res.status(500).json({ error: subData.message || "PayPal error" });
      }

      if (paypalLink) {
        return res.status(200).json({ url: paypalLink, mode: "paypal_link" });
      }

      return res.status(200).json({
        configured: false,
        provider: "paypal",
        requiredEnv: ["PAYPAL_LINK (ou PAYPAL_CLIENT_ID + PAYPAL_SECRET + PAYPAL_PLAN_ID)"],
      });
    }

    // ── STRIPE (Apple Pay · Google Pay · Carte bancaire) ────────
    const stripeKey = process.env.STRIPE_SECRET_KEY;
    const stripePriceId = process.env.STRIPE_PRICE_ID;
    const stripePaymentLink = process.env.STRIPE_PAYMENT_LINK;

    if (stripeKey) {
      const params = new URLSearchParams();
      params.set("mode", "subscription");
      params.set("success_url", `${origin}/?session_id={CHECKOUT_SESSION_ID}`);
      params.set("cancel_url", `${origin}/?pay_cancel=1`);
      params.set("subscription_data[trial_period_days]", "7");

      if (stripePriceId) {
        params.set("line_items[0][price]", stripePriceId);
        params.set("line_items[0][quantity]", "1");
      } else {
        params.set("line_items[0][price_data][currency]", "usd");
        params.set("line_items[0][price_data][unit_amount]", "999");
        params.set("line_items[0][price_data][recurring][interval]", "month");
        params.set("line_items[0][price_data][product_data][name]", "My AI Doctor Premium");
        params.set("line_items[0][quantity]", "1");
      }

      const sResp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
      });
      const sData = await sResp.json();
      if (sResp.ok && sData.url) {
        return res.status(200).json({ url: sData.url, mode: "stripe_api" });
      }
      return res.status(500).json({
        error: (sData.error && sData.error.message) || "Stripe checkout error",
      });
    }

    if (stripePaymentLink) {
      return res.status(200).json({ url: stripePaymentLink, mode: "stripe_link" });
    }

    return res.status(200).json({
      configured: false,
      provider: "stripe",
      requiredEnv: ["STRIPE_SECRET_KEY (ou STRIPE_PAYMENT_LINK)"],
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Server error" });
  }
};
