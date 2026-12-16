import Hypher from "./vendor/hypher.js";
import english from "./vendor/hyphenation.en-us.js";

const hypher = new Hypher(english);

/** Skip hyphenating short tokens (LACE, ROSE, etc.). */
const MIN_HYPHEN_WORD_LEN = 6;

const LEFT_MIN = english.leftmin ?? 2;
const RIGHT_MIN = english.rightmin ?? 3;

/**
 * Break tiers, in the order the fitter tries them:
 * - "natural": word spaces and existing hyphens only (no hyphen is added).
 * - "dictionary": natural breaks plus syllable breaks from the hyphenation patterns.
 * - "anywhere": any letter, as a last resort for words the patterns can’t split.
 * @typedef {"natural" | "dictionary" | "anywhere"} BreakTier
 */
export const BREAK_TIERS = /** @type {const} */ (["natural", "dictionary", "anywhere"]);

/**
 * A break before `text[at]`.
 * - "space": `text[at]` is a space; it is dropped and no hyphen is added.
 * - "hyphen": `text[at - 1]` is an existing hyphen; nothing is added.
 * - "syllable": mid-word at a dictionary break; a hyphen is added to the end of the line.
 * - "letter": mid-word anywhere else (last resort); a hyphen is added too.
 * @typedef {{ at: number, kind: "space" | "hyphen" | "syllable" | "letter" }} TileBreak
 */

/** @param {string} text @returns {{ start: number, end: number }[]} runs of letters between spaces and hyphens */
function wordRuns(text) {
  const runs = [];
  const pattern = /[^\s-]+/g;
  let match;
  while ((match = pattern.exec(text))) {
    runs.push({ start: match.index, end: match.index + match[0].length });
  }
  return runs;
}

/**
 * All legal breaks for a tier, sorted by position.
 * @param {string} text
 * @param {BreakTier} [tier]
 * @returns {TileBreak[]}
 */
export function getBreakCandidates(text, tier = "dictionary") {
  /** @type {Map<number, TileBreak>} */
  const breaks = new Map();

  for (let i = 1; i < text.length - 1; i += 1) {
    if (text[i] === " " && text[i - 1] !== " ") {
      breaks.set(i, { at: i, kind: "space" });
    } else if (text[i - 1] === "-" && text[i] !== " " && text[i] !== "-") {
      breaks.set(i, { at: i, kind: "hyphen" });
    }
  }

  if (tier !== "natural") {
    for (const { start, end } of wordRuns(text)) {
      const word = text.slice(start, end);
      if (word.length <= MIN_HYPHEN_WORD_LEN) continue;

      if (tier === "anywhere") {
        for (let i = LEFT_MIN; i <= word.length - RIGHT_MIN; i += 1) {
          breaks.set(start + i, { at: start + i, kind: "letter" });
        }
      }
      let pos = start;
      const fragments = hypher.hyphenate(word);
      for (let i = 0; i < fragments.length - 1; i += 1) {
        pos += fragments[i].length;
        breaks.set(pos, { at: pos, kind: "syllable" });
      }
    }
  }

  return [...breaks.values()].sort((a, b) => a.at - b.at);
}

/**
 * @param {string} text
 * @param {TileBreak[]} breaks sorted by position
 * @returns {string[]}
 */
export function linesFromBreaks(text, breaks) {
  const lines = [];
  let start = 0;
  for (const { at, kind } of breaks) {
    const segment = text.slice(start, at).trim();
    lines.push(kind === "syllable" || kind === "letter" ? `${segment}-` : segment);
    start = kind === "space" ? at + 1 : at;
  }
  lines.push(text.slice(start).trim());
  return lines;
}

/** Cost of each break kind, in the same units as one character of longest line (100). */
const BREAK_COST = { space: 0, hyphen: 0, syllable: 1, letter: 150 };

/**
 * Shorter longest line wins, then more even lines, then fewer added hyphens.
 * A break at a random letter must shorten the longest line by two characters
 * to beat a dictionary break.
 */
function layoutScore(lines, breaks) {
  const lengths = lines.map((line) => line.length);
  const maxLen = Math.max(...lengths);
  const spread = maxLen - Math.min(...lengths);
  const breakCost = breaks.reduce((sum, b) => sum + BREAK_COST[b.kind], 0);
  return maxLen * 100 + spread * 10 + breakCost;
}

/**
 * @param {string} text
 * @param {TileBreak[]} candidates
 * @param {number} lineCount
 * @returns {TileBreak[] | null}
 */
function bestBreaksForLineCount(text, candidates, lineCount) {
  if (lineCount <= 1) return [];
  const breakCount = lineCount - 1;
  if (candidates.length < breakCount) return null;

  /** @type {TileBreak[] | null} */
  let bestBreaks = null;
  let bestScore = Infinity;

  function tryBreaks(start, chosen) {
    if (chosen.length === breakCount) {
      const lines = linesFromBreaks(text, chosen);
      // No one-letter fragments such as “T-” or “O-” on a line of their own.
      if (lines.some((line) => line.replace(/-$/, "").length < 2)) return;
      const score = layoutScore(lines, chosen);
      if (score < bestScore) {
        bestScore = score;
        bestBreaks = [...chosen];
      }
      return;
    }
    const remaining = breakCount - chosen.length;
    for (let i = start; i <= candidates.length - remaining; i += 1) {
      tryBreaks(i + 1, [...chosen, candidates[i]]);
    }
  }

  tryBreaks(0, []);
  return bestBreaks;
}

/**
 * Line layouts for one break tier, fewest lines first, best-balanced within each count.
 * @param {string} text
 * @param {number} [maxLines]
 * @param {BreakTier} [tier]
 * @returns {string[][]}
 */
export function planTileLineLayouts(text, maxLines = 4, tier = "dictionary") {
  if (!text) return [[""]];

  const candidates = getBreakCandidates(text, tier);
  const layouts = [];
  const limit = Math.min(maxLines, candidates.length + 1);

  for (let lineCount = 1; lineCount <= limit; lineCount += 1) {
    const breaks = bestBreaksForLineCount(text, candidates, lineCount);
    if (breaks == null) continue;
    layouts.push(linesFromBreaks(text, breaks));
  }

  if (layouts.length === 0) layouts.push([text]);
  return layouts;
}

/** Insert soft hyphens at syllable boundaries for display only. */
export function insertSoftHyphens(text) {
  if (text == null || text === "") return "";
  return hypher.hyphenateText(String(text), MIN_HYPHEN_WORD_LEN);
}
