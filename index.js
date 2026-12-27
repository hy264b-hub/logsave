import { renderEmbeds } from './embed.js';
import * as notion from './notion.js';
import { getSettings, saveSettings } from './settings.js';
import { getImageUrl, paintStatusBar, pickQuote, stripMarkup } from './theme.js';
import { addEntry, loadEntries, moveOwner, removeEntry, updateEntry } from './storage.js';

const getContext = () => SillyTavern.getContext();

/** 저장 창에서 함께 고를 수 있는 앞쪽 메시지 수 */
const PREVIOUS_LIMIT = 49;
const NO_CATEGORY = '미분류';
const EMPTY_TEXT = '아직 비어 있습니다. 메시지의 ⋯ 메뉴에서 상자 아이콘을 누르면 여기에 모입니다.';

/** 새 항목에 제안할, 마지막으로 쓴 분류 */
let lastCategory = '';

// ---------------------------------------------------------------- 도우미

/** 텍스트는 항상 textContent로 넣어, 저장된 글이 HTML로 실행되지 않게 한다. */
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(x => x !== null));
    return node;
}

function iconButton(icon, label, onClick) {
    const button = el('button', { type: 'button', className: 'logsave_button_plain', title: label },
        el('i', { className: `fa-solid ${icon}` }),
        el('span', { textContent: label }),
    );
    button.addEventListener('click', () => guard(onClick));
    return button;
}

const dialogClass = () => `logsave_dialog${getSettings().dark ? ' logsave_dark' : ''}`;

function empty(icon, text) {
    return el('div', { className: 'logsave_empty' }, el('i', { className: `fa-solid ${icon}` }), el('span', { textContent: text }));
}

/** 캐릭터 그림. 그룹이거나 카드가 지워져 그림이 없으면 이름의 첫 글자가 보인다. */
function avatar(ownerKey, name) {
    const node = el('div', { className: 'logsave_avatar', textContent: [...name][0] ?? '?' });
    if (ownerKey.startsWith('char:')) {
        const image = el('img', { alt: '', src: getContext().getThumbnailUrl('avatar', ownerKey.slice('char:'.length)) });
        image.addEventListener('error', () => image.remove());
        node.append(image);
    }
    return node;
}

/** 크게 보여 줄 때 쓰는 원본 그림. 작은 그림을 먼저 보여 주고 다 받으면 바꾼다. */
function portrait(ownerKey, name) {
    const node = avatar(ownerKey, name);
    const url = getImageUrl(ownerKey);
    if (url) {
        const image = el('img', { alt: '', loading: 'lazy', className: 'logsave_full' });
        image.addEventListener('load', () => image.classList.add('loaded'));
        image.addEventListener('error', () => image.remove());
        image.src = url;
        node.append(image);
    }
    return node;
}

/** ⋯ 단추를 누르면 펼쳐지는 메뉴 */
function moreMenu(label, ...items) {
    const summary = el('summary', { title: label }, el('i', { className: 'fa-solid fa-ellipsis' }));
    summary.setAttribute('aria-label', label);
    const menu = el('details', { className: 'logsave_more' }, summary, el('div', { className: 'logsave_menu' }, ...items));
    menu.addEventListener('click', (event) => {
        if (!event.target.closest('summary')) menu.open = false;
    });
    return menu;
}

/** 내용이 길어지면 칸도 함께 늘린다. 화면에 붙은 뒤에 불러야 높이를 잴 수 있다. */
function growToFit(area) {
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
}

async function guard(action) {
    try {
        return await action();
    } catch (error) {
        console.error('[Logsave]', error);
        toastr.error(error.message, '로그 아카이브');
    }
}

function snippet(text, length) {
    // 긴 글 전체를 다듬지 않도록, 상태창 코드를 뺀 넉넉한 앞부분만 본다.
    return shorten(stripMarkup(String(text ?? '')).slice(0, 4000), length);
}

function shorten(text, length) {
    const flat = text.replace(/<[^>]*>/g, ' ').replace(/[*_#`~>]/g, '').replace(/\s+/g, ' ').trim();
    return flat.length > length ? `${flat.slice(0, length)}…` : flat;
}

/** 검색어가 나온 곳의 앞뒤를 보여 준다. 본문에 없으면 앞부분을 보여 준다. */
function snippetAround(messages, query, length) {
    for (const { mes } of query ? messages : []) {
        const text = String(mes ?? '');
        const index = text.toLowerCase().indexOf(query);
        if (index < 0) continue;
        const start = Math.max(0, index - 25);
        const found = snippet(text.slice(start), length);
        return start ? `…${found}` : found;
    }
    return snippet(messages.at(-1).mes, length);
}

/** 검색어를 표시한 글. HTML로 해석하지 않는다. */
function highlight(text, query) {
    const index = query ? text.toLowerCase().indexOf(query) : -1;
    if (index < 0) return [text];
    const end = index + query.length;
    return [text.slice(0, index), el('mark', { textContent: text.slice(index, end) }), text.slice(end)];
}

function getOwner() {
    const { groupId, groups, characterId, characters, name2 } = getContext();
    if (groupId) {
        return { key: `group:${groupId}`, name: groups.find(x => x.id == groupId)?.name ?? '그룹' };
    }
    const character = characters[characterId];
    return character
        ? { key: `char:${character.avatar}`, name: character.name }
        : { key: 'none', name: name2 || '캐릭터 없음' };
}

/** 캐릭터 이름이 바뀌었으면 지금 이름을, 삭제됐으면 저장할 때의 이름을 쓴다. */
function getOwnerName({ ownerKey, ownerName }) {
    return getContext().characters.find(x => `char:${x.avatar}` === ownerKey)?.name ?? ownerName;
}

/** 제목을 정하지 않은 로그에 붙이는, 본문 앞부분 */
function getAutoTitle(messages) {
    return snippet(messages.at(-1).mes, 30) || '제목 없음';
}

/** 1.5.1까지는 상태창 코드가 제목에 섞였으므로, 그때 붙은 제목도 자동 제목으로 본다. */
function isAutoTitled({ title, messages }) {
    return title === getAutoTitle(messages) || title === shorten(String(messages.at(-1).mes ?? '').slice(0, 4000), 30);
}

/**
 * 채팅에서 보이는 모습의 HTML을 만든다. 정규식 스크립트가 만드는 상태창도 들어간다.
 * @param {number} [messageId] 채팅에 있는 메시지면 그 번호. 깊이를 따지는 정규식이 채팅에서와 똑같이 적용된다
 */
function renderMessage(message, messageId = -1) {
    return getContext().messageFormatting(message.extra?.display_text ?? message.mes, message.name, false, Boolean(message.is_user), messageId);
}

/** 저장해 둔 모습. 파일에서 읽은 HTML이므로 다시 정화한다. */
function getSavedLook(entry, index) {
    const html = entry.looks?.[index];
    return typeof html === 'string' ? SillyTavern.libs.DOMPurify.sanitize(html, { FORCE_BODY: true }) : null;
}

/** @param {string[]} looks 메시지마다 저장할 때 보이던 모습 */
function createEntry(messages, looks, { title, category }) {
    const owner = getOwner();
    const { uuidv4, getCurrentChatId } = getContext();
    return {
        id: uuidv4(),
        title: title?.trim() || getAutoTitle(messages),
        category: category?.trim() || '',
        memo: '',
        savedAt: Date.now(),
        ownerKey: owner.key,
        ownerName: owner.name,
        chatId: getCurrentChatId() ?? '',
        messages,
        looks,
    };
}

async function storeEntry(entry) {
    await addEntry(entry);
    if (getSettings().notion.auto && notion.isReady()) {
        // 노션이 느리거나 실패해도 아카이브 저장은 이미 끝났으므로 기다리지 않는다.
        guard(() => sendToNotion(entry));
    }
}

// ---------------------------------------------------------------- 채팅에서 옮기기

/** @param {number} [swipeIndex] 주면 그 스와이프만 지운다 */
async function deleteFromChat(id, swipeIndex) {
    const context = getContext();
    if (context.deleteMessage) return await context.deleteMessage(id, swipeIndex);

    // 1.13 이하에는 deleteMessage가 없다.
    if (swipeIndex === undefined) return await context.executeSlashCommandsWithOptions(`/cut ${id}`);
    const { deleteSwipe } = await import('/script.js');
    await deleteSwipe(swipeIndex, id);
}

/**
 * @param {number[]} ids 저장할 메시지 번호
 * @param {'message'|'swipe'|'none'} removal 저장한 뒤 채팅에서 지울 범위
 */
async function archiveMessages(ids, { title, category, removal }) {
    const context = getContext();
    if (removal !== 'none' && context.streamingProcessor && !context.streamingProcessor.isFinished) {
        throw new Error('답변 생성이 끝난 뒤에 옮겨 주세요');
    }

    const chatId = context.getCurrentChatId();
    const sorted = [...ids].sort((a, b) => a - b);
    const originals = sorted.map(id => context.chat[id]);
    const swipeIndex = originals.at(-1).swipe_id;

    const copies = originals.map(message => {
        const copy = structuredClone(message);
        // 메시지를 통째로 지울 때만 다른 스와이프도 보관한다. 그 외에는 채팅에 그대로 남아 있다.
        if (removal !== 'message') {
            delete copy.swipes;
            delete copy.swipe_id;
            delete copy.swipe_info;
        }
        return copy;
    });

    const looks = sorted.map((id, i) => renderMessage(originals[i], id));
    const entry = createEntry(copies, looks, { title, category });
    await storeEntry(entry);

    if (removal === 'none') return entry;

    // 저장이 끝난 것을 확인한 다음에만 지운다. 그 사이 채팅이 바뀌었으면 건드리지 않는다.
    const isUnchanged = () => getContext().getCurrentChatId() === chatId
        && sorted.every((id, i) => getContext().chat[id] === originals[i]);
    if (!isUnchanged() || (removal === 'swipe' && originals.at(-1).swipe_id !== swipeIndex)) {
        toastr.warning('저장은 했지만, 그 사이 채팅이 바뀌어 원본은 지우지 않았습니다.', '로그 아카이브');
        return entry;
    }

    if (removal === 'swipe') {
        await deleteFromChat(sorted.at(-1), swipeIndex);
    } else {
        // 뒤에서부터 지워야 앞쪽 번호가 밀리지 않는다.
        for (const id of [...sorted].reverse()) {
            await deleteFromChat(id);
        }
        if (originals.some(message => getContext().chat.includes(message))) {
            toastr.warning('저장은 했지만, 화면에 없는 메시지는 지우지 못했습니다.', '로그 아카이브');
        }
    }
    await getContext().saveChat();
    return entry;
}

let isMoving = false;

/** 창을 띄우지 않고 메시지 하나를 바로 옮긴다. 다른 스와이프도 함께 보관되므로 잃는 글이 없다. */
async function moveMessage(messageId) {
    if (isMoving) return;
    isMoving = true;
    try {
        const { chat, getCurrentChatId } = getContext();
        if (!chat[messageId]) return;
        const chatId = getCurrentChatId();
        const before = [...chat];
        const entry = await archiveMessages([messageId], { removal: 'message' });
        const after = [...getContext().chat];
        // 지우지 못한 경우에는 archiveMessages가 이미 이유를 알렸다.
        if (getCurrentChatId() !== chatId || after.length >= before.length) return;

        toastr.success('실행 취소하려면 여기를 누르세요.', '아카이브로 옮겼습니다', {
            timeOut: 8000,
            onclick: () => guard(() => undoMove(entry, chatId, before, after)),
        });
    } finally {
        isMoving = false;
    }
}

/** 원래 자리에 되돌린다. 옮긴 뒤에 이어진 새 메시지는 그대로 뒤에 둔다. */
async function undoMove(entry, chatId, before, after) {
    const { chat, getCurrentChatId, saveChat, reloadCurrentChat } = getContext();
    if (getCurrentChatId() !== chatId || !after.every((message, i) => chat[i] === message)) {
        throw new Error('그 사이 채팅이 바뀌어 되돌릴 수 없습니다. 아카이브의 "채팅에 넣기"를 이용해 주세요');
    }
    chat.splice(0, after.length, ...before);
    await saveChat();
    await reloadCurrentChat();
    await removeEntry(entry.id);
    toastr.info('채팅으로 되돌렸습니다');
}

async function openSaveDialog(messageId) {
    const context = getContext();
    const { chat, Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const target = chat[messageId];
    if (!target) return;

    const swipeCount = target.swipes?.length ?? 0;

    const title = el('input', { type: 'text', className: 'logsave_input', id: 'logsave_title', value: snippet(target.mes, 30) });
    const category = el('input', { type: 'text', className: 'logsave_input', id: 'logsave_category', value: lastCategory, placeholder: '예: 명장면, 현대 AU' });
    const datalist = el('datalist', { id: 'logsave_categories' });
    // 분류 제안은 창을 먼저 띄운 뒤에 채운다. 실패해도 저장에는 지장이 없다.
    loadEntries().then(entries => {
        const categories = [...new Set(entries.map(x => x.category).filter(Boolean))];
        datalist.append(...categories.map(value => el('option', { value })));
    }).catch(error => console.warn('[Logsave]', error));
    category.setAttribute('list', datalist.id);

    const removal = el('select', { className: 'logsave_input', id: 'logsave_removal' },
        el('option', { value: 'none', textContent: '채팅에 남겨 두기' }),
        swipeCount > 1 ? el('option', { value: 'swipe', textContent: '지금 보이는 스와이프만 지우기' }) : null,
        el('option', { value: 'message', textContent: '채팅에서 지우기' }),
    );
    // 지난번 선택을 따르되, 다른 스와이프에 원래 답변이 있을 수 있으면 덜 지우는 쪽을 고른다.
    const remembered = getSettings().removal;
    removal.value = remembered === 'message' && swipeCount > 1 ? 'swipe' : remembered;

    const list = el('div', { className: 'logsave_pick' });
    const boxes = [];
    for (let id = Math.max(0, messageId - PREVIOUS_LIMIT); id <= messageId; id++) {
        const box = el('input', { type: 'checkbox', checked: id === messageId, disabled: id === messageId });
        box.dataset.id = String(id);
        boxes.push(box);
        list.append(el('label', {}, box,
            el('span', {}, el('b', { textContent: `#${id} ${chat[id].name} ` }), snippet(chat[id].mes, 70)),
        ));
    }

    const fill = iconButton('fa-list-check', '사이 모두 선택', () => {
        const first = boxes.findIndex(box => box.checked);
        if (first === boxes.length - 1) toastr.info('시작할 메시지를 먼저 고르면, 거기부터 끝까지 선택합니다.');
        boxes.slice(first).forEach(box => box.checked = true);
    });

    const syncBoxes = () => {
        const swipeOnly = removal.value === 'swipe';
        for (const box of boxes) {
            const isTarget = Number(box.dataset.id) === messageId;
            if (!isTarget && swipeOnly) box.checked = false;
            box.disabled = isTarget || swipeOnly;
        }
        fill.disabled = swipeOnly;
    };
    removal.addEventListener('change', syncBoxes);
    syncBoxes();

    const row = (input, text) => el('div', { className: 'logsave_row' }, el('label', { htmlFor: input.id, textContent: text }), input);
    const content = el('div', { className: dialogClass() },
        el('h3', { textContent: '로그 저장' }),
        row(title, '제목'), row(category, '분류'), datalist, row(removal, '원본'),
        boxes.length > 1 ? el('div', { className: 'logsave_pick_head' }, el('span', { textContent: '함께 저장할 메시지' }), fill) : null,
        boxes.length > 1 ? list : null,
    );

    const popup = new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton: '저장', cancelButton: '취소', leftAlign: true });
    const shown = popup.show();
    list.scrollTop = list.scrollHeight;
    if (await shown !== POPUP_RESULT.AFFIRMATIVE) return;

    // 창이 열려 있는 동안 채팅이 바뀌었다면 번호가 다른 메시지를 가리킬 수 있다.
    if (getContext().chat[messageId] !== target) throw new Error('채팅이 바뀌어 저장을 취소했습니다. 다시 시도해 주세요');

    lastCategory = category.value.trim();
    // '스와이프만'은 이 메시지에만 해당하는 선택이라, 다음에는 '지우기'로 기억한다.
    saveSettings({ removal: removal.value === 'none' ? 'none' : 'message' });
    const ids = boxes.filter(box => box.checked).map(box => Number(box.dataset.id));
    const entry = await archiveMessages(ids, { title: title.value, category: category.value, removal: removal.value });
    toastr.success(entry.title, '아카이브에 저장했습니다');
}

// ---------------------------------------------------------------- 내보내기와 되돌리기

function toMarkdown(entry) {
    const info = [getOwnerName(entry), entry.category, new Date(entry.savedAt).toLocaleString()].filter(Boolean).join(' · ');
    const body = entry.messages.map(x => `**${x.name}**\n\n${x.mes}`).join('\n\n');
    return [`# ${entry.title}`, info, entry.memo, body].filter(Boolean).join('\n\n');
}

function downloadMarkdown(entries, name) {
    const text = entries.map(toMarkdown).join('\n\n---\n\n');
    const link = el('a', {
        href: URL.createObjectURL(new Blob([text], { type: 'text/markdown' })),
        download: `${name.replace(/[\\/:*?"<>|]/g, '_')}.md`,
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---------------------------------------------------------------- 노션

/** 보내고, 만들어진 페이지 주소를 로그에 적어 둔다. */
async function sendToNotion(entry) {
    const notionUrl = await notion.sendEntry(entry, getOwnerName(entry));
    return await updateEntry(entry.id, { notionUrl });
}

/** 설정이 안 되어 있으면 설정 창을 먼저 연다. */
async function ensureNotion() {
    return notion.isReady() || await openNotionSettings();
}

/** @returns {Promise<boolean>} 연결을 확인하고 저장했는지 */
async function openNotionSettings() {
    if (!notion.isSupported()) {
        throw new Error('노션 연동은 실리태번 1.20.0부터 됩니다. 실리태번을 업데이트해 주세요');
    }
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const settings = getSettings().notion;

    const link = el('input', { type: 'url', className: 'logsave_input', id: 'logsave_notion_page', value: settings.pageUrl, placeholder: 'https://www.notion.so/...' });
    const auto = el('input', { type: 'checkbox', checked: settings.auto });
    const guide = el('a', { href: 'https://www.notion.so/profile/integrations', target: '_blank', rel: 'noopener', textContent: '노션 통합 페이지' });
    const content = el('div', { className: `${dialogClass()} logsave_notion` },
        el('h3', { textContent: '노션 연동' }),
        el('ol', {},
            el('li', {}, guide, '에서 새 통합을 만들고 토큰을 복사합니다.'),
            el('li', {}, '아래 버튼을 눌러 토큰을 저장합니다.', notion.createKeyButton()),
            el('li', {}, '로그를 모을 노션 페이지의 ⋯ 메뉴 → 연결에서 만든 통합을 추가합니다.'),
            el('li', {}, el('label', { htmlFor: link.id, textContent: '그 페이지의 링크를 붙여 넣습니다.' }), link),
        ),
        el('label', { className: 'logsave_check' }, auto, '앞으로 저장하는 로그를 노션에도 자동으로 보내기'),
    );

    let saved = false;
    await new Popup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: '연결 확인', cancelButton: '닫기', leftAlign: true,
        // 연결에 실패하면 입력한 내용을 고칠 수 있도록 창을 닫지 않는다.
        onClosing: async (popup) => {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            saved = await guard(async () => {
                const pageId = notion.parsePageId(link.value);
                if (!pageId) throw new Error('노션 페이지 링크가 올바르지 않습니다');
                await notion.checkPage(pageId);
                const { folders } = getSettings().notion;
                saveSettings({ notion: { pageId, pageUrl: link.value.trim(), auto: auto.checked, folders: pageId === settings.pageId ? folders : {} } });
                toastr.success('노션과 연결했습니다');
                return true;
            }) ?? false;
            return saved;
        },
    }).show();
    return saved;
}

/** @returns {Promise<'notion'|'file'|null>} */
async function askExportTarget(count) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const content = el('div', { className: dialogClass() },
        el('h3', { textContent: `로그 ${count}개 내보내기` }),
        el('span', { textContent: '노션으로 보내면 이미 보낸 로그는 건너뜁니다.' }),
    );
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton: '노션', cancelButton: '마크다운 파일', leftAlign: true }).show();
    if (result === POPUP_RESULT.AFFIRMATIVE) return 'notion';
    return result === POPUP_RESULT.NEGATIVE ? 'file' : null;
}

async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
    } else {
        // 휴대폰에서 http 주소로 접속하면 클립보드 API가 없다.
        const area = el('textarea', { value: text });
        (document.querySelector('dialog[open]:last-of-type') ?? document.body).append(area);
        area.select();
        const copied = document.execCommand('copy');
        area.remove();
        if (!copied) throw new Error('복사하지 못했습니다');
    }
    toastr.success('복사했습니다');
}

async function restoreEntry(entry) {
    const context = getContext();
    if (!context.getCurrentChatId()) throw new Error('먼저 채팅을 열어 주세요');
    const confirmed = await context.Popup.show.confirm(
        '채팅에 다시 넣기',
        '지금 열린 채팅의 맨 끝에 추가합니다. 아카이브에도 그대로 남습니다.',
    );
    if (!confirmed) return;
    for (const message of entry.messages) {
        const copy = structuredClone(message);
        context.chat.push(copy);
        context.addOneMessage(copy);
    }
    await context.saveChat();
    toastr.success('채팅 끝에 추가했습니다');
}

// ---------------------------------------------------------------- 아카이브 창

/**
 * 휴대폰의 뒤로 가기가 실리태번을 벗어나지 않고 글 → 목록 → 닫기 순서로 움직이게 한다.
 * @param {(id: string|null|undefined) => void} onMove 보여 줄 글의 ID. 목록이면 null, 아카이브를 벗어났으면 undefined
 */
function trackPages(onMove) {
    // 새로고침 전의 기록과 섞이지 않도록 열 때마다 구분한다.
    const session = getContext().uuidv4();
    const createState = (id) => ({ logsave: { session, id } });
    let depth = 1;
    let resolveBack = null;
    history.pushState(createState(null), '');

    const onPop = (event) => {
        const page = event.state?.logsave;
        const isOurs = page?.session === session;
        depth = !isOurs ? 0 : page.id === null ? 1 : 2;
        onMove(isOurs ? page.id : undefined);
        resolveBack?.();
        resolveBack = null;
    };
    window.addEventListener('popstate', onPop);

    return {
        push(id) {
            history.pushState(createState(id), '');
            depth = 2;
        },
        replace: (id) => history.replaceState(createState(id), ''),
        back: () => new Promise(resolve => {
            resolveBack = resolve;
            history.back();
        }),
        /** 닫기 버튼 등으로 닫혔을 때 쌓아 둔 기록을 치운다. */
        stop() {
            window.removeEventListener('popstate', onPop);
            if (depth) history.go(-depth);
        },
    };
}

/** 한 달 안에서 한 번에 그리는 개수. 아래로 내리면 이어서 그린다. */
const PAGE_SIZE = 40;
/** 분류 자리에 들어가는, 즐겨찾기만 보기 */
const STARRED = Symbol('starred');
const FONT_MIN = 13;
const FONT_MAX = 24;

async function openArchive() {
    const context = getContext();
    const { Popup, POPUP_TYPE } = context;
    let entries = await loadEntries();
    let selectedId = null;
    /** 고른 분류. null이면 전체 */
    let category = null;
    /** 직접 펼치거나 접은 달. 손대지 않으면 가장 최근 달만 펼친다. */
    const openMonths = new Map();
    /** 글을 읽으러 가기 전에 보던 자리 */
    let listScroll = 0;
    /** 이름 아래에 보여 줄 대사 한 줄 */
    let quote = null;
    /** 지금 보고 있는 캐릭터. null이면 캐릭터 목록을 보여 준다. */
    let owner = getOwner();
    if (owner.key === 'none') owner = null;
    /** 로그가 아직 없어도 대화 중인 캐릭터는 메뉴에 보여 준다. */
    const chatOwner = owner;

    const rail = el('nav', { className: 'logsave_rail' });
    const header = el('header', { className: 'logsave_header' });
    const search = el('input', { type: 'search', className: 'logsave_input', placeholder: '제목, 내용, 메모 검색' });
    const chips = el('div', { className: 'logsave_chips' });
    const list = el('div', { className: 'logsave_list' });
    const detail = el('section', { className: 'logsave_detail' });
    const hero = el('div', { className: 'logsave_hero' });
    const filters = el('div', { className: 'logsave_filters' }, search, chips);
    const side = el('section', { className: 'logsave_side' }, header, filters, list);
    const root = el('div', { className: 'logsave_archive' }, hero, rail, side, detail);
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { okButton: '닫기', wide: true, large: true, leftAlign: true });

    /** 결과가 바뀌면 목록의 처음을 보여 주되, 고른 분류와 검색 칸은 화면에 남긴다. */
    const scrollToList = () => side.scrollTop = Math.min(side.scrollTop, header.offsetHeight);

    let restoreStatusBar = () => { };
    function matchStatusBar() {
        restoreStatusBar();
        restoreStatusBar = paintStatusBar(getComputedStyle(popup.dlg).backgroundColor);
    }

    const getOwn = () => entries.filter(x => x.ownerKey === owner?.key);
    const formatDate = (time, options = { month: 'long', day: 'numeric' }) => new Date(time).toLocaleDateString('ko-KR', options);

    function getVisible() {
        const query = search.value.trim().toLowerCase();
        return getOwn().filter(x => (category === null || (category === STARRED ? x.starred : x.category === category))
            && (!query || [x.title, x.memo, ...x.messages.map(m => m.mes)].some(text => String(text ?? '').toLowerCase().includes(query))));
    }

    /** 캐릭터별 로그 수. 최근에 저장한 캐릭터가 앞에 온다. */
    function getFolders() {
        const folders = new Map();
        for (const entry of entries) {
            const folder = folders.get(entry.ownerKey) ?? { key: entry.ownerKey, name: getOwnerName(entry), count: 0, latest: 0 };
            folder.count++;
            folder.latest = Math.max(folder.latest, entry.savedAt);
            folders.set(entry.ownerKey, folder);
        }
        return [...folders.values()].sort((a, b) => b.latest - a.latest);
    }

    function renderRail() {
        const railButton = (label, isCurrent, onClick, ...content) => {
            const button = el('button', { type: 'button', className: 'logsave_rail_button', title: label }, ...content);
            button.setAttribute('aria-label', label);
            if (isCurrent) button.setAttribute('aria-current', 'true');
            button.addEventListener('click', onClick);
            return button;
        };
        const people = getFolders();
        if (chatOwner && !people.some(x => x.key === chatOwner.key)) people.unshift(chatOwner);
        rail.replaceChildren(
            railButton('캐릭터 목록', !owner, () => switchOwner(null), el('i', { className: 'fa-solid fa-house' })),
            el('div', { className: 'logsave_people' }, ...people.map(person =>
                railButton(person.name, person.key === owner?.key, () => switchOwner(person), avatar(person.key, person.name)))),
            railButton('닫기', false, () => popup.okButton.click(), el('i', { className: 'fa-solid fa-xmark' })),
        );
    }

    function renderHeader() {
        const count = owner ? getOwn().length : entries.length;
        const { dark } = getSettings();
        const exportAll = iconButton('fa-file-export', '모두 내보내기', async () => {
            const visible = getVisible();
            const target = await askExportTarget(visible.length);
            if (target === 'file') downloadMarkdown(visible, `로그 아카이브 - ${owner.name}`);
            if (target === 'notion') await sendAllToNotion(visible);
        });
        const find = iconButton('fa-magnifying-glass', '검색', () => {
            if (root.classList.toggle('searching')) return search.focus();
            search.value = '';
            renderList();
        });
        find.classList.add('logsave_find');

        header.replaceChildren(
            el('div', { className: 'logsave_heading' },
                el('h3', { textContent: owner ? owner.name : '누구의 이야기를 읽을까요?' }),
                owner ? el('small', { textContent: `${count}개` }) : null,
            ),
            ...owner && count ? [find] : [],
            moreMenu('아카이브 메뉴',
                owner && count ? exportAll : null,
                iconButton('fa-link', '노션 연동', openNotionSettings),
                iconButton(dark ? 'fa-sun' : 'fa-moon', dark ? '밝은 화면' : '어두운 화면', () => {
                    saveSettings({ dark: !dark });
                    root.classList.toggle('logsave_dark', !dark);
                    renderHeader();
                    matchStatusBar();
                }),
            ),
        );
        if (quote) {
            const line = el('button', { type: 'button', className: 'logsave_quote', title: '이 대사가 나온 로그 열기', textContent: `“${quote.text}”` });
            line.addEventListener('click', () => read(quote.entry.id));
            header.append(line);
        }
    }

    function renderChips() {
        const own = getOwn();
        const counts = new Map();
        for (const entry of own) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
        // 많이 쓴 분류가 앞에, 미분류는 맨 뒤에 온다.
        const categories = [...counts.keys()].sort((a, b) => !a - !b || counts.get(b) - counts.get(a) || a.localeCompare(b));
        const hasStar = own.some(x => x.starred);
        if (category === STARRED ? !hasStar : !counts.has(category)) category = null;
        // 고를 것이 없는 동안에는 숨긴다.
        const options = [...hasStar ? [STARRED] : [], ...categories.some(Boolean) ? categories : []];
        if (options.length) options.unshift(null);
        const label = (value) => value === null ? '전체' : value === STARRED ? '★ 즐겨찾기' : value || NO_CATEGORY;
        chips.replaceChildren(...options.map(value => {
            const chip = el('button', { type: 'button', className: 'logsave_chip', textContent: label(value) });
            chip.setAttribute('aria-pressed', String(value === category));
            chip.addEventListener('click', () => {
                category = value;
                renderChips();
                renderList();
                scrollToList();
            });
            return chip;
        }));
    }

    async function sendAllToNotion(targets) {
        if (!await ensureNotion()) return;
        const pending = targets.filter(x => !x.notionUrl);
        if (!pending.length) return void toastr.info('모두 이미 노션에 있습니다');

        const progress = toastr.info(`0 / ${pending.length}`, '노션으로 보내는 중', { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false });
        let done = 0;
        try {
            for (const entry of pending) {
                entries = await sendToNotion(entry);
                progress.find('.toast-message').text(`${++done} / ${pending.length}`);
            }
            toastr.success(`${done}개를 노션으로 보냈습니다`);
        } catch (error) {
            throw new Error(`${done}개를 보낸 뒤 멈췄습니다. ${error.message}`);
        } finally {
            progress.remove();
            renderDetail();
        }
    }

    function renderFolders() {
        const folders = getFolders();
        list.replaceChildren(...folders.map(folder => {
            const item = el('div', { className: 'logsave_folder interactable', tabIndex: 0 },
                portrait(folder.key, folder.name),
                el('div', { className: 'logsave_caption' },
                    el('b', { textContent: folder.name }),
                    el('small', { textContent: `로그 ${folder.count}개` }),
                ),
            );
            item.addEventListener('click', () => openOwner(folder));
            return item;
        }));
        if (!folders.length) list.append(empty('fa-box-open', EMPTY_TEXT));
    }

    /** 펼친 달마다, 아직 그리지 않은 로그를 이어서 그리는 함수 */
    let sections = [];

    function renderList() {
        if (!owner) return renderFolders();
        const query = search.value.trim().toLowerCase();
        const months = new Map();
        for (const entry of getVisible()) {
            const date = new Date(entry.savedAt);
            const month = `${date.getFullYear()}년 ${date.getMonth() + 1}월`;
            if (!months.has(month)) months.set(month, []);
            months.get(month).push(entry);
        }
        sections = [];
        // 찾는 중에는 결과가 접힌 달에 숨지 않게 모두 펼친다.
        list.replaceChildren(...[...months].map(([month, items], i) =>
            createSection(month, items, query, Boolean(query) || (openMonths.get(month) ?? i === 0))));
        if (!months.size) {
            list.append(getOwn().length ? empty('fa-magnifying-glass', '조건에 맞는 로그가 없습니다.') : empty('fa-box-open', EMPTY_TEXT));
        }
    }

    function createSection(month, items, query, isOpen) {
        const grid = el('div', { className: 'logsave_grid' });
        const header = el('button', { type: 'button', className: 'logsave_month' },
            el('b', { textContent: month }), el('small', { textContent: `${items.length}개` }), el('i', { className: 'fa-solid fa-chevron-down' }),
        );
        const node = el('div', {}, header, grid);
        const section = { node, isOpen, pending: [...items] };
        section.renderMore = () => grid.append(...section.pending.splice(0, PAGE_SIZE).map(entry => createItem(entry, query)));
        const update = () => {
            header.setAttribute('aria-expanded', String(section.isOpen));
            grid.hidden = !section.isOpen;
            if (section.isOpen && !grid.childElementCount) section.renderMore();
        };
        header.addEventListener('click', () => {
            section.isOpen = !section.isOpen;
            openMonths.set(month, section.isOpen);
            update();
        });
        update();
        sections.push(section);
        return node;
    }

    function renderVisibleRest() {
        const limit = side.getBoundingClientRect().bottom + 800;
        for (const section of sections) {
            if (section.isOpen && section.pending.length && section.node.getBoundingClientRect().bottom < limit) section.renderMore();
        }
    }

    function createItem(entry, query) {
        // 자동으로 붙은 제목은 본문과 같은 말이므로, 본문만 보여 준다.
        const isTitled = !isAutoTitled(entry);
        const item = el('div', { className: 'logsave_item interactable', tabIndex: 0 },
            isTitled ? el('b', {}, ...highlight(entry.title, query)) : null,
            el('p', {}, ...highlight(snippetAround(entry.messages, query, 160), query)),
            el('div', { className: 'logsave_foot' },
                el('small', { textContent: formatDate(entry.savedAt, { day: 'numeric' }) }),
                entry.category ? el('span', { className: 'logsave_tag', textContent: entry.category }) : null,
                entry.starred ? el('i', { className: 'fa-solid fa-star', title: '즐겨찾기' }) : null,
            ),
        );
        item.dataset.id = entry.id;
        item.classList.toggle('titled', isTitled);
        item.addEventListener('click', () => read(entry.id));
        return item;
    }

    /** 로그 하나만 고쳤을 때는 그 카드만 바꿔, 보던 자리를 잃지 않게 한다. */
    function refreshAfterEdit(id) {
        const previous = category;
        renderChips();
        // 보던 분류의 마지막 로그가 빠지면 필터가 전체로 풀린다.
        if (category !== previous) return renderList();
        const entry = getVisible().find(x => x.id === id);
        const old = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
        // 분류를 바꿔 지금 목록에서 빠지는 경우 등은 다시 그린다.
        if (!entry || !old) return renderList();
        old.replaceWith(createItem(entry, search.value.trim().toLowerCase()));
    }

    async function switchOwner(next) {
        if (selectedId !== null) await pages.back();
        openOwner(next);
    }

    function openOwner(next) {
        owner = next;
        category = null;
        openMonths.clear();
        search.value = '';
        root.classList.toggle('folders', !owner);
        root.classList.remove('searching');
        quote = pickQuote(getOwn());
        hero.replaceChildren(...owner ? [portrait(owner.key, owner.name)] : []);
        renderRail();
        renderHeader();
        renderChips();
        renderList();
        select(null);
        side.scrollTop = 0;
    }

    /** 글을 연다. 이미 읽는 중이면 뒤로 가기가 목록으로 가도록 기록을 쌓지 않고 바꾼다. */
    function read(id) {
        if (selectedId === null) pages.push(id);
        else pages.replace(id);
        select(id);
    }

    function select(id) {
        if (selectedId === null) listScroll = side.scrollTop;
        selectedId = id;
        root.classList.toggle('reading', id !== null);
        renderDetail();
        if (id === null) side.scrollTop = listScroll;
    }

    /** 목록에 보이던 순서대로 앞뒤 글로 넘어간다. */
    function createPager(entry) {
        const visible = getVisible();
        const index = visible.findIndex(x => x.id === entry.id);
        const link = (target, label, className) => {
            if (!target) return el('span');
            const button = el('button', { type: 'button', className }, el('small', { textContent: label }), el('span', { textContent: isAutoTitled(target) ? getAutoTitle(target.messages) : target.title }));
            button.addEventListener('click', () => read(target.id));
            return button;
        };
        return el('nav', { className: 'logsave_pager' },
            link(index > 0 ? visible[index - 1] : null, '← 최근 글', 'logsave_newer'),
            link(index >= 0 ? visible[index + 1] : null, '지난 글 →', 'logsave_older'),
        );
    }

    function renderDetail() {
        const entry = entries.find(x => x.id === selectedId);
        if (!entry) return detail.replaceChildren();

        const field = (key, tag, label) => {
            const autoTitle = getAutoTitle(entry.messages);
            const input = el(tag, { className: `logsave_input logsave_${key}`, value: entry[key], placeholder: label, title: label });
            if (key === 'title' && isAutoTitled(entry)) input.value = '';
            if (tag === 'textarea') {
                input.rows = 1;
                input.addEventListener('input', () => growToFit(input));
            }
            if (key === 'title') {
                input.addEventListener('keydown', (event) => {
                    if (event.key !== 'Enter' || event.isComposing) return;
                    event.preventDefault();
                    input.blur();
                });
            }
            input.addEventListener('change', () => guard(async () => {
                input.value = input.value.trim();
                const value = key === 'title' ? input.value.replace(/\s+/g, ' ') || autoTitle : input.value;
                entries = await updateEntry(entry.id, { [key]: value });
                refreshAfterEdit(entry.id);
            }));
            return input;
        };

        const messages = entry.messages.map((message, i) => {
            const text = el('div', { className: 'mes_text' });
            // 모습을 보관하기 전(1.6.0 이하)에 저장한 로그는 지금의 정규식으로 그린다.
            text.innerHTML = getSavedLook(entry, i) ?? renderMessage(message);
            renderEmbeds(text);
            // 캐릭터 혼자 말한 로그에서는 이름이 이미 위에 나와 있다.
            const needsName = entry.messages.length > 1 || message.name !== getOwnerName(entry);
            const block = el('div', { className: 'logsave_message' }, needsName ? el('b', { textContent: message.name }) : null, text);
            block.classList.toggle('user', Boolean(message.is_user));
            return block;
        });

        const title = field('title', 'textarea', '제목 붙이기');
        const memo = field('memo', 'textarea', '메모 남기기');
        const page = el('article', { className: 'logsave_page' },
            el('div', { className: 'logsave_meta' },
                avatar(entry.ownerKey, getOwnerName(entry)),
                el('small', { textContent: formatDate(entry.savedAt, { year: 'numeric', month: 'long', day: 'numeric' }) }),
                field('category', 'input', '+ 분류'),
                entry.notionUrl ? el('a', { href: entry.notionUrl, target: '_blank', rel: 'noopener', textContent: '노션에서 열기' }) : null,
            ),
            title,
            memo,
            ...messages,
            createPager(entry),
        );
        const resize = (step) => {
            const fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, getSettings().fontSize + step));
            page.style.setProperty('--logsave-font-size', `${fontSize}px`);
            if (step) saveSettings({ fontSize });
        };
        resize(0);

        const back = iconButton('fa-arrow-left', '목록', () => pages.back());
        back.classList.add('logsave_back');
        const star = iconButton('fa-star', '즐겨찾기', async () => {
            const starred = !current().starred;
            entries = await updateEntry(entry.id, { starred });
            star.setAttribute('aria-pressed', String(starred));
            refreshAfterEdit(entry.id);
        });
        star.classList.add('logsave_star');
        star.setAttribute('aria-pressed', String(Boolean(entry.starred)));
        const smaller = iconButton('fa-minus', '글자 작게', () => resize(-1));
        const larger = iconButton('fa-plus', '글자 크게', () => resize(1));
        const current = () => entries.find(x => x.id === entry.id) ?? entry;

        detail.replaceChildren(
            el('div', { className: 'logsave_tools' }, back,
                el('div', { className: 'logsave_font' }, smaller, el('span', { textContent: '가' }), larger),
                star,
                iconButton('fa-copy', '복사', () => copyText(current().messages.map(x => x.mes).join('\n\n'))),
                moreMenu('로그 메뉴',
                    iconButton('fa-file-arrow-down', '내보내기', () => downloadMarkdown([current()], current().title)),
                    iconButton('fa-paper-plane', '노션', async () => {
                        if (!await ensureNotion()) return;
                        if (current().notionUrl && !await Popup.show.confirm('노션에 다시 보내기', '이미 보낸 로그입니다. 새 페이지로 한 번 더 만들까요?')) return;
                        entries = await sendToNotion(current());
                        toastr.success('노션으로 보냈습니다');
                        if (selectedId === entry.id) renderDetail();
                    }),
                    iconButton('fa-camera', '모습 다시 저장', async () => {
                        if (getOwner().key !== entry.ownerKey) throw new Error('이 캐릭터의 채팅을 연 뒤에 다시 눌러 주세요. 그래야 상태창 정규식이 적용됩니다');
                        entries = await updateEntry(entry.id, { looks: current().messages.map(x => renderMessage(x)) });
                        toastr.success('지금 정규식으로 보이는 모습을 저장했습니다');
                        if (selectedId === entry.id) renderDetail();
                    }),
                    iconButton('fa-reply', '채팅에 넣기', () => restoreEntry(current())),
                    iconButton('fa-trash-can', '삭제', async () => {
                        if (!await Popup.show.confirm('아카이브에서 삭제', '되돌릴 수 없습니다. 삭제할까요?')) return;
                        entries = await removeEntry(entry.id);
                        if (quote?.entry.id === entry.id) quote = null;
                        renderRail();
                        renderHeader();
                        renderChips();
                        renderList();
                        await pages.back();
                    }),
                ),
            ),
            el('div', { className: 'logsave_scroll' }, page),
        );
        growToFit(title);
        growToFit(memo);
    }

    // 한 글자마다가 아니라 입력이 잠깐 멈췄을 때 찾는다.
    let searchTimer = 0;
    search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            renderList();
            scrollToList();
        }, 150);
    });
    side.addEventListener('scroll', () => {
        renderVisibleRest();
        // 위에 붙었을 때만 바탕을 깔아, 평소에는 그림을 가리지 않는다.
        filters.classList.toggle('stuck', side.scrollTop >= header.offsetHeight && side.scrollTop > 0);
        // 그림은 목록을 내리면 자연스럽게 물러난다.
        hero.style.opacity = String(Math.max(0, 1 - side.scrollTop / 180));
        hero.style.transform = `translateY(${-side.scrollTop * 0.4}px)`;
    }, { passive: true });
    // 메뉴 바깥을 누르면 열린 메뉴를 닫는다.
    root.addEventListener('click', (event) => {
        for (const menu of root.querySelectorAll('.logsave_more[open]')) {
            if (!menu.contains(event.target)) menu.open = false;
        }
    });
    root.classList.toggle('logsave_dark', getSettings().dark);
    const pages = trackPages((id) => {
        // 위에 떠 있는 확인 창은 뒤로 가기로 함께 닫는다.
        for (const dialog of [...document.querySelectorAll('dialog[open]')].reverse()) {
            if (dialog.contains(root)) break;
            dialog.querySelector('.popup-button-cancel')?.click();
        }
        if (id === undefined) return popup.okButton.click();
        select(entries.some(x => x.id === id) ? id : null);
    });
    openOwner(owner);
    const shown = popup.show();
    // 팝업이 첫 버튼에 초점을 주면 집 아이콘이 선택된 것처럼 보인다.
    root.tabIndex = -1;
    root.focus({ preventScroll: true });
    matchStatusBar();
    root.querySelectorAll('.logsave_page textarea').forEach(growToFit);
    await shown;
    pages.stop();
    restoreStatusBar();
}

// ---------------------------------------------------------------- 퀵 리플라이용 명령어

function registerCommands() {
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument, ARGUMENT_TYPE } = getContext();
    const named = (name, description, type = ARGUMENT_TYPE.STRING, defaultValue = undefined) =>
        SlashCommandNamedArgument.fromProps({ name, description, typeList: [type], defaultValue });
    const labels = () => [named('title', '제목 (비우면 본문 앞부분)'), named('category', '분류')];

    /** 실패하면 예외를 던져, 퀵 리플라이의 뒤 명령이 저장된 줄 알고 이어지지 않게 한다. */
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'logsave',
        callback: async (args) => {
            const { chat } = getContext();
            const count = Number(args.count ?? 1);
            if (!Number.isInteger(count) || count < 1 || count > chat.length) throw new Error('/logsave: count 값이 올바르지 않습니다');
            const ids = Array.from({ length: count }, (_, i) => chat.length - count + i);
            const removal = String(args.keep ?? 'false') === 'true' ? 'none' : 'message';
            const entry = await archiveMessages(ids, { title: args.title, category: args.category, removal });
            toastr.success(entry.title, '아카이브에 저장했습니다');
            return entry.id;
        },
        returns: '저장한 항목의 ID',
        namedArgumentList: [
            ...labels(),
            named('count', '마지막에서부터 저장할 메시지 수', ARGUMENT_TYPE.NUMBER, '1'),
            named('keep', 'true면 채팅에도 남겨 둔다', ARGUMENT_TYPE.BOOLEAN, 'false'),
        ],
        helpString: '채팅의 마지막 메시지를 로그 아카이브로 옮깁니다.',
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'logsave-text',
        callback: async (args, value) => {
            const text = String(value ?? '').trim();
            if (!text) throw new Error('/logsave-text: 저장할 내용이 비어 있습니다');
            const message = { name: getContext().name2, is_user: false, is_system: false, mes: text, send_date: new Date().toISOString(), extra: {} };
            const entry = createEntry([message], [renderMessage(message)], args);
            await storeEntry(entry);
            toastr.success(entry.title, '아카이브에 저장했습니다');
            return entry.id;
        },
        returns: '저장한 항목의 ID',
        namedArgumentList: labels(),
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: '저장할 글', typeList: [ARGUMENT_TYPE.STRING], isRequired: true })],
        helpString: '글을 채팅에 넣지 않고 바로 로그 아카이브에 저장합니다. 예: <code>/gen 현대 AU로 써 줘 | /logsave-text category="현대 AU" {{pipe}}</code>',
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'logsave-open',
        callback: async () => {
            await openArchive();
            return '';
        },
        helpString: '로그 아카이브를 엽니다.',
    }));
}

// ---------------------------------------------------------------- 시작

function addButtons() {
    // 템플릿에 넣으면 앞으로 그려질 모든 메시지에 버튼이 생긴다.
    $('#message_template .extraMesButtons, #chat .extraMesButtons').append(
        '<div class="mes_button logsave_button fa-solid fa-box-archive" title="골라서 아카이브에 저장"></div>'
        + '<div class="mes_button logsave_move fa-solid fa-file-import" title="아카이브로 바로 옮기기"></div>',
    );
    $(document).on('click', '.logsave_button', function () {
        guard(() => openSaveDialog(Number($(this).closest('.mes').attr('mesid'))));
    });

    $(document).on('click', '.logsave_move', function () {
        guard(() => moveMessage(Number($(this).closest('.mes').attr('mesid'))));
    });

    const item = el('div', { id: 'logsave_open', className: 'list-group-item flex-container flexGap5 interactable', tabIndex: 0 },
        el('div', { className: 'fa-solid fa-box-archive extensionsMenuExtensionButton' }),
        el('span', { textContent: '로그 아카이브' }),
    );
    item.addEventListener('click', () => guard(openArchive));
    $('#extensionsMenu').append(item);
}

jQuery(() => {
    addButtons();
    registerCommands();
    // 캐릭터 이름을 바꾸면 카드 파일명도 바뀌므로, 보관한 글이 따라가게 한다.
    const { eventSource, eventTypes } = getContext();
    eventSource.on(eventTypes.CHARACTER_RENAMED, (oldAvatar, newAvatar) =>
        guard(() => {
            notion.moveFolder(`char:${oldAvatar}`, `char:${newAvatar}`);
            return moveOwner(`char:${oldAvatar}`, `char:${newAvatar}`);
        }));
});
