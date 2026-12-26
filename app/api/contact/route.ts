export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";

type Enquiry = {
  name: string;
  email: string;
  phone: string;
  service: string;
  message: string;
};

// Free WhatsApp alert to the owner via CallMeBot (https://www.callmebot.com).
// One-time setup: from the owner's WhatsApp, send "I allow callmebot to send me
// messages" to CallMeBot's number, then put the returned key in CALLMEBOT_API_KEY.
function isCallMeBotConfigured() {
  return Boolean(process.env.CALLMEBOT_API_KEY && process.env.CALLMEBOT_PHONE);
}

async function sendCallMeBotNotification(data: Enquiry) {
  const apiKey = process.env.CALLMEBOT_API_KEY;
  const ownerPhone = process.env.CALLMEBOT_PHONE;

  if (!apiKey || !ownerPhone) {
    throw new Error("CallMeBot configuration is incomplete");
  }

  const text = [
    "*New website enquiry - MotoNet Solutions*",
    `Name: ${data.name}`,
    `Phone: ${data.phone || "Not provided"}`,
    `Email: ${data.email || "Not provided"}`,
    `Service: ${data.service || "Not specified"}`,
    `Message: ${data.message}`,
  ].join("\n");

  const url = new URL("https://api.callmebot.com/whatsapp.php");
  url.searchParams.set("phone", ownerPhone);
  url.searchParams.set("text", text.slice(0, 1500));
  url.searchParams.set("apikey", apiKey);

  const response = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.text().catch(() => "");

  // CallMeBot answers HTTP 200 with an HTML page; failures are reported in its text.
  if (!response.ok || /error|invalid|not activated|apikey is/i.test(body)) {
    console.error("CallMeBot notification failed", {
      httpStatus: response.status,
      detail: body
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200),
    });
    throw new Error(`CallMeBot error (HTTP ${response.status})`);
  }
}

function isMetaConfigured() {
  return Boolean(
    process.env.WHATSAPP_ACCESS_TOKEN &&
      process.env.WHATSAPP_PHONE_NUMBER_ID &&
      process.env.WHATSAPP_OWNER_RECIPIENT &&
      process.env.WHATSAPP_TEMPLATE_NAME &&
      process.env.WHATSAPP_TEMPLATE_LANGUAGE &&
      process.env.WHATSAPP_GRAPH_API_VERSION
  );
}

// Meta WhatsApp Cloud API (charged per template message). Used only when it is
// configured and CallMeBot is not.
async function sendWhatsAppNotification(data: {
  name: string;
  phone: string;
  service: string;
  message: string;
}) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const recipient = process.env.WHATSAPP_OWNER_RECIPIENT;
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME;
  const language = process.env.WHATSAPP_TEMPLATE_LANGUAGE;
  const apiVersion = process.env.WHATSAPP_GRAPH_API_VERSION;

  if (
    !token ||
    !phoneNumberId ||
    !recipient ||
    !templateName ||
    !language ||
    !apiVersion
  ) {
    throw new Error("WhatsApp configuration is incomplete");
  }

  const response = await fetch(
    `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: data.name },
                { type: "text", text: data.phone || "Not provided" },
                { type: "text", text: data.service || "Not specified" },
                { type: "text", text: data.message },
              ],
            },
          ],
        },
      }),
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errorCode = result?.error?.code ?? "unknown";
    console.error("WhatsApp notification failed", {
      httpStatus: response.status,
      errorCode,
    });
    throw new Error(`WhatsApp API error: ${errorCode}`);
  }

  return result;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
    const service = typeof body?.service === "string" ? body.service.trim() : "";
    const message = typeof body?.message === "string" ? body.message.trim() : "";

    if (!name || !message) {
      return NextResponse.json(
        { error: "Name and message are required" },
        { status: 400 }
      );
    }

    // Save the enquiry first. WhatsApp failure must not lose the submission.
    const submission = await prisma.contactSubmission.create({
      data: { name, email, phone, service, message },
    });

    let whatsappSent = false;
    let provider: "callmebot" | "meta" | "none" = "none";

    try {
      if (isCallMeBotConfigured()) {
        provider = "callmebot";
        await sendCallMeBotNotification({ name, email, phone, service, message });
      } else if (isMetaConfigured()) {
        provider = "meta";
        await sendWhatsAppNotification({ name, phone, service, message });
      } else {
        throw new Error("No WhatsApp provider configured");
      }
      whatsappSent = true;
      console.info("WhatsApp notification accepted", {
        submissionId: submission.id,
        provider,
      });
    } catch (error) {
      console.error("WhatsApp notification could not be sent", {
        submissionId: submission.id,
        provider,
        reason: error instanceof Error ? error.message : "Unknown error",
      });
    }

    return NextResponse.json({
      success: true,
      id: submission.id,
      notification: whatsappSent ? "sent" : "failed",
    });
  } catch (error) {
    console.error("Contact form submission failed", {
      reason: error instanceof Error ? error.message : "Unknown error",
    });

    return NextResponse.json(
      { error: "Failed to submit. Please try again." },
      { status: 500 }
    );
  }
}
