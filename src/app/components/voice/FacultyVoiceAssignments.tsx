import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { type FacultyVoiceAssessment, LANGUAGES, voiceApi, type VoiceAssessmentDraft } from "./voice-api";

const EMPTY: VoiceAssessmentDraft = {
  title: "",
  topic: "",
  maxQuestions: 6,
  durationMinutes: 15,
  difficulty: "medium",
  spokenLanguage: "en",
  sections: [],
  dueAt: null,
  published: true,
};

/** Faculty: create voice vivas for their sections and track attempts. */
export function FacultyVoiceAssignments({ onChanged }: { onChanged?: () => void }) {
  const [items, setItems] = useState<FacultyVoiceAssessment[]>([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<VoiceAssessmentDraft>(EMPTY);
  const [sectionsText, setSectionsText] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    voiceApi.facultyAssessments().then(setItems).catch((e) => toast.error(e instanceof Error ? e.message : "Could not load"));
  }, []);
  useEffect(load, [load]);

  const set = <K extends keyof VoiceAssessmentDraft>(k: K, v: VoiceAssessmentDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const create = async () => {
    setBusy(true);
    try {
      await voiceApi.createAssessment({
        ...draft,
        sections: sectionsText.split(",").map((s) => s.trim()).filter(Boolean),
        dueAt: due ? new Date(due).toISOString() : null,
      });
      toast.success(draft.published ? "Voice assessment assigned — students have been notified" : "Saved as draft");
      setDraft(EMPTY);
      setSectionsText("");
      setDue("");
      setOpen(false);
      load();
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (a: FacultyVoiceAssessment) => {
    try {
      await voiceApi.publishAssessment(a.id, !a.published);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update");
    }
  };

  const remove = async (a: FacultyVoiceAssessment) => {
    if (!window.confirm(`Delete "${a.title}"? Students can no longer start it. Completed attempts and their reports are kept.`)) return;
    try {
      await voiceApi.deleteAssessment(a.id);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete");
    }
  };

  const field = "mt-1 w-full h-10 rounded-lg border border-[#dedede] px-3 text-[13px] bg-white";
  const valid = draft.title.trim().length >= 3 && draft.topic.trim().length >= 10;

  return (
    <div className="rounded-2xl border border-[#dedede] bg-white">
      <div className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-b border-[#eee]">
        <span className="font-bold text-[14px] mr-auto">Assigned voice vivas</span>
        <button
          onClick={() => setOpen((o) => !o)}
          className={`h-9 px-3.5 rounded-lg text-[12.5px] font-semibold inline-flex items-center gap-1.5 ${open ? "border border-[#dedede]" : "bg-[#1a1917] text-white"}`}
        >
          {open ? <><X className="size-4" /> Cancel</> : <><Plus className="size-4" /> New voice assessment</>}
        </button>
      </div>

      {open && (
        <div className="p-5 border-b border-[#eee] space-y-3 bg-[#fafafa]">
          <label className="block text-[12px] font-semibold">
            Title
            <input value={draft.title} onChange={(e) => set("title", e.target.value)} maxLength={160} placeholder="e.g. DBMS Unit 2 — Normalisation viva" className={field} />
          </label>
          <label className="block text-[12px] font-semibold">
            What should the AI examine?
            <textarea
              value={draft.topic}
              onChange={(e) => set("topic", e.target.value)}
              rows={4}
              maxLength={4000}
              placeholder="Topic, syllabus points or instructions. e.g. 1NF–BCNF, functional dependencies, lossless decomposition. Focus on why each normal form matters, with examples."
              className="mt-1 w-full rounded-lg border border-[#dedede] px-3 py-2 text-[13px] bg-white"
            />
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="text-[12px] font-semibold">
              Questions
              <input type="number" min={2} max={15} value={draft.maxQuestions} onChange={(e) => set("maxQuestions", Number(e.target.value))} className={field} />
            </label>
            <label className="text-[12px] font-semibold">
              Minutes
              <input type="number" min={3} max={60} value={draft.durationMinutes} onChange={(e) => set("durationMinutes", Number(e.target.value))} className={field} />
            </label>
            <label className="text-[12px] font-semibold">
              Difficulty
              <select value={draft.difficulty} onChange={(e) => set("difficulty", e.target.value as VoiceAssessmentDraft["difficulty"])} className={field}>
                <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
              </select>
            </label>
            <label className="text-[12px] font-semibold">
              Language
              <select value={draft.spokenLanguage} onChange={(e) => set("spokenLanguage", e.target.value)} className={field}>
                {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </label>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-[12px] font-semibold">
              Sections
              <input value={sectionsText} onChange={(e) => setSectionsText(e.target.value)} placeholder="e.g. CSE-A, CSE-B (blank = all my sections)" className={field} />
            </label>
            <label className="text-[12px] font-semibold">
              Due (optional)
              <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className={field} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <label className="flex items-center gap-2 text-[12.5px] font-semibold">
              <input type="checkbox" checked={draft.published} onChange={(e) => set("published", e.target.checked)} />
              Publish now and notify students
            </label>
            <button disabled={!valid || busy} onClick={() => void create()} className="ml-auto h-10 px-5 rounded-lg bg-[#1a1917] text-white text-[13px] font-semibold disabled:opacity-40">
              {busy ? "Saving…" : draft.published ? "Assign" : "Save draft"}
            </button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <p className="px-5 py-6 text-[13px] text-[#8a8a8a]">No voice assessments yet. Create one to have the AI examine your students by voice.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="text-[11.5px] text-[#8a8a8a] text-left">
              <tr><th className="px-5 py-2">Assessment</th><th className="px-3">Sections</th><th className="px-3">Done</th><th className="px-3">To review</th><th className="px-3">Avg</th><th className="px-3">Status</th><th className="px-3" /></tr>
            </thead>
            <tbody className="divide-y divide-[#eee]">
              {items.map((a) => (
                <tr key={a.id}>
                  <td className="px-5 py-3 max-w-[320px]">
                    <div className="font-semibold truncate">{a.title}</div>
                    <div className="text-[11.5px] text-[#8a8a8a] truncate">
                      {a.maxQuestions} Q · {a.durationMinutes} min · {a.difficulty}{a.dueAt ? ` · due ${new Date(a.dueAt).toLocaleDateString()}` : ""}
                    </div>
                  </td>
                  <td className="px-3 text-[12px]">{a.sections.length ? a.sections.join(", ") : "All"}</td>
                  <td className="px-3 tabular-nums">{a.completed}{a.attempts > a.completed ? <span className="text-[#8a8a8a]"> (+{a.attempts - a.completed} in progress)</span> : ""}</td>
                  <td className={`px-3 tabular-nums ${a.pendingReview ? "text-amber-700 font-semibold" : ""}`}>{a.pendingReview}</td>
                  <td className="px-3 tabular-nums">{a.averageScore ?? "—"}</td>
                  <td className="px-3">
                    <button onClick={() => void toggle(a)} className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${a.published ? "text-emerald-700 bg-emerald-50 border-emerald-200" : "text-zinc-600 bg-zinc-50 border-zinc-200"}`} title={a.published ? "Click to unpublish" : "Click to publish"}>
                      {a.published ? "Published" : "Draft"}
                    </button>
                  </td>
                  <td className="px-3">
                    <button onClick={() => void remove(a)} aria-label={`Delete ${a.title}`} className="size-8 grid place-items-center rounded-lg hover:bg-rose-50 text-rose-700">
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="px-5 py-3 text-[11.5px] text-[#8a8a8a] border-t border-[#eee]">Each student gets one attempt. Completed vivas appear in the review queue below.</p>
    </div>
  );
}
