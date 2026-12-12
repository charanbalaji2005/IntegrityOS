-- Faculty-assigned voice assessments (additive)
CREATE TABLE "voice_assessments" (
    "id" TEXT NOT NULL,
    "facultyId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "maxQuestions" INTEGER NOT NULL DEFAULT 6,
    "durationMinutes" INTEGER NOT NULL DEFAULT 15,
    "difficulty" TEXT NOT NULL DEFAULT 'medium',
    "spokenLanguage" TEXT NOT NULL DEFAULT 'en',
    "sections" TEXT NOT NULL DEFAULT '[]',
    "dueAt" TIMESTAMP(3),
    "published" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "voice_assessments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "voice_assessments_facultyId_createdAt_idx" ON "voice_assessments"("facultyId", "createdAt");

ALTER TABLE "voice_sessions" ADD COLUMN "voiceAssessmentId" TEXT;
CREATE INDEX "voice_sessions_voiceAssessmentId_studentId_idx" ON "voice_sessions"("voiceAssessmentId", "studentId");
ALTER TABLE "voice_sessions" ADD CONSTRAINT "voice_sessions_voiceAssessmentId_fkey" FOREIGN KEY ("voiceAssessmentId") REFERENCES "voice_assessments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
