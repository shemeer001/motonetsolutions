export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";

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

    try {
      await sendWhatsAppNotification({ name, phone, service, message });
      whatsappSent = true;
      console.info("WhatsApp notification accepted", {
        submissionId: submission.id,
      });
    } catch (error) {
      console.error("WhatsApp notification could not be sent", {
        submissionId: submission.id,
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
