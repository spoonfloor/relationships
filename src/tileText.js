import { formatDisplayText } from "./typography.js";
import { BREAK_TIERS, planTileLineLayouts } from "./tileHyphenation.js";

/**
 * Tile text DOM contract:
 * - Unfitted (editing / placeholder): .word → plain text
 * - Fitted (display): .word → .tile-text → .tile-line × N
 */
const MIN_TILE_FONT_PX = 9;
const TILE_FIT_STEP_PX = 0.5;
/**
 * How far text may shrink (as a share of its full size) on spaces and existing
 * hyphens alone before a word gets broken with an added hyphen.
 */
const NATURAL_BREAK_MIN_SCALE = 0.85;
const TILE_TEXT_CLASS = "tile-text";
const TILE_LINE_CLASS = "tile-line";

/** @type {Set<HTMLElement>} */
const pendingFits = new Set();
let fitFrameId = 0;

/** @type {WeakMap<HTMLElement, ResizeObserver>} */
const boardObservers = new WeakMap();

const OVERFLOW_TOLERANCE_PX = 1;

/** Inner area excluding padding — where tile copy must fit. */
function readTileContentBox(element) {
  const style = getComputedStyle(element);
  const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  return {
    width: Math.max(0, element.clientWidth - padX),
    height: Math.max(0, element.clientHeight - padY),
  };
}

/** Painted glyph width (scrollWidth lies when ancestors cap max-width). */
function measureContentWidth(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect().width;
}

function tileOverflows(element) {
  const { width: maxWidth, height: maxHeight } = readTileContentBox(element);
  if (maxWidth <= 0 || maxHeight <= 0) return false;

  const lines = element.querySelectorAll(`.${TILE_LINE_CLASS}`);
  if (lines.length > 0) {
    for (const line of lines) {
      if (measureContentWidth(line) > maxWidth + OVERFLOW_TOLERANCE_PX) return true;
    }
    const textWrap = element.querySelector(`.${TILE_TEXT_CLASS}`);
    if (textWrap) {
      const wrapHeight = textWrap.getBoundingClientRect().height;
      if (wrapHeight > maxHeight + OVERFLOW_TOLERANCE_PX) return true;
    }
    return false;
  }

  const range = document.createRange();
  range.selectNodeContents(element);
  const rect = range.getBoundingClientRect();
  return (
    rect.width > maxWidth + OVERFLOW_TOLERANCE_PX
    || rect.height > maxHeight + OVERFLOW_TOLERANCE_PX
  );
}

/** @param {HTMLElement} element */
function clearTileLayout(element) {
  element.replaceChildren();
}

/** @param {HTMLElement} element @param {string[]} lines */
function renderTileLines(element, lines) {
  clearTileLayout(element);
  const textWrap = document.createElement("span");
  textWrap.className = TILE_TEXT_CLASS;
  for (const line of lines) {
    const lineEl = document.createElement("span");
    lineEl.className = TILE_LINE_CLASS;
    lineEl.textContent = line;
    textWrap.appendChild(lineEl);
  }
  element.appendChild(textWrap);
}

/** @param {HTMLElement} element @param {string} word */
function renderClampedTileText(element, word) {
  clearTileLayout(element);
  const { height: maxHeight } = readTileContentBox(element);
  const maxLines = Math.max(1, Math.floor(maxHeight / readTileLineHeightPx(element)));
  const textWrap = document.createElement("span");
  textWrap.className = `${TILE_TEXT_CLASS} ${TILE_TEXT_CLASS}--clamped`;
  textWrap.style.setProperty("--tile-max-lines", String(maxLines));
  textWrap.textContent = word;
  element.appendChild(textWrap);
}

/** @param {HTMLElement} element */
function readTileLineHeightPx(element) {
  const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
  if (Number.isFinite(lineHeight) && lineHeight > 0) return lineHeight;
  const fontSize = parseFloat(getComputedStyle(element).fontSize);
  const ratio =
    parseFloat(getComputedStyle(element).getPropertyValue("--word-line-height")) || 1.2;
  return fontSize * ratio;
}

/** @param {HTMLElement} element */
function readTileSourceText(element) {
  const stored = element.dataset.tileText;
  if (stored != null && stored !== "") return stored;
  // Only unfitted (plain) text gets here: fitting always stores data-tile-text,
  // so any hyphen in this text is the writer\u2019s own and must be kept.
  return (element.textContent ?? "").replace(/\u00AD/g, "");
}

/**
 * @param {HTMLElement} element
 * @param {string} word
 * @param {import("./tileHyphenation.js").BreakTier} tier
 */
function findBestLayout(element, word, tier) {
  const { width, height: maxHeight } = readTileContentBox(element);
  if (maxHeight <= 0 || width <= 0) return null;

  const lineHeight = readTileLineHeightPx(element);
  const maxLines = Math.max(1, Math.floor(maxHeight / lineHeight));
  const layouts = planTileLineLayouts(word, maxLines, tier);

  for (const lines of layouts) {
    renderTileLines(element, lines);
    if (!tileOverflows(element)) return lines;
  }

  return null;
}

/** Format puzzle tile copy (smart quotes; storage stays raw). */
export function formatTileText(text) {
  return formatDisplayText(text);
}

/** Clear per-tile font scaling and line layout. */
export function resetTileTextFit(element) {
  element.style.fontSize = "";
  delete element.dataset.tileFitted;
  const source = readTileSourceText(element);
  if (source) {
    element.textContent = source;
  } else {
    clearTileLayout(element);
  }
}

/** Fit tile text: break at spaces first, then at syllables, then anywhere; shrink within each. */
export function fitTileText(element) {
  const raw = readTileSourceText(element);
  if (!raw) {
    resetTileTextFit(element);
    delete element.dataset.tileText;
    return;
  }

  const word = formatTileText(raw);
  element.dataset.tileText = word;
  element.style.fontSize = "";

  const { width, height: maxHeight } = readTileContentBox(element);
  if (maxHeight <= 0 || width <= 0) return;

  const fullSizePx = parseFloat(getComputedStyle(element).fontSize);
  /** @type {{ lines: string[], sizePx: number } | null} */
  let best = null;

  // Each tier tries every size from full down to its floor before the next
  // tier gets a turn, so a slightly smaller unbroken word beats a hyphenated one.
  for (const tier of BREAK_TIERS) {
    const floorPx =
      tier === "natural"
        ? Math.max(MIN_TILE_FONT_PX, fullSizePx * NATURAL_BREAK_MIN_SCALE)
        : MIN_TILE_FONT_PX;
    for (let sizePx = fullSizePx; sizePx >= floorPx; sizePx -= TILE_FIT_STEP_PX) {
      element.style.fontSize = `${sizePx}px`;
      const lines = findBestLayout(element, word, tier);
      if (lines) {
        best = { lines, sizePx };
        break;
      }
    }
    if (best) break;
  }

  if (best) {
    renderTileLines(element, best.lines);
    element.style.fontSize = `${best.sizePx}px`;
  } else {
    // Too long even at the floor size: wrap freely and end in an ellipsis
    // rather than clipping mid-glyph.
    element.style.fontSize = `${MIN_TILE_FONT_PX}px`;
    renderClampedTileText(element, word);
  }

  element.dataset.tileFitted = "true";
}

function queueTileFit(element) {
  pendingFits.add(element);
  if (fitFrameId) return;
  fitFrameId = requestAnimationFrame(() => {
    fitFrameId = 0;
    const elements = [...pendingFits];
    pendingFits.clear();
    for (const el of elements) {
      fitTileText(el);
    }
  });
}

/** Assign visible tile text and scale to fit. */
export function setTileText(element, text) {
  const display = formatTileText(text);
  element.dataset.tileText = display;
  queueTileFit(element);
}

function refitTilesIn(root) {
  for (const tile of root.querySelectorAll(".word")) {
    if (!(tile instanceof HTMLElement)) continue;
    if (!readTileSourceText(tile) || tile.classList.contains("editable-field--focused")) continue;
    fitTileText(tile);
  }
}

/** Refit tiles when a board or puzzle stack changes width. */
export function observeTileBoard(boardEl) {
  if (!(boardEl instanceof HTMLElement)) return;
  if (boardObservers.has(boardEl)) return;

  const observer = new ResizeObserver(() => {
    refitTilesIn(boardEl);
  });
  observer.observe(boardEl);
  boardObservers.set(boardEl, observer);
}
