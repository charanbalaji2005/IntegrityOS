import { apiFetch } from "../../utils/api-client";

export type Understanding =
  | "understanding_demonstrated"
  | "partial_understanding"
  | "verification_recommended"
  | "insufficient_evidence";

export interface VoiceTurn {
  index: number;
  role: "agent" | "student";
  text: string;
  translatedText: string | null;
  language: string | null;
  questionNumber: number;
  inputMode: string | null;
  codeRef: { start: number; end: number } | null;
  evaluation: { score?: number; understanding?: Understanding; rationale?: string; action?: string } | null;
  latencyMs: number | null;
  createdAt: string;
}

export interface VoiceObservation {
  category: Understanding;
  statement: string;
  evidence: number[];
}

export interface VoiceReport {
  generatedAt: string;
  student: { id: string; name?: string; email?: string; rollNumber?: string | null; section?: string | null };
  assessment: { id: string; title: string } | null;
  agent: string;
  subject: string;
  spokenLanguage: string;
  programmingLanguage: string | null;
  durationSeconds: number;
  questionsAsked: number;
  config: VivaConfig;
  aiScore: number | null;
  rubricScores: { criterion: string; score: number; justification: string }[];
  observations: VoiceObservation[];
  strengths: string[];
  improvements: string[];
  facultyFollowUp: string | null;
  summary: string | null;
  integrityAnalysisAvailable: boolean;
  disclaimer: string;
}

export interface VivaConfig {
  maxQuestions: number;
  durationMinutes: number;
  difficulty: "easy" | "medium" | "hard";
  rubric: string[];
}

export interface VoiceSession {
  id: string;
  agent: "viva" | "code";
  agentName: string;
  subject: string;
  status: "created" | "active" | "completed";
  spokenLanguage: string;
  programmingLanguage: string | null;
  sourceCode: string | null;
  codeAnalysis: {
    language: string;
    functions: { name: string; startLine: number; endLine: number; recursive: boolean }[];
    dataStructures: string[];
    complexityHint: string;
  } | null;
  config: VivaConfig;
  questionCount: number;
  currentDifficulty: string;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  assessmentId: string | null;
  studentId: string;
  aiScore: number | null;
  reviewStatus: "not_required" | "pending" | "approved" | "corrected";
  facultyScore: number | null;
  facultyNotes: string | null;
  reviewedAt: string | null;
  transcriptDeleted: boolean;
  report: VoiceReport | null;
  turns: VoiceTurn[];
  observations: VoiceObservation[];
}

export interface ProviderStatus {
  llm: string | null;
  stt: "groq-whisper" | "browser";
  sttModel: string | null;
  tts: "groq-orpheus" | "browser";
  ttsVoices: string[];
  ttsDefaultVoice: string;
  ttsLanguages: string[];
  voiceAvailable: boolean;
}

export interface MySubmission {
  id: string;
  language: string;
  submittedAt: string;
  status: string;
  questionText: string;
  assessmentTitle: string;
}

export class VoiceApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await apiFetch(`/api/voice${path}`, init);
  } catch {
    throw new VoiceApiError("Network connection lost", 0);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new VoiceApiError(body?.message || `Request failed (${res.status})`, res.status);
  return body.data as T;
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const voiceApi = {
  status: () => call<ProviderStatus>("/status"),
  mySubmissions: () => call<MySubmission[]>("/my-submissions"),
  listMine: () => call<VoiceSession[]>("/sessions"),
  get: (id: string) => call<VoiceSession>(`/sessions/${id}`),
  create: (body: {
    source:
      | { type: "submission"; submissionId: string }
      | { type: "assessment"; voiceAssessmentId: string }
      | { type: "custom"; subject: string; code?: string; programmingLanguage?: string };
    spokenLanguage: string;
    config: Partial<VivaConfig>;
    consent: boolean;
  }) => call<VoiceSession>("/sessions", json(body)),
  start: (id: string) => call<VoiceSession>(`/sessions/${id}/start`, { method: "POST" }),
  turn: (id: string, text: string, inputMode: "voice" | "voice_edited" | "text", language?: string | null) =>
    call<VoiceSession>(`/sessions/${id}/turn`, json({ text, inputMode, language })),
  transcribe: (id: string, audio: Blob, language: string) => {
    const form = new FormData();
    form.append("audio", audio, `answer.${audio.type.includes("ogg") ? "ogg" : audio.type.includes("mp4") ? "m4a" : "webm"}`);
    form.append("language", language);
    return call<{ text: string; language: string | null; confidence: number | null; lowConfidence: boolean; latencyMs: number }>(`/sessions/${id}/transcribe`, {
      method: "POST",
      body: form,
    });
  },
  /** Server TTS audio for one examiner turn (part i of n). */
  speakPart: async (id: string, index: number, part: number, voice: string) => {
    const res = await apiFetch(`/api/voice/sessions/${id}/turns/${index}/audio?part=${part}&voice=${encodeURIComponent(voice)}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new VoiceApiError(body?.message || `Speech failed (${res.status})`, res.status);
    }
    return { blob: await res.blob(), parts: Number(res.headers.get("X-Tts-Parts") || "1") };
  },
  end: (id: string) => call<VoiceSession>(`/sessions/${id}/end`, { method: "POST" }),
  deleteTranscript: (id: string) => call<VoiceSession>(`/sessions/${id}/transcript`, { method: "DELETE" }),
  facultySessions: (reviewStatus?: string) =>
    call<FacultySessionRow[]>(`/faculty/sessions${reviewStatus ? `?reviewStatus=${reviewStatus}` : ""}`),
  facultyAnalytics: () => call<VoiceAnalytics>("/faculty/analytics"),
  assigned: () => call<AssignedVoiceAssessment[]>("/assigned"),
  facultyAssessments: () => call<FacultyVoiceAssessment[]>("/faculty/assessments"),
  createAssessment: (body: VoiceAssessmentDraft) => call<VoiceAssessmentBase>("/faculty/assessments", json(body)),
  publishAssessment: (id: string, published: boolean) =>
    call<VoiceAssessmentBase>(`/faculty/assessments/${id}`, { method: "PATCH", body: JSON.stringify({ published }) }),
  deleteAssessment: (id: string) => call<{ id: string }>(`/faculty/assessments/${id}`, { method: "DELETE" }),
  review: (id: string, body: { decision: "approve" | "correct"; facultyScore?: number | null; notes?: string }) =>
    call<VoiceSession>(`/faculty/sessions/${id}/review`, json(body)),
};

export interface VoiceAssessmentDraft {
  title: string;
  topic: string;
  maxQuestions: number;
  durationMinutes: number;
  difficulty: "easy" | "medium" | "hard";
  spokenLanguage: string;
  sections: string[];
  dueAt: string | null;
  published: boolean;
}

export interface VoiceAssessmentBase extends Omit<VoiceAssessmentDraft, "dueAt"> {
  id: string;
  dueAt: string | null;
  createdAt: string;
}

export interface FacultyVoiceAssessment extends VoiceAssessmentBase {
  attempts: number;
  completed: number;
  pendingReview: number;
  averageScore: number | null;
}

export interface AssignedVoiceAssessment extends VoiceAssessmentBase {
  facultyName: string;
  overdue: boolean;
  attempt: { sessionId: string; status: VoiceSession["status"]; reviewStatus: VoiceSession["reviewStatus"]; finalScore: number | null } | null;
}

export interface FacultySessionRow {
  id: string;
  agentName: string;
  subject: string;
  status: string;
  spokenLanguage: string;
  aiScore: number | null;
  facultyScore: number | null;
  reviewStatus: VoiceSession["reviewStatus"];
  createdAt: string;
  endedAt: string | null;
  student: { id: string; name: string; email: string; rollNumber: string | null };
}

export interface VoiceAnalytics {
  totalSessions: number;
  completedSessions: number;
  completionRate: number | null;
  averageAiScore: number | null;
  averageFinalScore: number | null;
  pendingReview: number;
  codeUnderstanding: number | null;
  conceptualUnderstanding: number | null;
  averageAgentLatencyMs: number | null;
  sttCorrectionRate: number | null;
  languages: Record<string, number>;
  understandingDistribution: Record<string, number>;
  observationCategories: Record<string, number>;
  questionPerformance: { question: number; averageScore: number | null; answers: number }[];
  timeline: { date: string; count: number }[];
}

export const LANGUAGES: { code: string; label: string; bcp47: string }[] = [
  { code: "en", label: "English", bcp47: "en-IN" },
  { code: "hi", label: "हिन्दी Hindi", bcp47: "hi-IN" },
  { code: "te", label: "తెలుగు Telugu", bcp47: "te-IN" },
  { code: "ta", label: "தமிழ் Tamil", bcp47: "ta-IN" },
  { code: "auto", label: "Auto-detect", bcp47: "en-IN" },
];

export const UNDERSTANDING_LABEL: Record<Understanding, string> = {
  understanding_demonstrated: "Understanding demonstrated",
  partial_understanding: "Partial understanding",
  verification_recommended: "Additional verification recommended",
  insufficient_evidence: "Insufficient evidence",
};

export const UNDERSTANDING_CLS: Record<Understanding, string> = {
  understanding_demonstrated: "text-emerald-700 bg-emerald-50 border-emerald-200",
  partial_understanding: "text-amber-700 bg-amber-50 border-amber-200",
  verification_recommended: "text-rose-700 bg-rose-50 border-rose-200",
  insufficient_evidence: "text-zinc-600 bg-zinc-50 border-zinc-200",
};
