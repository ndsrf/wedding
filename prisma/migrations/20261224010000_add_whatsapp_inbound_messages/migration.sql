-- CreateTable: whatsapp_inbound_messages
-- One row per admin WhatsApp message already taken for handling, so a redelivery never runs it twice.
-- reply is encrypted by the app. Rows are deleted after a day.
CREATE TABLE "whatsapp_inbound_messages" (
    "message_sid" TEXT NOT NULL,
    "reply"       TEXT,
    "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_inbound_messages_pkey" PRIMARY KEY ("message_sid")
);
