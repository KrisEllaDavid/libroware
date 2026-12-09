/**
 * The institution's colours, applied to the whole app.
 *
 * Tailwind's `emerald` (the brand) and `purple` (the accent) ramps read CSS
 * variables (`--brand-600`, `--accent-500`, ... as "r g b"), whose defaults in
 * index.css are the hand-tuned Libroware palettes. An institution with its own
 * colours gets ramps generated from them here: each shade keeps the default
 * ramp's lightness and saturation curve, in the institution's hue, so a blue
 * university looks as considered as the green default.
 *
 * Shade 600 is the colour itself (buttons, nav, links).
 */

export const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
type Shade = (typeof SHADES)[number];
type Ramp = Record<Shade, string>;

/** The defaults from tailwind.config.js. */
export const DEFAULT_BRAND: Ramp = {
  50: '#EEF7F2', 100: '#D7ECE0', 200: '#B0D9C4', 300: '#83C2A3', 400: '#55A682', 500: '#2F8A66',
  600: '#1F7454', 700: '#195C44', 800: '#164A38', 900: '#133C2F', 950: '#08211A',
};
export const DEFAULT_ACCENT: Ramp = {
  50: '#F3F1F9', 100: '#E4E0F2', 200: '#C9C1E5', 300: '#A79BD3', 400: '#8573BD', 500: '#6A57A3',
  600: '#554485', 700: '#45376B', 800: '#392E57', 900: '#302848', 950: '#191427',
};

// ── Colour maths (sRGB <-> OKLab) ───────────────────────────────────────────

type Lab = { L: number; a: number; b: number };

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToLab([r, g, b]: [number, number, number]): Lab {
  const [lr, lg, lb] = [r, g, b].map((c) => toLinear(c / 255));
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function labToRgb({ L, a, b }: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((c) => Math.round(Math.min(1, Math.max(0, toGamma(Math.max(0, c)))) * 255)) as [
    number,
    number,
    number,
  ];
}

const chroma = (c: Lab) => Math.hypot(c.a, c.b);

/**
 * A ramp for `hex`, shaped like `reference`: shade 600 is `hex`; the others
 * move its lightness toward white or black, and scale its saturation, by the
 * same proportions as the reference ramp does around its own 600.
 */
export function rampFrom(hex: string, reference: Ramp): Record<Shade, [number, number, number]> {
  const base = rgbToLab(hexToRgb(hex));
  const ref600 = rgbToLab(hexToRgb(reference[600]));
  const baseC = chroma(base);
  const out = {} as Record<Shade, [number, number, number]>;

  for (const shade of SHADES) {
    const ref = rgbToLab(hexToRgb(reference[shade]));
    const L =
      ref.L >= ref600.L
        ? base.L + (1 - base.L) * ((ref.L - ref600.L) / (1 - ref600.L))
        : base.L * (ref.L / ref600.L);
    // Greys (no hue to keep) stay grey; otherwise follow the reference's chroma curve.
    const scale = baseC < 1e-4 || chroma(ref600) < 1e-4 ? 0 : chroma(ref) / chroma(ref600);
    out[shade] = shade === 600 ? hexToRgb(hex) : labToRgb({ L, a: base.a * scale, b: base.b * scale });
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;

function applyRamp(name: string, hex: string | undefined, reference: Ramp) {
  const style = document.documentElement.style;
  // The default colour keeps the hand-tuned ramp from index.css.
  if (!hex || !HEX.test(hex) || hex.toUpperCase() === reference[600]) {
    for (const shade of SHADES) style.removeProperty(`--${name}-${shade}`);
    return;
  }
  const ramp = rampFrom(hex, reference);
  for (const shade of SHADES) style.setProperty(`--${name}-${shade}`, ramp[shade].join(' '));
}

/** "r g b" of a brand shade as it currently applies, for libraries that need literal colours. */
export function brandRgb(shade: Shade, name: 'brand' | 'accent' = 'brand'): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--${name}-${shade}`).trim();
  return value ? `rgb(${value.split(/\s+/).join(', ')})` : (name === 'brand' ? DEFAULT_BRAND : DEFAULT_ACCENT)[shade];
}

function setThemeColor(light: string, dark: string) {
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  metas.forEach((meta) => {
    meta.content = meta.media.includes('dark') ? dark : light;
  });
}

/** Applies the institution's colours to the page; undefined restores the defaults. */
export function applyBrand(primary?: string, accent?: string) {
  applyRamp('brand', primary, DEFAULT_BRAND);
  applyRamp('accent', accent, DEFAULT_ACCENT);
  // The browser bar matches the nav: brand 600 in light mode, 800 in dark.
  setThemeColor(brandRgb(600), brandRgb(800));
}
