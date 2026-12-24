-- CreateEnum
CREATE TYPE "AgentProposalStatus" AS ENUM ('PENDING', 'EXECUTED', 'REJECTED', 'EXPIRED', 'STALE', 'FAILED');

-- CreateTable: agent_action_proposals
-- Writes proposed by NupciBot that a human has to approve outside the LLM.
-- payload, preview, result and code_hash are erased after 90 days; the row stays as an audit record.
CREATE TABLE "agent_action_proposals" (
    "id"              TEXT NOT NULL,
    "status"          "AgentProposalStatus" NOT NULL DEFAULT 'PENDING',
    "tool_name"       TEXT NOT NULL,
    "tool_version"    INTEGER NOT NULL,
    "planner_id"      TEXT,
    "wedding_id"      TEXT,
    "actor_id"        TEXT NOT NULL,
    "actor_role"      TEXT NOT NULL,
    "channel"         TEXT NOT NULL,
    "conversation_id" TEXT,
    "payload"         JSONB,
    "preview"         JSONB,
    "result"          JSONB,
    "code_hash"       TEXT,
    "code_attempts"   INTEGER NOT NULL DEFAULT 0,
    "trace_id"        TEXT,
    "created_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at"      TIMESTAMP(3) NOT NULL,
    "decided_at"      TIMESTAMP(3),
    "decided_by"      TEXT,

    CONSTRAINT "agent_action_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_action_proposals_actor_id_status_idx" ON "agent_action_proposals"("actor_id", "status");

-- CreateIndex
CREATE INDEX "agent_action_proposals_wedding_id_status_idx" ON "agent_action_proposals"("wedding_id", "status");

-- CreateIndex
CREATE INDEX "agent_action_proposals_planner_id_status_idx" ON "agent_action_proposals"("planner_id", "status");

-- CreateIndex
CREATE INDEX "agent_action_proposals_status_expires_at_idx" ON "agent_action_proposals"("status", "expires_at");

-- CreateIndex
CREATE INDEX "agent_action_proposals_created_at_idx" ON "agent_action_proposals"("created_at");

-- AddForeignKey
ALTER TABLE "agent_action_proposals" ADD CONSTRAINT "agent_action_proposals_planner_id_fkey" FOREIGN KEY ("planner_id") REFERENCES "wedding_planners"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_action_proposals" ADD CONSTRAINT "agent_action_proposals_wedding_id_fkey" FOREIGN KEY ("wedding_id") REFERENCES "weddings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
