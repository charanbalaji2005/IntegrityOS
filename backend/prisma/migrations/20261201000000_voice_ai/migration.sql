-- Voice AI assessments (additive; no existing table changes)
CREATE TABLE "voice_sessions" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "facultyId" TEXT,
    "assessmentId" TEXT,
    "codeSubmissionId" TEXT,
    "agent" TEXT NOT NULL DEFAULT 'viva',
    "subject" TEXT NOT NULL,
    "sourceCode" TEXT,
    "programmingLanguage" TEXT,
    "codeAnalysis" TEXT,
    "spokenLanguage" TEXT NOT NULL DEFAULT 'en',
    "config" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'created',
    "currentDifficulty" TEXT NOT NULL DEFAULT 'medium',
    "questionCount" INTEGER NOT NULL DEFAULT 0,
    "consentGivenAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "aiScore" DOUBLE PRECISION,
    "report" TEXT,
    "reviewStatus" TEXT NOT NULL DEFAULT 'not_required',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "facultyScore" DOUBLE PRECISION,
    "facultyNotes" TEXT,
    "transcriptDeletedAt" TIMESTAMP(3),
    "retainUntil" TIMESTAMP(3),
    "tokensUsed" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "voice_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "voice_turns" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "agent" TEXT,
    "text" TEXT NOT NULL,
    "translatedText" TEXT,
    "language" TEXT,
    "questionNumber" INTEGER NOT NULL,
    "inputMode" TEXT,
    "codeRef" TEXT,
    "evaluation" TEXT,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "voice_turns_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "voice_observations" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "voice_observations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "voice_agent_logs" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "latencyMs" INTEGER,
    "tokens" INTEGER,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "voice_agent_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "voice_sessions_studentId_createdAt_idx" ON "voice_sessions"("studentId", "createdAt");
CREATE INDEX "voice_sessions_facultyId_reviewStatus_idx" ON "voice_sessions"("facultyId", "reviewStatus");
CREATE INDEX "voice_sessions_assessmentId_idx" ON "voice_sessions"("assessmentId");
CREATE UNIQUE INDEX "voice_turns_sessionId_index_key" ON "voice_turns"("sessionId", "index");
CREATE INDEX "voice_observations_sessionId_idx" ON "voice_observations"("sessionId");
CREATE INDEX "voice_agent_logs_sessionId_createdAt_idx" ON "voice_agent_logs"("sessionId", "createdAt");

ALTER TABLE "voice_turns" ADD CONSTRAINT "voice_turns_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "voice_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "voice_observations" ADD CONSTRAINT "voice_observations_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "voice_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "voice_agent_logs" ADD CONSTRAINT "voice_agent_logs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "voice_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
