import type { SentinelRuleId } from "./rules";

/**
 * Corrective instructions spoken and captioned by Integrity Sentinel.
 * English is the source text. Hindi, Telugu and Tamil were written for this
 * project and should be reviewed by a native speaker before production use.
 * Wording is neutral: instructions, never accusations.
 */

export type SentinelLang = "en" | "hi" | "te" | "ta";

export const LANGUAGES: { code: SentinelLang; label: string; bcp47: string }[] = [
  { code: "en", label: "English", bcp47: "en-IN" },
  { code: "hi", label: "हिन्दी", bcp47: "hi-IN" },
  { code: "te", label: "తెలుగు", bcp47: "te-IN" },
  { code: "ta", label: "தமிழ்", bcp47: "ta-IN" },
];

/** Short English titles for the warning card and the proctor timeline. */
export const RULE_TITLES: Record<SentinelRuleId, string> = {
  phone: "Mobile phone detected",
  multiple_people: "More than one person in view",
  face_not_visible: "Face not visible",
  study_material: "Study material in view",
  looking_away: "Not looking at the screen",
  eyes_closed: "Eyes closed",
  head_tilted: "Head tilted",
  mouth_movement: "Mouth movement",
  speech: "Talking detected",
  background_noise: "Background noise",
  tab_switch: "Left the exam tab",
  fullscreen_exit: "Full screen exited",
  camera_disconnected: "Camera disconnected",
  camera_covered: "Camera covered",
  camera_frozen: "Camera feed frozen",
  camera_blur: "Camera is blurry",
  low_light: "Poor lighting",
  overexposed: "Too much light on the camera",
  low_resolution: "Camera resolution too low",
  mic_unavailable: "Microphone unavailable",
  network_unstable: "Unstable connection",
};

type Catalogue = Record<SentinelRuleId, string> & { resolved: string };

export const MESSAGES: Record<SentinelLang, Catalogue> = {
  en: {
    phone: "Please put your mobile phone away and continue your examination.",
    multiple_people: "Please ensure that you are alone in the examination environment.",
    face_not_visible: "Please position your face within the camera frame.",
    study_material: "Please remove unauthorized study materials.",
    looking_away: "Please look straight at the screen.",
    eyes_closed: "Please keep your eyes open and on the screen.",
    head_tilted: "Please keep your head straight and face the screen.",
    mouth_movement: "Please avoid talking or moving your lips during the examination.",
    speech: "Please avoid talking during the examination.",
    background_noise: "Background noise detected. Please maintain a quiet environment.",
    tab_switch: "Please return to your examination tab.",
    fullscreen_exit: "Please return to fullscreen mode.",
    camera_disconnected: "Please reconnect your camera to continue monitoring.",
    camera_covered: "Please remove the obstruction from your camera.",
    camera_frozen: "Your camera feed appears frozen. Please check your camera.",
    camera_blur: "Please adjust your camera to improve image clarity.",
    low_light: "Please improve the lighting in your room.",
    overexposed: "There is too much light on your camera. Please move away from bright light.",
    low_resolution: "Your camera resolution is too low to monitor the exam. Please use a better camera or raise its resolution.",
    mic_unavailable: "Please check your microphone connection.",
    network_unstable: "Your connection appears unstable. Please check your internet connection.",
    resolved: "Thank you. The issue has been resolved.",
  },
  hi: {
    phone: "कृपया अपना मोबाइल फ़ोन दूर रखें और परीक्षा जारी रखें।",
    multiple_people: "कृपया सुनिश्चित करें कि परीक्षा के दौरान आप अकेले हैं।",
    face_not_visible: "कृपया अपना चेहरा कैमरे के फ़्रेम के अंदर रखें।",
    study_material: "कृपया अनधिकृत अध्ययन सामग्री हटा दें।",
    looking_away: "कृपया सीधे स्क्रीन की ओर देखें।",
    eyes_closed: "कृपया अपनी आँखें खुली रखें और स्क्रीन पर देखें।",
    head_tilted: "कृपया अपना सिर सीधा रखें और स्क्रीन की ओर देखें।",
    mouth_movement: "कृपया परीक्षा के दौरान बात न करें और होंठ न हिलाएँ।",
    speech: "कृपया परीक्षा के दौरान बात न करें।",
    background_noise: "पृष्ठभूमि में शोर है। कृपया शांत वातावरण बनाए रखें।",
    tab_switch: "कृपया परीक्षा टैब पर वापस आएँ।",
    fullscreen_exit: "कृपया फ़ुलस्क्रीन मोड पर वापस आएँ।",
    camera_disconnected: "कृपया निगरानी जारी रखने के लिए अपना कैमरा फिर से कनेक्ट करें।",
    camera_covered: "कृपया अपने कैमरे के सामने से रुकावट हटाएँ।",
    camera_frozen: "आपका कैमरा फ़ीड रुका हुआ लगता है। कृपया अपना कैमरा जाँचें।",
    camera_blur: "आपका कैमरा धुंधला दिख रहा है। कृपया इसे ठीक करें।",
    low_light: "कृपया अपने कमरे में रोशनी बढ़ाएँ।",
    overexposed: "आपके कैमरे पर बहुत अधिक रोशनी है। कृपया तेज़ रोशनी से दूर हटें।",
    low_resolution: "आपके कैमरे का रिज़ॉल्यूशन परीक्षा की निगरानी के लिए बहुत कम है। कृपया बेहतर कैमरा उपयोग करें।",
    mic_unavailable: "कृपया अपना माइक्रोफ़ोन कनेक्शन जाँचें।",
    network_unstable: "आपका कनेक्शन अस्थिर लगता है। कृपया अपना इंटरनेट कनेक्शन जाँचें।",
    resolved: "धन्यवाद, समस्या ठीक हो गई है।",
  },
  te: {
    phone: "దయచేసి మీ మొబైల్ ఫోన్‌ను పక్కన పెట్టి పరీక్షను కొనసాగించండి.",
    multiple_people: "దయచేసి పరీక్ష సమయంలో మీరు ఒంటరిగా ఉన్నారని నిర్ధారించుకోండి.",
    face_not_visible: "దయచేసి మీ ముఖాన్ని కెమెరా ఫ్రేమ్‌లో ఉంచండి.",
    study_material: "దయచేసి అనుమతి లేని అధ్యయన సామగ్రిని తొలగించండి.",
    looking_away: "దయచేసి నేరుగా స్క్రీన్ వైపు చూడండి.",
    eyes_closed: "దయచేసి మీ కళ్ళు తెరిచి స్క్రీన్ వైపు చూడండి.",
    head_tilted: "దయచేసి మీ తలను నిటారుగా ఉంచి స్క్రీన్ వైపు చూడండి.",
    mouth_movement: "దయచేసి పరీక్ష సమయంలో మాట్లాడకండి, పెదవులు కదపకండి.",
    speech: "దయచేసి పరీక్ష సమయంలో మాట్లాడకండి.",
    background_noise: "నేపథ్యంలో శబ్దం వినిపిస్తోంది. దయచేసి నిశ్శబ్ద వాతావరణాన్ని కొనసాగించండి.",
    tab_switch: "దయచేసి పరీక్ష ట్యాబ్‌కు తిరిగి రండి.",
    fullscreen_exit: "దయచేసి ఫుల్‌స్క్రీన్ మోడ్‌కు తిరిగి రండి.",
    camera_disconnected: "పర్యవేక్షణ కొనసాగించడానికి దయచేసి మీ కెమెరాను మళ్లీ కనెక్ట్ చేయండి.",
    camera_covered: "దయచేసి మీ కెమెరాకు ఉన్న అడ్డంకిని తొలగించండి.",
    camera_frozen: "మీ కెమెరా దృశ్యం ఆగిపోయినట్లుంది. దయచేసి మీ కెమెరాను తనిఖీ చేయండి.",
    camera_blur: "మీ కెమెరా మసకగా ఉంది. దయచేసి దాన్ని సరిచేయండి.",
    low_light: "దయచేసి మీ గదిలో వెలుతురును పెంచండి.",
    overexposed: "మీ కెమెరాపై వెలుతురు ఎక్కువగా ఉంది. దయచేసి ప్రకాశవంతమైన కాంతి నుండి దూరంగా జరగండి.",
    low_resolution: "పరీక్ష పర్యవేక్షణకు మీ కెమెరా రిజల్యూషన్ చాలా తక్కువగా ఉంది. దయచేసి మెరుగైన కెమెరాను ఉపయోగించండి.",
    mic_unavailable: "దయచేసి మీ మైక్రోఫోన్ కనెక్షన్‌ను తనిఖీ చేయండి.",
    network_unstable: "మీ కనెక్షన్ అస్థిరంగా ఉంది. దయచేసి మీ ఇంటర్నెట్ కనెక్షన్‌ను తనిఖీ చేయండి.",
    resolved: "ధన్యవాదాలు, సమస్య పరిష్కరించబడింది.",
  },
  ta: {
    phone: "தயவுசெய்து உங்கள் கைபேசியை ஒதுக்கி வைத்துவிட்டு தேர்வைத் தொடருங்கள்.",
    multiple_people: "தேர்வின் போது நீங்கள் தனியாக இருப்பதை உறுதிசெய்யுங்கள்.",
    face_not_visible: "தயவுசெய்து உங்கள் முகத்தை கேமரா சட்டகத்திற்குள் வைத்திருங்கள்.",
    study_material: "தயவுசெய்து அனுமதிக்கப்படாத படிப்புப் பொருட்களை அகற்றுங்கள்.",
    looking_away: "தயவுசெய்து நேராகத் திரையைப் பாருங்கள்.",
    eyes_closed: "தயவுசெய்து கண்களைத் திறந்து திரையைப் பாருங்கள்.",
    head_tilted: "தயவுசெய்து தலையை நேராக வைத்து திரையைப் பாருங்கள்.",
    mouth_movement: "தேர்வின் போது தயவுசெய்து பேசவோ உதடுகளை அசைக்கவோ வேண்டாம்.",
    speech: "தேர்வின் போது தயவுசெய்து பேசுவதைத் தவிர்க்கவும்.",
    background_noise: "பின்னணியில் சத்தம் கேட்கிறது. தயவுசெய்து அமைதியான சூழலைப் பேணுங்கள்.",
    tab_switch: "தயவுசெய்து தேர்வுத் தாவலுக்குத் திரும்புங்கள்.",
    fullscreen_exit: "தயவுசெய்து முழுத்திரை பயன்முறைக்குத் திரும்புங்கள்.",
    camera_disconnected: "கண்காணிப்பைத் தொடர தயவுசெய்து உங்கள் கேமராவை மீண்டும் இணைக்கவும்.",
    camera_covered: "தயவுசெய்து உங்கள் கேமராவின் முன் உள்ள தடையை அகற்றுங்கள்.",
    camera_frozen: "உங்கள் கேமரா காட்சி நின்றுவிட்டது போல் தெரிகிறது. தயவுசெய்து கேமராவைச் சரிபாருங்கள்.",
    camera_blur: "உங்கள் கேமரா மங்கலாகத் தெரிகிறது. தயவுசெய்து அதைச் சரிசெய்யுங்கள்.",
    low_light: "தயவுசெய்து உங்கள் அறையில் வெளிச்சத்தை அதிகரியுங்கள்.",
    overexposed: "உங்கள் கேமராவில் அதிக வெளிச்சம் படுகிறது. தயவுசெய்து பிரகாசமான ஒளியிலிருந்து விலகுங்கள்.",
    low_resolution: "தேர்வைக் கண்காணிக்க உங்கள் கேமராவின் தெளிவுத்திறன் மிகக் குறைவு. தயவுசெய்து சிறந்த கேமராவைப் பயன்படுத்துங்கள்.",
    mic_unavailable: "தயவுசெய்து உங்கள் மைக்ரோஃபோன் இணைப்பைச் சரிபாருங்கள்.",
    network_unstable: "உங்கள் இணைப்பு நிலையற்றதாக உள்ளது. தயவுசெய்து உங்கள் இணைய இணைப்பைச் சரிபாருங்கள்.",
    resolved: "நன்றி, சிக்கல் சரிசெய்யப்பட்டது.",
  },
};

export function message(lang: SentinelLang, key: SentinelRuleId | "resolved"): string {
  return MESSAGES[lang]?.[key] ?? MESSAGES.en[key];
}
