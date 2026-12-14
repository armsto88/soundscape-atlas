/**
 * Rules for new usernames, so no one can take a name that looks like someone
 * else's: no invisible or direction-changing characters, no letters borrowed
 * from another alphabet ("Tоm" with a Cyrillic о), and wide or styled letters
 * folded to plain ones ("Ｔｏｍ" is "Tom"). Existing accounts sign in as before.
 *
 *   const { name, error } = cleanNewName(input);
 *   sameName(a, b)  // the same name in any capitalisation, in any alphabet
 */

const MAX_NAME = 40;

// controls, formatting (zero-width, direction marks), private use, unassigned,
// line and paragraph separators
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}]/u;
// letters that draw as blank space (Hangul fillers, Mongolian vowel separator, braille blank)
const BLANK_LETTERS = /[ᅟᅠㅤﾠ᠎⠀]/u;
// spaces other than the plain one (no-break, en, em, ideographic, ...)
const ODD_SPACE = /(?! )\p{Zs}/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

// Alphabets a letter can belong to. Han, kana, Hangul and Bopomofo count as
// one, since Japanese and Korean names mix them.
const SCRIPTS = [
  ["Latin", /\p{Script=Latin}/u],
  ["Cyrillic", /\p{Script=Cyrillic}/u],
  ["Greek", /\p{Script=Greek}/u],
  ["Armenian", /\p{Script=Armenian}/u],
  ["Georgian", /\p{Script=Georgian}/u],
  ["Hebrew", /\p{Script=Hebrew}/u],
  ["Arabic", /\p{Script=Arabic}/u],
  ["CJK", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u],
  ["Devanagari", /\p{Script=Devanagari}/u],
  ["Thai", /\p{Script=Thai}/u],
];

function scriptOf(letter) {
  for (const [name, pattern] of SCRIPTS) if (pattern.test(letter)) return name;
  return "other";
}

/** { name } ready to store, or { error } to show. */
export function cleanNewName(input) {
  const name = String(input ?? "").normalize("NFKC").trim().replace(/ {2,}/g, " ");
  if (!name || name.length > MAX_NAME) return { error: `Usernames are 1 to ${MAX_NAME} characters.` };
  if (HIDDEN.test(name) || BLANK_LETTERS.test(name) || ODD_SPACE.test(name)) {
    return { error: "Usernames can't contain invisible or special spacing characters." };
  }
  if (!LETTER_OR_DIGIT.test(name)) return { error: "Usernames need at least one letter or number." };
  const scripts = new Set();
  for (const ch of name) if (/\p{L}/u.test(ch)) scripts.add(scriptOf(ch));
  if (scripts.size > 1) return { error: "Usernames can't mix alphabets, such as Latin and Cyrillic letters." };
  return { name };
}

/** The same name, ignoring capitals in any alphabet (SQLite's NOCASE knows only A–Z). */
export function sameName(a, b) {
  const fold = (s) => String(s).normalize("NFKC").toLowerCase();
  return fold(a) === fold(b);
}

/** Text with something visible in it: not only spaces and invisible characters. */
export function hasVisibleText(text) {
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(String(text ?? ""));
}
