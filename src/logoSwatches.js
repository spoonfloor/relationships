import { resolveGroupColors } from "./groupColors.js";
import { resolveLogoSwatchFill } from "./colorSample.js";
import { getPlayableSecret } from "./puzzleSchema.js";

/**
 * Header logo files. The secret-set lockup adds a gray #swatch-secret segment
 * (with an embedded 🤫) that paintLogoSwatches never colors.
 */
const LOGO_HREFS = {
  standard: "./logo.svg",
  secret: "./logo-secret-set.svg",
};

/** @type {Map<string, Promise<string>>} */
const logoMarkupCache = new Map();

/** @type {keyof typeof LOGO_HREFS | null} */
let shownVariant = null;

/** Bumped on every sync so a slow fetch can't overwrite a newer puzzle's logo. */
let syncToken = 0;

/** @type {Promise<void> | null} */
let initPromise = null;

export function initPageLogo() {
  if (!initPromise) {
    initPromise = showPageLogo("standard");
  }
  return initPromise;
}

/** @param {SVGSVGElement} svg */
function readSvgPixelSize(svg) {
  const widthAttr = svg.getAttribute("width");
  const heightAttr = svg.getAttribute("height");
  if (widthAttr && heightAttr) {
    const width = parseFloat(widthAttr);
    const height = parseFloat(heightAttr);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return { width, height };
    }
  }

  const { width, height } = svg.viewBox.baseVal;
  if (width > 0 && height > 0) {
    return { width, height };
  }

  return null;
}

/** @param {SVGSVGElement} svg */
function lockSvgToFileSize(svg) {
  const size = readSvgPixelSize(svg);
  if (!size) return;

  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  svg.style.width = `${size.width}px`;
  svg.style.height = `${size.height}px`;
  svg.style.maxWidth = "none";
}

/** @param {keyof typeof LOGO_HREFS} variant */
function fetchLogoMarkup(variant) {
  let pending = logoMarkupCache.get(variant);
  if (!pending) {
    const href = LOGO_HREFS[variant];
    pending = fetch(href, { cache: "no-store" }).then(async (res) => {
      if (!res.ok) {
        throw new Error(`Failed to load ${href}: ${res.status} ${res.statusText}`);
      }
      return res.text();
    });
    pending.catch(() => logoMarkupCache.delete(variant));
    logoMarkupCache.set(variant, pending);
  }
  return pending;
}

/**
 * @param {keyof typeof LOGO_HREFS} variant
 * @param {number} [token] when given, skip the swap if a newer sync started
 * @returns {Promise<boolean>} whether the container now shows this variant
 */
async function showPageLogo(variant, token) {
  const container = document.querySelector(".page-logo");
  if (!container) return false;
  if (shownVariant === variant) return true;

  const markup = await fetchLogoMarkup(variant);
  if (token !== undefined && token !== syncToken) return false;

  container.innerHTML = markup;
  shownVariant = variant;
  const svg = container.querySelector("svg");
  if (svg instanceof SVGSVGElement) {
    svg.classList.add("page-logo__img");
    svg.setAttribute("aria-hidden", "true");
    lockSvgToFileSize(svg);
    addSecretInfoButton(svg);
  }
  return true;
}

/** Hit-area padding around the 🤫, in viewBox units; stays inside #swatch-secret. */
const SECRET_HIT_PAD = { x: 9, y: 3 };

/**
 * Lay a transparent button over the secret-set logo’s 🤫 so it can explain the
 * concept. Placed in viewBox percentages from the image’s own attributes, so it
 * needs no layout and tracks the logo at any rendered size. main.js handles the
 * click (delegated on .page-logo).
 * @param {SVGSVGElement} svg
 */
function addSecretInfoButton(svg) {
  const emoji = svg.querySelector("#secret-emoji");
  const box = svg.viewBox.baseVal;
  if (!(emoji instanceof SVGImageElement) || !box || box.width <= 0 || box.height <= 0) {
    return;
  }

  const x = emoji.x.baseVal.value - SECRET_HIT_PAD.x;
  const y = emoji.y.baseVal.value - SECRET_HIT_PAD.y;
  const width = emoji.width.baseVal.value + 2 * SECRET_HIT_PAD.x;
  const height = emoji.height.baseVal.value + 2 * SECRET_HIT_PAD.y;
  const pct = (value, span) => `${(value / span) * 100}%`;

  const frame = document.createElement("span");
  frame.className = "page-logo__frame";
  svg.replaceWith(frame);
  frame.appendChild(svg);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "page-logo__secret-btn";
  button.setAttribute("aria-label", "What’s the secret set?");
  button.style.left = pct(x - box.x, box.width);
  button.style.top = pct(y - box.y, box.height);
  button.style.width = pct(width, box.width);
  button.style.height = pct(height, box.height);
  frame.appendChild(button);
}

/**
 * Nodes for group n: #swatch-n, plus split variants (#swatch-4a / #swatch-4b,
 * #swatch-4-T / #swatch-4-B). All variants share the same group fill.
 * @param {ParentNode} root
 * @param {number} index 0-based group index
 * @returns {SVGElement[]}
 */
export function swatchElementsForIndex(root, index) {
  const n = index + 1;
  const prefix = `swatch-${n}`;
  return [...root.querySelectorAll(`[id^="${prefix}"]`)].filter((el) => {
    if (!(el instanceof SVGElement)) return false;
    const id = el.id;
    if (id === prefix) return true;
    const rest = id.slice(prefix.length);
    const lead = rest.charAt(0);
    return lead === "a" || lead === "b" || lead === "-";
  });
}

/**
 * Paint logo swatches on any SVG root (header or share lockup).
 * @param {ParentNode | null | undefined} root
 * @param {Array<{ colors?: { text?: string, bg?: string } }> | null | undefined} groups
 * @param {{ surface?: "modal" | "canvas", surfaceElement?: Element, surfaceHex?: string, textFill?: string }} [options]
 *   `surfaceHex` overrides the live surface token (for off-page renders like the share PNG).
 */
export function paintLogoSwatches(
  root,
  groups,
  { surface = "canvas", surfaceElement, surfaceHex, textFill } = {},
) {
  if (!root || !Array.isArray(groups)) return;

  for (let i = 0; i < 4; i += 1) {
    const fill = resolveLogoSwatchFill(resolveGroupColors(groups[i]).bg, {
      surface,
      surfaceElement,
      surfaceHex,
    });
    for (const swatch of swatchElementsForIndex(root, i)) {
      swatch.removeAttribute("class");
      swatch.style.fill = fill;
    }
  }

  if (typeof textFill === "string" && textFill) {
    const text = root.querySelector("#text");
    if (text instanceof SVGElement) {
      text.removeAttribute("class");
      text.style.fill = textFill;
      for (const path of text.querySelectorAll("path")) {
        path.removeAttribute("class");
        path.style.fill = "inherit";
      }
    }
  }
}

/**
 * Show the header logo that fits the puzzle (secret-set lockup when it has a
 * playable secret) and paint its four group swatches.
 * @param {{ groups?: Array<{ colors?: { text?: string, bg?: string } }> } | null | undefined} puzzle
 */
export async function syncPageLogo(puzzle) {
  const token = ++syncToken;
  const variant = puzzle && getPlayableSecret(puzzle) ? "secret" : "standard";
  if (!(await showPageLogo(variant, token))) return;
  if (token !== syncToken) return;
  paintLogoSwatches(document.querySelector(".page-logo svg"), puzzle?.groups);
}
