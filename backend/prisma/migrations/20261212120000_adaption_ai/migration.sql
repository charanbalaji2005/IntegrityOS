-- CreateTable
CREATE TABLE "adaption_predictions" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "sessionHash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "modelVersionId" TEXT,
    "category" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "reviewPriority" INTEGER NOT NULL,
    "priorityBand" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "alternatives" TEXT NOT NULL DEFAULT '[]',
    "recommendedAction" TEXT NOT NULL,
    "evidence" TEXT NOT NULL DEFAULT '[]',
    "features" TEXT NOT NULL,
    "latencyMs" INTEGER,
    "fallbackReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adaption_predictions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_feedback" (
    "id" TEXT NOT NULL,
    "predictionId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "reviewerName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "label" TEXT,
    "notes" TEXT,
    "approvedForTraining" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adaption_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_datasets" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "trainRows" INTEGER NOT NULL,
    "valRows" INTEGER NOT NULL,
    "testRows" INTEGER NOT NULL,
    "labelDistribution" TEXT NOT NULL,
    "provenance" TEXT NOT NULL,
    "testSessions" TEXT NOT NULL DEFAULT '[]',
    "adaptionDatasetId" TEXT,
    "adaptionStatus" TEXT NOT NULL DEFAULT 'local',
    "adaptRunId" TEXT,
    "evaluation" TEXT,
    "validRows" INTEGER,
    "invalidRows" INTEGER,
    "error" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "adaption_datasets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_training_jobs" (
    "id" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "model" TEXT,
    "bestWinRate" DOUBLE PRECISION,
    "iterations" INTEGER,
    "maxIterations" INTEGER,
    "downloadable" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "raw" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "adaption_training_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_model_versions" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "modelId" TEXT,
    "promptVersion" TEXT,
    "status" TEXT NOT NULL DEFAULT 'candidate',
    "metrics" TEXT,
    "benchmarkId" TEXT,
    "notes" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adaption_model_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_benchmarks" (
    "id" TEXT NOT NULL,
    "datasetVersion" INTEGER,
    "testSamples" INTEGER NOT NULL,
    "results" TEXT NOT NULL,
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adaption_benchmarks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_api_calls" (
    "id" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "status" INTEGER,
    "ok" BOOLEAN NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adaption_api_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_config" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "config" TEXT NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "adaption_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "adaption_audit_logs" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adaption_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "adaption_predictions_attemptId_createdAt_idx" ON "adaption_predictions"("attemptId", "createdAt");

-- CreateIndex
CREATE INDEX "adaption_predictions_source_createdAt_idx" ON "adaption_predictions"("source", "createdAt");

-- CreateIndex
CREATE INDEX "adaption_feedback_attemptId_idx" ON "adaption_feedback"("attemptId");

-- CreateIndex
CREATE INDEX "adaption_feedback_createdAt_idx" ON "adaption_feedback"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "adaption_datasets_version_key" ON "adaption_datasets"("version");

-- CreateIndex
CREATE UNIQUE INDEX "adaption_training_jobs_experimentId_key" ON "adaption_training_jobs"("experimentId");

-- CreateIndex
CREATE INDEX "adaption_api_calls_createdAt_idx" ON "adaption_api_calls"("createdAt");

-- CreateIndex
CREATE INDEX "adaption_audit_logs_createdAt_idx" ON "adaption_audit_logs"("createdAt");

-- AddForeignKey
ALTER TABLE "adaption_predictions" ADD CONSTRAINT "adaption_predictions_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "assessment_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adaption_feedback" ADD CONSTRAINT "adaption_feedback_predictionId_fkey" FOREIGN KEY ("predictionId") REFERENCES "adaption_predictions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "adaption_training_jobs" ADD CONSTRAINT "adaption_training_jobs_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "adaption_datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

