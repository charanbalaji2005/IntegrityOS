import { env } from "@/config/env";
import { groqConfigured } from "@/services/groq";

/**
 * Speech-to-text provider. Groq Whisper is the server-side default; "browser"
 * means the client transcribes with the Web Speech API and only sends text.
 * Text-to-speech always runs in the browser (speechSynthesis), so no audio
 * leaves the server and no TTS key is needed.
 */
export interface TranscriptionResult {
	text: string;
	/** 0..1 — how sure Whisper is (from segment log-probabilities); null if unknown. */
	confidence: number | null;
	language: string | null;
	durationSec: number | null;
}

const WHISPER_LANG: Record<string, string | undefined> = {
	en: "en",
	hi: "hi",
	te: "te",
	ta: "ta",
	auto: undefined,
};

/** Technical vocabulary prompt: keeps code/maths terms intact across languages. */
/**
 * Whisper treats the prompt as text that came *before* the audio, so it must read like
 * natural speech. (A "Terms: a, b, c" list leaked into transcripts as "Termin…".)
 */
const VOCAB_PROMPT =
	"The student answers a programming viva, talking about arrays, linked lists, hash maps, binary trees, recursion, pointers, and time complexity like O(n) and O(log n).";

/** Orpheus (English) voices offered to students. */
export const SERVER_VOICES = ["troy", "hannah", "austin", "diana", "daniel", "autumn"] as const;

/** Result of a real synthesis attempt, cached so status checks stay cheap. */
let ttsProbe: { ok: boolean; reason: string | null; at: number } | null = null;
const PROBE_TTL_OK = 30 * 60_000;
const PROBE_TTL_FAIL = 2 * 60_000;

async function serverTtsWorks(): Promise<{ ok: boolean; reason: string | null }> {
	if (ttsProbe && Date.now() - ttsProbe.at < (ttsProbe.ok ? PROBE_TTL_OK : PROBE_TTL_FAIL))
		return ttsProbe;
	try {
		await synthesizeSpeech("Ready.", env.VOICE_TTS_VOICE);
		ttsProbe = { ok: true, reason: null, at: Date.now() };
	} catch (err) {
		const msg = err instanceof Error ? err.message : "unavailable";
		ttsProbe = {
			ok: false,
			reason: /terms acceptance/i.test(msg)
				? "Natural voices need the Groq org admin to accept the Orpheus model terms in the Groq console."
				: msg.slice(0, 200),
			at: Date.now(),
		};
	}
	return ttsProbe;
}

export async function voiceProviderStatus() {
	const serverStt = env.VOICE_STT_PROVIDER === "groq" && groqConfigured();
	const configured = env.VOICE_TTS_PROVIDER === "groq" && groqConfigured();
	// Only advertise server voices that actually work, so the client never waits on a failing provider.
	const probe = configured ? await serverTtsWorks() : { ok: false, reason: null };
	const serverTts = configured && probe.ok;
	return {
		llm: groqConfigured() ? "groq" : null,
		stt: serverStt ? "groq-whisper" : "browser",
		sttModel: serverStt ? env.VOICE_STT_MODEL : null,
		tts: serverTts ? "groq-orpheus" : "browser",
		ttsVoices: serverTts ? [...SERVER_VOICES] : [],
		ttsDefaultVoice: env.VOICE_TTS_VOICE,
		/** Orpheus is English-only; other languages use browser voices. */
		ttsLanguages: serverTts ? ["en", "auto"] : [],
		ttsUnavailableReason: configured && !probe.ok ? probe.reason : null,
		voiceAvailable: groqConfigured(),
	};
}

export class SttUnavailableError extends Error {}
export class TtsUnavailableError extends Error {}

/** Orpheus accepts ≤200 characters per request, so long replies are split on sentence/word boundaries. */
export function splitForTts(text: string, max = 190): string[] {
	const sentences = text
		.replace(/\s+/g, " ")
		.trim()
		.match(/[^.!?]+[.!?]*\s*/g) ?? [text];
	const parts: string[] = [];
	let cur = "";
	const push = () => {
		if (cur.trim()) parts.push(cur.trim());
		cur = "";
	};
	for (const s of sentences) {
		if ((cur + s).length <= max) {
			cur += s;
			continue;
		}
		push();
		if (s.length <= max) {
			cur = s;
			continue;
		}
		for (const w of s.split(" ")) {
			if ((cur + w).length + 1 > max) push();
			cur += `${w} `;
		}
	}
	push();
	return parts.length ? parts : [text.slice(0, max)];
}

const ttsCache = new Map<string, Buffer>();

export async function synthesizeSpeech(text: string, voice: string): Promise<Buffer> {
	if (env.VOICE_TTS_PROVIDER !== "groq" || !env.GROQ_API_KEY)
		throw new TtsUnavailableError("Server text-to-speech is not configured.");
	const v = (SERVER_VOICES as readonly string[]).includes(voice) ? voice : env.VOICE_TTS_VOICE;
	const key = `${v}|${text}`;
	const hit = ttsCache.get(key);
	if (hit) return hit;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 20000);
	try {
		const res = await fetch("https://api.groq.com/openai/v1/audio/speech", {
			method: "POST",
			headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				model: env.VOICE_TTS_MODEL,
				input: text,
				voice: v,
				response_format: "wav",
			}),
			signal: controller.signal,
		});
		if (!res.ok) {
			const detail = await res.text().catch(() => "");
			throw new TtsUnavailableError(
				`Speech synthesis failed (HTTP ${res.status}) ${detail.slice(0, 200)}`,
			);
		}
		const buf = Buffer.from(await res.arrayBuffer());
		if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value as string);
		ttsCache.set(key, buf);
		return buf;
	} catch (err) {
		if (err instanceof TtsUnavailableError) throw err;
		throw new TtsUnavailableError(err instanceof Error ? err.message : "Speech synthesis failed");
	} finally {
		clearTimeout(timer);
	}
}

export async function transcribeAudio(
	audio: Buffer,
	mimeType: string,
	spokenLanguage: string,
	/** The question being answered: context that helps Whisper with names and terms. */
	context?: string,
): Promise<TranscriptionResult> {
	if (env.VOICE_STT_PROVIDER !== "groq" || !env.GROQ_API_KEY)
		throw new SttUnavailableError("Server speech recognition is not configured.");

	const ext = mimeType.includes("ogg")
		? "ogg"
		: mimeType.includes("mp4") || mimeType.includes("m4a")
			? "m4a"
			: mimeType.includes("wav")
				? "wav"
				: "webm";
	const form = new FormData();
	form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `answer.${ext}`);
	form.append("model", env.VOICE_STT_MODEL);
	form.append("response_format", "verbose_json");
	form.append("temperature", "0");
	// Whisper reads only the last ~224 prompt tokens: the question goes last so it is kept.
	form.append("prompt", buildWhisperPrompt(context));
	const lang = WHISPER_LANG[spokenLanguage];
	if (lang) form.append("language", lang);

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 30000);
	try {
		const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
			method: "POST",
			headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
			body: form,
			signal: controller.signal,
		});
		if (!res.ok) {
			const detail = await res.text().catch(() => "");
			throw new SttUnavailableError(
				`Transcription failed (HTTP ${res.status}) ${detail.slice(0, 160)}`,
			);
		}
		const data = (await res.json()) as {
			text?: string;
			language?: string;
			duration?: number;
			segments?: WhisperSegment[];
		};
		const { text, confidence } = filterSegments(data.text ?? "", data.segments);
		return {
			text,
			confidence,
			language: data.language ?? lang ?? null,
			durationSec: typeof data.duration === "number" ? data.duration : null,
		};
	} catch (err) {
		if (err instanceof SttUnavailableError) throw err;
		throw new SttUnavailableError(err instanceof Error ? err.message : "Transcription failed");
	} finally {
		clearTimeout(timer);
	}
}

/** Whisper hallucinates short stock phrases on silence/noise; treat those as empty. */
export function isLikelySilenceHallucination(text: string): boolean {
	const t = text
		.trim()
		.toLowerCase()
		.replace(/[.!?,]/g, "");
	if (t.length < 2) return true;
	return [
		"thank you",
		"thanks for watching",
		"thank you for watching",
		"you",
		"bye",
		"subscribe",
		"please subscribe",
	].includes(t);
}

export interface WhisperSegment {
	text: string;
	avg_logprob?: number;
	no_speech_prob?: number;
	compression_ratio?: number;
}

/**
 * Drops segments Whisper itself marks as probable silence/noise or that are highly
 * repetitive (classic hallucination), and returns an overall confidence (0..1).
 */
export function filterSegments(
	fullText: string,
	segments: WhisperSegment[] | undefined,
): { text: string; confidence: number | null } {
	if (!segments?.length) return { text: fullText.trim(), confidence: null };
	const kept = segments.filter((s) => {
		const noSpeech = s.no_speech_prob ?? 0;
		const logp = s.avg_logprob ?? 0;
		if (noSpeech > 0.6 && logp < -0.7) return false; // silence that was "transcribed"
		if ((s.compression_ratio ?? 0) > 2.4) return false; // repeated-phrase hallucination
		if (logp < -1.2) return false; // essentially a guess
		return true;
	});
	const text = kept
		.map((s) => s.text.trim())
		.join(" ")
		.trim();
	if (!kept.length) return { text: "", confidence: 0 };
	// exp(avg_logprob) ≈ per-token probability; weight by segment length.
	let wsum = 0;
	let total = 0;
	for (const s of kept) {
		const w = Math.max(1, s.text.length);
		wsum += w * Math.exp(Math.min(0, s.avg_logprob ?? 0));
		total += w;
	}
	return { text, confidence: Math.round((wsum / total) * 100) / 100 };
}

/** Prompt = natural sentence + the question being answered + names from the code. */
export function buildWhisperPrompt(context?: string): string {
	const ctx = (context ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
	return ctx ? `${VOCAB_PROMPT} ${ctx}` : VOCAB_PROMPT;
}

/** Below this, the transcript is shown for the student to confirm instead of auto-sent. */
export const LOW_CONFIDENCE = 0.55;

const words = (t: string) =>
	t
		.toLowerCase()
		.replace(/[^a-z0-9ऀ-෿\s]/g, " ")
		.split(/\s+/)
		.filter((w) => w.length > 2);

/**
 * True when a transcript is mostly a copy of text Whisper was primed with (its prompt
 * or the examiner's question) — what it produces from noise or unclear audio.
 */
export function echoesPrompt(transcript: string, sources: string[]): boolean {
	const t = words(transcript);
	if (t.length < 3) return false;
	return sources.some((src) => {
		const bag = new Set(words(src));
		if (!bag.size) return false;
		const overlap = t.filter((w) => bag.has(w)).length / t.length;
		return overlap >= 0.75;
	});
}
