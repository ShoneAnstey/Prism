// tts.js — browser-only text-to-speech, best-effort voice selection.

const FEMALE_HINTS = [
    'Google UK English Female',
    'Microsoft Sonia', 'Microsoft Hazel', 'Microsoft Libby', 'Microsoft Aria',
    'Samantha', 'Karen', 'Serena', 'Moira', 'Tessa',
    'female', 'woman',
];
const QUALITY_TOKENS = ['Online', 'Natural', 'Enhanced', 'Premium', 'Neural'];

function listVoices() {
    if (typeof speechSynthesis === 'undefined') return [];
    return speechSynthesis.getVoices() || [];
}

function isHighQuality(v) {
    return v?.name && QUALITY_TOKENS.some(t => v.name.includes(t));
}

function findBestForHint(candidates, hint) {
    const matches = candidates.filter(v => v.name.includes(hint));
    if (!matches.length) return null;
    return matches.find(isHighQuality) || matches[0];
}

function pickVoice() {
    const voices = listVoices();
    if (!voices.length) return null;
    const enGB = voices.filter(v => /en[-_]GB/i.test(v.lang));
    const enUS = voices.filter(v => /en[-_]US/i.test(v.lang));
    const enAny = voices.filter(v => /^en/i.test(v.lang));
    for (const group of [enGB, enUS, enAny]) {
        for (const hint of FEMALE_HINTS) {
            const v = findBestForHint(group, hint);
            if (v) return v;
        }
    }
    return enGB[0] || enAny[0] || voices[0] || null;
}

// Voices load async — resolve once before first speak.
let voicesReady = false;
function ensureVoicesLoaded() {
    if (voicesReady || typeof speechSynthesis === 'undefined') return Promise.resolve();
    if (listVoices().length) { voicesReady = true; return Promise.resolve(); }
    return new Promise(resolve => {
        const done = () => { voicesReady = true; resolve(); };
        speechSynthesis.addEventListener('voiceschanged', done, { once: true });
        setTimeout(done, 800); // some browsers never fire it
    });
}

export function isAvailable() {
    return typeof speechSynthesis !== 'undefined'
        && typeof SpeechSynthesisUtterance !== 'undefined';
}

// Split text into short, sentence-sized chunks. Long single utterances trip a
// Chromium bug where the engine repeats/loops the text, so we queue small ones.
function chunkText(text, maxLen = 200) {
    const sentences = String(text).match(/[^.!?]+[.!?]*\s*/g) || [String(text)];
    const chunks = [];
    let buf = '';
    for (const s of sentences) {
        if ((buf + s).length > maxLen && buf) { chunks.push(buf.trim()); buf = ''; }
        buf += s;
    }
    if (buf.trim()) chunks.push(buf.trim());
    return chunks.filter(Boolean);
}

export async function speak(text, { rate = 0.95, pitch = 1.05, volume = 0.85 } = {}) {
    if (!isAvailable() || !text) return;
    await ensureVoicesLoaded();
    speechSynthesis.cancel();            // stop anything currently speaking
    const v = pickVoice();
    for (const chunk of chunkText(text)) {
        const u = new SpeechSynthesisUtterance(chunk);
        if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = 'en-GB'; }
        u.rate = rate; u.pitch = pitch; u.volume = volume;
        speechSynthesis.speak(u);
    }
}

export function stop() {
    if (isAvailable()) speechSynthesis.cancel();
}
