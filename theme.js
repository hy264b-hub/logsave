/** 캐릭터 그림에서 뽑은 색과 대사로 화면의 분위기를 만든다. */

/** 그림이 없거나 색이 거의 없을 때 쓰는 라벤더 색 */
export const DEFAULT_HUE = 280;
const SAMPLE_SIZE = 32;
const HUE_STEP = 15;
/** 이보다 옅으면 흑백으로 본다. */
const MIN_CHROMA = 0.03;

/** @type {Map<string, Promise<number>>} */
const hues = new Map();

export const getImageUrl = (ownerKey) =>
    ownerKey?.startsWith('char:') ? `/characters/${encodeURIComponent(ownerKey.slice('char:'.length))}` : '';

const toLinear = (value) => {
    const x = value / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};

/** sRGB를 OKLab으로 바꿔 색상 각도와 진하기를 구한다. CSS의 oklch()와 같은 기준이다. */
function toHueAndChroma(red, green, blue) {
    const [r, g, b] = [red, green, blue].map(toLinear);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return { hue: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360, chroma: Math.hypot(x, y) };
}

async function readHue(ownerKey) {
    const image = new Image();
    image.src = SillyTavern.getContext().getThumbnailUrl('avatar', ownerKey.slice('char:'.length));
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SAMPLE_SIZE;
    const canvasContext = canvas.getContext('2d', { willReadFrequently: true });
    canvasContext.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const { data } = canvasContext.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

    const weights = new Array(360 / HUE_STEP).fill(0);
    for (let i = 0; i < data.length; i += 4) {
        const { hue, chroma } = toHueAndChroma(data[i], data[i + 1], data[i + 2]);
        if (data[i + 3] < 128 || chroma < MIN_CHROMA) continue;
        // 살색은 누구에게나 있으므로 그 캐릭터만의 색으로 치지 않는다.
        const isSkin = hue > 35 && hue < 90 && chroma < 0.12;
        weights[Math.floor(hue / HUE_STEP)] += isSkin ? chroma * 0.15 : chroma;
    }
    const best = weights.indexOf(Math.max(...weights));
    return weights[best] > 1 ? best * HUE_STEP + HUE_STEP / 2 : DEFAULT_HUE;
}

/** @returns {Promise<number>} oklch() 색상 각도 */
export function getHue(ownerKey) {
    if (!ownerKey?.startsWith('char:')) return Promise.resolve(DEFAULT_HUE);
    if (!hues.has(ownerKey)) hues.set(ownerKey, readHue(ownerKey).catch(() => DEFAULT_HUE));
    return hues.get(ownerKey);
}

/** 상태창에 쓰이는 코드처럼 읽을 글이 아닌 부분을 뺀다. 닫히지 않은 채 끝난 것도 끝까지 뺀다. */
export const stripMarkup = (text) => text
    .replace(/```[^]*?(?:```|$)/g, block => /<\w/.test(block) ? ' ' : block)
    .replace(/<(style|script|head)\b[^]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/<!--[^]*?(?:-->|$)/g, ' ');

/** 로그에서 캐릭터의 대사 한 줄을 고른다. */
export function pickQuote(entries, attempts = 12) {
    for (let i = 0; i < attempts && entries.length; i++) {
        const entry = entries[Math.floor(Math.random() * entries.length)];
        const text = entry.messages.filter(x => !x.is_user).map(x => stripMarkup(String(x.mes ?? '')).replace(/<[^>]*>|```[^]*?```|[*_]/g, '')).join('\n');
        const quotes = [...text.matchAll(/["“]([^"“”\n]{6,42})["”]/g)].map(x => x[1].trim());
        if (quotes.length) return { entry, text: quotes[Math.floor(Math.random() * quotes.length)] };
    }
    return null;
}

/** 안드로이드 크롬의 상태 표시줄을 화면과 같은 색으로 맞춘다. */
export function paintStatusBar(color) {
    let meta = document.querySelector('meta[name="theme-color"]');
    const isNew = !meta;
    const previous = meta?.content;
    if (isNew) {
        meta = document.createElement('meta');
        meta.name = 'theme-color';
        document.head.append(meta);
    }
    meta.content = color;
    return () => isNew ? meta.remove() : meta.content = previous;
}
