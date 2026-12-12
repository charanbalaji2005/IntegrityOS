import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Shield,
  CheckCircle,
  AlertTriangle,
  Clock,
  ArrowLeft,
  Loader2,
  Calendar,
  AlertCircle,
  BookOpen,
  ChevronRight,
  Eye,
  Award
} from "lucide-react";
import { toast } from "sonner";
import { createAuthedSocket } from "../utils/socket-client";
import { AnswerEvaluationList } from "./student/AnswerEvaluationList";
import { openCertificate } from "../utils/certificate";

interface IntegrityReportsProps {
  user: any;
  dbAssessments: any[];
}

export function IntegrityReports({ user, dbAssessments }: IntegrityReportsProps) {
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const [attemptDetails, setAttemptDetails] = useState<any | null>(null);

  // Filter for completed assessments (status is submitted, graded, or Faculty Review Required)
  const completedAssessments = dbAssessments.filter(
    (ass) =>
      ass.attemptStatus === "submitted" ||
      ass.attemptStatus === "graded" ||
      ass.attemptStatus === "Faculty Review Required"
  );

  const handleDownloadCertificate = () => {
    if (!attemptDetails) return;
    openCertificate({ ...attemptDetails, issuedAt: attemptDetails.submittedAt });
  };

  const fetchAttemptDetails = async (attemptId: string) => {
    setIsLoadingDetails(true);
    try {
      const res = await fetch(`/api/assessments/attempts/${attemptId}`, {
        headers: {
          "x-user-id": user.id,
          "x-user-role": "user"
        }
      });
      if (res.ok) {
        const result = await res.json();
        setAttemptDetails(result.data);
        setSelectedAttemptId(attemptId);
      } else {
        toast.error("Failed to load integrity report details.");
      }
    } catch (err) {
      console.error(err);
      toast.error("An error occurred while loading details.");
    } finally {
      setIsLoadingDetails(false);
    }
  };

  // Real-time WebSocket synchronizer for new integrity reports
  useEffect(() => {
    if (!user) return;
    const socket = createAuthedSocket();

    socket.on("integrity-report-created", (data: any) => {
      if (selectedAttemptId === data.attemptId) {
        fetchAttemptDetails(data.attemptId);
        toast.info("Integrity analysis profile updated in real-time.");
      }
    });

    return () => {
      socket.disconnect();
    };
  }, [user?.id, selectedAttemptId]);

  const getIntegrityColor = (score: number) => {
    if (score >= 90) return "text-emerald-600 stroke-emerald-500 bg-emerald-50/50 border-emerald-100";
    if (score >= 75) return "text-amber-600 stroke-amber-500 bg-amber-50/50 border-amber-100";
    return "text-rose-600 stroke-rose-500 bg-rose-50/50 border-rose-100";
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-bold tracking-tight text-[#1a1917]">Integrity Reports</h2>
        <p className="text-xs text-[#8a8a8a]">
          Your score, integrity index and the AI evaluation of every answer for completed assessments.
        </p>
      </div>

      <AnimatePresence mode="wait">
        {!selectedAttemptId ? (
          /* LIST VIEW */
          <motion.div
            key="list"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-4"
          >
            {isLoadingDetails ? (
              <div className="bg-white border border-[#dedede] rounded-2xl p-16 flex flex-col items-center justify-center gap-3 shadow-[0_4px_20px_rgba(128,128,128,0.04)]">
                <Loader2 className="size-8 text-[#b2b2b2] animate-spin" />
                <span className="text-xs font-semibold text-[#8a8a8a]">Loading integrity report...</span>
              </div>
            ) : completedAssessments.length === 0 ? (
              <div className="bg-white border border-[#dedede] rounded-2xl p-16 text-center text-sm text-[#8a8a8a] shadow-[0_4px_20px_rgba(128,128,128,0.04)] flex flex-col items-center justify-center gap-3">
                <div className="size-12 bg-[#f6f6f6] rounded-full flex items-center justify-center border border-[#dedede]/50 text-[#b2b2b2]">
                  <Shield className="size-6" />
                </div>
                <h3 className="font-bold text-[#1a1917] mt-2">No Reports Available</h3>
                <p className="max-w-xs text-xs text-[#8a8a8a] leading-relaxed">
                  You do not have any completed assessments. Complete a secure exam to generate and view an integrity report.
                </p>
              </div>
            ) : (
              <div className="bg-white border border-[#dedede] rounded-2xl p-5 shadow-[0_4px_20px_rgba(128,128,128,0.04)]">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr className="border-b border-[#dedede]/50 text-left">
                        <th className="pb-3 text-xs font-bold text-[#8a8a8a] uppercase tracking-wider">Assessment Title</th>
                        <th className="pb-3 text-xs font-bold text-[#8a8a8a] uppercase tracking-wider">Status</th>
                        <th className="pb-3 text-xs font-bold text-[#8a8a8a] uppercase tracking-wider">Integrity Score</th>
                        <th className="pb-3 text-xs font-bold text-[#8a8a8a] uppercase tracking-wider">Grade</th>
                        <th className="pb-3 text-xs font-bold text-[#8a8a8a] uppercase tracking-wider text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#dedede]/30">
                      {completedAssessments.map((ass) => {
                        const styleClass = getIntegrityColor(ass.attemptIntegrity || 100);
                        return (
                          <tr key={ass.id} className="group hover:bg-[#f6f6f6]/30 transition-colors">
                            <td className="py-4">
                              <div className="font-bold text-sm text-[#1a1917]">{ass.title}</div>
                              <div className="text-[11px] text-[#8a8a8a] mt-0.5 font-medium">
                                Duration: {ass.duration} mins • Faculty: {ass.facultyName}
                              </div>
                            </td>
                            <td className="py-4">
                              <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border capitalize ${
                                ass.attemptStatus === "graded"
                                  ? "bg-emerald-50 border-emerald-150 text-emerald-600"
                                  : "bg-amber-50 border-amber-150 text-amber-600"
                              }`}>
                                {ass.attemptStatus === "graded"
                                  ? "Graded"
                                  : ass.attemptStatus === "Faculty Review Required"
                                  ? "Review Pending"
                                  : "Submitted"}
                              </span>
                            </td>
                            <td className="py-4">
                              <span className={`inline-flex items-center gap-1 text-xs font-extrabold px-2.5 py-1 rounded-lg border ${styleClass}`}>
                                <Shield className="size-3.5" />
                                {ass.attemptIntegrity}%
                              </span>
                            </td>
                            <td className="py-4 text-sm font-bold text-[#676767]">
                              {ass.attemptScore !== null ? `${ass.attemptScore} pts` : "Pending Eval"}
                            </td>
                            <td className="py-4 text-right">
                              <button
                                type="button"
                                onClick={() => fetchAttemptDetails(ass.attemptId)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-[#f6f6f6] border border-[#dedede] text-[#1a1917] hover:bg-[#e6e6e6] transition-colors cursor-pointer"
                              >
                                <Eye className="size-3.5" />
                                <span>View Report</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </motion.div>
        ) : (
          /* DETAILS VIEW */
          <motion.div
            key="details"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-6"
          >
            {/* Header / Navigation bar */}
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setSelectedAttemptId(null);
                  setAttemptDetails(null);
                }}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#b2b2b2] hover:text-[#1a1917] transition-colors cursor-pointer bg-transparent border-none"
              >
                <ArrowLeft className="size-4" />
                <span>Back to Integrity Reports</span>
              </button>

              <span className="text-xs font-medium text-[#8a8a8a]">
                Attempt ID: <code className="font-mono bg-[#f6f6f6] px-1.5 py-0.5 rounded text-[11px] border border-[#dedede]/50">{attemptDetails.id}</code>
              </span>
            </div>

            {/* Overview KPI Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Card 1: Score & Grade details */}
              <div className="bg-white border border-[#dedede] rounded-2xl p-5 shadow-[0_4px_20px_rgba(128,128,128,0.04)] flex flex-col justify-between">
                <div>
                  <span className="text-[10px] font-bold text-[#8a8a8a] uppercase tracking-wider block">Evaluation Status</span>
                  <h3 className="text-lg font-bold text-[#1a1917] mt-1">{attemptDetails.assessment?.title}</h3>
                  <div className="mt-3 flex items-center gap-2">
                    <Award className="size-5 text-[#b2b2b2]" />
                    <span className="text-sm font-semibold text-[#676767]">
                      Score: <strong className="text-base text-[#1a1917]">{attemptDetails.score !== null ? `${attemptDetails.score} pts` : "Pending Evaluation"}</strong>
                    </span>
                  </div>
                  {attemptDetails.status === "graded" && attemptDetails.certificateNumber && (
                    <button
                      type="button"
                      onClick={() => handleDownloadCertificate()}
                      className="w-full mt-4 py-2.5 bg-zinc-950 text-white rounded-xl text-xs font-bold hover:bg-zinc-800 transition-all active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer border-none shadow-sm"
                    >
                      <Award className="size-4 text-[#b2b2b2]" />
                      Download Integrity Certificate
                    </button>
                  )}
                </div>
                <div className="mt-4 pt-3 border-t border-[#dedede]/30 flex items-center justify-between text-xs text-[#8a8a8a] font-medium">
                  <span className="flex items-center gap-1"><Clock className="size-3.5" /> Duration: {attemptDetails.assessment?.duration} mins</span>
                  <span>{attemptDetails.assessment?.gradingScheme === "points" ? "Point Scale" : "Percentile"}</span>
                </div>
              </div>

              {/* Card 2: Integrity Circle */}
              <div className="bg-white border border-[#dedede] rounded-2xl p-5 shadow-[0_4px_20px_rgba(128,128,128,0.04)] flex items-center gap-5">
                {/* SVG Circular Ring */}
                <div className="relative size-24 shrink-0">
                  <svg className="size-full -rotate-90">
                    <circle
                      cx="48"
                      cy="48"
                      r="40"
                      fill="transparent"
                      stroke="#f6f6f6"
                      strokeWidth="8"
                    />
                    <circle
                      cx="48"
                      cy="48"
                      r="40"
                      fill="transparent"
                      stroke={attemptDetails.integrityScore >= 90 ? "#10b981" : attemptDetails.integrityScore >= 75 ? "#f59e0b" : "#f43f5e"}
                      strokeWidth="8"
                      strokeDasharray={2 * Math.PI * 40}
                      strokeDashoffset={2 * Math.PI * 40 * (1 - attemptDetails.integrityScore / 100)}
                      strokeLinecap="round"
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="text-xl font-extrabold text-[#1a1917]">{attemptDetails.integrityScore}%</span>
                    <span className="text-[9px] font-bold text-[#8a8a8a] uppercase tracking-tight">Index</span>
                  </div>
                </div>

                <div>
                  <h4 className="text-sm font-bold text-[#1a1917]">Integrity Score</h4>
                  <p className="text-xs text-[#8a8a8a] mt-1 leading-normal">
                    {attemptDetails.integrityScore >= 90
                      ? "Excellent compliance. High environmental integrity detected."
                      : attemptDetails.integrityScore >= 75
                      ? "Moderate compliance."
                      : "Low compliance. Your faculty will review this attempt."}
                  </p>
                </div>
              </div>
            </div>

            {/* AI evaluation of every answer (proctoring evidence is faculty-only) */}
            <div className="bg-white border border-[#dedede] rounded-2xl p-5 shadow-[0_4px_20px_rgba(128,128,128,0.04)]">
              <div>
                <h3 className="text-base font-bold text-[#1a1917]">Answers & AI Evaluation</h3>
                <p className="text-xs text-[#8a8a8a] mt-0.5">Your answers, whether each one is correct, and the AI examiner's explanation of why.</p>
              </div>
              <div className="mt-5">
                <AnswerEvaluationList view={attemptDetails} />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
