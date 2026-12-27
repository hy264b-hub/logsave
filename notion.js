/**
 * 노션으로 로그를 보낸다. 토큰은 실리태번 서버의 키 저장소에만 있고 브라우저로 내려오지 않는다.
 * 실리태번이 중계해 주는 방식이 GET과 POST뿐이라, 페이지를 한 번의 요청으로 완성해야 한다.
 */
import { getSettings, saveSettings } from './settings.js';

const API = 'https://api.notion.com/v1';
const API_VERSION = '2022-06-28';
// 노션 API의 한도: 요청당 블록 100개, 블록당 글 조각 100개, 조각당 2000자
const MAX_BLOCKS = 100;
const MAX_PARTS = 100;
const MAX_CHARS = 2000;
const MAX_RETRIES = 3;

class NotionError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

const getRequests = () => SillyTavern.getContext().providerRequests;

export const isSupported = () => Boolean(getRequests());
export const isReady = () => isSupported() && getRequests().hasKey(API) && Boolean(getSettings().notion.pageId);
export const createKeyButton = () => getRequests().createKeyButton(API, { label: '노션 토큰 입력' });

/** 노션 페이지 링크에서 페이지 ID를 꺼낸다. 없으면 빈 문자열 */
export function parsePageId(link) {
    let url;
    try {
        url = new URL(link.trim());
    } catch {
        return '';
    }
    // 데이터베이스 위에 겹쳐 연 페이지는 주소가 아니라 p 값에 ID가 있다.
    const source = url.searchParams.get('p') ?? url.pathname.split('/').at(-1);
    return source.replaceAll('-', '').match(/[0-9a-f]{32}$/i)?.[0].toLowerCase() ?? '';
}

async function request(method, path, body) {
    for (let attempt = 0; ; attempt++) {
        const response = await getRequests().send({ url: `${API}${path}`, method, headers: { 'Notion-Version': API_VERSION }, body });
        if (response.ok) return await response.json();

        // 노션은 초당 3건 정도만 받는다.
        if (response.status === 429 && attempt < MAX_RETRIES) {
            await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
            continue;
        }
        const detail = (await response.json().catch(() => null))?.message ?? '';
        const reasons = {
            401: '노션 토큰이 올바르지 않습니다',
            403: '노션 토큰에 콘텐츠 입력 권한이 없습니다',
            404: '노션 페이지를 찾지 못했습니다. 페이지에 연결(통합)을 추가했는지 확인해 주세요',
            429: '노션 요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요',
        };
        throw new NotionError(reasons[response.status] ?? `노션 오류 (${response.status}): ${detail}`, response.status);
    }
}

export const checkPage = (pageId) => request('GET', `/pages/${pageId}`);

// ---------------------------------------------------------------- 글을 노션 블록으로

function toParts(text, annotations = {}) {
    const parts = [];
    for (let start = 0; start < text.length;) {
        let end = Math.min(start + MAX_CHARS, text.length);
        // 이모지 같은 두 칸짜리 글자의 가운데를 자르지 않는다.
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        parts.push({ type: 'text', text: { content: text.slice(start, end) }, annotations });
        start = end;
    }
    return parts;
}

/** 롤플레잉 글에 주로 쓰이는 굵게와 기울임만 노션 서식으로 바꾼다. */
function parseInline(text) {
    const parts = [];
    let last = 0;
    for (const match of text.matchAll(/(\*{1,3})(?=\S)([^*]+?)(?<=\S)\1/g)) {
        const stars = match[1].length;
        parts.push(...toParts(text.slice(last, match.index)), ...toParts(match[2], { bold: stars >= 2, italic: stars !== 2 }));
        last = match.index + match[0].length;
    }
    return [...parts, ...toParts(text.slice(last))];
}

const block = (type, parts, extra = {}) => ({ object: 'block', type, [type]: { rich_text: parts, ...extra } });

export function toBlocks(entry) {
    /** 문단마다의 글 조각. 이름은 굵은 글씨의 문단으로 둔다. */
    const paragraphs = [];
    for (const message of entry.messages) {
        paragraphs.push(toParts(message.name, { bold: true, color: 'blue' }));
        for (const text of String(message.mes ?? '').split(/\n\s*\n/)) {
            if (text.trim()) paragraphs.push(parseInline(text.trim()));
        }
    }

    const info = [entry.category, new Date(entry.savedAt).toLocaleString('ko-KR')].filter(Boolean).join(' · ');
    const head = [block('paragraph', toParts(info, { color: 'gray' }))];
    if (entry.memo) head.push(block('callout', toParts(entry.memo).slice(0, MAX_PARTS), { icon: { type: 'emoji', emoji: '📝' } }));

    const isSimple = head.length + paragraphs.length <= MAX_BLOCKS && paragraphs.every(x => x.length <= MAX_PARTS);
    if (isSimple) return [...head, ...paragraphs.map(parts => block('paragraph', parts))];

    // 긴 로그는 문단을 빈 줄로 이어 한 블록에 여러 개씩 담는다.
    const packed = [[]];
    for (const parts of paragraphs) {
        const isFull = packed.at(-1).length + parts.length + 1 > MAX_PARTS;
        if (packed.at(-1).length) isFull ? packed.push([]) : packed.at(-1).push(...toParts('\n\n'));
        for (const part of parts) {
            if (packed.at(-1).length >= MAX_PARTS) packed.push([]);
            packed.at(-1).push(part);
        }
    }
    if (head.length + packed.length > MAX_BLOCKS) throw new Error('로그가 너무 길어 노션으로 보낼 수 없습니다. 나누어 저장해 주세요');
    return [...head, ...packed.map(parts => block('paragraph', parts))];
}

// ---------------------------------------------------------------- 보내기

const createPage = (parentId, title, children = []) => request('POST', '/pages', {
    parent: { page_id: parentId },
    properties: { title: { title: toParts(title).slice(0, 1) } },
    children,
});

const setFolder = (ownerKey, id) => {
    const { notion } = getSettings();
    saveSettings({ notion: { ...notion, folders: { ...notion.folders, [ownerKey]: id } } });
};

async function createFolder(ownerKey, ownerName) {
    const page = await createPage(getSettings().notion.pageId, ownerName);
    setFolder(ownerKey, page.id);
    return page.id;
}

async function send(entry, ownerName) {
    const children = toBlocks(entry);
    const known = getSettings().notion.folders[entry.ownerKey];
    if (known) {
        try {
            return (await createPage(known, entry.title, children)).url;
        } catch (error) {
            // 노션에서 캐릭터 페이지를 지웠을 때만 새로 만든다.
            if (error.status !== 404 && !/archived|trash/i.test(error.message)) throw error;
        }
    }
    const folder = await createFolder(entry.ownerKey, ownerName);
    return (await createPage(folder, entry.title, children)).url;
}

/** 한 번에 하나씩 보내, 같은 캐릭터의 페이지가 두 개 생기지 않게 한다. */
let queue = Promise.resolve();

/** @returns {Promise<string>} 만들어진 노션 페이지 주소 */
export function sendEntry(entry, ownerName) {
    const task = queue.then(() => send(entry, ownerName));
    queue = task.catch(() => { });
    return task;
}

export function moveFolder(oldKey, newKey) {
    const id = getSettings().notion.folders[oldKey];
    if (id) setFolder(newKey, id);
}
