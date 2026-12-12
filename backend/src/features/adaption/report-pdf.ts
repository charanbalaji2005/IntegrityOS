import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { sessionReport } from "./adaption-service";

type Report = Awaited<ReturnType<typeof sessionReport>>;

/** Neutral, plain integrity report (no accusations; review-priority wording). */
export async function reportPdf(r: Report): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const bold = await doc.embedFont(StandardFonts.HelveticaBold);
	let page = doc.addPage([595, 842]);
	let y = 800;
	const ascii = (s: string) => s.replace(/[^\x20-\x7E]/g, "-");
	const line = (text: string, size = 10, f = font, color = rgb(0.1, 0.1, 0.1)) => {
		for (const chunk of wrap(ascii(text), size === 10 ? 95 : 80)) {
			if (y < 50) {
				page = doc.addPage([595, 842]);
				y = 800;
			}
			page.drawText(chunk, { x: 40, y, size, font: f, color });
			y -= size + 5;
		}
	};
	const gap = (n = 8) => (y -= n);

	line("Assessment integrity report", 18, bold);
	line(`Generated ${r.generatedAt}`, 9, font, rgb(0.4, 0.4, 0.4));
	gap();
	line(r.notice, 9, font, rgb(0.35, 0.2, 0.05));
	gap();
	line("Session summary", 13, bold);
	line(`Assessment: ${r.session.assessment} (${r.session.durationMin} min)`);
	line(`Started: ${new Date(r.session.startedAt).toISOString()}   Submitted: ${r.session.submittedAt ? new Date(r.session.submittedAt).toISOString() : "-"}`);
	line(`Session reference (pseudonymous): ${r.session.sessionRef}`);
	gap();
	line("Classifications", 13, bold);
	for (const c of r.classifications) {
		line(`${c.system}: ${c.category}  |  review priority ${c.reviewPriority}/100 (${c.priorityBand})  |  confidence ${c.confidence}`, 10, bold);
		line(c.explanation);
		if (c.alternatives.length) line(`Possible alternative explanations: ${c.alternatives.join(" ")}`);
		line(`Recommended action: ${c.recommendedAction}`);
		gap(4);
	}
	gap();
	line("Incident timeline", 13, bold);
	if (!r.timeline.length) line("No proctoring episodes were recorded.");
	for (const e of r.timeline) line(`${e.startSec}s  ${e.kind}  ~${e.durationSec}s  detections ${e.detections}  severity ${e.severity}  confidence ${e.confidence}`);
	if (r.corroborations.length) line(`Co-occurring signals: ${r.corroborations.join(", ")}`);
	gap();
	line("Administrator review", 13, bold);
	if (!r.administratorFeedback.length) line("Not reviewed yet.");
	for (const f of r.administratorFeedback) line(`${new Date(f.at).toISOString()}  ${f.reviewer}: ${f.action}${f.label ? ` -> ${f.label}` : ""}${f.notes ? ` - ${f.notes}` : ""}`);
	gap();
	line(`Final human review status: ${typeof r.finalReviewStatus === "string" ? r.finalReviewStatus : `${r.finalReviewStatus.label} (by ${r.finalReviewStatus.reviewer})`}`, 11, bold);
	return doc.save();
}

function wrap(text: string, max: number): string[] {
	const out: string[] = [];
	let cur = "";
	for (const w of text.split(/\s+/)) {
		if ((cur + " " + w).trim().length > max) {
			out.push(cur);
			cur = w;
		} else cur = (cur + " " + w).trim();
	}
	if (cur) out.push(cur);
	return out.length ? out : [""];
}
