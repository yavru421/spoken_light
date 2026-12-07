import { handleAuthAndAdminRoutes, jsonResponse } from "./auth.js";
import {
  checkDailySpendAlert,
  handleTelegramGateRoutes,
  isServiceKilled,
  notifyLiveStreamStart,
  verifyBoothAccess
} from "./tg-gate.js";

const PROFANITY_PATTERN = /\b(motherfuck\w*|fuck\w*|fck\w*|shit\w*|bullshit\w*|damn\w*|dammit|hell\b|bitch\w*|bastard\w*|asshole\w*|crap\w*|piss\w*|dick\w*|cock\w*|pussy\w*|cunt\w*|slut\w*|whore\w*|nigger\w*|nigga\w*|faggot\w*|retard\w*)\b/i;

const BANNED_HALLUCINATIONS = [
  "thank you for watching",
  "thanks for watching",
  "please subscribe",
  "subscribe to our channel",
  "subtitles by",
  "transcript by",
  "translated by",
  "amara.org",
  "you're watching",
  "please like and subscribe",
  "see you next time",
  "the end.",
  "captioned by",
  "scribie.com",
  "copyright",
  "all rights reserved",
  "www.",
  "subtitles created by",
  "watching",
  "like and subscribe",
  "subtitles unavailable",
  "world",
  "1.5%",
  "1.5%;",
  "bring it in",
  "damage"
];

const PHANTOM_NOISE_TOKENS = new Set([
  "world", "you", "thanks", "bye", "watching", "subscribe", "subtitles", "yeah", "yes", "no",
  "amen", "hello", "hey", "okay", "so", "and", "the", "a", "1.5%", "1.5%;", "1.5", "bring", "damage"
]);

function isHallucinationOrProfane(text) {
  if (!text) return true;
  let clean = text.trim();
  if (clean.length === 0) return true;

  // Drop noise symbols, code, percentages, math, and non-English scripts
  if (/[~♪♫\[\]\(\)\*<>_{}\\]/.test(clean)) return true;
  if (/[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7AF\uD7B0-\uD7FF]/.test(clean)) return true;
  if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/.test(clean)) return true;
  if (/[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF]/.test(clean)) return true;

  // Reject punctuation-heavy, math, percent, or code artifacts (e.g. '1.5%;')
  if (/^[\d\s\.\,\%\;\:\-\_\$\#\@\!\?\(\)\[\]\{\}\/\\\|~`"'+=]+$/.test(clean)) return true;
  if (!/[a-zA-Z]{2,}/.test(clean)) return true;

  // Profanity filter
  if (PROFANITY_PATTERN.test(clean)) return true;

  // Common Whisper silence hallucinations
  const lower = clean.toLowerCase();
  const stripped = lower.replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"'’]/g, "").replace(/\s+/g, ' ').trim();

  if (BANNED_HALLUCINATIONS.some(p => stripped === p || stripped.startsWith(p + " ") || stripped.endsWith(" " + p))) return true;

  // Reject single isolated phantom noise words emitted during silence pauses
  const words = stripped.split(/\s+/);
  if (words.length === 1 && PHANTOM_NOISE_TOKENS.has(words[0])) return true;

  // Character repetition loops (e.g. 'aaaaa')
  if (/(.)\1{4,}/.test(clean)) return true;

  // Whisper Phrase Repetition Loops (e.g. 'se on se että se on se')
  // Checks if any word or phrase sequence repeats 3 or more times consecutively
  if (/\b(.+?)(?:\s+\1){3,}\b/i.test(clean)) return true;
  
  // Specific fallback check for the Finnish Whisper hallucination
  if (lower.includes("se on se") || lower.includes("että se on")) return true;

  return false;
}

function isSingingOrMusic(text) {
  if (!text) return false;
  const clean = text.trim();
  if (clean.length === 0) return false;
  const lower = clean.toLowerCase();

  // 1. Musical notes and symbols emitted by Whisper during audio playback
  if (/[♪♫♬♩]/.test(clean)) return true;

  // 2. Whisper descriptive musical/choral brackets
  if (/\b(singing|choir|vocalizing|humming|music playing|background music|organ music|gospel music|piano music)\b/i.test(clean)) return true;
  if (/^[\(\[\{].*?(music|singing|song|choir|melody|hymn).*?[\)\]\}]$/i.test(clean)) return true;

  // 3. Repeated lyric syllables or repetitive worship loops (e.g. "la la la", "hallelujah hallelujah", "holy holy holy")
  if (/\b(la|na|ooh|aah|whoa|yeah|amen|hallelujah|holy|glory|praise|worthy|reign|hosanna)(?:\s+\1){2,}\b/i.test(lower)) return true;

  // 4. Any 1-4 word lyric phrase repeated 3+ times consecutively (classic Whisper singing beam search loop)
  if (/\b([a-zA-Z0-9']+(?:\s+[a-zA-Z0-9']+){0,3})(?:\s+\1){2,}\b/i.test(lower)) return true;

  return false;
}

const BIBLICAL_REPLACEMENTS = [
  // Names of God, Christ & The Trinity
  [/\bjesus christ\b/gi, "Jesus Christ"],
  [/\bjesus\b/gi, "Jesus"],
  [/\bchrist\b/gi, "Christ"],
  [/\bholy spirit\b/gi, "Holy Spirit"],
  [/\bholy ghost\b/gi, "Holy Ghost"],
  [/\bfruit of the spirit\b/gi, "fruit of the Spirit"],
  [/\bthe spirit\b/gi, "the Spirit"],
  [/\bgod's\b/gi, "God's"],
  [/\bgod\b/gi, "God"],
  [/\bthe lord\b/gi, "the Lord"],
  [/\bour lord\b/gi, "our Lord"],
  [/\blord god\b/gi, "Lord God"],
  [/\byahweh\b/gi, "Yahweh"],
  [/\bjehovah\b/gi, "Jehovah"],
  [/\bmessiah\b/gi, "Messiah"],
  [/\bsavior\b/gi, "Savior"],
  [/\balmighty god\b/gi, "Almighty God"],
  [/\bking of kings\b/gi, "King of Kings"],
  [/\blord of lords\b/gi, "Lord of Lords"],

  // Books of the Bible (Numbered)
  [/\b(1st|first)\s+samuel\b/gi, "1 Samuel"],
  [/\b(2nd|second)\s+samuel\b/gi, "2 Samuel"],
  [/\b(1st|first)\s+kings\b/gi, "1 Kings"],
  [/\b(2nd|second)\s+kings\b/gi, "2 Kings"],
  [/\b(1st|first)\s+chronicles\b/gi, "1 Chronicles"],
  [/\b(2nd|second)\s+chronicles\b/gi, "2 Chronicles"],
  [/\b(1st|first)\s+corinthians\b/gi, "1 Corinthians"],
  [/\b(2nd|second)\s+corinthians\b/gi, "2 Corinthians"],
  [/\b(1st|first)\s+thessalonians\b/gi, "1 Thessalonians"],
  [/\b(2nd|second)\s+thessalonians\b/gi, "2 Thessalonians"],
  [/\b(1st|first)\s+timothy\b/gi, "1 Timothy"],
  [/\b(2nd|second)\s+timothy\b/gi, "2 Timothy"],
  [/\b(1st|first)\s+peter\b/gi, "1 Peter"],
  [/\b(2nd|second)\s+peter\b/gi, "2 Peter"],
  [/\b(1st|first)\s+john\b/gi, "1 John"],
  [/\b(2nd|second)\s+john\b/gi, "2 John"],
  [/\b(3rd|third)\s+john\b/gi, "3 John"],

  // Books of the Bible (Canonical)
  [/\bgenesis\b/gi, "Genesis"],
  [/\bexodus\b/gi, "Exodus"],
  [/\bleviticus\b/gi, "Leviticus"],
  [/\bdeuteronomy\b/gi, "Deuteronomy"],
  [/\bjoshua\b/gi, "Joshua"],
  [/\bjudges\b/gi, "Judges"],
  [/\bruth\b/gi, "Ruth"],
  [/\bnehemiah\b/gi, "Nehemiah"],
  [/\besther\b/gi, "Esther"],
  [/\bpsalms\b/gi, "Psalms"],
  [/\bpsalm\b/gi, "Psalm"],
  [/\bproverbs\b/gi, "Proverbs"],
  [/\becclesiastes\b/gi, "Ecclesiastes"],
  [/\bsong of solomon\b/gi, "Song of Solomon"],
  [/\bisaiah\b/gi, "Isaiah"],
  [/\bjeremiah\b/gi, "Jeremiah"],
  [/\blamentations\b/gi, "Lamentations"],
  [/\bezekiel\b/gi, "Ezekiel"],
  [/\bdaniel\b/gi, "Daniel"],
  [/\bhosea\b/gi, "Hosea"],
  [/\bmatthew\b/gi, "Matthew"],
  [/\bromans\b/gi, "Romans"],
  [/\bgalatians\b/gi, "Galatians"],
  [/\bephesians\b/gi, "Ephesians"],
  [/\bphilippians\b/gi, "Philippians"],
  [/\bcolossians\b/gi, "Colossians"],
  [/\bphilemon\b/gi, "Philemon"],
  [/\bhebrews\b/gi, "Hebrews"],
  [/\brevelation\b/gi, "Revelation"],

  // Major Biblical Figures & Places
  [/\babraham\b/gi, "Abraham"],
  [/\bisaac\b/gi, "Isaac"],
  [/\bjacob\b/gi, "Jacob"],
  [/\bmoses\b/gi, "Moses"],
  [/\bdavid\b/gi, "David"],
  [/\bsolomon\b/gi, "Solomon"],
  [/\belijah\b/gi, "Elijah"],
  [/\belisha\b/gi, "Elisha"],
  [/\bjohn the baptist\b/gi, "John the Baptist"],
  [/\bapostle paul\b/gi, "Apostle Paul"],
  [/\bapostle peter\b/gi, "Apostle Peter"],
  [/\blazarus\b/gi, "Lazarus"],
  [/\bnicodemus\b/gi, "Nicodemus"],
  [/\bcalvary\b/gi, "Calvary"],
  [/\bbaptist\b/gi, "Baptist"],
  [/\bjerusalem\b/gi, "Jerusalem"],
  [/\bbethlehem\b/gi, "Bethlehem"],
  [/\bnazareth\b/gi, "Nazareth"],
  [/\bgolgotha\b/gi, "Golgotha"],
  [/\bgethsemane\b/gi, "Gethsemane"],
  [/\bbabylon\b/gi, "Babylon"],
  [/\bisrael\b/gi, "Israel"],
  [/\bking james\b/gi, "King James"],

  // Theological & Church Vocabulary Homophone Corrections
  [/\bthe scripture\b/gi, "the Scripture"],
  [/\bthe scriptures\b/gi, "the Scriptures"],
  [/\bthe gospel\b/gi, "the Gospel"],
  [/\bthe resurrection\b/gi, "the Resurrection"],
  [/\bthe crucifixion\b/gi, "the Crucifixion"],
  [/\bold testament\b/gi, "Old Testament"],
  [/\bnew testament\b/gi, "New Testament"],
  [/\bthe altar\b/gi, "the altar"],
  [/\bthe altars\b/gi, "the altars"],
  [/\baltar call\b/gi, "altar call"],

  // Pastor Jay & Local Proper Nouns / Biblical Lexicon Normalization
  [/\bpastor\s+(?:tim|jay|j)\b/gi, "Pastor Jay"],
  [/\bcalvary\s+baptist(?:\s+church)?\b/gi, (m) => /church/i.test(m) ? "Calvary Baptist Church" : "Calvary Baptist"],
  [/\bprosopo\s*lempsia\b/gi, "prosopolempsia"],
  [/\bnebuchadnezzar\b/gi, "Nebuchadnezzar"],
  [/\bhabakkuk\b/gi, "Habakkuk"],
  [/\bmephibosheth\b/gi, "Mephibosheth"],
  [/\bmelchizedek\b/gi, "Melchizedek"],
  [/\bzerubbabel\b/gi, "Zerubbabel"],
  [/\bbarnabas\b/gi, "Barnabas"],
  [/\bepaphroditus\b/gi, "Epaphroditus"],
  [/\bonesimus\b/gi, "Onesimus"],
  [/\bcapernaum\b/gi, "Capernaum"],
  [/\bweyauwega\b/gi, "Weyauwega"],
  [/\boconomowoc\b/gi, "Oconomowoc"],
  [/\bwaukesha\b/gi, "Waukesha"],
  [/\bmanitowoc\b/gi, "Manitowoc"],
  [/\bfond\s+du\s+lac\b/gi, "Fond du Lac"],
  [/\bsheboygan\b/gi, "Sheboygan"],
  [/\bchequamegon\b/gi, "Chequamegon"],
  [/\bmenards\b/gi, "Menards"],
  [/\bdondlinger\b/gi, "Dondlinger"],

  // Acoustic & Homophone Corrections from Live Preaching
  [/\bsmall time\b/gi, "small tongue"],
  [/\bthe topic of the time\b/gi, "the topic of the tongue"],
  [/\bsmall memory\b/gi, "small member"],
  [/\bhe's pulling\s+perfect\b/gi, "he is a perfect man"],
  [/\bbrighten his own body\b/gi, "bridle his whole body"],
  [/\bbridal(?:ist)?\b/gi, "bridle"],
  [/\bthe bear or supply\b/gi, "the course of life"],
  [/\bfull of delusion\b/gi, "full of deadly poison"],
  [/\bblessing and nursing\b/gi, "blessing and cursing"],
  [/\bcan't affect my brother's marriage\b/gi, "can a fig tree, my brothers, bear olives"],
  [/\bAll ads are a great find\b/gi, "or a grapevine produce figs"],
  [/\bNeither can assault on you\b/gi, "neither can salt water produce"],
  [/\bminister to our Son\b/gi, "minister to our soul"],
  [/\bviral world\b/gi, "fire, a world"],
  [/\bJames\s+119\b/gi, "James 1:19"],
  [/\bJames\s+7:6\b/gi, "James 1:6"],

  // Preaching Homophones & Speech Slips from Pastor J Test Run
  [/\bthe tumor feels\b/gi, "the tongue reveals"],
  [/\btumor feels\b/gi, "tongue reveals"],
  [/\bthe temper reveals\b/gi, "the tongue reveals"],
  [/\btemper reveals\b/gi, "tongue reveals"],
  [/\btransform the tone\b/gi, "transform the tongue"],
  [/\btalk about the time\b/gi, "talk about the tongue"],
  [/\bfood teach\b/gi, "who teach"],
  [/\bpretty much a literate\b/gi, "pretty much illiterate"],
  [/\bMatthew\s+(?:and\s+teen|18)\b/gi, "Matthew 18"],
  [/\bverse 60\b/gi, "verse 6"],
  [/\bgreat no stone\b/gi, "great millstone"],
  [/\bthrown into the dead[\s\.\,]+next at the sea\b/gi, "drowned in the depth of the sea"],
  [/\bdo let us pray\b/gi, "be led astray"],

  // James Preaching Homophones: "God doesn't demand perfection, He demands progress"
  [/\bGod doesn't demand profession\b/gi, "God doesn't demand perfection, He demands progress"],
  [/\bGod doesn't demand perfection(?:,)? he demands\b/gi, "God doesn't demand perfection, He demands progress"],
  [/\bthe tongue reveals\b/gi, "the tongue reveals"],
  [/\btongue reveals\b/gi, "tongue reveals"],
  [/\bdemand profession\b/gi, "demand perfection"],
  [/\bdemands profession\b/gi, "demands perfection"],
  [/\bdemand perfect[\s\.\,]+(?:I appreciate\s+)?he demands\b/gi, "demand perfection; He demands"]
];

const BIBLE_BOOKS_REGEX_STR = "Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|1\\s+Samuel|2\\s+Samuel|1\\s+Kings|2\\s+Kings|1\\s+Chronicles|2\\s+Chronicles|Ezra|Nehemiah|Esther|Job|Psalms|Psalm|Proverbs|Ecclesiastes|Song\\s+of\\s+Solomon|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|1\\s+Corinthians|2\\s+Corinthians|Galatians|Ephesians|Philippians|Colossians|1\\s+Thessalonians|2\\s+Thessalonians|1\\s+Timothy|2\\s+Timothy|Titus|Philemon|Hebrews|James|1\\s+Peter|2\\s+Peter|1\\s+John|2\\s+John|3\\s+John|Jude|Revelation";

const SPOKEN_NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
};

function parseSpokenSmallNumber(phrase) {
  if (!phrase) return null;
  const clean = phrase.toLowerCase().replace(/-/g, " ").trim();
  if (/^\d{1,3}$/.test(clean)) return parseInt(clean, 10);
  const parts = clean.split(/\s+/).filter(Boolean);
  let total = 0;
  for (const p of parts) {
    if (p === "hundred") {
      total = (total || 1) * 100;
    } else if (SPOKEN_NUMBER_WORDS[p] !== undefined) {
      total += SPOKEN_NUMBER_WORDS[p];
    } else {
      return null;
    }
  }
  return total > 0 && total <= 176 ? total : null;
}

const SPOKEN_NUM_TOKEN = "(?:\\d{1,3}|(?:one\\s+hundred(?:\\s+and)?\\s+)?(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-]+(?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|one|two|three|four|five|six|seven|eight|nine)";

const SPOKEN_CHAPTER_VERSE_WORDS_PATTERN = new RegExp(
  `\\b(${BIBLE_BOOKS_REGEX_STR})\\s+(?:chapter\\s+)?(${SPOKEN_NUM_TOKEN})(?:\\s*,\\s*|\\s+)(?:verses?\\s+)?(${SPOKEN_NUM_TOKEN})(?:\\s*(?:to|through|thru|-)\\s*(${SPOKEN_NUM_TOKEN}))?\\b`,
  "gi"
);

// Matches spoken variations (e.g. "John chapter 3 verse 16" or "Romans 8 28") and normalizes them to "John 3:16"
const SPOKEN_SCRIPTURE_PATTERN = new RegExp(
  `\\b(${BIBLE_BOOKS_REGEX_STR})\\s+(?:chapter\\s+)?(\\d{1,3})(?:\\s*,\\s*|\\s+)(?:verses?\\s+)?(\\d{1,3})(?:\\s*(?:to|through|thru|-)\\s*(\\d{1,3}))?\\b`,
  "gi"
);

// Matches already-formatted scripture references (e.g., "John 3:16", "Romans 8:28", "1 Corinthians 13:4-8")
const DETECT_SCRIPTURE_PATTERN = new RegExp(
  `\\b(${BIBLE_BOOKS_REGEX_STR})\\s+(\\d{1,3}):(\\d{1,3}(?:-\\d{1,3})?)\\b`,
  "gi"
);

const GENERAL_PROPER_NOUN_REPLACEMENTS = [
  [/\bweyauwega\b/gi, "Weyauwega"],
  [/\boconomowoc\b/gi, "Oconomowoc"],
  [/\bwaukesha\b/gi, "Waukesha"],
  [/\bmanitowoc\b/gi, "Manitowoc"],
  [/\bfond\s+du\s+lac\b/gi, "Fond du Lac"],
  [/\bsheboygan\b/gi, "Sheboygan"],
  [/\bchequamegon\b/gi, "Chequamegon"],
  [/\bmenards\b/gi, "Menards"],
  [/\bdondlinger\b/gi, "Dondlinger"],
  [/\bspoken\s+light\b/gi, "Spoken Light"],
  [/\bcalvary\s+baptist(?:\s+church)?\b/gi, (m) => /church/i.test(m) ? "Calvary Baptist Church" : "Calvary Baptist"]
];

function isChurchTenant(tenantId) {
  if (!tenantId || typeof tenantId !== "string") return true;
  const clean = tenantId.trim().toLowerCase();
  return clean === "calvary" || /(?:church|baptist|chapel|ministry|sermon|fellowship|gospel)/i.test(clean);
}

function defaultPresetForTenant(tenantId) {
  return isChurchTenant(tenantId) ? "church" : "general";
}

function normalizeSttMode(mode) {
  if (!mode || typeof mode !== "string") return "nova-3";
  const clean = mode.trim().toLowerCase();
  return (clean === "whisper" || clean === "whisper-turbo" || clean === "eco") ? "whisper-turbo" : "nova-3";
}

function formatCaption(text, preset = "general", tenantId = null) {
  if (!text) return "";
  let clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length === 0) return "";

  const applyBiblical = preset === "church" || (tenantId ? isChurchTenant(tenantId) && preset !== "community" : false);

  if (applyBiblical) {
    // Apply Biblical and Theological Dictionary Replacements
    for (const [pattern, replacement] of BIBLICAL_REPLACEMENTS) {
      clean = clean.replace(pattern, replacement);
    }

    // Convert spoken word numbers in scripture references (e.g. "John chapter three verse sixteen" or "Genesis one one" -> "Genesis 1:1")
    clean = clean.replace(SPOKEN_CHAPTER_VERSE_WORDS_PATTERN, (match, book, chRaw, vsRaw, vsEndRaw) => {
      const ch = parseSpokenSmallNumber(chRaw);
      const vs = parseSpokenSmallNumber(vsRaw);
      if (!ch || !vs) return match;
      const vsEnd = vsEndRaw ? parseSpokenSmallNumber(vsEndRaw) : null;
      return vsEnd ? `${book} ${ch}:${vs}-${vsEnd}` : `${book} ${ch}:${vs}`;
    });

    // Convert single-chapter spoken words (e.g. "Leviticus chapter seven" -> "Leviticus chapter 7")
    clean = clean.replace(
      new RegExp(`\\b(${BIBLE_BOOKS_REGEX_STR})\\s+chapter\\s+(${SPOKEN_NUM_TOKEN})\\b`, "gi"),
      (match, book, chRaw) => {
        const ch = parseSpokenSmallNumber(chRaw);
        return ch ? `${book} chapter ${ch}` : match;
      }
    );

    // Convert spoken numeric scripture variations (e.g. "John chapter 3 verse 16" or "Romans 8 28") -> "John 3:16"
    clean = clean.replace(SPOKEN_SCRIPTURE_PATTERN, (match, book, ch, vs, vsEnd) => {
      return vsEnd ? `${book} ${ch}:${vs}-${vsEnd}` : `${book} ${ch}:${vs}`;
    });

    // Convert 3-digit and 4-digit unspaced spoken scriptures (e.g. "James 119" -> "James 1:19", "Proverbs 1821" -> "Proverbs 18:21", "Matthew 1806" -> "Matthew 18:6")
    clean = clean.replace(new RegExp(`\\b(${BIBLE_BOOKS_REGEX_STR})\\s+(\\d{1,2})(\\d{2})\\b`, "gi"), (match, book, ch, vs) => {
      return `${book} ${ch}:${parseInt(vs, 10)}`;
    });
  } else {
    for (const [pattern, replacement] of GENERAL_PROPER_NOUN_REPLACEMENTS) {
      clean = clean.replace(pattern, replacement);
    }
  }

  clean = clean.charAt(0).toUpperCase() + clean.slice(1);
  if (clean.endsWith(',')) clean = clean.slice(0, -1);
  return clean;
}

const CONTEXT_PRESETS = {
  general: {
    id: "general",
    label: "General / Live Event",
    prompt: "Clear spoken presentation, meeting, or live broadcast. Natural phrasing, accurate punctuation, and proper names."
  },
  church: {
    id: "church",
    label: "Church / Sermon",
    prompt: "Church service and sermon: Holy Bible, Scripture, Gospel, Jesus Christ, Holy Spirit, Faith, Grace, Salvation, Old Testament, New Testament, chapter, verse."
  },
  community: {
    id: "community",
    label: "School / Municipal / Community",
    prompt: "Public meeting, school board, city council, community announcement, registration, schedule, safety, Central Wisconsin."
  }
};

function normalizeContextPreset(preset) {
  if (!preset || typeof preset !== "string") return "general";
  const clean = preset.trim().toLowerCase();
  return CONTEXT_PRESETS[clean] ? clean : "general";
}

const SUPPORTED_LANGUAGES = {
  en: { code: "en", name: "English", native: "English", m2m: "en" },
  es: { code: "es", name: "Spanish", native: "Español", m2m: "es" },
  fr: { code: "fr", name: "French", native: "Français", m2m: "fr" },
  de: { code: "de", name: "German", native: "Deutsch", m2m: "de" },
  pt: { code: "pt", name: "Portuguese", native: "Português", m2m: "pt" },
  zh: { code: "zh", name: "Chinese (Simplified)", native: "中文", m2m: "zh" },
  ko: { code: "ko", name: "Korean", native: "한국어", m2m: "ko" },
  vi: { code: "vi", name: "Vietnamese", native: "Tiếng Việt", m2m: "vi" }
};

function normalizeLanguage(lang) {
  if (!lang || typeof lang !== "string") return "en";
  const clean = lang.trim().toLowerCase();
  if (SUPPORTED_LANGUAGES[clean]) return clean;
  if (clean === "spanish" || clean === "espanol" || clean === "español") return "es";
  if (clean === "french" || clean === "français") return "fr";
  if (clean === "german" || clean === "deutsch") return "de";
  if (clean === "portuguese" || clean === "português") return "pt";
  if (clean === "chinese" || clean === "mandarin") return "zh";
  if (clean === "korean") return "ko";
  if (clean === "vietnamese") return "vi";
  return "en";
}

function extractAiText(res) {
  if (!res) return "";
  if (typeof res === "string") return res.trim();
  if (typeof res.translated_text === "string") return res.translated_text.trim();
  if (typeof res.response === "string") return res.response.trim();
  if (res.choices && res.choices[0] && res.choices[0].message && typeof res.choices[0].message.content === "string") {
    return res.choices[0].message.content.trim();
  }
  return "";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

function cleanTranslationStutter(text) {
  if (!text) return "";
  let out = String(text).trim();
  // Collapse M2M100 conversational filler stutters (e.g. "Creo que creo que..." -> "Creo que...")
  out = out.replace(/\b(\p{L}+(?:\s+\p{L}+){0,2})\s+\1\b/giu, "$1");
  out = out.replace(/\s+/g, " ").trim();
  if (out.length > 0 && text.charAt(0) === text.charAt(0).toUpperCase()) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out;
}

// Canonical Reina-Valera 1960 (RV60) 66-book Bible normalization rules for EN -> ES
const RV60_BOOK_REF_RULES = [
  // Numbered books (must run before unnumbered base names)
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+samuel\b/gi, "1 Samuel"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+samuel\b/gi, "2 Samuel"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:kings|reyes)\b/gi, "1 Reyes"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:kings|reyes)\b/gi, "2 Reyes"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:chronicles|cr[oó]nicas)\b/gi, "1 Crónicas"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:chronicles|cr[oó]nicas)\b/gi, "2 Crónicas"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:corinthians|corintios)\b/gi, "1 Corintios"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:corinthians|corintios)\b/gi, "2 Corintios"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:thessalonians|tesalonicenses)\b/gi, "1 Tesalonicenses"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:thessalonians|tesalonicenses)\b/gi, "2 Tesalonicenses"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:timothy|timoteo)\b/gi, "1 Timoteo"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:timothy|timoteo)\b/gi, "2 Timoteo"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:peter|pedro)\b/gi, "1 Pedro"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:peter|pedro)\b/gi, "2 Pedro"],
  [/\b(?:1|1st|first|1\.?ª?|primera\s+de)\s+(?:john|juan)\b/gi, "1 Juan"],
  [/\b(?:2|2nd|second|2\.?ª?|segunda\s+de)\s+(?:john|juan)\b/gi, "2 Juan"],
  [/\b(?:3|3rd|third|3\.?ª?|tercera\s+de)\s+(?:john|juan)\b/gi, "3 Juan"],

  // Unambiguous English / non-RV60 book names (anywhere in church Spanish text)
  [/\bgenesis\b/gi, "Génesis"],
  [/\bexodus\b/gi, "Éxodo"],
  [/\bleviticus\b/gi, "Levítico"],
  [/\bdeuteronomy\b/gi, "Deuteronomio"],
  [/\bjoshua\b/gi, "Josué"],
  [/\bjudges\b/gi, "Jueces"],
  [/\bezra\b/gi, "Esdras"],
  [/\bnehemiah\b/gi, "Nehemías"],
  [/\besther\b/gi, "Ester"],
  [/\bpsalms\b/gi, "Salmos"],
  [/\bpsalm\b/gi, "Salmo"],
  [/\bproverbs\b/gi, "Proverbios"],
  [/\becclesiastes\b/gi, "Eclesiastés"],
  [/\bsong\s+of\s+(?:solomon|songs)\b/gi, "Cantares"],
  [/\bcantar\s+de\s+salom[oó]n\b/gi, "Cantares"],
  [/\bisaiah\b/gi, "Isaías"],
  [/\bjeremiah\b/gi, "Jeremías"],
  [/\blamentations\b/gi, "Lamentaciones"],
  [/\bezekiel\b/gi, "Ezequiel"],
  [/\bhosea\b/gi, "Oseas"],
  [/\bobadiah\b/gi, "Abdías"],
  [/\bjonah\b/gi, "Jonás"],
  [/\bmicah\b/gi, "Miqueas"],
  [/\bnahum\b/gi, "Nahúm"],
  [/\bhabakkuk\b/gi, "Habacuc"],
  [/\bzephaniah\b/gi, "Sofonías"],
  [/\bhaggai\b/gi, "Hageo"],
  [/\bzechariah\b/gi, "Zacarías"],
  [/\bmalachi\b/gi, "Malaquías"],
  [/\bmatthew\b/gi, "Mateo"],
  [/\bluke\b/gi, "Lucas"],
  [/\bromans\b/gi, "Romanos"],
  [/\bgalatians\b/gi, "Gálatas"],
  [/\bephesians\b/gi, "Efesios"],
  [/\bphilippians\b/gi, "Filipenses"],
  [/\bcolossians\b/gi, "Colosenses"],
  [/\bphilemon\b/gi, "Filemón"],
  [/\bhebrews\b/gi, "Hebreos"],
  [/\bcorinthians\b/gi, "Corintios"],
  [/\bthessalonians\b/gi, "Tesalonicenses"],
  [/\btimothy\b/gi, "Timoteo"],
  [/\btitus\b/gi, "Tito"],
  [/\bpeter\b/gi, "Pedro"],
  [/\bjohn\b/gi, "Juan"],
  [/\bnumbers(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Números"],
  [/\bruth(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Rut"],
  [/\bmark(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Marcos"],
  [/\bmarcos(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Marcos"],
  [/\bjude(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Judas"],
  [/\b(?:acts|actos)(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Hechos"],
  [/\b(?:libro|ep[ií]stola|carta)\s+de\s+(?:acts|actos)\b/gi, "libro de Hechos"],
  [/\b(?:revelation|revelaci[oó]n|revelaciones)(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Apocalipsis"],
  [/\b(?:libro|el\s+libro)\s+de\s+(?:revelation|revelaci[oó]n|revelaciones|las\s+revelaciones)\b/gi, "el libro de Apocalipsis"],
  // Epistle/Book of James -> Santiago (protect "King James" from becoming "King Santiago")
  // Epistle/Book of James -> Santiago ONLY with explicit chapter/verse or book/epistle markers (avoiding personal name collisions)
  [/\b(?:James|Jaime)(?=\s+(?:cap[ií]tulo\s+)?\d)/gi, "Santiago"],
  [/\b(?:libro|ep[ií]stola|carta|ap[oó]stol)\s+(?:de\s+)?(?:James|Jaime)\b/gi, (m) => m.replace(/James|Jaime/i, "Santiago")]
];

function matchInitialCase(match, replacement) {
  if (!match) return replacement;
  return /^[A-ZÁÉÍÓÚÑ]/.test(match)
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;
}

// Strict leading word boundaries (\b) guarantee clean Spanish words (recoger, escoger, acoger, encoger) are NEVER touched
const ES_419_NEUTRAL_GUARDS = [
  [/\bvosotros\b/gi, (m) => matchInitialCase(m, "ustedes")],
  [/\bvosotras\b/gi, (m) => matchInitialCase(m, "ustedes")],
  [/\bvuestro\b/gi, (m) => matchInitialCase(m, "su")],
  [/\bvuestra\b/gi, (m) => matchInitialCase(m, "su")],
  [/\bvuestros\b/gi, (m) => matchInitialCase(m, "sus")],
  [/\bvuestras\b/gi, (m) => matchInitialCase(m, "sus")],
  [/\btomad\b/gi, (m) => matchInitialCase(m, "tomen")],
  [/\bmirad\b/gi, (m) => matchInitialCase(m, "miren")],
  [/\babrid\b/gi, (m) => matchInitialCase(m, "abran")],
  [/\bescuchad\b/gi, (m) => matchInitialCase(m, "escuchen")],
  [/\borad\b/gi, (m) => matchInitialCase(m, "oren")],
  [/\bleed\b/gi, (m) => matchInitialCase(m, "lean")],
  [/\bvenid\b/gi, (m) => matchInitialCase(m, "vengan")],
  [/\bhaced\b/gi, (m) => matchInitialCase(m, "hagan")],
  [/\bdecid\b/gi, (m) => matchInitialCase(m, "digan")],
  [/\btened\b/gi, (m) => matchInitialCase(m, "tengan")],
  [/\bsois\b/gi, (m) => matchInitialCase(m, "son")],
  [/\best[aá]is\b/gi, (m) => matchInitialCase(m, "están")],
  [/\bten[eé]is\b/gi, (m) => matchInitialCase(m, "tienen")],
  [/\bpod[eé]is\b/gi, (m) => matchInitialCase(m, "pueden")],
  [/\bsab[eé]is\b/gi, (m) => matchInitialCase(m, "saben")],
  [/\bquer[eé]is\b/gi, (m) => matchInitialCase(m, "quieren")],
  [/\bv[eé]is\b/gi, (m) => matchInitialCase(m, "ven")],
  [/\bhac[eé]is\b/gi, (m) => matchInitialCase(m, "hacen")],
  [/\bdec[ií]s\b/gi, (m) => matchInitialCase(m, "dicen")],
  [/\bven[ií]s\b/gi, (m) => matchInitialCase(m, "vienen")],
  [/\bcre[eé]is\b/gi, (m) => matchInitialCase(m, "creen")],
  [/\bo[ií]s\b/gi, (m) => matchInitialCase(m, "oyen")],
  [/\bgluten\s+libre\b/gi, (m) => matchInitialCase(m, "sin gluten")],
  [/\bhormig[oó]n\b/gi, (m) => matchInitialCase(m, "concreto")],
  // Full conjugation coverage for standalone "coger" -> "tomar" (strict \b protects recoger/escoger/acoger/encoger)
  [/\bcoger(lo|la|los|las|se|nos|te|me)?\b/gi, (m, encl) => matchInitialCase(m, "tomar") + (encl || "")],
  [/\bcojo\b/gi, (m) => matchInitialCase(m, "tomo")],
  [/\bcoges\b/gi, (m) => matchInitialCase(m, "tomas")],
  [/\bcoge\b/gi, (m) => matchInitialCase(m, "toma")],
  [/\bcogemos\b/gi, (m) => matchInitialCase(m, "tomamos")],
  [/\bcogen\b/gi, (m) => matchInitialCase(m, "toman")],
  [/\bcoja\b/gi, (m) => matchInitialCase(m, "tome")],
  [/\bcojas\b/gi, (m) => matchInitialCase(m, "tomes")],
  [/\bcojamos\b/gi, (m) => matchInitialCase(m, "tomemos")],
  [/\bcojan\b/gi, (m) => matchInitialCase(m, "tomen")],
  [/\bcog[ií]\b/gi, (m) => matchInitialCase(m, "tomé")],
  [/\bcogiste\b/gi, (m) => matchInitialCase(m, "tomaste")],
  [/\bcogi[oó]\b/gi, (m) => matchInitialCase(m, "tomó")],
  [/\bcogimos\b/gi, (m) => matchInitialCase(m, "tomamos")],
  [/\bcogieron\b/gi, (m) => matchInitialCase(m, "tomaron")],
  [/\bcogiendo\b/gi, (m) => matchInitialCase(m, "tomando")],
  [/\bcogido\b/gi, (m) => matchInitialCase(m, "tomado")]
];

const PERSONAL_JAMES_PREFIX_PATTERN = /\b(?:king|brother-in-law|brother|uncle|cousin|friend|son|nephew|pastor|deacon|elder|mr\.?|sir|named|called)\s+james\b/i;
const BIBLICAL_JAMES_CONTEXT_PATTERN = /\b(?:(?:book|epistle|letter|apostle)\s+(?:of\s+)?james|james\s+(?:chapter\s+)?\d|james\s+(?:says|said|tells|told|writes|wrote|teaches|taught|reminds|warns|asks|is\s+going\s+to\s+tell|is\s+telling|is\s+saying|is\s+writing))\b/i;
const BIBLICAL_ACTS_CONTEXT_PATTERN = /\b(?:(?:book\s+of\s+)?acts\s+(?:chapter\s+)?\d|book\s+of\s+acts)\b/i;
const BIBLICAL_REVELATION_CONTEXT_PATTERN = /\b(?:(?:book\s+of\s+)?revelation\s+(?:chapter\s+)?\d|book\s+of\s+revelation)\b/i;

function postProcessSpanishTranslation(translatedText, sourceText = "", preset = "general") {
  if (!translatedText) return "";
  let out = String(translatedText).trim();
  if (!out) return "";

  // 1. Universal Neutral Latin American (es-419) lexical guards
  for (const [pattern, replacement] of ES_419_NEUTRAL_GUARDS) {
    out = out.replace(pattern, replacement);
  }

  // 2. Deterministic 0ms Reina-Valera 1960 (RV60) church post-processor (context-gated to prevent false positives)
  if (preset === "church") {
    for (const [pattern, replacement] of RV60_BOOK_REF_RULES) {
      out = out.replace(pattern, replacement);
    }

    const src = String(sourceText || "");
    // Guard common M2M100 literal mistranslations when paired with English biblical source terms
    if (/\bfellowship\b/i.test(src)) {
      out = out.replace(/\bbecas?\b/gi, (m) => matchInitialCase(m, "comunión"));
    }
    if (/\bcovenant\b/i.test(src)) {
      out = out.replace(/\bla\s+nueva\s+alianza\b/gi, (m) => matchInitialCase(m, "el nuevo pacto"));
      out = out.replace(/\bla\s+antigua\s+alianza\b/gi, (m) => matchInitialCase(m, "el antiguo pacto"));
      out = out.replace(/\bnueva\s+alianza\b/gi, (m) => matchInitialCase(m, "nuevo pacto"));
      out = out.replace(/\bantigua\s+alianza\b/gi, (m) => matchInitialCase(m, "antiguo pacto"));
      out = out.replace(/\b(?:convenio|alianza)(s)?\b/gi, (m, pl) => matchInitialCase(m, "pacto") + (pl || ""));
    }
    if (/\brighteousness\b/i.test(src)) {
      out = out.replace(/\brectitud\b/gi, (m) => matchInitialCase(m, "justicia"));
    }
    if (/\b(?:from|out\s+of)\s+nothing\b/i.test(src)) {
      out = out.replace(/\bde\s+nada\b/gi, (m) => matchInitialCase(m, "de la nada"));
    }
    if (/\bhebrews\s+(?:tells|says|said|connects|teaches|reminds|writes|wrote|shows)\b/i.test(src)) {
      out = out.replace(/\blos\s+hebreos\s+nos\s+dicen\b/gi, (m) => matchInitialCase(m, "Hebreos nos dice"));
      out = out.replace(/\blos\s+hebreos\s+dicen\b/gi, (m) => matchInitialCase(m, "Hebreos dice"));
    }
    if (/\bfoundation\b/i.test(src) && /\b(?:concrete|house|building|build|pour|slab|carpenter)\b/i.test(src)) {
      out = out.replace(/\bla\s+fundaci[oó]n\b/gi, (m) => matchInitialCase(m, "los cimientos"));
    }
    if (/\bnostrils\b/i.test(src)) {
      out = out.replace(/\ben\s+sus\s+narices\b/gi, (m) => matchInitialCase(m, "en su nariz"));
    }
    // Evangelical / Baptist RV60 register polish (orar vs Catholic rezar, caminar vs caminata)
    out = out.replace(/\brezar\b/gi, (m) => matchInitialCase(m, "orar"));
    out = out.replace(/\brezamos\b/gi, (m) => matchInitialCase(m, "oramos"));
    out = out.replace(/\breza\b/gi, (m) => matchInitialCase(m, "ora"));
    out = out.replace(/\brezan\b/gi, (m) => matchInitialCase(m, "oran"));
    out = out.replace(/\brezando\b/gi, (m) => matchInitialCase(m, "orando"));
    out = out.replace(/\bcaminata\s+con\s+(Jes[uú]s|Cristo|Dios|el\s+Se[nñ]or|[EÉ]l)\b/gi, (m, who) => `${matchInitialCase(m, "caminar")} con ${who}`);
    // Context-gated Book of James -> Santiago (NEVER fires on "my brother-in-law James" or "King James")
    if (/\bjames\b/i.test(src) && !PERSONAL_JAMES_PREFIX_PATTERN.test(src) && BIBLICAL_JAMES_CONTEXT_PATTERN.test(src)) {
      out = out.replace(/(?<!King\s)\b(?:James|Jaime)\b/g, "Santiago");
    }
    // Context-gated Book of Acts -> Hechos (NEVER fires on "acts of kindness" / "actos de bondad")
    if (BIBLICAL_ACTS_CONTEXT_PATTERN.test(src)) {
      out = out.replace(/\bActos\b/g, "Hechos");
    }
    // Context-gated Book of Revelation -> Apocalipsis (NEVER fires on "a revelation from God")
    if (BIBLICAL_REVELATION_CONTEXT_PATTERN.test(src)) {
      out = out.replace(/\b(?:Revelaci[oó]n|Revelaciones)\b/g, "Apocalipsis");
    }
    if (/\bgospel\b/i.test(src)) {
      out = out.replace(/\bel\s+evang[eé]lico\b/gi, "el evangelio");
    }
    // Natural Latin American church phrasing polish for M2M100 literalisms
    out = out.replace(/\bAbra\s+sus\s+Biblias\s+a\b/g, "Abran sus Biblias en");
    out = out.replace(/\bAbran\s+sus\s+Biblias\s+a\b/g, "Abran sus Biblias en");
  }

  return out.replace(/\s+/g, " ").trim();
}

function buildEs419SystemPrompt(preset = "general") {
  // Compact prompt (~35 tokens) minimizes TTFT when LLM mode or M2M fallback is invoked
  if (preset === "church") {
    return "Translate <source> EN->es-419 (ustedes, RV60: James=Santiago, Acts=Hechos, Revelation=Apocalipsis, fellowship=comunión, covenant=pacto, righteousness=justicia). Literal only; never complete fragments. Output Spanish only.";
  }
  return "Translate <source> EN->es-419 (neutral Latin American Spanish, ustedes, no vosotros/coger). Literal only; never complete fragments. Output Spanish only.";
}

function cleanLlmTranslationOutput(raw, sourceText) {
  if (!raw) return "";
  let out = String(raw).trim();
  // Strip any accidental XML tags, prefixes, or wrapping quotes
  out = out.replace(/<\/?(?:source|translation|context|spanish|output)[^>]*>/gi, "").trim();
  out = out.replace(/^(?:translation|traducci[oó]n|spanish|espa[nñ]ol)\s*:\s*/i, "");
  out = out.replace(/^["'“”«»]+|["'“”«»]+$/g, "").trim();
  // Keep single line if model emitted trailing commentary on a second line
  if (out.includes("\n")) {
    out = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || "";
    out = out.replace(/^["'“”«»]+|["'“”«»]+$/g, "").trim();
  }
  // Reject empty or pathological runaway hallucination relative to source length
  const srcWords = String(sourceText || "").trim().split(/\s+/).filter(Boolean).length;
  const outWords = out.split(/\s+/).filter(Boolean).length;
  if (!out || out.length > Math.max(220, sourceText.length * 2.8 + 40)) return "";
  if (srcWords >= 4 && (outWords > srcWords * 2.4 + 4 || outWords < Math.max(2, Math.floor(srcWords * 0.4)))) return "";
  return cleanTranslationStutter(out);
}

async function runM2M100Translate(env, text, srcMeta, langMeta, timeoutMs = 3000) {
  const m2mRes = await Promise.race([
    env.AI.run("@cf/meta/m2m100-1.2b", {
      text,
      source_lang: srcMeta.m2m,
      target_lang: langMeta.m2m
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("M2M_TIMEOUT")), timeoutMs))
  ]);
  return cleanTranslationStutter(extractAiText(m2mRes));
}

const HYBRID_ES419_PRIMARY_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

async function translateCaption(env, text, targetLang, sourceLang = "en", opts = {}) {
  const langCode = normalizeLanguage(targetLang);
  const srcCode = sourceLang === "auto" ? "en" : normalizeLanguage(sourceLang);
  const returnMeta = Boolean(opts && opts.returnMeta);
  const wrap = (outText, engine, fallbackUsed = false, errorNote = null) =>
    returnMeta ? { text: outText, engine, fallbackUsed, errorNote } : outText;

  if (!text || langCode === srcCode || !env || !env.AI) return wrap(text, "passthrough", false);
  const langMeta = SUPPORTED_LANGUAGES[langCode];
  const srcMeta = SUPPORTED_LANGUAGES[srcCode] || SUPPORTED_LANGUAGES.en;
  if (!langMeta) return wrap(text, "passthrough", false);

  const mode = (opts && opts.mode) ? String(opts.mode).toLowerCase() : "final";
  const preset = normalizeContextPreset((opts && opts.preset) || "general");
  const prevSourceText = (opts && typeof opts.prevSourceText === "string")
    ? opts.prevSourceText.replace(/\s+/g, " ").trim().slice(-160)
    : "";
  const customModel = (opts && typeof opts.model === "string" && opts.model.startsWith("@cf/"))
    ? opts.model
    : HYBRID_ES419_PRIMARY_MODEL;
  const isEnToEs = srcCode === "en" && langCode === "es";

  const finalize = (rawOut, engine, fallbackUsed = false, errorNote = null) => {
    const post = isEnToEs ? postProcessSpanishTranslation(rawOut, text, preset) : rawOut;
    return wrap(post || text, engine, fallbackUsed, errorNote);
  };

  // Explicit opt-in LLM mode (single inference call, compressed prompt — zero double-billing)
  if (isEnToEs && mode === "llm") {
    let primaryErr = null;
    try {
      const userContent = prevSourceText
        ? `<context>${prevSourceText}</context>\n<source>${text}</source>`
        : `<source>${text}</source>`;
      const res = await Promise.race([
        env.AI.run(customModel, {
          messages: [
            { role: "system", content: buildEs419SystemPrompt(preset) },
            { role: "user", content: userContent }
          ],
          max_tokens: 140,
          temperature: 0.05
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("LLM_ES419_TIMEOUT")), 2200))
      ]);
      const cleaned = cleanLlmTranslationOutput(extractAiText(res), text);
      if (cleaned) {
        return finalize(cleaned, customModel, false, null);
      }
      primaryErr = `empty_output:${JSON.stringify(res || {}).slice(0, 120)}`;
    } catch (err) {
      primaryErr = err?.message || String(err);
      console.warn(`Explicit LLM EN->ES (${customModel}) failed (${primaryErr}), falling back to M2M100`);
    }
    try {
      const m2mOut = await runM2M100Translate(env, text, srcMeta, langMeta, 2500);
      if (m2mOut) return finalize(m2mOut, "@cf/meta/m2m100-1.2b", true, primaryErr);
    } catch (err2) {
      return wrap(text, "passthrough", true, `${primaryErr || "llm_fail"} | m2m:${err2?.message || err2}`);
    }
    return wrap(text, "passthrough", true, primaryErr);
  }

  // Primary Live Path (Finals + Interims, all languages): Single-call M2M100 + 0ms deterministic RV60/es-419 post-processor
  // Zero double-billing, ~650-1100ms latency, zero LLM fragment hallucinations; falls back to single-call LLM only if M2M100 fails
  if (langMeta.m2m && srcMeta.m2m) {
    try {
      const m2mOut = await runM2M100Translate(env, text, srcMeta, langMeta, mode === "interim" ? 1800 : 2400);
      if (m2mOut) {
        return finalize(m2mOut, "@cf/meta/m2m100-1.2b", false, null);
      }
    } catch (err) {
      console.warn(`M2M100 translation failed (${srcCode}->${langCode}), falling back to LLM:`, err.message || err);
    }
  }

  if (mode === "m2m" || mode === "interim") {
    return wrap(text, "passthrough", true, "m2m_unavailable");
  }

  // Single-call LLM Fallback ONLY when M2M100 failed/timed out or language pair is unsupported by M2M100
  const llmModels = [customModel, "@cf/meta/llama-3.3-70b-instruct-fp8-fast"];
  const systemPrompt = isEnToEs
    ? buildEs419SystemPrompt(preset)
    : `You are a real-time live speech translator. Translate the ${srcMeta.name} transcript accurately and naturally into ${langMeta.name}. Output ONLY the translated text—no quotes, no explanations, no prefixes.`;

  for (const model of llmModels) {
    try {
      const userContent = isEnToEs ? `<source>${text}</source>` : text;
      const res = await Promise.race([
        env.AI.run(model, {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent }
          ],
          max_tokens: 160,
          temperature: 0.05
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("LLM_TRANSLATE_TIMEOUT")), 2200))
      ]);
      const cleaned = cleanLlmTranslationOutput(extractAiText(res), text);
      if (cleaned) {
        return finalize(cleaned, model, true, null);
      }
    } catch (err) {
      console.warn(`LLM translation failed (${model}, ${srcCode}->${langCode}):`, err.message || err);
    }
  }

  return wrap(text, "passthrough", true, "all_models_failed");
}

async function runWorkersAi(env, prompt, maxTokens = 512) {
  if (!env || !env.AI) return null;
  const models = [
    "@cf/meta/llama-4-scout-17b-16e-instruct",
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
  ];
  for (const model of models) {
    try {
      const res = await env.AI.run(model, { prompt, max_tokens: maxTokens });
      const text = extractAiText(res);
      if (text) return text;
    } catch (err) {
      console.warn(`Workers AI inference failed with ${model}:`, err.message || err);
    }
  }
  return null;
}

function extractScripturesFromText(text) {
  if (!text) return [];
  const found = new Set();
  const bookRegex = /\b(Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|1\s+Samuel|2\s+Samuel|1\s+Kings|2\s+Kings|1\s+Chronicles|2\s+Chronicles|Ezra|Nehemiah|Esther|Job|Psalms|Psalm|Proverbs|Ecclesiastes|Song\s+of\s+Solomon|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|1\s+Corinthians|2\s+Corinthians|Galatians|Ephesians|Philippians|Colossians|1\s+Thessalonians|2\s+Thessalonians|1\s+Timothy|2\s+Timothy|Titus|Philemon|Hebrews|James|1\s+Peter|2\s+Peter|1\s+John|2\s+John|3\s+John|Jude|Revelation)\s*(?:chapter\s*)?(\d{1,3})(?::(\d{1,3}(?:-\d{1,3})?)|(?:\s*,\s*|\s+)verses?\s+(\d{1,3}(?:-\d{1,3})?)|(\d{2}))?\b/gi;
  
  let match;
  while ((match = bookRegex.exec(text)) !== null) {
    const rawBook = match[1].trim();
    const ch = match[2];
    const vs = match[3] || match[4] || (match[5] ? parseInt(match[5], 10) : null);
    if (vs) {
      found.add(`${rawBook} ${ch}:${vs}`);
    } else {
      found.add(`${rawBook} ${ch}`);
    }
  }
  return Array.from(found);
}

const MIN_CHUNK_BYTES = 160000; // ~5.0s of continuous speech for maximum Whisper acoustic context and natural sentence structure
const PAUSE_DEBOUNCE_MS = 850;   // 850ms natural breath / pause flush
const MIN_PAUSE_BYTES = 16000;   // Flush on pause if at least 0.5s audio accumulated
const D1_CONTEXT_TTL_MS = 5 * 60 * 1000; // Refresh D1 lexicon cache every 5 mins
const STREAM_IDLE_NO_AUDIO_MS = 25000;   // Close Nova-3 WS after 25s with no incoming frames
const STREAM_IDLE_SILENCE_MS = 35000;    // Close Nova-3 WS after 35s of continuous near-silent PCM & no transcript
const PCM_SILENCE_PEAK_INT16 = 450;      // ~1.4% full-scale peak threshold for server-side silence backstop
const PCM_SILENCE_RMS_INT16 = 130;

// Operational cost metering constants (Cloudflare Workers AI published rates)
const USAGE_RATES_USD_PER_SEC = {
  "nova-3": 0.0052 / 60,        // ~$0.0052/min streaming Deepgram Nova-3 WS
  "whisper-turbo": 0.0005 / 60, // ~$0.0005/min (~45 Neurons/min) Whisper Large v3 Turbo
  "whisper": 0.00045 / 60
};
const M2M100_USD_PER_TRANSLATION = 0.00002;
const NEURONS_PER_USD = 1000 / 0.011; // $0.011 per 1,000 Neurons
const WHISPER_BATCH_IDLE_ROLLOVER_MS = 2 * 60 * 1000;
const WHISPER_BATCH_FLUSH_INTERVAL_MS = 60 * 1000;
const NOVA3_METER_FLUSH_INTERVAL_MS = 60 * 1000; // Rolling 60s D1 upsert so isolate evictions/1006 drops never lose spend

function estimateUsageCost(engine, activeAudioSeconds, translatedCaptionsCount = 0) {
  const sec = Math.max(0, Number(activeAudioSeconds) || 0);
  const rate = USAGE_RATES_USD_PER_SEC[engine] ?? USAGE_RATES_USD_PER_SEC["nova-3"];
  const costUsd = +(sec * rate + Math.max(0, translatedCaptionsCount) * M2M100_USD_PER_TRANSLATION).toFixed(6);
  const neurons = Math.round(costUsd * NEURONS_PER_USD * 10) / 10;
  return { costUsd, neurons };
}

function makeUsageId(prefix = "use") {
  const rand = new Uint8Array(6);
  crypto.getRandomValues(rand);
  const hex = Array.from(rand, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now().toString(36)}_${hex}`;
}

function parseLexiconTerms(raw) {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[,;\n|]+/)
    .map((t) => t.replace(/^[\s"'`•\-]+|[\s"'`.,;:!?]+$/g, "").replace(/\s+/g, " ").trim())
    .filter((t) => {
      if (!t || t.length > 48) return false;
      if (t.length >= 3) return true;
      return /^[A-Z0-9]{2,3}$/.test(t);
    });
}

function measureInt16PcmActivity(buf) {
  if (!buf || buf.byteLength < 2) return { rms: 0, peak: 0 };
  const view = buf instanceof ArrayBuffer
    ? new Int16Array(buf, 0, Math.floor(buf.byteLength / 2))
    : new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
  let sumSq = 0;
  let peak = 0;
  const step = view.length > 800 ? 2 : 1;
  let count = 0;
  for (let i = 0; i < view.length; i += step) {
    const v = view[i];
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
    sumSq += v * v;
    count++;
  }
  return { rms: count > 0 ? Math.sqrt(sumSq / count) : 0, peak };
}

async function ensureTables(db) {
  if (!db) return;
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        subdomain TEXT UNIQUE NOT NULL,
        custom_domain TEXT,
        branding_json TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS sermons (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'calvary',
        title TEXT NOT NULL,
        speaker TEXT NOT NULL,
        service_date TEXT NOT NULL,
        summary TEXT,
        key_points TEXT,
        duration_seconds INTEGER DEFAULT 0,
        word_count INTEGER DEFAULT 0,
        wpm INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'recording',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS sermon_captions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL DEFAULT 'calvary',
        sermon_id TEXT NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        text TEXT NOT NULL,
        translated_text TEXT,
        target_lang TEXT,
        source_lang TEXT DEFAULT 'en',
        engine TEXT DEFAULT 'nova-3',
        stt_ts_ms INTEGER,
        stt_latency_ms INTEGER,
        translate_ms INTEGER,
        e2e_ms INTEGER,
        FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS sermon_scriptures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL DEFAULT 'calvary',
        sermon_id TEXT NOT NULL,
        reference TEXT NOT NULL,
        book TEXT,
        chapter INTEGER,
        verse INTEGER,
        detected_at_ms INTEGER NOT NULL,
        FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS sermon_chapters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL DEFAULT 'calvary',
        sermon_id TEXT NOT NULL,
        chapter_index INTEGER NOT NULL,
        title TEXT NOT NULL,
        start_time_ms INTEGER NOT NULL,
        end_time_ms INTEGER,
        scripture_anchor TEXT,
        summary TEXT,
        FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS booth_users (
        username TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'calvary',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'operator',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS context (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        theological_context TEXT NOT NULL,
        context_string TEXT
      );
      CREATE TABLE IF NOT EXISTS room_lexicons (
        tenant_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        preset TEXT NOT NULL DEFAULT 'general',
        terms TEXT NOT NULL DEFAULT '',
        include_base_pack INTEGER NOT NULL DEFAULT 1,
        archive_opt_in INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS lexicon_packs (
        pack_key TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        terms TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS usage_ledger (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'calvary',
        account_id TEXT,
        room_slug TEXT,
        engine TEXT NOT NULL DEFAULT 'nova-3',
        active_audio_seconds REAL NOT NULL DEFAULT 0,
        delta_seconds INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        estimated_neurons REAL NOT NULL DEFAULT 0,
        captions_count INTEGER NOT NULL DEFAULT 0,
        peak_viewers INTEGER NOT NULL DEFAULT 0,
        languages_json TEXT NOT NULL DEFAULT '[]',
        avg_translate_ms INTEGER NOT NULL DEFAULT 0,
        p95_translate_ms INTEGER NOT NULL DEFAULT 0,
        max_translate_ms INTEGER NOT NULL DEFAULT 0,
        avg_stt_ms INTEGER NOT NULL DEFAULT 0,
        avg_e2e_ms INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        close_reason TEXT,
        reason TEXT NOT NULL DEFAULT 'stream_session',
        external_ref TEXT UNIQUE,
        started_at INTEGER,
        ended_at INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Seed default context if empty
    const existingCtx = await db.prepare("SELECT id FROM context LIMIT 1").first();
    if (!existingCtx) {
      await db.prepare("INSERT INTO context (theological_context, context_string) VALUES (?, ?)")
        .bind("Calvary Baptist Church sermon: Gospel, Jesus Christ, Holy Spirit, Scripture, Faith, Grace, Salvation, King of Kings", "Calvary Baptist Church sermon: Gospel, Jesus Christ, Holy Spirit, Scripture, Faith, Grace, Salvation, King of Kings").run();
    }

    // Seed default tenants if empty
    const existingTenant = await db.prepare("SELECT id FROM tenants WHERE id = 'calvary'").first();
    if (!existingTenant) {
      await db.prepare(`
        INSERT INTO tenants (id, name, subdomain, custom_domain, branding_json)
        VALUES ('calvary', 'Calvary Baptist Church', 'calvary', 'spokenlight.dondlingergc.com', '{"tagline":"AV Soundboard Console","primaryColor":"#3b82f6"}')
      `).run();
    }

    // Seed default sound booth volunteer login if empty
    const existing = await db.prepare("SELECT username FROM booth_users LIMIT 1").first();
    if (!existing) {
      await db.prepare("INSERT INTO booth_users (username, tenant_id, password_hash, role) VALUES ('booth', 'calvary', 'calvary', 'operator')").run();
    }
  } catch (e) {
    console.error("D1 schema init error:", e);
  }
}

export class CaptionDurableObject {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.audioChunks = [];
    this.lastTranscription = "";
    this.lastTranscriptionTime = 0;
    this.lastAudioActivityTime = Date.now();
    this.isFlushing = false;
    this.inactivityTimer = null;
    this.currentMode = "sermon"; // "sermon" or "worship"
    this.singingStreak = 0;
    this.autoWorshipMuted = false;
    this.isRecordingArchive = false;
    this.currentSermonId = null;
    this.tenantId = "calvary";
    this.sermonMetadata = { title: "", speaker: "", startTime: 0 };
    this.sermonCaptions = [];
    this.scripturesDetected = new Map();
    this.sermonChapters = [];
    this.currentChapterIndex = 1;
    this.currentChapterStartTimeMs = 0;
    this.currentChapterTitle = "Opening & Scripture Reading";
    this.currentChapterAnchor = null;
    this.tablesEnsured = false;
    this.recentScriptures = [];
    this.d1Context = "";
    this.d1TheologicalContext = "";
    this.d1ContextFetchedAt = 0;
    this.roomLexiconLoadedTenant = null;
    this.roomLexiconTerms = "";
    this.roomLexiconPreset = null;
    this.includeBasePack = true;
    this.archiveOptIn = false;
    this.roomLexiconUpdatedAt = null;
    this.basePackBiblical = "";
    this.basePackWisconsin = "";
    this.activeKeyterms = [];
    this.activeKeytermMode = "none";
    this.whisperMeterBatch = null;
    this.whisperLastFlushAt = 0;
    this.lastOriginUrl = "https://spokenlight.dondlingergc.com";
    this.overlayStyle = "broadcast";
    this.overlayScale = 1.0;
    this.sourceLanguage = "en";
    this.targetLanguage = "es";
    this.contextPreset = "church";
    this.contextPresetExplicit = false;
    this.customContext = "";
    this.sttPreferredMode = "nova-3";
    this.activeStreamSessions = new Set();
    this.activeSttEngine = "idle";
    this.interimSeq = 0;
    this.lastInterimText = "";
    this.lastInterimTranslatedAt = 0;
    this.lastTranslateMs = 0;
    this.lastStreamError = null;
    this.totalStreamChunks = 0;

    this.state.blockConcurrencyWhile(async () => {
      try {
        const saved = await this.state.storage.get("room_config");
        if (saved && typeof saved === "object") {
          if (saved.overlayStyle) this.overlayStyle = saved.overlayStyle;
          if (typeof saved.overlayScale === "number") this.overlayScale = saved.overlayScale;
          if (saved.sourceLanguage) this.sourceLanguage = saved.sourceLanguage === "auto" ? "auto" : normalizeLanguage(saved.sourceLanguage);
          if (saved.targetLanguage) this.targetLanguage = normalizeLanguage(saved.targetLanguage);
          if (saved.contextPresetExplicit === true && saved.contextPreset) {
            this.contextPreset = normalizeContextPreset(saved.contextPreset);
            this.contextPresetExplicit = true;
          } else if (saved.contextPreset && normalizeContextPreset(saved.contextPreset) === "church") {
            this.contextPreset = "church";
          }
          if (typeof saved.customContext === "string") this.customContext = saved.customContext;
          if (saved.sttPreferredMode) this.sttPreferredMode = normalizeSttMode(saved.sttPreferredMode);
          if (saved.currentMode === "worship" || saved.currentMode === "sermon") this.currentMode = saved.currentMode;
        }
      } catch (_) {}
    });
  }

  persistRoomConfig() {
    this.state.storage.put("room_config", {
      overlayStyle: this.overlayStyle,
      overlayScale: this.overlayScale,
      sourceLanguage: this.sourceLanguage,
      targetLanguage: this.targetLanguage,
      contextPreset: this.contextPreset,
      contextPresetExplicit: this.contextPresetExplicit,
      customContext: this.customContext,
      sttPreferredMode: this.sttPreferredMode,
      currentMode: this.currentMode
    }).catch(() => {});
  }

  getEffectivePreset(overridePreset = null) {
    if (overridePreset) return normalizeContextPreset(overridePreset);
    if (this.contextPresetExplicit && this.contextPreset) return this.contextPreset;
    return defaultPresetForTenant(this.tenantId);
  }

  async loadD1LexiconContext(force = false) {
    if (!this.env.DB) return this.d1Context || "";
    const now = Date.now();
    const tenantChanged = this.roomLexiconLoadedTenant !== this.tenantId;
    if (!force && !tenantChanged && this.d1ContextFetchedAt > 0 && (now - this.d1ContextFetchedAt) < D1_CONTEXT_TTL_MS) {
      return this.d1Context || "";
    }
    try {
      if (!this.tablesEnsured) {
        await ensureTables(this.env.DB);
        this.tablesEnsured = true;
      }
      const [roomRes, packsRes] = await this.env.DB.batch([
        this.env.DB.prepare(
          "SELECT tenant_id, preset, terms, include_base_pack, archive_opt_in, updated_at FROM room_lexicons WHERE tenant_id = ? LIMIT 1"
        ).bind(this.tenantId),
        this.env.DB.prepare(
          "SELECT pack_key, terms FROM lexicon_packs WHERE pack_key IN ('biblical_core', 'wisconsin_local')"
        )
      ]);

      const roomRow = roomRes?.results?.[0] || null;
      if (roomRow) {
        this.roomLexiconTerms = (roomRow.terms || "").trim();
        this.roomLexiconPreset = roomRow.preset ? normalizeContextPreset(roomRow.preset) : null;
        this.includeBasePack = roomRow.include_base_pack !== 0;
        this.archiveOptIn = roomRow.archive_opt_in === 1;
        this.roomLexiconUpdatedAt = roomRow.updated_at || null;
        if (!this.contextPresetExplicit && this.roomLexiconPreset) {
          this.contextPreset = this.roomLexiconPreset;
        }
      } else {
        // Strict tenant isolation: unconfigured rooms NEVER inherit Calvary's custom terms
        this.roomLexiconTerms = "";
        this.roomLexiconPreset = null;
        this.includeBasePack = true;
        this.archiveOptIn = false;
        this.roomLexiconUpdatedAt = null;
      }

      let biblicalPack = "";
      let wisconsinPack = "";
      for (const p of packsRes?.results || []) {
        if (p.pack_key === "biblical_core") biblicalPack = (p.terms || "").trim();
        if (p.pack_key === "wisconsin_local") wisconsinPack = (p.terms || "").trim();
      }
      this.basePackBiblical = biblicalPack;
      this.basePackWisconsin = wisconsinPack;

      // Legacy fallback only for calvary if room_lexicons was not yet seeded
      if (!roomRow && this.tenantId === "calvary") {
        const legacyRow = await this.env.DB.prepare(
          "SELECT theological_context, context_string FROM context ORDER BY id DESC LIMIT 1"
        ).first().catch(() => null);
        if (legacyRow) {
          this.roomLexiconTerms = (legacyRow.theological_context || legacyRow.context_string || "").trim();
        }
      }

      this.d1TheologicalContext = this.roomLexiconTerms;
      const mergedParts = [this.roomLexiconTerms];
      if (this.includeBasePack) {
        if (this.getEffectivePreset() === "church" || isChurchTenant(this.tenantId)) {
          if (this.basePackBiblical) mergedParts.push(this.basePackBiblical);
        }
        if (this.basePackWisconsin) mergedParts.push(this.basePackWisconsin);
      }
      this.d1Context = mergedParts.filter(Boolean).join(", ");
      this.roomLexiconLoadedTenant = this.tenantId;
      this.d1ContextFetchedAt = now;
    } catch (err) {
      console.warn("D1 lexicon fetch failed:", err?.message || err);
    }
    return this.d1Context || "";
  }

  buildKeytermList(customKeywords = "", activePreset = "church") {
    const seen = new Set();
    const out = [];
    const pushTerms = (terms) => {
      for (const term of terms) {
        const key = term.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(term);
        if (out.length >= 65) return;
      }
    };

    // Priority 1: Live booth unsaved custom vocabulary (if distinct from saved room lexicon)
    pushTerms(parseLexiconTerms(customKeywords || this.customContext || ""));

    // Priority 2: Room's persisted D1 lexicon (strictly scoped to this.tenantId)
    pushTerms(parseLexiconTerms(this.roomLexiconTerms || ""));

    // Priority 3: Recently spoken scriptures (church mode only)
    const isChurchContext = activePreset === "church" || isChurchTenant(this.tenantId);
    if (isChurchContext) {
      const recentHint = this.getRecentScriptureHint();
      if (recentHint) pushTerms(parseLexiconTerms(recentHint));
    }

    // Priority 4: Optional reusable global base packs (opt-outable per room)
    if (this.includeBasePack) {
      if (isChurchContext && this.basePackBiblical) {
        pushTerms(parseLexiconTerms(this.basePackBiblical));
      }
      if (this.basePackWisconsin) {
        pushTerms(parseLexiconTerms(this.basePackWisconsin));
      }
    }

    // Priority 5: Minimal Biblical anchor terms if church mode has no terms configured
    if (activePreset === "church" && out.length < 8) {
      pushTerms(["Jesus Christ", "Holy Spirit", "Scripture", "Gospel", "Old Testament", "New Testament"]);
    }

    // Enforce Deepgram Nova-3 ~450-token safety cap
    const bounded = [];
    let tokenBudget = 0;
    for (const term of out) {
      const approxTokens = term.split(/\s+/).length + 1;
      if (tokenBudget + approxTokens > 420) break;
      bounded.push(term);
      tokenBudget += approxTokens;
    }
    return bounded;
  }

  buildWhisperInitialPrompt(lexiconTerms = [], activePreset = "church", slidingContext = "") {
    // Whisper only attends to the last ~224 BPE tokens (~600-650 chars) of initial_prompt
    // and performs best with natural prose + exact proper nouns + trailing previous sentence.
    const rareOrProper = [];
    const secondary = [];
    for (const term of lexiconTerms) {
      if (!term) continue;
      const isProperOrRare = /^[A-Z]/.test(term) || term.length >= 11 || /\d/.test(term) || /[A-Z]{2,}/.test(term);
      if (isProperOrRare) {
        rareOrProper.push(term);
      } else {
        secondary.push(term);
      }
    }

    const prioritized = [...rareOrProper, ...secondary];
    const selected = [];
    let termChars = 0;
    for (const term of prioritized) {
      if (termChars + term.length + 2 > 380) break;
      selected.push(term);
      termChars += term.length + 2;
    }

    const scriptureHint = (activePreset === "church" || isChurchTenant(this.tenantId))
      ? this.getRecentScriptureHint()
      : "";
    const parts = [];
    if (selected.length > 0) {
      const lead = activePreset === "church"
        ? (this.tenantId === "calvary" ? "Calvary Baptist Church sermon vocabulary:" : "Church sermon vocabulary:")
        : "Live broadcast vocabulary:";
      parts.push(`${lead} ${selected.join(", ")}.`);
    } else {
      parts.push((CONTEXT_PRESETS[activePreset] || CONTEXT_PRESETS.general).prompt);
    }
    if (scriptureHint) {
      parts.push(`Scriptures: ${scriptureHint}.`);
    }
    const cleanSliding = (slidingContext || "").replace(/\s+/g, " ").trim().slice(-180);
    if (cleanSliding) {
      parts.push(cleanSliding);
    }
    return {
      prompt: parts.join(" ").trim().slice(0, 620),
      termsIncluded: selected.length
    };
  }

  async recordUsageLedgerEntry({
    id,
    tenantId,
    engine,
    activeAudioSeconds,
    captionsCount = 0,
    translatedCount = 0,
    peakViewers = 0,
    languages = [],
    avgTranslateMs = 0,
    p95TranslateMs = 0,
    maxTranslateMs = 0,
    avgSttMs = 0,
    avgE2eMs = 0,
    errorCount = 0,
    closeReason = "closed",
    startedAt = Date.now(),
    endedAt = Date.now()
  }) {
    if (!this.env.DB) return;
    try {
      const cleanSec = Math.max(0, +(Number(activeAudioSeconds) || 0).toFixed(2));
      const cleanEngine = engine || "nova-3";
      const { costUsd, neurons } = estimateUsageCost(cleanEngine, cleanSec, translatedCount || captionsCount);
      const langsArr = Array.from(new Set((Array.isArray(languages) ? languages : []).filter(Boolean))).sort();
      const rowId = id || makeUsageId(cleanEngine === "nova-3" ? "n3" : "wt");
      const roomSlug = (tenantId || this.tenantId || "calvary").toLowerCase();
      const deltaSec = -Math.round(cleanSec);
      const reason = cleanEngine === "nova-3" ? "stream_session" : "whisper_batch";

      await this.env.DB.prepare(`
        INSERT INTO usage_ledger (
          id, tenant_id, account_id, room_slug, engine,
          active_audio_seconds, delta_seconds, estimated_cost_usd, estimated_neurons,
          captions_count, peak_viewers, languages_json,
          avg_translate_ms, p95_translate_ms, max_translate_ms, avg_stt_ms, avg_e2e_ms,
          error_count, close_reason, reason, started_at, ended_at
        )
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          active_audio_seconds = excluded.active_audio_seconds,
          delta_seconds = excluded.delta_seconds,
          estimated_cost_usd = excluded.estimated_cost_usd,
          estimated_neurons = excluded.estimated_neurons,
          captions_count = excluded.captions_count,
          peak_viewers = MAX(usage_ledger.peak_viewers, excluded.peak_viewers),
          languages_json = excluded.languages_json,
          avg_translate_ms = excluded.avg_translate_ms,
          p95_translate_ms = excluded.p95_translate_ms,
          max_translate_ms = MAX(usage_ledger.max_translate_ms, excluded.max_translate_ms),
          avg_stt_ms = excluded.avg_stt_ms,
          avg_e2e_ms = excluded.avg_e2e_ms,
          error_count = excluded.error_count,
          close_reason = excluded.close_reason,
          ended_at = excluded.ended_at
      `).bind(
        rowId,
        roomSlug,
        roomSlug,
        cleanEngine,
        cleanSec,
        deltaSec,
        costUsd,
        neurons,
        Math.max(0, Math.round(captionsCount || 0)),
        Math.max(0, Math.round(peakViewers || 0)),
        JSON.stringify(langsArr),
        Math.max(0, Math.round(avgTranslateMs || 0)),
        Math.max(0, Math.round(p95TranslateMs || 0)),
        Math.max(0, Math.round(maxTranslateMs || 0)),
        Math.max(0, Math.round(avgSttMs || 0)),
        Math.max(0, Math.round(avgE2eMs || 0)),
        Math.max(0, Math.round(errorCount || 0)),
        closeReason || null,
        reason,
        startedAt || Date.now(),
        endedAt || Date.now()
      ).run();

      // Non-blocking daily spend alert check (max 1 alert/day if spend >= $2.00)
      await checkDailySpendAlert(this.env, this.lastOriginUrl);
    } catch (err) {
      console.error("usage_ledger write error:", err?.message || err);
    }
  }

  async ensureAutoArchiveSession() {
    if (!this.archiveOptIn || !this.env.DB) return false;
    if (this.isRecordingArchive && this.currentSermonId) return true;
    try {
      const now = Date.now();
      const sermonId = `sermon_${now}`;
      const centralDate = new Date(now - 6 * 3600 * 1000);
      const nowIso = centralDate.toISOString().slice(0, 10);
      const timeLabel = centralDate.toISOString().slice(11, 16);
      const title = `Live Service - ${nowIso} (${timeLabel} CST)`;
      const speaker = "Speaker";

      this.isRecordingArchive = true;
      this.currentSermonId = sermonId;
      this.lastAudioActivityTime = now;
      this.sermonMetadata = { title, speaker, startTime: now };
      this.sermonCaptions = [];
      this.scripturesDetected.clear();
      this.sermonChapters = [{
        chapter_index: 1,
        title: "Opening & Scripture Reading",
        start_time_ms: 0,
        end_time_ms: null,
        scripture_anchor: null
      }];
      this.currentChapterIndex = 1;
      this.currentChapterStartTimeMs = 0;
      this.currentChapterTitle = "Opening & Scripture Reading";
      this.currentChapterAnchor = null;

      await this.env.DB.prepare("INSERT INTO sermons (id, tenant_id, title, speaker, service_date, status) VALUES (?, ?, ?, ?, ?, 'recording')")
        .bind(sermonId, this.tenantId, title, speaker, nowIso).run();
      await this.env.DB.prepare("INSERT INTO sermon_chapters (tenant_id, sermon_id, chapter_index, title, start_time_ms) VALUES (?, ?, ?, ?, 0)")
        .bind(this.tenantId, sermonId, 1, "Opening & Scripture Reading").run();
      await this.setInactivityAlarm();

      this.broadcast({
        type: "archive_status",
        tenantId: this.tenantId,
        isRecording: true,
        sermonId,
        title,
        speaker,
        currentChapter: "Opening & Scripture Reading",
        chaptersCount: 1
      });
      return true;
    } catch (err) {
      console.error("ensureAutoArchiveSession error:", err?.message || err);
      return false;
    }
  }

  recordWhisperUsageChunk({
    engine = "whisper-turbo",
    audioSeconds = 0,
    captionsCount = 0,
    translatedCount = 0,
    translateMs = 0,
    languages = [],
    errorCount = 0
  }) {
    const now = Date.now();
    const viewerStats = this.getCurrentViewerStats();
    const shouldRollover = !this.whisperMeterBatch
      || this.whisperMeterBatch.tenantId !== this.tenantId
      || this.whisperMeterBatch.engine !== engine
      || (now - this.whisperMeterBatch.lastUpdatedAt) >= WHISPER_BATCH_IDLE_ROLLOVER_MS;

    if (shouldRollover && this.whisperMeterBatch) {
      const prevBatch = this.whisperMeterBatch;
      this.whisperMeterBatch = null;
      this.state.waitUntil(this.flushWhisperUsageBatch("idle_rollover", prevBatch));
    }

    const isFirstChunk = !this.whisperMeterBatch;
    if (isFirstChunk) {
      this.whisperMeterBatch = {
        id: makeUsageId("wt"),
        tenantId: this.tenantId,
        engine,
        startedAt: now,
        lastUpdatedAt: now,
        audioSeconds: 0,
        captionsCount: 0,
        translatedCount: 0,
        translateMsSum: 0,
        translateMsCount: 0,
        peakViewers: viewerStats.totalViewers,
        languages: new Set([...viewerStats.activeLanguages]),
        errorCount: 0
      };
    }

    const b = this.whisperMeterBatch;
    b.lastUpdatedAt = now;
    b.audioSeconds = +(b.audioSeconds + Math.max(0, Number(audioSeconds) || 0)).toFixed(2);
    b.captionsCount += captionsCount;
    b.translatedCount += translatedCount;
    if (translateMs > 0) {
      b.translateMsSum += translateMs;
      b.translateMsCount++;
    }
    b.peakViewers = Math.max(b.peakViewers, viewerStats.totalViewers);
    for (const l of languages) {
      if (l) b.languages.add(l);
    }
    for (const l of viewerStats.activeLanguages) {
      if (l) b.languages.add(l);
    }
    b.errorCount += errorCount;

    // Flush immediately on first chunk (so short/single-clip tests & live /stats see it)
    // and then at most once every 60s via upsert into the SAME session row!
    if (isFirstChunk || errorCount > 0 || (now - this.whisperLastFlushAt) >= WHISPER_BATCH_FLUSH_INTERVAL_MS) {
      this.whisperLastFlushAt = now;
      this.state.waitUntil(this.flushWhisperUsageBatch("active_batch", b, false));
    }
  }

  async flushWhisperUsageBatch(closeReason = "batch_flush", targetBatch = null, clearAfter = true) {
    const b = targetBatch || this.whisperMeterBatch;
    if (!b) return;
    if (clearAfter && b === this.whisperMeterBatch) {
      this.whisperMeterBatch = null;
    }
    if (b.audioSeconds <= 0 && b.captionsCount === 0 && b.errorCount === 0) return;
    const avgMs = b.translateMsCount > 0 ? Math.round(b.translateMsSum / b.translateMsCount) : 0;
    await this.recordUsageLedgerEntry({
      id: b.id,
      tenantId: b.tenantId,
      engine: b.engine,
      activeAudioSeconds: b.audioSeconds,
      captionsCount: b.captionsCount,
      translatedCount: b.translatedCount,
      peakViewers: b.peakViewers,
      languages: Array.from(b.languages),
      avgTranslateMs: avgMs,
      errorCount: b.errorCount,
      closeReason,
      startedAt: b.startedAt,
      endedAt: b.lastUpdatedAt || Date.now()
    });
  }

  getRecentScriptureHint() {
    const now = Date.now();
    this.recentScriptures = (this.recentScriptures || []).filter(s => (now - s.timestamp) < 180000);
    if (this.recentScriptures.length === 0) return "";
    return Array.from(new Set(this.recentScriptures.map(s => s.ref))).join(", ");
  }

  async setInactivityAlarm() {
    // 15 minutes = 900,000 ms
    const alarmTime = Date.now() + 15 * 60 * 1000;
    await this.state.storage.setAlarm(alarmTime);
  }

  async alarm() {
    // Flush any active Nova-3 and Whisper Turbo usage batches on alarm wakeup
    for (const sess of Array.from(this.activeStreamSessions)) {
      try { if (typeof sess.flushMetrics === "function") sess.flushMetrics("alarm_flush"); } catch (_) {}
    }
    if (this.whisperMeterBatch) {
      await this.flushWhisperUsageBatch("alarm_flush");
    }
    // Check if recording is still active and soundboard laptop has been idle >= 15 minutes
    if (this.isRecordingArchive && this.currentSermonId) {
      const idleMs = Date.now() - this.lastAudioActivityTime;
      if (idleMs >= 14 * 60 * 1000) {
        console.log(`[ALARM] Auto-finalizing abandoned sermon recording: ${this.currentSermonId}`);
        const sermonId = this.currentSermonId;
        const metadata = { ...this.sermonMetadata };
        const scriptures = Array.from(this.scripturesDetected.keys());
        const durationSec = Math.max(1, Math.round((Date.now() - (metadata.startTime || Date.now())) / 1000));
        const chapters = [...this.sermonChapters];
        await this.enqueueSermonArchive(sermonId, metadata, durationSec, scriptures, chapters);
      } else {
        // Reschedule alarm for remaining idle window
        await this.state.storage.setAlarm(this.lastAudioActivityTime + 15 * 60 * 1000);
      }
    }
  }

  async enqueueSermonArchive(sermonId, metadata, durationSec, scriptures, chapters) {
    if (!sermonId) sermonId = this.currentSermonId;
    if (!metadata) metadata = { ...this.sermonMetadata };
    if (durationSec === undefined || durationSec === null) {
      durationSec = Math.max(1, Math.round((Date.now() - (metadata.startTime || Date.now())) / 1000));
    }
    if (!scriptures) scriptures = Array.from(this.scripturesDetected.keys());
    if (!chapters) chapters = [...this.sermonChapters];
    const captions = [...this.sermonCaptions];
    const finalElapsedMs = durationSec * 1000;

    // Finalize the active chapter (set end_time_ms = durationSec * 1000 in memory and D1)
    const lastChapter = chapters[chapters.length - 1];
    if (lastChapter) {
      lastChapter.end_time_ms = finalElapsedMs;
    }
    if (this.env.DB) {
      await this.env.DB.prepare("UPDATE sermon_chapters SET end_time_ms = ? WHERE sermon_id = ? AND chapter_index = ?")
        .bind(finalElapsedMs, sermonId, this.currentChapterIndex).run().catch(console.error);
    }

    // Set this.isRecordingArchive = false; this.currentSermonId = null;
    this.isRecordingArchive = false;
    this.currentSermonId = null;

    // Broadcast archive_status with status: 'queued'
    this.broadcast({
      type: "archive_status",
      isRecording: false,
      status: "queued",
      sermonId
    });

    // Update D1 sermons SET status = 'queued', updated_at = CURRENT_TIMESTAMP WHERE id = ?
    if (this.env.DB) {
      await this.env.DB.prepare("UPDATE sermons SET status = 'queued', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(sermonId).run().catch(console.error);
    }

    // Enqueue message to env.SERMON_QUEUE.send({ sermonId, tenantId: this.tenantId, speaker: metadata.speaker, title: metadata.title, startTime: metadata.startTime, durationSec, scriptures, chapters, action: 'synthesize_sermon', enqueuedAt: Date.now() })
    const queuePayload = {
      sermonId,
      tenantId: this.tenantId,
      speaker: metadata.speaker,
      title: metadata.title,
      startTime: metadata.startTime,
      durationSec,
      scriptures,
      chapters,
      action: "synthesize_sermon",
      enqueuedAt: Date.now()
    };

    if (this.env.SERMON_QUEUE) {
      try {
        await this.env.SERMON_QUEUE.send(queuePayload);
      } catch (qErr) {
        console.error("Failed to enqueue sermon to SERMON_QUEUE, falling back to inline synthesis:", qErr);
        await this.synthesizeSermon(sermonId, metadata, captions, scriptures, chapters, this.tenantId);
      }
    } else {
      await this.synthesizeSermon(sermonId, metadata, captions, scriptures, chapters, this.tenantId);
    }
  }

  async finalizeActiveSermon() {
    if (!this.isRecordingArchive || !this.currentSermonId) return;
    const sermonId = this.currentSermonId;
    const metadata = { ...this.sermonMetadata };
    const scriptures = Array.from(this.scripturesDetected.keys());
    const durationSec = Math.max(1, Math.round((Date.now() - (metadata.startTime || Date.now())) / 1000));
    const chapters = [...this.sermonChapters];
    await this.enqueueSermonArchive(sermonId, metadata, durationSec, scriptures, chapters);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.protocol === "https:" || url.protocol === "http:") {
      this.lastOriginUrl = url.origin;
    }

    // Dynamic Tenant Resolution from room, tenant query param, or header
    const reqTenant = url.searchParams.get("room") || url.searchParams.get("tenant") || request.headers.get("X-Tenant-ID");
    if (reqTenant && reqTenant.trim()) {
      this.tenantId = reqTenant.trim().toLowerCase();
      if (!this.contextPresetExplicit) {
        this.contextPreset = defaultPresetForTenant(this.tenantId);
      }
    }

    // Real-Time Streaming Audio Ingest WebSocket -> Cloudflare Workers AI @cf/deepgram/nova-3
    if (url.pathname === "/api/stream" && request.headers.get("Upgrade") === "websocket") {
      return this.handleRealtimeAudioStream(request, url);
    }

    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server);
      const reqLang = url.searchParams.get("lang");
      const socketLang = reqLang ? normalizeLanguage(reqLang) : null;
      const socketRole = (url.searchParams.get("role") || "overlay").toLowerCase();
      try {
        if (typeof server.serializeAttachment === "function") {
          server.serializeAttachment({ lang: socketLang, role: socketRole });
        }
      } catch (_) {}
      const effectiveLang = socketLang || this.targetLanguage || "es";
      server.send(JSON.stringify({
        type: "status",
        text: "Connected to Spoken Light Live Translator",
        tenantId: this.tenantId,
        mode: this.currentMode,
        sttEngine: this.activeSttEngine,
        sttPreferredMode: this.sttPreferredMode,
        isRecording: this.isRecordingArchive,
        sermonId: this.currentSermonId,
        currentChapter: this.currentChapterTitle,
        overlayStyle: this.overlayStyle,
        overlayScale: this.overlayScale,
        sourceLanguage: this.sourceLanguage,
        targetLanguage: this.targetLanguage,
        socketLanguage: effectiveLang,
        contextPreset: this.getEffectivePreset(),
        customContext: this.customContext,
        activeKeytermCount: this.activeKeyterms.length,
        activeKeytermMode: this.activeKeytermMode,
        supportedLanguages: Object.values(SUPPORTED_LANGUAGES)
      }));
      this.broadcastViewerStats();
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/api/stats") {
      await this.loadD1LexiconContext();
      const sockets = this.state.getWebSockets ? this.state.getWebSockets().length : 0;
      const viewerStats = this.getCurrentViewerStats();
      const roomTermCount = parseLexiconTerms(this.roomLexiconTerms || "").length;
      const computedKeyterms = this.activeKeyterms.length > 0
        ? this.activeKeyterms.length
        : this.buildKeytermList(this.customContext, this.getEffectivePreset()).length;
      return new Response(JSON.stringify({
        tenantId: this.tenantId,
        mode: this.currentMode,
        sttEngine: this.activeSttEngine,
        sttPreferredMode: this.sttPreferredMode,
        contextPreset: this.getEffectivePreset(),
        activeKeytermCount: computedKeyterms,
        activeKeytermMode: this.activeKeytermMode,
        roomTermCount,
        includeBasePack: this.includeBasePack,
        archiveOptIn: this.archiveOptIn,
        d1ContextLoaded: Boolean(this.d1Context && this.d1Context.length > 0),
        activeAudioStreams: this.activeStreamSessions.size,
        whisperBatchPendingSec: this.whisperMeterBatch ? this.whisperMeterBatch.audioSeconds : 0,
        lastTranslateMs: this.lastTranslateMs,
        lastStreamError: this.lastStreamError,
        sourceLanguage: this.sourceLanguage,
        targetLanguage: this.targetLanguage,
        activeSockets: sockets,
        activeViewers: viewerStats.totalViewers,
        activeOverlays: viewerStats.totalOverlays,
        isRecording: this.isRecordingArchive,
        currentSermonId: this.currentSermonId,
        currentChapter: this.currentChapterTitle
      }, null, 2), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
      });
    }

    if (url.pathname === "/api/archive/status") {
      return new Response(JSON.stringify({
        tenantId: this.tenantId,
        isRecording: this.isRecordingArchive,
        sermonId: this.currentSermonId,
        metadata: this.sermonMetadata,
        scripturesCount: this.scripturesDetected.size,
        captionCount: this.sermonCaptions.length,
        chaptersCount: this.sermonChapters.length,
        currentChapter: this.currentChapterTitle
      }, null, 2), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
      });
    }

    if (url.pathname === "/api/archive/start" && request.method === "POST") {
      if (!this.tablesEnsured) {
        await ensureTables(this.env.DB);
        this.tablesEnsured = true;
      }
      try {
        let body = {};
        try { body = await request.json(); } catch(e) {}
        await this.loadD1LexiconContext();
        if (!this.archiveOptIn && body.optIn !== true) {
          return new Response(JSON.stringify({
            success: false,
            code: "ARCHIVE_OPT_IN_REQUIRED",
            error: "Transcript archiving is OFF by default for pastoral privacy. Enable opt-in archiving in Sound Booth first."
          }), {
            status: 403,
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }
        const sermonId = "sermon_" + Date.now();
        const now = new Date();
        const dateStr = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
        let title = (body.title && body.title.trim()) || "Sunday Morning Service";
        if (!title.includes(String(now.getFullYear()))) {
          title = `${title} - ${dateStr} (${timeStr})`;
        }
        const speaker = (body.speaker && body.speaker.trim()) || "Pastor J";
        const tenant = (body.tenant_id && body.tenant_id.trim()) || this.tenantId || "calvary";
        this.tenantId = tenant;
        const nowIso = new Date().toISOString().slice(0, 10);

        this.isRecordingArchive = true;
        this.currentSermonId = sermonId;
        this.lastAudioActivityTime = Date.now();
        this.sermonMetadata = { title, speaker, startTime: Date.now() };
        this.sermonCaptions = [];
        this.scripturesDetected.clear();
        this.sermonChapters = [{
          chapter_index: 1,
          title: "Opening & Scripture Reading",
          start_time_ms: 0,
          end_time_ms: null,
          scripture_anchor: null
        }];
        this.currentChapterIndex = 1;
        this.currentChapterStartTimeMs = 0;
        this.currentChapterTitle = "Opening & Scripture Reading";
        this.currentChapterAnchor = null;

        if (this.env.DB) {
          await this.env.DB.prepare("INSERT INTO sermons (id, tenant_id, title, speaker, service_date, status) VALUES (?, ?, ?, ?, ?, 'recording')")
            .bind(sermonId, this.tenantId, title, speaker, nowIso).run();
          await this.env.DB.prepare("INSERT INTO sermon_chapters (tenant_id, sermon_id, chapter_index, title, start_time_ms) VALUES (?, ?, ?, ?, 0)")
            .bind(this.tenantId, sermonId, 1, "Opening & Scripture Reading").run();
        }

        // Arm Durable Object 15-minute Inactivity Auto-Finalizer
        await this.setInactivityAlarm();

        this.broadcast({
          type: "archive_status",
          tenantId: this.tenantId,
          isRecording: true,
          sermonId,
          title,
          speaker,
          currentChapter: "Opening & Scripture Reading",
          chaptersCount: 1
        });

        return new Response(JSON.stringify({ success: true, sermonId, title, speaker, tenantId: this.tenantId }), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (e) {
        return new Response(JSON.stringify({ success: false, error: e.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if (url.pathname === "/api/archive/stop" && request.method === "POST") {
      if (!this.isRecordingArchive || !this.currentSermonId) {
        return new Response(JSON.stringify({ success: false, error: "No active sermon recording in progress." }), {
          status: 400,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }

      const sermonId = this.currentSermonId;
      const metadata = { ...this.sermonMetadata };
      const scriptures = Array.from(this.scripturesDetected.keys());
      const durationSec = Math.max(1, Math.round((Date.now() - (metadata.startTime || Date.now())) / 1000));
      const chapters = [...this.sermonChapters];

      await this.enqueueSermonArchive(sermonId, metadata, durationSec, scriptures, chapters);

      return new Response(JSON.stringify({ success: true, sermonId, status: "queued" }), {
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
      });
    }

    if (url.pathname === "/api/tenants" && request.method === "GET") {
      if (!this.tablesEnsured) {
        await ensureTables(this.env.DB);
        this.tablesEnsured = true;
      }
      try {
        const tenants = await this.env.DB.prepare("SELECT id, name, subdomain, custom_domain, branding_json FROM tenants ORDER BY name ASC").all();
        return new Response(JSON.stringify(tenants.results || []), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
      }
    }

    if (url.pathname === "/api/sermons" && request.method === "GET") {
      if (!this.tablesEnsured) {
        await ensureTables(this.env.DB);
        this.tablesEnsured = true;
      }
      try {
        const filterTenant = url.searchParams.get("tenant") || this.tenantId;
        let query = `
          SELECT s.id, s.tenant_id, s.title, s.speaker, s.service_date, s.summary, s.key_points, s.duration_seconds, s.word_count, s.wpm, s.status, s.created_at,
            (SELECT COUNT(*) FROM sermon_scriptures sc WHERE sc.sermon_id = s.id) AS scripture_count,
            (SELECT COUNT(*) FROM sermon_chapters ch WHERE ch.sermon_id = s.id) AS chapter_count
          FROM sermons s
        `;
        let stmt;
        if (filterTenant && filterTenant !== "all") {
          query += " WHERE s.tenant_id = ? AND (s.status NOT IN ('recording', 'abandoned') OR s.word_count > 0) ORDER BY s.created_at DESC LIMIT 50";
          stmt = this.env.DB.prepare(query).bind(filterTenant);
        } else {
          query += " WHERE (s.status NOT IN ('recording', 'abandoned') OR s.word_count > 0) ORDER BY s.created_at DESC LIMIT 50";
          stmt = this.env.DB.prepare(query);
        }

        const rows = await stmt.all();
        return new Response(JSON.stringify(rows.results || []), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
      }
    }

    if (url.pathname.startsWith("/api/sermons/") && url.pathname.endsWith("/reprocess") && request.method === "POST") {
      const parts = url.pathname.split("/");
      const sermonId = parts[3];
      if (!sermonId) return new Response("Not found", { status: 404 });

      if (!this.tablesEnsured) {
        await ensureTables(this.env.DB);
        this.tablesEnsured = true;
      }

      try {
        const sermon = await this.env.DB.prepare("SELECT * FROM sermons WHERE id = ?").bind(sermonId).first();
        if (!sermon) return new Response(JSON.stringify({ error: "Sermon not found" }), { status: 404 });

        const captionsRows = await this.env.DB.prepare("SELECT timestamp_ms, text FROM sermon_captions WHERE sermon_id = ? ORDER BY timestamp_ms ASC").bind(sermonId).all();
        const captions = (captionsRows && captionsRows.results) || [];
        const captionsText = captions.map(c => c.text).join(" ");
        const words = captionsText.split(/\s+/).filter(Boolean);
        const wordCount = words.length;
        const durationSec = sermon.duration_seconds || Math.round((captions[captions.length - 1]?.timestamp_ms || 60000) / 1000);
        const activeMinutes = Math.max(0.1, durationSec / 60);
        const wpm = Math.round(wordCount / activeMinutes);

        let summary = sermon.summary && sermon.summary !== "Sermon transcript recorded and archived." ? sermon.summary : "Sermon transcript recorded and archived.";
        let keyPointsJson = sermon.key_points || "[]";
        const scriptures = [];

        if (wordCount >= 20 && this.env.AI) {
          const prompt = `You are an assistant for ${sermon.tenant_id === 'calvary' ? 'Calvary Baptist Church' : 'Christian Church Ministry'}. Extract 2-3 direct verbatim quotes spoken by the pastor/speaker that summarize the message of the sermon, provide 3 key biblical takeaways as bullet points, and extract all biblical scriptures or passages referenced or read (e.g. "James 3:1-12", "James 1:27", "1 Kings 20:11", "Matthew 18:6").\n\nCRITICAL INVARIANT: The summary MUST NOT be an AI interpretation, paraphrase, or synthetic commentary. The summary MUST consist ONLY of direct, word-for-word verbatim quotes spoken by ${sermon.speaker || 'the pastor'} extracted directly from the provided transcript (each quote enclosed in quotation marks). Every sentence in the summary must be an exact quote from the speaker.\n\nSpeaker: ${sermon.speaker}\nTitle: ${sermon.title}\n\nTranscript:\n${captionsText.slice(0, 7000)}\n\nFormat your response strictly as valid JSON with keys "summary" (string containing ONLY direct verbatim quotes in quotation marks), "key_points" (array of strings), and "scriptures" (array of strings, e.g. ["James 3:1-12", "James 1:27"]). Do NOT include code block markdown or any other text.`;
          const aiResponse = await runWorkersAi(this.env, prompt, 1024);
          if (aiResponse) {
            try {
              let cleaned = aiResponse.trim().replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();
              cleaned = cleaned.replace(/:\s*`([\s\S]*?)`\s*(,|})/g, (m, g, end) => `: ${JSON.stringify(g)}${end}`);
              const parsed = JSON.parse(cleaned);
              if (parsed.summary) {
                summary = Array.isArray(parsed.summary) ? parsed.summary.join(" ") : String(parsed.summary);
              }
              if (Array.isArray(parsed.key_points)) keyPointsJson = JSON.stringify(parsed.key_points);
              if (Array.isArray(parsed.scriptures)) {
                parsed.scriptures.forEach(s => { if (s && typeof s === 'string') scriptures.push(s.trim()); });
              }
            } catch {
              const matchSum = aiResponse.match(/"summary"\s*:\s*[`"']?([\s\S]*?)(?:[`"']\s*(?:,|\n\s*"|\})|$)/i);
              if (matchSum && matchSum[1]) {
                summary = matchSum[1].trim().replace(/^["']|["']$/g, '');
              } else {
                summary = aiResponse.slice(0, 500);
              }
            }
          }
        }

        // Merge deterministic regex scriptures
        const regexScriptures = extractScripturesFromText(captionsText);
        for (const ref of regexScriptures) {
          if (!scriptures.includes(ref)) scriptures.push(ref);
        }

        // Delete previous scriptures and re-insert
        await this.env.DB.prepare("DELETE FROM sermon_scriptures WHERE sermon_id = ?").bind(sermonId).run();
        for (const ref of scriptures) {
          if (!ref || typeof ref !== 'string') continue;
          const cleanRef = ref.trim();
          if (!cleanRef) continue;
          const m = cleanRef.match(/^([1-3]?\s*[A-Za-z]+(?:\s+[A-Za-z]+)?)\s+(\d+)(?::(\d+))?/);
          const book = m ? m[1].trim() : cleanRef;
          const chapterNum = m && m[2] ? parseInt(m[2], 10) : null;
          const verseNum = m && m[3] ? parseInt(m[3], 10) : null;
          await this.env.DB.prepare(`
            INSERT INTO sermon_scriptures (tenant_id, sermon_id, reference, book, chapter, verse, detected_at_ms)
            VALUES (?, ?, ?, ?, ?, ?, 0)
          `).bind(sermon.tenant_id, sermonId, cleanRef, book, chapterNum, verseNum).run().catch(console.error);
        }

        // Chapter synthesis
        const chRes = await this.env.DB.prepare("SELECT chapter_index, title, start_time_ms, end_time_ms, scripture_anchor, summary FROM sermon_chapters WHERE sermon_id = ? ORDER BY chapter_index ASC").bind(sermonId).all();
        const chapterList = (chRes && chRes.results) || [];
        for (const ch of chapterList) {
          const startMs = ch.start_time_ms || 0;
          const endMs = (ch.end_time_ms !== null && ch.end_time_ms !== undefined) ? ch.end_time_ms : (durationSec * 1000 || Infinity);
          const chCaptions = captions.filter(c => c.timestamp_ms >= startMs && c.timestamp_ms <= endMs);
          const chText = chCaptions.map(c => c.text).join(" ");
          const chWords = chText.split(/\s+/).filter(Boolean);
          if (chWords.length >= 15 && this.env.AI) {
            try {
              const chPrompt = `You are a pastoral study assistant for ${sermon.tenant_id === 'calvary' ? 'Calvary Baptist Church' : 'Christian Church Ministry'}.\nExtract 1 concise direct verbatim quote spoken by the pastor/speaker in this chapter segment that anchors the biblical teaching.\n\nCRITICAL INVARIANT: The summary MUST be an exact, word-for-word quote spoken by ${sermon.speaker || 'the speaker'} from the transcript, enclosed in quotation marks. Do NOT paraphrase, summarize, or add external commentary.\n\nChapter Title: ${ch.title}\n${ch.scripture_anchor ? `Scripture Anchor: ${ch.scripture_anchor}\n` : ''}Transcript:\n${chText.slice(0, 3000)}\n\nRespond with ONLY the exact direct verbatim quote spoken by the speaker, enclosed in quotation marks. No markdown, no filler.`;
              const chAiRes = await runWorkersAi(this.env, chPrompt, 120);
              if (chAiRes) {
                const chSummary = chAiRes.trim();
                await this.env.DB.prepare("UPDATE sermon_chapters SET summary = ? WHERE sermon_id = ? AND chapter_index = ?")
                  .bind(chSummary, sermonId, ch.chapter_index).run();
              }
            } catch (err) {}
          }
        }

        // Update sermon in D1
        await this.env.DB.prepare(`
          UPDATE sermons
          SET summary = ?, key_points = ?, duration_seconds = ?, word_count = ?, wpm = ?, status = 'archived', updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(summary, keyPointsJson, durationSec, wordCount, wpm, sermonId).run();

        return new Response(JSON.stringify({ ok: true, sermonId, summary, keyPoints: JSON.parse(keyPointsJson), scriptures, wordCount, wpm }), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if (url.pathname.startsWith("/api/sermons/") && request.method === "GET") {
      const parts = url.pathname.split("/");
      const sermonId = parts[3];
      const subResource = parts[4];
      if (!sermonId) return new Response("Not found", { status: 404 });

      if (!this.tablesEnsured) {
        await ensureTables(this.env.DB);
        this.tablesEnsured = true;
      }

      try {
        if (subResource === "chapters") {
          const chapters = await this.env.DB.prepare("SELECT chapter_index, title, start_time_ms, end_time_ms, scripture_anchor, summary FROM sermon_chapters WHERE sermon_id = ? ORDER BY chapter_index ASC").bind(sermonId).all();
          return new Response(JSON.stringify(chapters.results || []), {
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }

        const sermon = await this.env.DB.prepare("SELECT * FROM sermons WHERE id = ?").bind(sermonId).first();
        if (!sermon) return new Response(JSON.stringify({ error: "Sermon not found" }), { status: 404 });

        const scriptures = await this.env.DB.prepare("SELECT reference, book, chapter, verse, detected_at_ms FROM sermon_scriptures WHERE sermon_id = ? ORDER BY detected_at_ms ASC").bind(sermonId).all();
        const chapters = await this.env.DB.prepare("SELECT chapter_index, title, start_time_ms, end_time_ms, scripture_anchor, summary FROM sermon_chapters WHERE sermon_id = ? ORDER BY chapter_index ASC").bind(sermonId).all();
        const captions = await this.env.DB.prepare("SELECT timestamp_ms, text, translated_text, target_lang, source_lang, engine, stt_ts_ms, stt_latency_ms, translate_ms, e2e_ms FROM sermon_captions WHERE sermon_id = ? ORDER BY timestamp_ms ASC").bind(sermonId).all();

        return new Response(JSON.stringify({
          sermon,
          scriptures: scriptures.results || [],
          chapters: chapters.results || [],
          captions: captions.results || []
        }, null, 2), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
      }
    }

    if (url.pathname === "/api/lexicon" && request.method === "GET") {
      try {
        await this.loadD1LexiconContext(url.searchParams.get("refresh") === "1");
        const activePreset = this.getEffectivePreset();
        const keyterms = this.buildKeytermList("", activePreset);
        const roomTermsArr = parseLexiconTerms(this.roomLexiconTerms || "");
        return new Response(JSON.stringify({
          ok: true,
          tenantId: this.tenantId,
          preset: activePreset,
          terms: this.roomLexiconTerms || "",
          termCount: roomTermsArr.length,
          includeBasePack: this.includeBasePack,
          archiveOptIn: this.archiveOptIn,
          activeKeytermCount: keyterms.length,
          updatedAt: this.roomLexiconUpdatedAt,
          basePacks: {
            biblicalCount: parseLexiconTerms(this.basePackBiblical || "").length,
            wisconsinCount: parseLexiconTerms(this.basePackWisconsin || "").length
          }
        }), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if ((url.pathname === "/api/lexicon" || url.pathname === "/api/privacy") && request.method === "POST") {
      try {
        await this.loadD1LexiconContext();
        const body = await request.json().catch(() => ({}));
        const nextTerms = typeof body.terms === "string"
          ? body.terms.trim().slice(0, 4000)
          : this.roomLexiconTerms;
        const nextPreset = typeof body.preset === "string"
          ? normalizeContextPreset(body.preset)
          : this.getEffectivePreset();
        const nextIncludeBasePack = typeof body.includeBasePack === "boolean"
          ? body.includeBasePack
          : this.includeBasePack;
        const nextArchiveOptIn = typeof body.archiveOptIn === "boolean"
          ? body.archiveOptIn
          : this.archiveOptIn;
        const updatedBy = (request.headers.get("X-Booth-Operator") || "booth").slice(0, 80);

        if (this.env.DB) {
          await this.env.DB.prepare(`
            INSERT INTO room_lexicons (tenant_id, display_name, preset, terms, include_base_pack, archive_opt_in, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(tenant_id) DO UPDATE SET
              preset = excluded.preset,
              terms = excluded.terms,
              include_base_pack = excluded.include_base_pack,
              archive_opt_in = excluded.archive_opt_in,
              updated_by = excluded.updated_by,
              updated_at = CURRENT_TIMESTAMP
          `).bind(
            this.tenantId,
            this.tenantId === "calvary" ? "Calvary Baptist Church" : this.tenantId,
            nextPreset,
            nextTerms,
            nextIncludeBasePack ? 1 : 0,
            nextArchiveOptIn ? 1 : 0,
            updatedBy
          ).run();
        }

        this.roomLexiconTerms = nextTerms;
        this.roomLexiconPreset = nextPreset;
        this.contextPreset = nextPreset;
        if (typeof body.preset === "string") this.contextPresetExplicit = true;
        this.includeBasePack = nextIncludeBasePack;
        this.archiveOptIn = nextArchiveOptIn;
        if (typeof body.terms === "string") {
          this.customContext = "";
        }
        this.roomLexiconUpdatedAt = new Date().toISOString();
        this.roomLexiconLoadedTenant = this.tenantId;
        this.d1ContextFetchedAt = Date.now();
        this.d1TheologicalContext = nextTerms;
        const mergedParts = [nextTerms];
        if (nextIncludeBasePack) {
          if ((nextPreset === "church" || isChurchTenant(this.tenantId)) && this.basePackBiblical) {
            mergedParts.push(this.basePackBiblical);
          }
          if (this.basePackWisconsin) mergedParts.push(this.basePackWisconsin);
        }
        this.d1Context = mergedParts.filter(Boolean).join(", ");
        this.activeKeyterms = this.buildKeytermList(this.customContext, nextPreset);
        this.persistRoomConfig();

        // If operator disabled transcript archiving while a recording was active, finalize it cleanly
        if (!nextArchiveOptIn && this.isRecordingArchive && this.currentSermonId) {
          await this.finalizeActiveSermon();
        }

        const roomTermCount = parseLexiconTerms(nextTerms).length;
        this.broadcast({
          type: "room_lexicon_updated",
          tenantId: this.tenantId,
          preset: nextPreset,
          terms: nextTerms,
          termCount: roomTermCount,
          includeBasePack: nextIncludeBasePack,
          archiveOptIn: nextArchiveOptIn,
          activeKeytermCount: this.activeKeyterms.length,
          updatedAt: this.roomLexiconUpdatedAt
        });

        return new Response(JSON.stringify({
          ok: true,
          tenantId: this.tenantId,
          preset: nextPreset,
          terms: nextTerms,
          termCount: roomTermCount,
          includeBasePack: nextIncludeBasePack,
          archiveOptIn: nextArchiveOptIn,
          activeKeytermCount: this.activeKeyterms.length,
          updatedAt: this.roomLexiconUpdatedAt
        }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if (url.pathname === "/api/context" && request.method === "GET") {
      try {
        await this.loadD1LexiconContext();
        return new Response(JSON.stringify({
          ok: true,
          tenantId: this.tenantId,
          theological_context: this.roomLexiconTerms || "",
          context_string: this.d1Context || "",
          includeBasePack: this.includeBasePack,
          archiveOptIn: this.archiveOptIn
        }), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if (url.pathname === "/api/context" && request.method === "POST") {
      try {
        await this.loadD1LexiconContext();
        const body = await request.json();
        const newContext = (body.theological_context || body.context_string || body.context || "").trim().slice(0, 4000);
        if (!newContext) {
          return new Response(JSON.stringify({ ok: false, error: "Context string required" }), {
            status: 400,
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }
        const updatedBy = (request.headers.get("X-Booth-Operator") || "api_context").slice(0, 80);
        if (this.env.DB) {
          await this.env.DB.prepare(`
            INSERT INTO room_lexicons (tenant_id, display_name, preset, terms, include_base_pack, archive_opt_in, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(tenant_id) DO UPDATE SET
              terms = excluded.terms,
              updated_by = excluded.updated_by,
              updated_at = CURRENT_TIMESTAMP
          `).bind(
            this.tenantId,
            this.tenantId === "calvary" ? "Calvary Baptist Church" : this.tenantId,
            this.getEffectivePreset(),
            newContext,
            this.includeBasePack ? 1 : 0,
            this.archiveOptIn ? 1 : 0,
            updatedBy
          ).run();
        }
        this.roomLexiconTerms = newContext;
        this.d1TheologicalContext = newContext;
        this.d1Context = newContext;
        this.roomLexiconLoadedTenant = this.tenantId;
        this.d1ContextFetchedAt = Date.now();
        this.activeKeyterms = this.buildKeytermList(this.customContext, this.getEffectivePreset());
        return new Response(JSON.stringify({ ok: true, tenantId: this.tenantId, message: "Room lexicon updated", context: newContext }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if (url.pathname === "/api/transcribe" && request.method === "POST") {
      try {
        if (this.currentMode === "worship") {
          return new Response(JSON.stringify({ ok: true, text: "", paused: true }), {
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }

        const wavBuffer = await request.arrayBuffer();
        if (!wavBuffer || wavBuffer.byteLength < 1000) {
          return new Response(JSON.stringify({ ok: false, error: "Empty or invalid WAV buffer" }), {
            status: 400,
            headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
          });
        }

        // 1. Retrieve sliding-window continuity from client headers
        const base64Context = request.headers.get("X-Context-Continuity") || "";
        let slidingContext = "";
        if (base64Context) {
          try {
            slidingContext = decodeURIComponent(escape(atob(base64Context)));
          } catch (_) {}
        }

        // 2. Determine active vocabulary preset (church default for Calvary/church rooms) + custom keywords + live D1 lexicon
        const reqPresetHeader = request.headers.get("X-Context-Preset");
        const activePreset = reqPresetHeader ? normalizeContextPreset(reqPresetHeader) : this.getEffectivePreset();
        const reqCustomHeader = request.headers.get("X-Custom-Context") || "";
        let customKeywords = this.customContext || "";
        if (reqCustomHeader) {
          try {
            customKeywords = decodeURIComponent(escape(atob(reqCustomHeader))).trim();
          } catch (_) {}
        }

        await this.loadD1LexiconContext();
        const lexiconTerms = this.buildKeytermList(customKeywords, activePreset);
        const promptPack = this.buildWhisperInitialPrompt(lexiconTerms, activePreset, slidingContext);
        const fullInitialPrompt = promptPack.prompt;
        this.activeKeyterms = lexiconTerms;
        this.activeKeytermMode = promptPack.termsIncluded > 0 ? "whisper_initial_prompt" : "none";
        if (this.activeStreamSessions.size === 0) {
          this.activeSttEngine = `whisper-turbo (${promptPack.termsIncluded} terms)`;
        }

        // 4. Run Whisper Large v3 Turbo using required Base64 string schema + VAD filter
        const reqSourceParam = url.searchParams.get("sourceLang") || request.headers.get("X-Source-Language");
        const activeSourceLang = reqSourceParam
          ? (reqSourceParam.trim().toLowerCase() === "auto" ? "auto" : normalizeLanguage(reqSourceParam))
          : (this.sourceLanguage || "en");

        const tWhisper0 = Date.now();
        const audioSeconds = Math.max(0.1, +(((wavBuffer.byteLength - 44) / 32000)).toFixed(2));
        const audioBase64 = arrayBufferToBase64(wavBuffer);
        let response;
        let whisperModel = "@cf/openai/whisper-large-v3-turbo";
        let whisperEngineTag = "whisper-turbo";
        let whisperErrors = 0;
        const turboPayload = {
          audio: audioBase64,
          vad_filter: true,
          condition_on_previous_text: false,
          no_speech_threshold: 0.6,
          initial_prompt: fullInitialPrompt
        };
        if (activeSourceLang !== "auto") {
          turboPayload.language = activeSourceLang;
        }
        try {
          response = await Promise.race([
            this.env.AI.run("@cf/openai/whisper-large-v3-turbo", turboPayload),
            new Promise((_, reject) => setTimeout(() => reject(new Error("AI_TURBO_TIMEOUT")), 6000))
          ]);
        } catch (e1) {
          console.warn("Whisper Turbo fallback triggered:", e1?.message || e1);
          whisperModel = "@cf/openai/whisper";
          whisperEngineTag = "whisper";
          try {
            const audioArray = Array.from(new Uint8Array(wavBuffer));
            response = await this.env.AI.run("@cf/openai/whisper", { audio: audioArray });
          } catch (e2) {
            whisperErrors++;
            console.error("Whisper inference error:", e1?.message, e2?.message);
          }
        }
        const whisperMs = Date.now() - tWhisper0;
        const detectedSourceLang = (response && response.transcription_info && response.transcription_info.language)
          ? normalizeLanguage(response.transcription_info.language)
          : (activeSourceLang === "auto" ? "en" : activeSourceLang);

        if (response && response.text) {
          const rawText = response.text.trim();

          // Auto-Worship / Congregational Singing Guard
          const isSinging = isSingingOrMusic(rawText);
          if (isSinging) {
            this.singingStreak++;
            if (!this.autoWorshipMuted) {
              this.autoWorshipMuted = true;
              this.broadcast({
                type: "auto_worship",
                isMuted: true,
                reason: "singing_detected",
                text: "🎵 Congregational singing detected — subtitles auto-muted"
              });
              this.broadcast({ type: "clear", reason: "auto_worship_detected" });
            }
            return new Response(JSON.stringify({ ok: true, text: "", auto_muted: true }), {
              headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
            });
          } else if (this.autoWorshipMuted) {
            // Check if clean preaching speech has resumed (at least 3 words, not music)
            const wordCount = rawText.split(/\s+/).filter(Boolean).length;
            if (wordCount >= 3 && !isHallucinationOrProfane(rawText)) {
              this.singingStreak = 0;
              this.autoWorshipMuted = false;
              this.broadcast({
                type: "auto_worship",
                isMuted: false,
                reason: "speech_resumed"
              });
            } else {
              // Still in singing recovery window; drop chunk
              return new Response(JSON.stringify({ ok: true, text: "", auto_muted: true }), {
                headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
              });
            }
          }


          if (!isHallucinationOrProfane(rawText)) {
            let captionText = formatCaption(rawText, activePreset, this.tenantId);
            if (captionText.length > 0) {
              const prevSourceText = this.lastTranscription || "";
              this.lastTranscription = captionText;
              this.lastTranscriptionTime = Date.now();

              // 5. Translate (if target differs from spoken source) and broadcast to active WebSocket listeners
              const reqLangParam = url.searchParams.get("lang") || request.headers.get("X-Target-Language");
              const primaryLang = reqLangParam ? normalizeLanguage(reqLangParam) : (this.targetLanguage || "es");
              const tTrans0 = Date.now();
              const translations = await this.broadcastTranslatedCaption(captionText, this.lastTranscriptionTime, primaryLang, detectedSourceLang, {
                mode: "final",
                preset: activePreset,
                prevSourceText
              });
              const translateMs = Date.now() - tTrans0;
              this.lastTranslateMs = translateMs;
              const primaryText = translations[primaryLang] || captionText;
              const translatedLangs = Object.keys(translations || {}).filter((l) => l !== detectedSourceLang);

              // Non-blocking batched Whisper usage metering (0ms added to HTTP response)
              this.recordWhisperUsageChunk({
                engine: whisperEngineTag,
                audioSeconds,
                captionsCount: 1,
                translatedCount: translatedLangs.length,
                translateMs,
                languages: [detectedSourceLang, primaryLang, ...translatedLangs],
                errorCount: whisperErrors
              });

              // 6. Record to D1 if sermon archive recording is active (auto-start when room opted in)
              if (this.archiveOptIn && !this.isRecordingArchive) {
                await this.ensureAutoArchiveSession();
              }
              if (this.isRecordingArchive && this.currentSermonId) {
                const elapsedMs = Math.max(0, this.lastTranscriptionTime - this.sermonMetadata.startTime);
                this.sermonCaptions.push({ timestamp_ms: elapsedMs, text: captionText, translated_text: primaryText, target_lang: primaryLang });
                if (this.env.DB) {
                  this.env.DB.prepare(
                    "INSERT INTO sermon_captions (tenant_id, sermon_id, timestamp_ms, text, translated_text, target_lang, source_lang, engine, stt_ts_ms, stt_latency_ms, translate_ms, e2e_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                  ).bind(
                    this.tenantId,
                    this.currentSermonId,
                    elapsedMs,
                    captionText,
                    primaryText,
                    primaryLang,
                    detectedSourceLang || "en",
                    whisperEngineTag || "whisper-turbo",
                    this.lastTranscriptionTime,
                    0,
                    translateMs,
                    translateMs
                  ).run().catch(console.error);
                }

                // 7. Scripture Reference Detection & Chapter Anchor Slicing
                let match;
                const detectRegex = new RegExp(DETECT_SCRIPTURE_PATTERN.source, 'gi');
                while ((match = detectRegex.exec(captionText)) !== null) {
                  const fullRef = match[0];
                  const book = match[1];
                  const chapterNum = parseInt(match[2], 10);
                  const verseNum = parseInt(match[3], 10);

                  // Add to recent scripture focus for prompt biasing
                  if (!this.recentScriptures) this.recentScriptures = [];
                  this.recentScriptures.push({ ref: fullRef, timestamp: Date.now() });

                  if (!this.scripturesDetected.has(fullRef)) {
                    this.scripturesDetected.set(fullRef, elapsedMs);
                    if (this.env.DB) {
                      this.env.DB.prepare("INSERT INTO sermon_scriptures (tenant_id, sermon_id, reference, book, chapter, verse, detected_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)")
                        .bind(this.tenantId, this.currentSermonId, fullRef, book, chapterNum, verseNum, elapsedMs).run().catch(console.error);
                    }
                    this.broadcast({
                      type: "scripture_detected",
                      tenantId: this.tenantId,
                      sermonId: this.currentSermonId,
                      reference: fullRef,
                      timestamp_ms: elapsedMs
                    });

                    // Scripture Chapter Slicing: Trigger new chapter anchor if at least 2 mins (120,000ms) since last chapter started
                    if ((elapsedMs - this.currentChapterStartTimeMs) >= 120000) {
                      this.sliceChapter(elapsedMs, `Scripture: ${fullRef}`, fullRef);
                    }
                  }
                }

                // 8. Temporal Chapter Slicing (5-minute intervals = 300,000ms)
                if ((elapsedMs - this.currentChapterStartTimeMs) >= 300000) {
                  const minutesMark = Math.floor(elapsedMs / 60000);
                  this.sliceChapter(elapsedMs, `Message - Part ${this.currentChapterIndex + 1} (${minutesMark}m mark)`, null);
                }
              }

              return new Response(JSON.stringify({
                ok: true,
                text: primaryText,
                sourceText: captionText,
                sourceLanguage: detectedSourceLang,
                language: primaryLang,
                contextPreset: activePreset,
                lexiconTermsUsed: promptPack.termsIncluded,
                whisperModel,
                whisperMs,
                translateMs
              }), {
                headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
              });
            }
          }
        }

        // Meter non-captioned audio chunks (e.g. silence/filtered/error) without hot-path blocking
        this.recordWhisperUsageChunk({
          engine: whisperEngineTag,
          audioSeconds,
          captionsCount: 0,
          translatedCount: 0,
          translateMs: 0,
          languages: [detectedSourceLang, this.targetLanguage || "es"],
          errorCount: whisperErrors
        });

        return new Response(JSON.stringify({ ok: true, text: "", whisperModel, whisperMs }), {
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    if (url.pathname === "/internal/force-stop" && request.method === "POST") {
      this.audioChunks = [];
      this.lastTranscription = "";
      this.lastInterimText = "";
      this.interimSeq++;
      this.closeAllAudioStreams("remote_kill");
      if (this.whisperMeterBatch) {
        this.state.waitUntil(this.flushWhisperUsageBatch("remote_kill"));
      }
      this.broadcast({ type: "clear", reason: "remote_kill" });
      this.broadcast({ type: "force_stop" });
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    if (url.pathname === "/internal/notify-archive-completed" && request.method === "POST") {
      try {
        const payload = await request.json();
        this.broadcast({
          type: "archive_completed",
          ...payload
        });
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), { status: 500 });
      }
    }

    return new Response("Spoken Light Edge DO", { status: 200 });
  }

  closeAllAudioStreams(reason = "stopped") {
    for (const sess of Array.from(this.activeStreamSessions)) {
      try { sess.close(reason); } catch (_) {}
    }
    this.activeStreamSessions.clear();
    this.activeSttEngine = "idle";
  }

  async openNova3WebSocket(sourceLang, keyterms = []) {
    const langCode = sourceLang && sourceLang !== "auto" ? normalizeLanguage(sourceLang) : "multi";
    const baseFull = {
      encoding: "linear16",
      sample_rate: "16000",
      interim_results: "true",
      smart_format: "true",
      punctuate: "true",
      endpointing: "300",
      language: langCode
    };

    const attempts = [];
    // Deepgram Nova-3 keyterm prompting applies to English streams (not 'multi')
    if (langCode === "en" && Array.isArray(keyterms) && keyterms.length > 0) {
      attempts.push({
        name: "nova3_keyterm_arr",
        keytermMode: "array",
        input: { ...baseFull, keyterm: keyterms }
      });
      attempts.push({
        name: "nova3_keyterm_str",
        keytermMode: "string",
        input: { ...baseFull, keyterm: keyterms.join(", ") }
      });
    }

    attempts.push(
      {
        name: "nova3_str_full",
        keytermMode: "none",
        input: baseFull
      },
      {
        name: "nova3_str_min",
        keytermMode: "none",
        input: {
          encoding: "linear16",
          sample_rate: "16000",
          interim_results: "true"
        }
      },
      {
        name: "nova3_str_bare",
        keytermMode: "none",
        input: {
          encoding: "linear16",
          sample_rate: "16000"
        }
      },
      {
        name: "nova3_num_bare",
        keytermMode: "none",
        input: {
          encoding: "linear16",
          sample_rate: 16000
        }
      }
    );

    const errors = [];
    for (const attempt of attempts) {
      try {
        const res = await this.env.AI.run("@cf/deepgram/nova-3", attempt.input, { websocket: true });
        const ws = res?.webSocket || (typeof res?.accept === "function" ? res : null);
        if (ws) {
          this.lastStreamError = errors.length > 0 ? `fallback_notes: ${errors.join(" | ")}` : null;
          return { ws, profile: attempt.name, keytermMode: attempt.keytermMode, keytermCount: attempt.keytermMode === "none" ? 0 : keyterms.length };
        }
        let bodySnippet = "";
        try {
          if (res && typeof res.text === "function") bodySnippet = (await res.text()).slice(0, 200);
        } catch (_) {}
        errors.push(`${attempt.name}: status=${res?.status || typeof res} ${bodySnippet}`.trim());
      } catch (err) {
        errors.push(`${attempt.name}: ${err?.message || String(err)}`);
      }
    }

    const combined = errors.join(" | ");
    this.lastStreamError = combined;
    throw new Error(combined || "Workers AI Nova-3 WebSocket handshake failed");
  }

  async handleRealtimeAudioStream(request, url) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const reqSource = url.searchParams.get("sourceLang");
    const reqTarget = url.searchParams.get("lang");
    const reqPreset = url.searchParams.get("preset");
    const reqCustom = url.searchParams.get("customContext");
    const reqPresetExplicit = url.searchParams.get("presetExplicit") === "1";
    if (reqSource) {
      this.sourceLanguage = reqSource.trim().toLowerCase() === "auto" ? "auto" : normalizeLanguage(reqSource);
    }
    if (reqTarget) {
      this.targetLanguage = normalizeLanguage(reqTarget);
    }
    if (reqPreset) {
      const normPreset = normalizeContextPreset(reqPreset);
      if (reqPresetExplicit || normPreset === "church" || !isChurchTenant(this.tenantId)) {
        this.contextPreset = normPreset;
        if (reqPresetExplicit) this.contextPresetExplicit = true;
      }
    }
    if (typeof reqCustom === "string" && reqCustom.trim()) {
      this.customContext = reqCustom.trim().slice(0, 300);
    }

    // Never open a paid Nova-3 socket if room is paused in worship mode
    if (this.currentMode === "worship") {
      try {
        server.send(JSON.stringify({ type: "stream_standby", reason: "paused" }));
        server.close(1000, "paused");
      } catch (_) {}
      return new Response(null, { status: 101, webSocket: client });
    }

    let dgWs = null;
    let idleCheckTimer = null;
    let closed = false;
    const openedAt = Date.now();
    let lastAudioSentAt = openedAt;
    let lastSpeechAudioAt = openedAt;
    let lastTranscriptAt = openedAt;
    const pendingAudioFrames = [];
    const initialViewerStats = this.getCurrentViewerStats();
    const sessionMetrics = {
      id: makeUsageId("n3"),
      tenantId: this.tenantId,
      startedAt: openedAt,
      connectedAt: 0,
      firstAudioSentAt: 0,
      audioBytesSent: 0,
      captionsCount: 0,
      translatedCount: 0,
      translateMsSum: 0,
      translateMsCount: 0,
      translateSamples: [],
      maxTranslateMs: 0,
      sttMsSum: 0,
      sttMsCount: 0,
      e2eMsSum: 0,
      e2eMsCount: 0,
      peakViewers: initialViewerStats.totalViewers,
      languages: new Set([
        this.sourceLanguage === "auto" ? "en" : normalizeLanguage(this.sourceLanguage || "en"),
        normalizeLanguage(this.targetLanguage || "es"),
        ...initialViewerStats.activeLanguages
      ]),
      errorCount: 0,
      lastPersistedAt: 0,
      finalPersisted: false
    };

    const persistNova3Metrics = (reason, isFinal = false) => {
      if (isFinal && sessionMetrics.finalPersisted) return;
      const shouldLog = sessionMetrics.connectedAt > 0 || sessionMetrics.audioBytesSent > 0 || sessionMetrics.errorCount > 0;
      if (!shouldLog) return;
      const now = Date.now();
      sessionMetrics.lastPersistedAt = now;
      if (isFinal) sessionMetrics.finalPersisted = true;
      const pcmSec = sessionMetrics.audioBytesSent / 32000;
      const wallSec = sessionMetrics.connectedAt > 0
        ? Math.max(0, (now - sessionMetrics.connectedAt) / 1000)
        : 0;
      const activeAudioSec = +(Math.max(pcmSec, wallSec)).toFixed(2);
      const viewerNow = this.getCurrentViewerStats();
      const peakViewers = Math.max(sessionMetrics.peakViewers, viewerNow.totalViewers);
      for (const l of viewerNow.activeLanguages) sessionMetrics.languages.add(l);
      const avgTranslateMs = sessionMetrics.translateMsCount > 0
        ? Math.round(sessionMetrics.translateMsSum / sessionMetrics.translateMsCount)
        : 0;
      let p95TranslateMs = 0;
      if (sessionMetrics.translateSamples.length > 0) {
        const sorted = [...sessionMetrics.translateSamples].sort((a, b) => a - b);
        const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
        p95TranslateMs = Math.round(sorted[idx] || 0);
      }
      const avgSttMs = sessionMetrics.sttMsCount > 0
        ? Math.round(sessionMetrics.sttMsSum / sessionMetrics.sttMsCount)
        : 0;
      const avgE2eMs = sessionMetrics.e2eMsCount > 0
        ? Math.round(sessionMetrics.e2eMsSum / sessionMetrics.e2eMsCount)
        : 0;
      this.state.waitUntil(this.recordUsageLedgerEntry({
        id: sessionMetrics.id,
        tenantId: sessionMetrics.tenantId,
        engine: "nova-3",
        activeAudioSeconds: activeAudioSec,
        captionsCount: sessionMetrics.captionsCount,
        translatedCount: sessionMetrics.translatedCount,
        peakViewers,
        languages: Array.from(sessionMetrics.languages),
        avgTranslateMs,
        p95TranslateMs,
        maxTranslateMs: sessionMetrics.maxTranslateMs,
        avgSttMs,
        avgE2eMs,
        errorCount: sessionMetrics.errorCount,
        closeReason: reason,
        startedAt: sessionMetrics.startedAt,
        endedAt: now
      }));
    };

    const session = {
      flushMetrics: (reason = "active_stream") => persistNova3Metrics(reason, false),
      close: (reason = "closed") => {
        if (closed) return;
        closed = true;
        if (idleCheckTimer) { clearInterval(idleCheckTimer); idleCheckTimer = null; }
        this.activeStreamSessions.delete(session);
        if (this.activeStreamSessions.size === 0) this.activeSttEngine = "idle";
        if (dgWs) {
          try { dgWs.send(JSON.stringify({ type: "CloseStream" })); } catch (_) {}
          try { dgWs.close(1000, reason); } catch (_) {}
          dgWs = null;
        }
        try { server.close(1000, reason); } catch (_) {}
        persistNova3Metrics(reason, true);
      }
    };
    this.activeStreamSessions.add(session);

    const safeSendClient = (obj) => {
      if (closed) return;
      try { server.send(JSON.stringify(obj)); } catch (_) {}
    };

    // Connect upstream Deepgram Nova-3 WebSocket on Cloudflare Edge with live D1 lexicon keyterms
    const connectUpstream = async () => {
      try {
        if (!this.env.AI) throw new Error("Workers AI binding unavailable");
        await this.loadD1LexiconContext();
        const activePreset = this.getEffectivePreset();
        const keyterms = this.buildKeytermList(this.customContext, activePreset);
        const opened = await this.openNova3WebSocket(this.sourceLanguage, keyterms);
        if (closed) {
          try { opened.ws.close(1000, "closed_during_init"); } catch (_) {}
          return;
        }
        dgWs = opened.ws;
        dgWs.accept();
        sessionMetrics.connectedAt = Date.now();
        this.activeSttEngine = `nova-3 (${opened.profile})`;
        this.activeKeyterms = keyterms;
        this.activeKeytermMode = opened.keytermMode;

        // Flush any early PCM frames buffered during WS handshake
        while (pendingAudioFrames.length > 0 && dgWs && !closed) {
          const frame = pendingAudioFrames.shift();
          try {
            if (!sessionMetrics.firstAudioSentAt) sessionMetrics.firstAudioSentAt = Date.now();
            dgWs.send(frame);
            sessionMetrics.audioBytesSent += (frame?.byteLength || 0);
          } catch (_) {}
        }

        safeSendClient({
          type: "stream_ready",
          engine: "nova-3",
          profile: opened.profile,
          sampleRate: 16000,
          sourceLanguage: this.sourceLanguage,
          targetLanguage: this.targetLanguage,
          contextPreset: activePreset,
          keytermCount: opened.keytermCount,
          keytermMode: opened.keytermMode,
          d1ContextLoaded: Boolean(this.d1Context)
        });

        // Bounded KeepAlive + hard idle/silence/pause socket shutdown to protect billing cap
        idleCheckTimer = setInterval(() => {
          if (closed || !dgWs) return;
          const now = Date.now();
          if (this.currentMode === "worship") {
            safeSendClient({ type: "stream_standby", reason: "paused" });
            session.close("paused_worship");
            return;
          }
          if (now - lastAudioSentAt >= STREAM_IDLE_NO_AUDIO_MS) {
            safeSendClient({ type: "stream_standby", reason: "idle_no_audio" });
            session.close("idle_no_audio");
            return;
          }
          const lastActivity = Math.max(lastSpeechAudioAt, lastTranscriptAt);
          if (now - lastActivity >= STREAM_IDLE_SILENCE_MS) {
            safeSendClient({ type: "stream_standby", reason: "idle_silence" });
            session.close("idle_silence");
            return;
          }
          if (now - lastAudioSentAt >= 4500) {
            try { dgWs.send(JSON.stringify({ type: "KeepAlive" })); } catch (_) {}
          }
          // 60-second rolling D1 upsert (plus initial checkpoint after 10s) so isolate eviction / 1006 drops never lose spend
          // and the $2.00 daily Telegram kill-switch evaluates live mid-sermon!
          if (sessionMetrics.connectedAt > 0) {
            const elapsedSinceConnect = now - sessionMetrics.connectedAt;
            const elapsedSinceFlush = sessionMetrics.lastPersistedAt > 0 ? (now - sessionMetrics.lastPersistedAt) : elapsedSinceConnect;
            if (
              (sessionMetrics.lastPersistedAt === 0 && elapsedSinceConnect >= 10000) ||
              (sessionMetrics.lastPersistedAt > 0 && elapsedSinceFlush >= NOVA3_METER_FLUSH_INTERVAL_MS)
            ) {
              persistNova3Metrics("active_stream", false);
            }
          }
        }, 5000);

        dgWs.addEventListener("message", (ev) => {
          if (closed || typeof ev.data !== "string") return;
          try {
            const payload = JSON.parse(ev.data);
            const alt = payload?.channel?.alternatives?.[0];
            const rawText = (alt?.transcript || "").trim();
            if (!rawText) return;

            const isFinal = Boolean(payload?.is_final);
            const speechFinal = Boolean(payload?.speech_final);
            const detectedLang = payload?.channel?.detected_language
              ? normalizeLanguage(payload.channel.detected_language)
              : (this.sourceLanguage === "auto" ? "en" : (this.sourceLanguage || "en"));

            const now = Date.now();
            lastTranscriptAt = now;
            lastSpeechAudioAt = now;
            this.lastAudioActivityTime = now;
            const audioEndSec = (Number(payload?.start) || 0) + (Number(payload?.duration) || 0);
            const sttLatencyMs = (audioEndSec > 0 && sessionMetrics.firstAudioSentAt > 0)
              ? Math.max(0, Math.min(30000, Math.round(now - (sessionMetrics.firstAudioSentAt + audioEndSec * 1000))))
              : 0;
            this.handleRealtimeTranscript(rawText, {
              isFinal,
              speechFinal,
              detectedSourceLang: detectedLang,
              clientWs: server,
              sessionMetrics,
              sttLatencyMs
            }).catch((err) => console.error("Realtime transcript error:", err?.message || err));
          } catch (_) {}
        });

        dgWs.addEventListener("close", (ev) => {
          if (!closed) {
            safeSendClient({ type: "stream_closed", code: ev.code || 1000, reason: ev.reason || "upstream_closed" });
            session.close("upstream_closed");
          }
        });

        dgWs.addEventListener("error", (ev) => {
          sessionMetrics.errorCount++;
          console.error("Nova-3 WebSocket error:", ev?.message || ev);
          if (!closed) {
            safeSendClient({ type: "stream_error", error: "Nova-3 stream interrupted", fallback: true });
            session.close("upstream_error");
          }
        });
      } catch (err) {
        sessionMetrics.errorCount++;
        console.error("Failed to open Nova-3 WebSocket:", err?.message || err);
        safeSendClient({
          type: "stream_error",
          error: err?.message || "Failed to start Nova-3 stream",
          fallback: true
        });
        session.close("init_failed");
      }
    };

    connectUpstream();

    server.addEventListener("message", (ev) => {
      if (closed) return;
      if (typeof ev.data === "string") {
        if (ev.data === "ping") {
          safeSendClient({ type: "pong", timestamp: Date.now() });
          return;
        }
        try {
          const cmd = JSON.parse(ev.data);
          if (cmd.type === "stop" || cmd.type === "pause" || cmd.type === "idle_standby") {
            session.close(`client_${cmd.type}`);
          } else if (cmd.type === "set_language" && cmd.language) {
            this.targetLanguage = normalizeLanguage(cmd.language);
            this.persistRoomConfig();
          } else if (cmd.type === "set_preset" && cmd.preset) {
            this.contextPreset = normalizeContextPreset(cmd.preset);
            if (cmd.explicit !== false) this.contextPresetExplicit = true;
            if (typeof cmd.customContext === "string") {
              this.customContext = cmd.customContext.trim().slice(0, 300);
            }
            this.persistRoomConfig();
          } else if (cmd.type === "set_stt_mode" && cmd.mode) {
            this.sttPreferredMode = normalizeSttMode(cmd.mode);
            this.persistRoomConfig();
            if (this.sttPreferredMode === "whisper-turbo") {
              session.close("switched_to_whisper");
            }
          }
        } catch (_) {}
        return;
      }

      // Raw 16kHz Int16 PCM binary audio frame (~100ms = 3200 bytes)
      if (this.currentMode === "worship") {
        safeSendClient({ type: "stream_standby", reason: "paused" });
        session.close("paused_worship");
        return;
      }
      this.totalStreamChunks++;
      const now = Date.now();
      lastAudioSentAt = now;
      this.lastAudioActivityTime = now;

      const pcmStats = measureInt16PcmActivity(ev.data);
      if (pcmStats.peak >= PCM_SILENCE_PEAK_INT16 || pcmStats.rms >= PCM_SILENCE_RMS_INT16) {
        lastSpeechAudioAt = now;
      }

      if (dgWs) {
        try {
          if (!sessionMetrics.firstAudioSentAt) sessionMetrics.firstAudioSentAt = now;
          dgWs.send(ev.data);
          sessionMetrics.audioBytesSent += (ev.data?.byteLength || 0);
        } catch (_) {}
      } else if (pendingAudioFrames.length < 25) {
        pendingAudioFrames.push(ev.data);
      }
    });

    server.addEventListener("close", () => session.close("client_closed"));
    server.addEventListener("error", () => session.close("client_error"));

    return new Response(null, { status: 101, webSocket: client });
  }

  async broadcastInterimCaption(sourceText, seq, timestamp, sourceLang = "en") {
    const srcLang = sourceLang === "auto" ? "en" : normalizeLanguage(sourceLang);
    const sockets = this.state.getWebSockets ? this.state.getWebSockets() : [];
    if (sockets.length === 0) return;

    // 1. Immediately push zero-latency source text to same-language sockets
    const neededOtherLangs = new Set();
    for (const socket of sockets) {
      const lang = this.getSocketLanguage(socket);
      if (lang === srcLang) {
        try {
          socket.send(JSON.stringify({
            type: "caption_interim",
            text: sourceText,
            sourceText,
            sourceLanguage: srcLang,
            language: srcLang,
            seq,
            timestamp
          }));
        } catch (_) {}
      } else {
        neededOtherLangs.add(lang);
      }
    }

    // 2. For translated sockets, throttle interim MT to ~320ms so it updates smoothly without flooding M2M100
    if (neededOtherLangs.size === 0) return;
    const now = Date.now();
    if (now - this.lastInterimTranslatedAt < 320) return;
    this.lastInterimTranslatedAt = now;

    const translations = {};
    const activePreset = this.getEffectivePreset();
    await Promise.all(Array.from(neededOtherLangs).map(async (lang) => {
      translations[lang] = await translateCaption(this.env, sourceText, lang, srcLang, {
        mode: "interim",
        preset: activePreset
      });
    }));

    // Drop stale interim if a newer interim or final already superseded it
    if (seq !== this.interimSeq) return;

    const currentSockets = this.state.getWebSockets ? this.state.getWebSockets() : [];
    for (const socket of currentSockets) {
      const lang = this.getSocketLanguage(socket);
      if (lang === srcLang) continue;
      const text = translations[lang];
      if (!text) continue;
      try {
        socket.send(JSON.stringify({
          type: "caption_interim",
          text,
          sourceText,
          sourceLanguage: srcLang,
          language: lang,
          seq,
          timestamp
        }));
      } catch (_) {}
    }
  }

  async handleRealtimeTranscript(rawText, { isFinal, detectedSourceLang, clientWs, sessionMetrics = null, sttLatencyMs = 0 }) {
    if (this.currentMode === "worship") return;
    const activePreset = this.getEffectivePreset();
    const srcLang = detectedSourceLang || "en";

    if (!isFinal) {
      if (isHallucinationOrProfane(rawText) || isSingingOrMusic(rawText)) return;
      const captionText = formatCaption(rawText, activePreset, this.tenantId);
      if (!captionText || captionText === this.lastInterimText) return;
      this.lastInterimText = captionText;
      const seq = ++this.interimSeq;
      await this.broadcastInterimCaption(captionText, seq, Date.now(), srcLang);
      return;
    }

    // Finalized phrase: invalidate any in-flight interim
    this.interimSeq++;
    this.lastInterimText = "";

    // Auto-Worship / Congregational Singing Guard
    if (isSingingOrMusic(rawText)) {
      this.singingStreak++;
      if (!this.autoWorshipMuted) {
        this.autoWorshipMuted = true;
        this.broadcast({
          type: "auto_worship",
          isMuted: true,
          reason: "singing_detected",
          text: "Congregational singing detected — subtitles auto-muted"
        });
        this.broadcast({ type: "clear", reason: "auto_worship_detected" });
      }
      return;
    } else if (this.autoWorshipMuted) {
      const wordCount = rawText.split(/\s+/).filter(Boolean).length;
      if (wordCount >= 3 && !isHallucinationOrProfane(rawText)) {
        this.singingStreak = 0;
        this.autoWorshipMuted = false;
        this.broadcast({ type: "auto_worship", isMuted: false, reason: "speech_resumed" });
      } else {
        return;
      }
    }

    if (isHallucinationOrProfane(rawText)) return;
    const captionText = formatCaption(rawText, activePreset, this.tenantId);
    if (!captionText) return;

    const prevSourceText = this.lastTranscription || "";
    this.lastTranscription = captionText;
    this.lastTranscriptionTime = Date.now();
    const primaryLang = this.targetLanguage || "es";

    const tTrans0 = Date.now();
    const translations = await this.broadcastTranslatedCaption(captionText, this.lastTranscriptionTime, primaryLang, srcLang, {
      mode: "final",
      preset: activePreset,
      prevSourceText
    });
    const translateMs = Date.now() - tTrans0;
    this.lastTranslateMs = translateMs;
    const primaryText = translations[primaryLang] || captionText;
    const cleanSttMs = Math.max(0, Math.round(sttLatencyMs || 0));
    const e2eMs = cleanSttMs + translateMs;

    if (sessionMetrics) {
      const translatedLangs = Object.keys(translations || {}).filter((l) => l !== srcLang);
      sessionMetrics.captionsCount++;
      sessionMetrics.translatedCount += translatedLangs.length;
      if (translateMs > 0) {
        sessionMetrics.translateMsSum += translateMs;
        sessionMetrics.translateMsCount++;
        if (sessionMetrics.translateSamples.length < 2000) {
          sessionMetrics.translateSamples.push(translateMs);
        }
        if (translateMs > sessionMetrics.maxTranslateMs) {
          sessionMetrics.maxTranslateMs = translateMs;
        }
      }
      if (cleanSttMs > 0) {
        sessionMetrics.sttMsSum += cleanSttMs;
        sessionMetrics.sttMsCount++;
      }
      if (e2eMs > 0) {
        sessionMetrics.e2eMsSum += e2eMs;
        sessionMetrics.e2eMsCount++;
      }
      sessionMetrics.languages.add(srcLang);
      sessionMetrics.languages.add(primaryLang);
      for (const l of translatedLangs) sessionMetrics.languages.add(l);
      const viewerNow = this.getCurrentViewerStats();
      sessionMetrics.peakViewers = Math.max(sessionMetrics.peakViewers, viewerNow.totalViewers);
    }

    if (clientWs) {
      try {
        clientWs.send(JSON.stringify({
          type: "stream_metrics",
          engine: "nova-3",
          translateMs,
          sttLatencyMs: cleanSttMs,
          e2eMs,
          text: primaryText,
          sourceText: captionText
        }));
      } catch (_) {}
    }

    // Persist to D1 if sermon archive recording is active (auto-start when room opted in)
    if (this.archiveOptIn && !this.isRecordingArchive) {
      await this.ensureAutoArchiveSession();
    }
    if (this.isRecordingArchive && this.currentSermonId) {
      const elapsedMs = Math.max(0, this.lastTranscriptionTime - this.sermonMetadata.startTime);
      this.sermonCaptions.push({ timestamp_ms: elapsedMs, text: captionText, translated_text: primaryText, target_lang: primaryLang });
      if (this.env.DB) {
        this.env.DB.prepare(
          "INSERT INTO sermon_captions (tenant_id, sermon_id, timestamp_ms, text, translated_text, target_lang, source_lang, engine, stt_ts_ms, stt_latency_ms, translate_ms, e2e_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(
          this.tenantId,
          this.currentSermonId,
          elapsedMs,
          captionText,
          primaryText,
          primaryLang,
          srcLang,
          "nova-3",
          this.lastTranscriptionTime,
          cleanSttMs,
          translateMs,
          e2eMs
        ).run().catch(console.error);
      }

      let match;
      const detectRegex = new RegExp(DETECT_SCRIPTURE_PATTERN.source, "gi");
      while ((match = detectRegex.exec(captionText)) !== null) {
        const fullRef = match[0];
        const book = match[1];
        const chapterNum = parseInt(match[2], 10);
        const verseNum = parseInt(match[3], 10);
        if (!this.recentScriptures) this.recentScriptures = [];
        this.recentScriptures.push({ ref: fullRef, timestamp: Date.now() });

        if (!this.scripturesDetected.has(fullRef)) {
          this.scripturesDetected.set(fullRef, elapsedMs);
          if (this.env.DB) {
            this.env.DB.prepare("INSERT INTO sermon_scriptures (tenant_id, sermon_id, reference, book, chapter, verse, detected_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)")
              .bind(this.tenantId, this.currentSermonId, fullRef, book, chapterNum, verseNum, elapsedMs).run().catch(console.error);
          }
          this.broadcast({
            type: "scripture_detected",
            tenantId: this.tenantId,
            sermonId: this.currentSermonId,
            reference: fullRef,
            timestamp_ms: elapsedMs
          });
          if ((elapsedMs - this.currentChapterStartTimeMs) >= 120000) {
            this.sliceChapter(elapsedMs, `Scripture: ${fullRef}`, fullRef);
          }
        }
      }

      if ((elapsedMs - this.currentChapterStartTimeMs) >= 300000) {
        const minutesMark = Math.floor(elapsedMs / 60000);
        this.sliceChapter(elapsedMs, `Message - Part ${this.currentChapterIndex + 1} (${minutesMark}m mark)`, null);
      }
    }
  }

  broadcast(payload) {
    const str = typeof payload === "string" ? payload : JSON.stringify(payload);
    const sockets = this.state.getWebSockets ? this.state.getWebSockets() : [];
    for (const socket of sockets) {
      try { socket.send(str); } catch (e) {}
    }
  }

  getSocketMeta(socket) {
    try {
      if (typeof socket.deserializeAttachment === "function") {
        const meta = socket.deserializeAttachment();
        if (meta) return meta;
      }
    } catch (_) {}
    return { lang: null, role: "overlay" };
  }

  getSocketLanguage(socket) {
    const meta = this.getSocketMeta(socket);
    if (meta && meta.lang) return normalizeLanguage(meta.lang);
    return this.targetLanguage || "es";
  }

  getCurrentViewerStats() {
    const sockets = this.state.getWebSockets ? this.state.getWebSockets() : [];
    const byLanguage = {};
    let totalViewers = 0;
    let totalOverlays = 0;
    for (const socket of sockets) {
      const meta = this.getSocketMeta(socket);
      const role = meta.role || "overlay";
      if (role === "booth") continue;
      if (role === "overlay") totalOverlays++;
      totalViewers++;
      const lang = this.getSocketLanguage(socket);
      byLanguage[lang] = (byLanguage[lang] || 0) + 1;
    }
    return {
      totalViewers,
      totalOverlays,
      byLanguage,
      activeLanguages: Object.keys(byLanguage)
    };
  }

  broadcastViewerStats() {
    const { totalViewers, totalOverlays, byLanguage } = this.getCurrentViewerStats();
    this.broadcast({
      type: "viewer_stats",
      totalViewers,
      totalOverlays,
      byLanguage
    });
  }

  async broadcastTranslatedCaption(sourceText, timestamp, extraLang = null, sourceLang = "en", translateOpts = {}) {
    const srcLang = sourceLang === "auto" ? "en" : normalizeLanguage(sourceLang);
    const sockets = this.state.getWebSockets ? this.state.getWebSockets() : [];
    const neededLangs = new Set([this.targetLanguage || "es"]);
    if (extraLang) neededLangs.add(normalizeLanguage(extraLang));
    for (const socket of sockets) {
      neededLangs.add(this.getSocketLanguage(socket));
    }

    const effectiveOpts = {
      mode: translateOpts.mode || "final",
      preset: translateOpts.preset || this.getEffectivePreset(),
      prevSourceText: translateOpts.prevSourceText || ""
    };

    const translations = { [srcLang]: sourceText };
    const langsToTranslate = Array.from(neededLangs).filter(l => l !== srcLang);
    if (langsToTranslate.length > 0) {
      await Promise.all(langsToTranslate.map(async (lang) => {
        translations[lang] = await translateCaption(this.env, sourceText, lang, srcLang, effectiveOpts);
      }));
    }

    for (const socket of sockets) {
      const lang = this.getSocketLanguage(socket);
      const text = translations[lang] || sourceText;
      try {
        socket.send(JSON.stringify({
          type: "caption",
          text,
          sourceText,
          sourceLanguage: srcLang,
          language: lang,
          timestamp
        }));
      } catch (e) {}
    }

    return translations;
  }

  async webSocketMessage(ws, message) {
    if (typeof message === "string") {
      if (message === "ping") {
        ws.send(JSON.stringify({ type: "pong", timestamp: Date.now() }));
        return;
      }

      try {
        const cmd = JSON.parse(message);

        // Viewer/overlay sockets may ONLY set their own socket language; all room control commands require booth role
        if (cmd.type === "set_socket_language") {
          const sockLang = cmd.language ? normalizeLanguage(cmd.language) : null;
          const prevMeta = this.getSocketMeta(ws);
          try {
            if (typeof ws.serializeAttachment === "function") {
              ws.serializeAttachment({ lang: sockLang, role: prevMeta.role || "viewer" });
            }
          } catch (_) {}
          this.broadcastViewerStats();
          return;
        }

        const senderMeta = this.getSocketMeta(ws);
        if (senderMeta.role !== "booth") {
          return;
        }

        if (cmd.type === "set_mode") {
          this.currentMode = cmd.mode === "worship" ? "worship" : "sermon";
          this.autoWorshipMuted = false;
          this.singingStreak = 0;
          if (this.currentMode === "worship") {
            this.audioChunks = [];
            this.lastTranscription = "";
            this.lastInterimText = "";
            this.interimSeq++;
            this.closeAllAudioStreams("paused_worship");
            if (this.whisperMeterBatch) {
              this.state.waitUntil(this.flushWhisperUsageBatch("paused_worship"));
            }
            this.broadcast({ type: "clear", reason: "worship_mode" });
          }
          this.persistRoomConfig();
          this.broadcast({ type: "mode_change", mode: this.currentMode });
          return;
        }

        if (cmd.type === "set_stt_mode") {
          this.sttPreferredMode = normalizeSttMode(cmd.mode);
          if (this.sttPreferredMode === "whisper-turbo") {
            this.closeAllAudioStreams("switched_to_whisper");
          } else if (this.whisperMeterBatch) {
            this.state.waitUntil(this.flushWhisperUsageBatch("switched_to_nova3"));
          }
          this.persistRoomConfig();
          this.broadcast({ type: "stt_mode_change", sttMode: this.sttPreferredMode });
          return;
        }

        if (cmd.type === "test_caption") {
          const srcLang = cmd.sourceLanguage ? normalizeLanguage(cmd.sourceLanguage) : (this.sourceLanguage === "auto" ? "en" : (this.sourceLanguage || "en"));
          const defaultSample = srcLang === "es"
            ? "Hola a todos, esta es una prueba de traducción en vivo con Spoken Light."
            : "Hello everyone, live speech translation is now running on Spoken Light.";
          const testText = cmd.text || defaultSample;
          await this.broadcastTranslatedCaption(testText, Date.now(), this.targetLanguage, srcLang);
          return;
        }

        if (cmd.type === "set_source_language") {
          const raw = (cmd.language || "en").trim().toLowerCase();
          this.sourceLanguage = raw === "auto" ? "auto" : normalizeLanguage(raw);
          this.persistRoomConfig();
          this.broadcast({
            type: "source_language_change",
            language: this.sourceLanguage
          });
          return;
        }

        if (cmd.type === "set_language") {
          const nextLang = normalizeLanguage(cmd.language);
          this.targetLanguage = nextLang;
          this.persistRoomConfig();
          const langMeta = SUPPORTED_LANGUAGES[nextLang] || SUPPORTED_LANGUAGES.es;
          this.broadcast({
            type: "language_change",
            language: nextLang,
            name: langMeta.name,
            native: langMeta.native
          });
          this.broadcastViewerStats();
          return;
        }

        if (cmd.type === "set_context_preset") {
          const nextPreset = normalizeContextPreset(cmd.preset);
          const isExplicit = cmd.explicit === true;
          if (isExplicit || nextPreset === "church" || !isChurchTenant(this.tenantId)) {
            this.contextPreset = nextPreset;
            if (isExplicit) this.contextPresetExplicit = true;
          }
          if (typeof cmd.customContext === "string") {
            this.customContext = cmd.customContext.trim().slice(0, 300);
          }
          this.persistRoomConfig();
          this.broadcast({
            type: "context_preset_change",
            preset: this.getEffectivePreset(),
            customContext: this.customContext
          });
          return;
        }

        if (cmd.type === "clear") {
          this.lastTranscription = "";
          this.lastInterimText = "";
          this.interimSeq++;
          this.broadcast({ type: "clear", reason: "manual" });
          return;
        }

        if (cmd.type === "set_overlay_style") {
          if (cmd.style) this.overlayStyle = cmd.style;
          if (typeof cmd.scale === "number") this.overlayScale = cmd.scale;
          this.persistRoomConfig();
          this.broadcast({
            type: "overlay_style",
            style: this.overlayStyle,
            scale: this.overlayScale
          });
          return;
        }

        if (cmd.type === "start_archive") {
          if (!this.tablesEnsured) {
            await ensureTables(this.env.DB);
            this.tablesEnsured = true;
          }
          await this.loadD1LexiconContext();
          if (!this.archiveOptIn && cmd.optIn !== true) {
            ws.send(JSON.stringify({
              type: "archive_error",
              code: "ARCHIVE_OPT_IN_REQUIRED",
              error: "Transcript archiving is OFF by default for pastoral privacy. Enable opt-in archiving first."
            }));
            return;
          }
          const sermonId = "sermon_" + Date.now();
          const now = new Date();
          const dateStr = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
          const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
          let title = (cmd.title && cmd.title.trim()) || "Sunday Morning Service";
          if (!title.includes(String(now.getFullYear()))) {
            title = `${title} - ${dateStr} (${timeStr})`;
          }
          const speaker = (cmd.speaker && cmd.speaker.trim()) || "Pastor J";
          const nowIso = new Date().toISOString().slice(0, 10);

          // Deduplicate if already started via HTTP start within 10 seconds
          if (this.isRecordingArchive && this.currentSermonId && (Date.now() - (this.sermonMetadata.startTime || 0)) < 10000) {
            return;
          }

          this.isRecordingArchive = true;
          this.currentSermonId = sermonId;
          this.sermonMetadata = { title, speaker, startTime: Date.now() };
          this.sermonCaptions = [];
          this.scripturesDetected.clear();
          this.sermonChapters = [{
            chapter_index: 1,
            title: "Opening & Scripture Reading",
            start_time_ms: 0,
            end_time_ms: null,
            scripture_anchor: null
          }];
          this.currentChapterIndex = 1;
          this.currentChapterStartTimeMs = 0;
          this.currentChapterTitle = "Opening & Scripture Reading";
          this.currentChapterAnchor = null;

          try {
            await this.env.DB.prepare("INSERT INTO sermons (id, tenant_id, title, speaker, service_date, status) VALUES (?, ?, ?, ?, ?, 'recording')")
              .bind(sermonId, this.tenantId, title, speaker, nowIso).run();
            await this.env.DB.prepare("INSERT INTO sermon_chapters (tenant_id, sermon_id, chapter_index, title, start_time_ms) VALUES (?, ?, ?, ?, 0)")
              .bind(this.tenantId, sermonId, 1, "Opening & Scripture Reading").run();
          } catch (e) {
            console.error("Failed to insert sermon record or chapter:", e);
          }

          this.broadcast({
            type: "archive_status",
            isRecording: true,
            sermonId,
            title,
            speaker,
            currentChapter: "Opening & Scripture Reading",
            chaptersCount: 1
          });
          return;
        }

        if (cmd.type === "stop_archive") {
          if (!this.isRecordingArchive || !this.currentSermonId) {
            ws.send(JSON.stringify({ type: "archive_error", error: "No active sermon recording in progress." }));
            return;
          }

          const sermonId = this.currentSermonId;
          const metadata = { ...this.sermonMetadata };
          const scriptures = Array.from(this.scripturesDetected.keys());
          const durationSec = Math.max(1, Math.round((Date.now() - (metadata.startTime || Date.now())) / 1000));
          const chapters = [...this.sermonChapters];

          await this.enqueueSermonArchive(sermonId, metadata, durationSec, scriptures, chapters);
          return;
        }

        if (cmd.type === "get_archive_status") {
          ws.send(JSON.stringify({
            type: "archive_status",
            isRecording: this.isRecordingArchive,
            sermonId: this.currentSermonId,
            metadata: this.sermonMetadata,
            scripturesCount: this.scripturesDetected.size,
            captionCount: this.sermonCaptions.length,
            chaptersCount: this.sermonChapters.length,
            currentChapter: this.currentChapterTitle
          }));
          return;
        }
      } catch (e) {}
      return;
    }

  }

  sliceChapter(elapsedMs, title, scriptureAnchor = null) {
    if (!this.isRecordingArchive || !this.currentSermonId) return;

    const prevIndex = this.currentChapterIndex;
    const prevChapter = this.sermonChapters[this.sermonChapters.length - 1];
    if (prevChapter) {
      prevChapter.end_time_ms = elapsedMs;
    }
    if (this.env.DB) {
      this.env.DB.prepare("UPDATE sermon_chapters SET end_time_ms = ? WHERE sermon_id = ? AND chapter_index = ?")
        .bind(elapsedMs, this.currentSermonId, prevIndex).run().catch(console.error);
    }

    this.currentChapterIndex++;
    this.currentChapterStartTimeMs = elapsedMs;
    this.currentChapterTitle = title;
    this.currentChapterAnchor = scriptureAnchor;

    const newChapter = {
      chapter_index: this.currentChapterIndex,
      title,
      start_time_ms: elapsedMs,
      end_time_ms: null,
      scripture_anchor: scriptureAnchor
    };
    this.sermonChapters.push(newChapter);

    if (this.env.DB) {
      this.env.DB.prepare("INSERT INTO sermon_chapters (tenant_id, sermon_id, chapter_index, title, start_time_ms, scripture_anchor) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(this.tenantId, this.currentSermonId, this.currentChapterIndex, title, elapsedMs, scriptureAnchor).run().catch(console.error);
    }

    this.broadcast({
      type: "chapter_slice",
      sermonId: this.currentSermonId,
      chapter: newChapter
    });
  }

  async synthesizeSermon(sermonId, metadata, captions, scriptures = [], chapters = [], tenantId = "calvary") {
    try {
      const durationSec = Math.max(1, Math.round((Date.now() - metadata.startTime) / 1000));
      const fullText = captions.map(c => c.text).join(" ");
      const words = fullText.split(/\s+/).filter(Boolean);
      const wordCount = words.length;
      const activeMinutes = Math.max(0.1, durationSec / 60);
      const wpm = Math.round(wordCount / activeMinutes);

      let summary = "Sermon transcript recorded and archived.";
      let keyPointsJson = "[]";

      if (wordCount >= 20) {
        try {
          const prompt = `You are an assistant for ${tenantId === 'calvary' ? 'Calvary Baptist Church' : 'Christian Church Ministry'}. Extract 2-3 direct verbatim quotes spoken by the pastor/speaker that summarize the message of the sermon, provide 3 key biblical takeaways as bullet points, and extract all biblical scriptures or passages referenced or read (e.g. "James 3:1-12", "James 1:27", "1 Kings 20:11", "Matthew 18:6").\n\nCRITICAL INVARIANT: The summary MUST NOT be an AI interpretation, paraphrase, or synthetic commentary. The summary MUST consist ONLY of direct, word-for-word verbatim quotes spoken by ${metadata.speaker || 'the pastor'} extracted directly from the provided transcript (each quote enclosed in quotation marks). Every sentence in the summary must be an exact quote from the speaker.\n\nSpeaker: ${metadata.speaker}\nTitle: ${metadata.title}\nScriptures: ${scriptures.join(", ") || "None specified"}\n\nTranscript:\n${fullText.slice(0, 7000)}\n\nFormat your response strictly as valid JSON with keys "summary" (string containing ONLY direct verbatim quotes in quotation marks), "key_points" (array of strings), and "scriptures" (array of strings). Do NOT include code block markdown or any other text.`;
          
          const aiResponse = await runWorkersAi(this.env, prompt, 512);

          if (aiResponse) {
            try {
              let cleaned = aiResponse.trim().replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();
              cleaned = cleaned.replace(/:\s*`([\s\S]*?)`\s*(,|})/g, (m, g, end) => `: ${JSON.stringify(g)}${end}`);
              const parsed = JSON.parse(cleaned);
              if (parsed.summary) {
                summary = Array.isArray(parsed.summary) ? parsed.summary.join(" ") : String(parsed.summary);
              }
              if (Array.isArray(parsed.key_points)) keyPointsJson = JSON.stringify(parsed.key_points);
              if (Array.isArray(parsed.scriptures)) {
                parsed.scriptures.forEach(s => { if (s && typeof s === 'string') scriptures.push(s.trim()); });
              }
            } catch (jsonErr) {
              const matchSum = aiResponse.match(/"summary"\s*:\s*[`"']([\s\S]*?)[`"']\s*(?:,\s*"|\n\s*})/i);
              if (matchSum && matchSum[1]) {
                summary = matchSum[1].trim();
              } else {
                summary = aiResponse.slice(0, 500);
              }
            }
          }
        } catch (aiErr) {
          console.error("AI Sermon Summary generation error:", aiErr);
        }
      }

      // Merge deterministic regex-extracted scriptures from full text
      const regexScriptures = extractScripturesFromText(fullText);
      for (const ref of regexScriptures) {
        if (!scriptures.includes(ref)) scriptures.push(ref);
      }

      if (this.env.DB) {
        for (const ref of scriptures) {
          if (!ref || typeof ref !== 'string') continue;
          const cleanRef = ref.trim();
          const m = cleanRef.match(/^([1-3]?\s*[A-Za-z]+(?:\s+[A-Za-z]+)?)\s+(\d+)(?::(\d+))?/);
          const book = m ? m[1].trim() : cleanRef;
          const chapterNum = m && m[2] ? parseInt(m[2], 10) : null;
          const verseNum = m && m[3] ? parseInt(m[3], 10) : null;
          await this.env.DB.prepare(`
            INSERT INTO sermon_scriptures (tenant_id, sermon_id, reference, book, chapter, verse, detected_at_ms)
            VALUES (?, ?, ?, ?, ?, ?, 0)
          `).bind(tenantId, sermonId, cleanRef, book, chapterNum, verseNum).run().catch(console.error);
        }
      }

      await this.env.DB.prepare(`
        UPDATE sermons
        SET summary = ?, key_points = ?, duration_seconds = ?, word_count = ?, wpm = ?, status = 'archived', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).bind(summary, keyPointsJson, durationSec, wordCount, wpm, sermonId).run();

      this.broadcast({
        type: "archive_completed",
        tenantId,
        sermonId,
        title: metadata.title,
        speaker: metadata.speaker,
        durationSeconds: durationSec,
        wordCount,
        wpm,
        scriptures,
        chapters,
        summary,
        keyPoints: JSON.parse(keyPointsJson)
      });
    } catch (err) {
      console.error("Error finalizing sermon archive:", err);
    }
  }

  async webSocketClose(ws) {
    this.broadcastViewerStats();
  }
  async webSocketError(ws) {
    this.broadcastViewerStats();
  }


}

const CSP_POLICY = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; connect-src 'self' wss: ws: https: blob: https://*.cloudflareinsights.com https://spokenlight.dondlingergc.com; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: blob: https://static.cloudflareinsights.com https://spokenlight.dondlingergc.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: https: blob:; media-src 'self' blob:; font-src 'self' data: https:;";

function sanitizeResponseHeaders(response, isAuthPath = false) {
  if (response.status === 101 || response.webSocket) {
    return response;
  }
  const newHeaders = new Headers(response.headers);
  newHeaders.delete("Content-Security-Policy-Report-Only");
  newHeaders.set("Content-Security-Policy", CSP_POLICY);
  if (isAuthPath) {
    newHeaders.delete("Access-Control-Allow-Origin");
  } else {
    newHeaders.set("Access-Control-Allow-Origin", "*");
  }
  newHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  newHeaders.set("Pragma", "no-cache");
  newHeaders.set("Expires", "0");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders
  });
}

export default {
  async queue(batch, env, ctx) {
    for (const message of batch.messages) {
      const item = message.body || {};
      const {
        sermonId,
        tenantId = "calvary",
        speaker = "Pastor",
        title = "Sunday Sermon",
        startTime,
        durationSec = 0,
        scriptures = [],
        chapters = []
      } = item;

      if (!sermonId) {
        message.ack();
        continue;
      }

      try {
        // 1. Fetch transcript from D1 (sermon_captions)
        let captionsRows = [];
        if (env.DB) {
          const rows = await env.DB.prepare("SELECT timestamp_ms, text FROM sermon_captions WHERE sermon_id = ? ORDER BY timestamp_ms ASC")
            .bind(sermonId).all();
          if (rows && rows.results) {
            captionsRows = rows.results;
          }
        }

        const captionsText = captionsRows.map(r => r.text).join(" ");
        const words = captionsText.split(/\s+/).filter(Boolean);
        const wordCount = words.length;
        const activeMinutes = Math.max(0.1, durationSec / 60);
        const wpm = Math.round(wordCount / activeMinutes);

        let summary = "Sermon transcript recorded and archived.";
        let keyPointsJson = "[]";

        // 2. Synthesize overall sermon summary and extract scriptures with Workers AI
        if (wordCount >= 20 && env.AI) {
          try {
            const prompt = `You are an assistant for ${tenantId === 'calvary' ? 'Calvary Baptist Church' : 'Christian Church Ministry'}. Extract 2-3 direct verbatim quotes spoken by the pastor/speaker that summarize the message of the sermon, provide 3 key biblical takeaways as bullet points, and extract all biblical scriptures or passages referenced or read (e.g. "James 3:1-12", "James 1:27", "1 Kings 20:11", "Matthew 18:6").\n\nCRITICAL INVARIANT: The summary MUST NOT be an AI interpretation, paraphrase, or synthetic commentary. The summary MUST consist ONLY of direct, word-for-word verbatim quotes spoken by ${speaker || 'the pastor'} extracted directly from the provided transcript (each quote enclosed in quotation marks). Every sentence in the summary must be an exact quote from the speaker.\n\nSpeaker: ${speaker}\nTitle: ${title}\n\nTranscript:\n${captionsText.slice(0, 7000)}\n\nFormat your response strictly as valid JSON with keys "summary" (string containing ONLY direct verbatim quotes in quotation marks), "key_points" (array of strings), and "scriptures" (array of strings, e.g. ["James 3:1-12", "James 1:27"]). Do NOT include code block markdown or any other text.`;

            const aiResponse = await runWorkersAi(env, prompt, 512);

            if (aiResponse) {
              try {
                let cleaned = aiResponse.trim().replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();
                cleaned = cleaned.replace(/:\s*`([\s\S]*?)`\s*(,|})/g, (m, g, end) => `: ${JSON.stringify(g)}${end}`);
                const parsed = JSON.parse(cleaned);
                if (parsed.summary) {
                  summary = Array.isArray(parsed.summary) ? parsed.summary.join(" ") : String(parsed.summary);
                }
                if (Array.isArray(parsed.key_points)) keyPointsJson = JSON.stringify(parsed.key_points);
                if (Array.isArray(parsed.scriptures)) {
                  parsed.scriptures.forEach(s => { if (s && typeof s === 'string') scriptures.push(s.trim()); });
                }
              } catch {
                const matchSum = aiResponse.match(/"summary"\s*:\s*[`"']([\s\S]*?)[`"']\s*(?:,\s*"|\n\s*})/i);
                if (matchSum && matchSum[1]) {
                  summary = matchSum[1].trim();
                } else {
                  summary = aiResponse.slice(0, 500);
                }
              }
            }
          } catch (aiErr) {
            console.error("Queue Workers AI synthesis error:", aiErr);
          }
        }

        // Merge deterministic regex-extracted scriptures from full captionsText
        const regexScriptures = extractScripturesFromText(captionsText);
        for (const ref of regexScriptures) {
          if (!scriptures.includes(ref)) scriptures.push(ref);
        }

        if (env.DB && scriptures.length > 0) {
          for (const ref of scriptures) {
            if (!ref || typeof ref !== 'string') continue;
            const cleanRef = ref.trim();
            if (!cleanRef) continue;
            const m = cleanRef.match(/^([1-3]?\s*[A-Za-z]+(?:\s+[A-Za-z]+)?)\s+(\d+)(?::(\d+))?/);
            const book = m ? m[1].trim() : cleanRef;
            const chapterNum = m && m[2] ? parseInt(m[2], 10) : null;
            const verseNum = m && m[3] ? parseInt(m[3], 10) : null;
            await env.DB.prepare(`
              INSERT INTO sermon_scriptures (tenant_id, sermon_id, reference, book, chapter, verse, detected_at_ms)
              VALUES (?, ?, ?, ?, ?, ?, 0)
            `).bind(tenantId, sermonId, cleanRef, book, chapterNum, verseNum).run().catch(console.error);
          }
        }

        // 3. Chapter-Level Pastoral Study Notes Synthesis
        let chapterList = chapters;
        if (env.DB) {
          try {
            const chRes = await env.DB.prepare("SELECT chapter_index, title, start_time_ms, end_time_ms, scripture_anchor, summary FROM sermon_chapters WHERE sermon_id = ? ORDER BY chapter_index ASC")
              .bind(sermonId).all();
            if (chRes && chRes.results && chRes.results.length > 0) {
              chapterList = chRes.results;
            }
          } catch (chFetchErr) {
            console.error("Error fetching sermon chapters from D1:", chFetchErr);
          }
        }

        if (chapterList && chapterList.length > 0 && env.AI && env.DB) {
          for (const ch of chapterList) {
            const startMs = ch.start_time_ms || 0;
            const endMs = (ch.end_time_ms !== null && ch.end_time_ms !== undefined) ? ch.end_time_ms : (durationSec * 1000 || Infinity);
            const chCaptions = captionsRows.filter(c => c.timestamp_ms >= startMs && c.timestamp_ms <= endMs);
            const chText = chCaptions.map(c => c.text).join(" ");
            const chWords = chText.split(/\s+/).filter(Boolean);

            if (chWords.length >= 15) {
              try {
                const chPrompt = `You are a pastoral study assistant for ${tenantId === 'calvary' ? 'Calvary Baptist Church' : 'Christian Church Ministry'}.
Extract 1 concise direct verbatim quote spoken by the pastor/speaker in this chapter segment that anchors the biblical teaching.

CRITICAL INVARIANT: The chapter summary MUST be an exact, word-for-word quote spoken by ${speaker || 'the speaker'} from the transcript, enclosed in quotation marks. Do NOT paraphrase, summarize, or add external commentary.

Chapter Title: ${ch.title}
${ch.scripture_anchor ? `Scripture Anchor: ${ch.scripture_anchor}\n` : ''}Transcript:
${chText.slice(0, 3000)}

Respond with ONLY the exact direct verbatim quote spoken by the speaker, enclosed in quotation marks. No markdown, no filler.`;

                const chAiRes = await runWorkersAi(env, chPrompt, 120);

                if (chAiRes) {
                  const chSummary = chAiRes.trim();
                  await env.DB.prepare("UPDATE sermon_chapters SET summary = ? WHERE sermon_id = ? AND chapter_index = ?")
                    .bind(chSummary, sermonId, ch.chapter_index).run();
                  ch.summary = chSummary;
                }
              } catch (chAiErr) {
                console.error(`Chapter ${ch.chapter_index} AI summary error:`, chAiErr);
              }
            }
          }
        }

        // 4. Persist to D1
        if (env.DB) {
          await env.DB.prepare(`
            UPDATE sermons
            SET summary = ?, key_points = ?, duration_seconds = ?, word_count = ?, wpm = ?, status = 'archived', updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).bind(summary, keyPointsJson, durationSec, wordCount, wpm, sermonId).run();
        }

        // 5. Notify live DO room so connected booth/overlay clients receive real-time completion
        if (env.CAPTION_DO) {
          try {
            const doRoomName = `tenant_${tenantId}`;
            const id = env.CAPTION_DO.idFromName(doRoomName);
            const stub = env.CAPTION_DO.get(id);
            await stub.fetch(new Request("http://internal/internal/notify-archive-completed", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                tenantId,
                sermonId,
                status: "archived",
                title,
                speaker,
                durationSeconds: durationSec,
                wordCount,
                wpm,
                scriptures,
                chapters: chapterList,
                summary,
                keyPoints: JSON.parse(keyPointsJson)
              })
            }));
          } catch (notifErr) {
            console.error("Error notifying DO of archive completion:", notifErr);
          }
        }

        message.ack();
      } catch (err) {
        console.error("Queue message processing failure:", err);
        const attempts = message.attempts || 1;

        if (attempts >= 3) {
          if (env.DB) {
            try {
              await env.DB.prepare("UPDATE sermons SET status = 'failed', summary = 'Post-sermon synthesis failed; raw transcript preserved in archive.', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                .bind(sermonId).run();
            } catch (dbErr) {
              console.error("Failed to update sermon status to failed:", dbErr);
            }
          }

          if (env.CAPTION_DO) {
            try {
              const doRoomName = `tenant_${tenantId}`;
              const id = env.CAPTION_DO.idFromName(doRoomName);
              const stub = env.CAPTION_DO.get(id);
              await stub.fetch(new Request("http://internal/internal/notify-archive-completed", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  tenantId,
                  sermonId,
                  status: "failed",
                  error: err.message || "Post-sermon synthesis failed; raw transcript preserved in archive.",
                  title,
                  speaker
                })
              }));
            } catch (notifErr) {
              console.error("Error notifying DO of archive failure:", notifErr);
            }
          }

          message.ack();
        } else {
          message.retry();
        }
      }
    }
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204 });
    }

    // Telegram Tap-to-Approve & Instant Kill Switch Endpoints
    if (url.pathname.startsWith("/api/tg-auth/") || url.pathname === "/api/tg-act") {
      const tgRes = await handleTelegramGateRoutes(request, env, url);
      if (tgRes) return sanitizeResponseHeaders(tgRes, true);
    }

    // Legacy owner login fallback endpoints
    if (
      url.pathname === "/api/auth/login" ||
      url.pathname === "/api/auth/logout" ||
      url.pathname === "/api/auth/me"
    ) {
      const authRes = await handleAuthAndAdminRoutes(request, env, url);
      if (authRes) return sanitizeResponseHeaders(authRes, true);
    }

    // Global Telegram Kill Switch + Booth Auth gate on ALL AI, streaming, and write endpoints
    const isWsUpgrade = request.headers.get("Upgrade") === "websocket";
    const isAiOrBoothWrite =
      (url.pathname === "/api/transcribe" && request.method === "POST") ||
      (url.pathname === "/api/translate" && request.method === "POST") ||
      (url.pathname === "/api/archive/start" && request.method === "POST") ||
      (url.pathname === "/api/archive/stop" && request.method === "POST") ||
      (url.pathname === "/api/context" && request.method === "POST") ||
      (url.pathname === "/api/lexicon" && request.method === "POST") ||
      (url.pathname === "/api/privacy" && request.method === "POST") ||
      (url.pathname.startsWith("/api/sermons/") && url.pathname.endsWith("/reprocess") && request.method === "POST") ||
      (isWsUpgrade && url.pathname === "/api/stream") ||
      (isWsUpgrade && (url.searchParams.get("role") || "").toLowerCase() === "booth");

    let boothAccess = null;
    if (isAiOrBoothWrite) {
      if (await isServiceKilled(env)) {
        return sanitizeResponseHeaders(jsonResponse({ ok: false, error: "Service locked via Telegram kill switch" }, 503), true);
      }
      boothAccess = await verifyBoothAccess(request, env);
      if (!boothAccess) {
        return sanitizeResponseHeaders(jsonResponse({ ok: false, error: "Telegram booth approval required" }, 401), true);
      }
    }

    // Direct API: Live Caption Translation Diagnostic / Preview (protected by booth approval)
    if (url.pathname === "/api/translate" && request.method === "POST") {
      try {
        const body = await request.json();
        const text = (body.text || "").trim();
        const lang = normalizeLanguage(body.language || body.lang || "es");
        const srcLang = normalizeLanguage(body.sourceLanguage || body.source_lang || "en");
        const mode = (body.mode || "final").toString().toLowerCase();
        const preset = normalizeContextPreset(body.preset || "church");
        const prevSourceText = typeof body.prevSourceText === "string" ? body.prevSourceText : "";
        const model = typeof body.model === "string" ? body.model.trim() : "";
        if (!text) {
          return sanitizeResponseHeaders(new Response(JSON.stringify({ ok: false, error: "text required" }), {
            status: 400,
            headers: { "Content-Type": "application/json" }
          }));
        }
        const t0 = Date.now();
        const result = await translateCaption(env, text, lang, srcLang, {
          mode,
          preset,
          prevSourceText,
          model,
          returnMeta: true
        });
        return sanitizeResponseHeaders(new Response(JSON.stringify({
          ok: true,
          sourceText: text,
          sourceLanguage: srcLang,
          text: result.text,
          language: lang,
          preset,
          mode,
          engine: result.engine,
          fallbackUsed: result.fallbackUsed,
          errorNote: result.errorNote || null,
          latencyMs: Date.now() - t0
        }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        }));
      } catch (err) {
        return sanitizeResponseHeaders(new Response(JSON.stringify({ ok: false, error: err.message }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        }));
      }
    }

    // Dynamic Multi-Tenant Subdomain & Room Resolution (default: calvary)
    let tenantId = "calvary";
    const host = url.hostname.toLowerCase();
    const subMatch = host.match(/^([a-z0-9\-]+)\.(spokenlight\.app|dondlingergc\.com)$/);
    if (subMatch && subMatch[1] && subMatch[1] !== "spokenlight" && subMatch[1] !== "www") {
      tenantId = subMatch[1];
    } else if (url.searchParams.get("room")) {
      tenantId = url.searchParams.get("room").toLowerCase();
    } else if (url.searchParams.get("tenant")) {
      tenantId = url.searchParams.get("tenant").toLowerCase();
    } else if (request.headers.get("X-Tenant-ID")) {
      tenantId = request.headers.get("X-Tenant-ID").toLowerCase();
    }

    // Send 1-per-30-min Telegram LIVE alert with 1-tap Kill button when transcription/stream starts
    if (
      boothAccess &&
      ((url.pathname === "/api/transcribe" && request.method === "POST") ||
        (isWsUpgrade && url.pathname === "/api/stream"))
    ) {
      const outLang = url.searchParams.get("lang") || request.headers.get("X-Target-Language") || "es";
      ctx.waitUntil(notifyLiveStreamStart(env, request.url, boothAccess, tenantId, outLang));
    }

    // Operational Metering & Cost Ledger API (zero spoken text / zero PII; room=all requires booth auth)
    if (url.pathname === "/api/usage" && request.method === "GET") {
      try {
        if (!env.DB) {
          return sanitizeResponseHeaders(jsonResponse({ ok: false, error: "D1 database unavailable" }, 503));
        }
        const rawRoomParam = (url.searchParams.get("room") || tenantId || "calvary").trim().toLowerCase();
        const isAllRooms = rawRoomParam === "all";
        if (isAllRooms) {
          const auth = await verifyBoothAccess(request, env);
          if (!auth) {
            return sanitizeResponseHeaders(jsonResponse({
              ok: false,
              code: "BOOTH_AUTH_REQUIRED",
              error: "Sign in via Sound Booth to view cross-room metering totals."
            }, 401), true);
          }
        }

        const daysRaw = parseInt(url.searchParams.get("days") || "30", 10);
        const days = Number.isNaN(daysRaw) ? 30 : Math.max(0, Math.min(365, daysRaw));
        const limitRaw = parseInt(url.searchParams.get("limit") || "50", 10);
        const limit = Number.isNaN(limitRaw) ? 50 : Math.max(1, Math.min(200, limitRaw));

        const whereParts = ["reason IN ('stream_session', 'whisper_batch', 'transcribe')"];
        const bindParams = [];
        if (!isAllRooms) {
          whereParts.push("tenant_id = ?");
          bindParams.push(rawRoomParam);
        }
        if (days > 0) {
          whereParts.push(`created_at >= datetime('now', '-' || ? || ' days')`);
          bindParams.push(days);
        }
        const whereSql = whereParts.join(" AND ");

        const summaryStmt = env.DB.prepare(`
          SELECT
            COUNT(*) AS sessions,
            COALESCE(SUM(active_audio_seconds), 0) AS active_audio_seconds,
            COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
            COALESCE(SUM(estimated_neurons), 0) AS estimated_neurons,
            COALESCE(SUM(captions_count), 0) AS captions_count,
            COALESCE(MAX(peak_viewers), 0) AS peak_viewers,
            COALESCE(SUM(error_count), 0) AS error_count,
            CASE
              WHEN SUM(CASE WHEN avg_translate_ms > 0 THEN MAX(1, captions_count) ELSE 0 END) > 0
              THEN CAST(ROUND(
                SUM(CASE WHEN avg_translate_ms > 0 THEN avg_translate_ms * MAX(1, captions_count) ELSE 0 END) * 1.0 /
                SUM(CASE WHEN avg_translate_ms > 0 THEN MAX(1, captions_count) ELSE 0 END)
              ) AS INTEGER)
              ELSE 0
            END AS avg_translate_ms
          FROM usage_ledger
          WHERE ${whereSql}
        `).bind(...bindParams);

        const byEngineStmt = env.DB.prepare(`
          SELECT
            engine,
            COUNT(*) AS sessions,
            COALESCE(SUM(active_audio_seconds), 0) AS active_audio_seconds,
            COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
            COALESCE(SUM(estimated_neurons), 0) AS estimated_neurons,
            COALESCE(SUM(captions_count), 0) AS captions_count,
            COALESCE(MAX(peak_viewers), 0) AS peak_viewers,
            COALESCE(SUM(error_count), 0) AS error_count,
            CASE
              WHEN SUM(CASE WHEN avg_translate_ms > 0 THEN MAX(1, captions_count) ELSE 0 END) > 0
              THEN CAST(ROUND(
                SUM(CASE WHEN avg_translate_ms > 0 THEN avg_translate_ms * MAX(1, captions_count) ELSE 0 END) * 1.0 /
                SUM(CASE WHEN avg_translate_ms > 0 THEN MAX(1, captions_count) ELSE 0 END)
              ) AS INTEGER)
              ELSE 0
            END AS avg_translate_ms
          FROM usage_ledger
          WHERE ${whereSql}
          GROUP BY engine
          ORDER BY active_audio_seconds DESC
        `).bind(...bindParams);

        const byRoomStmt = env.DB.prepare(`
          SELECT
            tenant_id,
            COUNT(*) AS sessions,
            COALESCE(SUM(active_audio_seconds), 0) AS active_audio_seconds,
            COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd,
            COALESCE(SUM(captions_count), 0) AS captions_count,
            COALESCE(MAX(peak_viewers), 0) AS peak_viewers,
            MAX(created_at) AS last_active_at
          FROM usage_ledger
          WHERE ${whereSql}
          GROUP BY tenant_id
          ORDER BY active_audio_seconds DESC
        `).bind(...bindParams);

        const recentStmt = env.DB.prepare(`
          SELECT
            id, tenant_id, engine, active_audio_seconds, estimated_cost_usd,
            estimated_neurons, captions_count, peak_viewers, languages_json,
            avg_translate_ms, error_count, close_reason, started_at, ended_at, created_at
          FROM usage_ledger
          WHERE ${whereSql}
          ORDER BY created_at DESC
          LIMIT ?
        `).bind(...bindParams, limit);

        const todaySpendStmt = env.DB.prepare(`
          SELECT COALESCE(SUM(estimated_cost_usd), 0) AS today_usd, COALESCE(SUM(active_audio_seconds), 0) AS today_sec
          FROM usage_ledger
          WHERE date(created_at) = date('now')${isAllRooms ? "" : " AND tenant_id = ?"}
        `).bind(...(isAllRooms ? [] : [rawRoomParam]));

        const staleSermonsStmt = env.DB.prepare(
          "SELECT COUNT(*) AS stale_recording_count FROM sermons WHERE status = 'recording'"
        );

        const roomLexStmt = env.DB.prepare(
          "SELECT tenant_id, preset, terms, include_base_pack, archive_opt_in, updated_at FROM room_lexicons WHERE tenant_id = ? LIMIT 1"
        ).bind(isAllRooms ? "calvary" : rawRoomParam);

        const [summaryRes, engineRes, roomRes, recentRes, todayRes, staleRes, lexRes] = await env.DB.batch([
          summaryStmt,
          byEngineStmt,
          byRoomStmt,
          recentStmt,
          todaySpendStmt,
          staleSermonsStmt,
          roomLexStmt
        ]);

        const s = summaryRes?.results?.[0] || {};
        const todayRow = todayRes?.results?.[0] || {};
        const lexRow = lexRes?.results?.[0] || null;
        const staleCount = Number(staleRes?.results?.[0]?.stale_recording_count || 0);

        const recentSessions = (recentRes?.results || []).map((r) => {
          let languages = [];
          try { languages = JSON.parse(r.languages_json || "[]"); } catch (_) {}
          return {
            id: r.id,
            tenantId: r.tenant_id,
            engine: r.engine,
            activeAudioSeconds: +(Number(r.active_audio_seconds || 0).toFixed(2)),
            estimatedCostUsd: +(Number(r.estimated_cost_usd || 0).toFixed(6)),
            estimatedNeurons: +(Number(r.estimated_neurons || 0).toFixed(1)),
            captionsCount: Number(r.captions_count || 0),
            peakViewers: Number(r.peak_viewers || 0),
            languages,
            avgTranslateMs: Number(r.avg_translate_ms || 0),
            errorCount: Number(r.error_count || 0),
            closeReason: r.close_reason || "",
            startedAt: r.started_at,
            endedAt: r.ended_at,
            createdAt: r.created_at
          };
        });

        return sanitizeResponseHeaders(jsonResponse({
          ok: true,
          scope: isAllRooms ? "all" : rawRoomParam,
          days,
          summary: {
            sessions: Number(s.sessions || 0),
            activeAudioSeconds: +(Number(s.active_audio_seconds || 0).toFixed(2)),
            activeAudioMinutes: +((Number(s.active_audio_seconds || 0) / 60).toFixed(2)),
            estimatedCostUsd: +(Number(s.estimated_cost_usd || 0).toFixed(6)),
            estimatedNeurons: +(Number(s.estimated_neurons || 0).toFixed(1)),
            captionsCount: Number(s.captions_count || 0),
            peakViewers: Number(s.peak_viewers || 0),
            avgTranslateMs: Number(s.avg_translate_ms || 0),
            errorCount: Number(s.error_count || 0),
            todayCostUsd: +(Number(todayRow.today_usd || 0).toFixed(6)),
            todayAudioMinutes: +((Number(todayRow.today_sec || 0) / 60).toFixed(2))
          },
          byEngine: (engineRes?.results || []).map((e) => ({
            engine: e.engine,
            sessions: Number(e.sessions || 0),
            activeAudioSeconds: +(Number(e.active_audio_seconds || 0).toFixed(2)),
            activeAudioMinutes: +((Number(e.active_audio_seconds || 0) / 60).toFixed(2)),
            estimatedCostUsd: +(Number(e.estimated_cost_usd || 0).toFixed(6)),
            estimatedNeurons: +(Number(e.estimated_neurons || 0).toFixed(1)),
            captionsCount: Number(e.captions_count || 0),
            peakViewers: Number(e.peak_viewers || 0),
            avgTranslateMs: Number(e.avg_translate_ms || 0),
            errorCount: Number(e.error_count || 0)
          })),
          byRoom: (roomRes?.results || []).map((r) => ({
            tenantId: r.tenant_id,
            sessions: Number(r.sessions || 0),
            activeAudioMinutes: +((Number(r.active_audio_seconds || 0) / 60).toFixed(2)),
            estimatedCostUsd: +(Number(r.estimated_cost_usd || 0).toFixed(6)),
            captionsCount: Number(r.captions_count || 0),
            peakViewers: Number(r.peak_viewers || 0),
            lastActiveAt: r.last_active_at
          })),
          recentSessions,
          privacy: {
            telemetryMode: "anonymous_usage_only",
            transcriptsStoredInUsageLedger: false,
            archiveOptIn: lexRow ? lexRow.archive_opt_in === 1 : false,
            includeBasePack: lexRow ? lexRow.include_base_pack !== 0 : true,
            roomTermCount: lexRow ? parseLexiconTerms(lexRow.terms || "").length : 0,
            staleRecordingSermons: staleCount
          }
        }));
      } catch (err) {
        return sanitizeResponseHeaders(jsonResponse({ ok: false, error: err.message }, 500));
      }
    }

    if (request.headers.get("Upgrade") === "websocket" || url.pathname.startsWith("/api/")) {
      // Isolate into independent Durable Object rooms (e.g. tenant_demo vs tenant_calvary)
      const doRoomName = `tenant_${tenantId}`;
      const id = env.CAPTION_DO.idFromName(doRoomName);
      const stub = env.CAPTION_DO.get(id);
      let forwardReq = request;
      if (!isWsUpgrade && boothAccess && boothAccess.label) {
        const nextHeaders = new Headers(request.headers);
        nextHeaders.set("X-Booth-Operator", boothAccess.label);
        forwardReq = new Request(request, { headers: nextHeaders });
      }
      const res = await stub.fetch(forwardReq);
      return sanitizeResponseHeaders(res);
    }

    // Role-Based UI Slice URL Routing (clean URLs avoid 307 redirect loops with run_worker_first)
    if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return sanitizeResponseHeaders(new Response("Not Found", { status: 404 }));
    }
    let assetUrl = new URL(request.url);
    if (url.pathname === "/listen") {
      assetUrl.pathname = "/live";
      const assetRes = await env.ASSETS.fetch(new Request(assetUrl, request));
      return sanitizeResponseHeaders(assetRes);
    }
    const assetRes = await env.ASSETS.fetch(request);
    return sanitizeResponseHeaders(assetRes);
  }
};
