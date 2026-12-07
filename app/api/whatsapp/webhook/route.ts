import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function safeCompare(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a);
  const bBuffer = Buffer.from(b);

  return (
    aBuffer.length === bBuffer.length &&
    timingSafeEqual(aBuffer, bBuffer)
  );
}

function maskPhoneNumber(number?: string): string | undefined {
  if (!number) return undefined;
  return `${number.slice(0, 4)}****${number.slice(-2)}`;
}

// Meta webhook verification
export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get("hub.mode");
  const token = request.nextUrl.searchParams.get("hub.verify_token");
  const challenge = request.nextUrl.searchParams.get("hub.challenge");

  const verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;

  if (!verifyToken) {
    console.error("WhatsApp webhook verification token missing");
    return new NextResponse("Webhook verification not configured", {
      status: 503,
    });
  }

  if (
    mode === "subscribe" &&
    token &&
    challenge &&
    safeCompare(token, verifyToken)
  ) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  }

  return new NextResponse("Forbidden", { status: 403 });
}

// Meta webhook event receiver
export async function POST(request: NextRequest) {
  const appSecret = process.env.WHATSAPP_APP_SECRET;

  if (!appSecret) {
    console.error("WhatsApp webhook App Secret is not configured");
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 503 }
    );
  }

  try {
    const rawBody = await request.text();
    const signature = request.headers.get("x-hub-signature-256");

    if (!signature || !signature.startsWith("sha256=")) {
      return NextResponse.json(
        { error: "Missing or invalid signature" },
        { status: 401 }
      );
    }

    const expectedSignature =
      "sha256=" +
      createHmac("sha256", appSecret)
        .update(rawBody)
        .digest("hex");

    if (!safeCompare(signature, expectedSignature)) {
      return NextResponse.json(
        { error: "Signature verification failed" },
        { status: 401 }
      );
    }

    const payload = JSON.parse(rawBody);

    if (payload.object !== "whatsapp_business_account") {
      return NextResponse.json(
        { error: "Unsupported webhook object" },
        { status: 400 }
      );
    }

    const entries = Array.isArray(payload.entry) ? payload.entry : [];

    for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {};

        // Incoming messages: log metadata only, never message contents.
        if (Array.isArray(value.messages)) {
          for (const message of value.messages) {
            console.info("WhatsApp incoming message event", {
              messageId: message.id,
              from: maskPhoneNumber(message.from),
              type: message.type,
              timestamp: message.timestamp,
            });
          }
        }

        // Outgoing message delivery status and failure diagnostics.
        if (Array.isArray(value.statuses)) {
          for (const status of value.statuses) {
            console.info("WhatsApp delivery status", {
              messageId: status.id,
              recipient: maskPhoneNumber(status.recipient_id),
              status: status.status,
              timestamp: status.timestamp,
              conversationId: status.conversation?.id,
              pricingCategory: status.pricing?.category,
              errors: Array.isArray(status.errors)
                ? status.errors.map((error: any) => ({
                    code: error.code,
                    title: error.title,
                    message: error.message,
                    details: error.error_data?.details,
                  }))
                : [],
            });
          }
        }

        console.info("WhatsApp webhook event processed", {
          field: change.field,
          messages: Array.isArray(value.messages)
            ? value.messages.length
            : 0,
          statuses: Array.isArray(value.statuses)
            ? value.statuses.length
            : 0,
        });
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("WhatsApp webhook processing error", {
      reason: error instanceof Error ? error.message : "Unknown error",
    });

    return NextResponse.json(
      { error: "Invalid webhook payload" },
      { status: 400 }
    );
  }
}
