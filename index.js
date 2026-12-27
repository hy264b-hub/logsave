import { addEntry, loadEntries, moveOwner, removeEntry, updateEntry } from './storage.js';

const getContext = () => SillyTavern.getContext();

/** 저장 창에서 함께 고를 수 있는 앞쪽 메시지 수 */
const PREVIOUS_LIMIT = 9;
const NO_CATEGORY = '미분류';
const EMPTY_TEXT = '아직 비어 있습니다. 메시지의 ⋯ 메뉴에서 상자 아이콘을 눌러 저장하세요.';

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
    const button = el('div', { className: 'menu_button menu_button_icon interactable', tabIndex: 0, title: label },
        el('i', { className: `fa-solid ${icon}` }),
        el('span', { textContent: label }),
    );
    button.addEventListener('click', () => guard(onClick));
    return button;
}

async function guard(action) {
    try {
        return await action();
    } catch (error) {
        console.error('[Logsave]', error);
        toastr.error(error.message, 'IF 보관함');
    }
}

function snippet(text, length) {
    const flat = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/[*_#`~>]/g, '').replace(/\s+/g, ' ').trim();
    return flat.length > length ? `${flat.slice(0, length)}…` : flat;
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

function createEntry(messages, { title, category }) {
    const owner = getOwner();
    const { uuidv4, getCurrentChatId } = getContext();
    return {
        id: uuidv4(),
        title: title?.trim() || snippet(messages.at(-1).mes, 30) || '제목 없음',
        category: category?.trim() || '',
        memo: '',
        savedAt: Date.now(),
        ownerKey: owner.key,
        ownerName: owner.name,
        chatId: getCurrentChatId() ?? '',
        messages,
    };
}

// ---------------------------------------------------------------- 채팅에서 옮기기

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

    const entry = createEntry(copies, { title, category });
    await addEntry(entry);

    if (removal === 'none') return entry;

    // 저장이 끝난 것을 확인한 다음에만 지운다. 그 사이 채팅이 바뀌었으면 건드리지 않는다.
    const isUnchanged = () => getContext().getCurrentChatId() === chatId
        && sorted.every((id, i) => getContext().chat[id] === originals[i]);
    if (!isUnchanged() || (removal === 'swipe' && originals.at(-1).swipe_id !== swipeIndex)) {
        toastr.warning('저장은 했지만, 그 사이 채팅이 바뀌어 원본은 지우지 않았습니다.', 'IF 보관함');
        return entry;
    }

    if (removal === 'swipe') {
        await context.deleteMessage(sorted.at(-1), swipeIndex);
    } else {
        // 뒤에서부터 지워야 앞쪽 번호가 밀리지 않는다.
        for (const id of [...sorted].reverse()) {
            await context.deleteMessage(id);
        }
        if (originals.some(message => getContext().chat.includes(message))) {
            toastr.warning('저장은 했지만, 화면에 없는 메시지는 지우지 못했습니다.', 'IF 보관함');
        }
    }
    await getContext().saveChat();
    return entry;
}

async function openSaveDialog(messageId) {
    const context = getContext();
    const { chat, Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const target = chat[messageId];
    if (!target) return;

    const entries = await loadEntries();
    const categories = [...new Set(entries.map(x => x.category).filter(Boolean))];
    const swipeCount = target.swipes?.length ?? 0;

    const title = el('input', { type: 'text', className: 'text_pole', id: 'logsave_title', value: snippet(target.mes, 30) });
    const category = el('input', { type: 'text', className: 'text_pole', id: 'logsave_category', value: lastCategory, placeholder: '예: 현대 AU, 과거 IF' });
    const datalist = el('datalist', { id: 'logsave_categories' }, ...categories.map(value => el('option', { value })));
    category.setAttribute('list', datalist.id);

    const removal = el('select', { className: 'text_pole', id: 'logsave_removal' },
        el('option', { value: 'message', textContent: '채팅에서 지우기 (옮기기)' }),
        swipeCount > 1 ? el('option', { value: 'swipe', textContent: '지금 보이는 스와이프만 지우기' }) : null,
        el('option', { value: 'none', textContent: '채팅에 남겨 두기 (복사)' }),
    );
    // 다른 스와이프에 원래 답변이 있을 수 있으므로, 기본값은 덜 지우는 쪽으로 둔다.
    if (swipeCount > 1) removal.value = 'swipe';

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

    const syncBoxes = () => {
        const swipeOnly = removal.value === 'swipe';
        for (const box of boxes) {
            const isTarget = Number(box.dataset.id) === messageId;
            if (!isTarget && swipeOnly) box.checked = false;
            box.disabled = isTarget || swipeOnly;
        }
    };
    removal.addEventListener('change', syncBoxes);
    syncBoxes();

    const content = el('div', { className: 'logsave_dialog' },
        el('h3', { textContent: 'IF 보관함에 저장' }),
        el('label', { htmlFor: title.id, textContent: '제목' }), title,
        el('label', { htmlFor: category.id, textContent: '분류' }), category, datalist,
        el('label', { htmlFor: removal.id, textContent: '원본 메시지' }), removal,
        el('div', { textContent: '함께 저장할 앞 메시지' }), list,
    );

    const popup = new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton: '저장', cancelButton: '취소', leftAlign: true });
    const shown = popup.show();
    list.scrollTop = list.scrollHeight;
    if (await shown !== POPUP_RESULT.AFFIRMATIVE) return;

    // 창이 열려 있는 동안 채팅이 바뀌었다면 번호가 다른 메시지를 가리킬 수 있다.
    if (getContext().chat[messageId] !== target) throw new Error('채팅이 바뀌어 저장을 취소했습니다. 다시 시도해 주세요');

    lastCategory = category.value.trim();
    const ids = boxes.filter(box => box.checked).map(box => Number(box.dataset.id));
    const entry = await archiveMessages(ids, { title: title.value, category: category.value, removal: removal.value });
    toastr.success(entry.title, '보관함에 저장했습니다');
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
        '지금 열린 채팅의 맨 끝에 추가합니다. 보관함에도 그대로 남습니다.',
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

// ---------------------------------------------------------------- 보관함 창

async function openArchive() {
    const context = getContext();
    const { Popup, POPUP_TYPE } = context;
    let entries = await loadEntries();
    let selectedId = null;

    /** 지금 보고 있는 캐릭터. null이면 캐릭터 목록을 보여 준다. */
    let owner = getOwner();
    if (owner.key === 'none') owner = null;

    const heading = el('h3');
    const category = el('select', { className: 'text_pole' });
    const search = el('input', { type: 'search', className: 'text_pole', placeholder: '제목, 내용, 메모 검색' });
    const list = el('div', { className: 'logsave_list' });
    const detail = el('div', { className: 'logsave_detail' });
    const root = el('div', { className: 'logsave_archive' });

    function fillSelect(select, options, fallback) {
        // 아직 비어 있는 select의 값도 ''이라서, '미분류'를 고른 것과 구분해야 한다.
        const previous = select.options.length ? select.value : null;
        select.replaceChildren(...options.map(([value, textContent]) => el('option', { value, textContent })));
        select.value = options.some(([value]) => value === previous) ? previous : fallback;
    }

    function refreshFilters() {
        const own = entries.filter(x => x.ownerKey === owner?.key);
        const categories = [...new Set(own.map(x => x.category))].sort();
        fillSelect(category, [['*', '모든 분류'], ...categories.map(x => [x, x || NO_CATEGORY])], '*');
    }

    function openOwner(next) {
        owner = next;
        search.value = '';
        category.replaceChildren();
        heading.textContent = owner ? `IF 보관함 · ${owner.name}` : 'IF 보관함';
        root.classList.toggle('folders', !owner);
        refreshFilters();
        select(null);
    }

    function renderFolders() {
        const folders = new Map();
        for (const entry of entries) {
            const folder = folders.get(entry.ownerKey) ?? { key: entry.ownerKey, name: getOwnerName(entry), count: 0 };
            folder.count++;
            folders.set(entry.ownerKey, folder);
        }
        const sorted = [...folders.values()].sort((a, b) => a.name.localeCompare(b.name));
        list.replaceChildren(...sorted.map(folder => {
            const item = el('div', { className: 'logsave_item interactable', tabIndex: 0 },
                el('b', { textContent: folder.name }),
                el('small', { textContent: `${folder.count}개` }),
            );
            item.addEventListener('click', () => openOwner(folder));
            return item;
        }));
        if (!sorted.length) list.append(el('div', { className: 'logsave_empty', textContent: EMPTY_TEXT }));
    }

    function getVisible() {
        const query = search.value.trim().toLowerCase();
        return entries.filter(x => x.ownerKey === owner?.key
            && (category.value === '*' || x.category === category.value)
            && (!query || [x.title, x.memo, ...x.messages.map(m => m.mes)].some(text => String(text ?? '').toLowerCase().includes(query))));
    }

    function renderList() {
        if (!owner) return renderFolders();
        const visible = getVisible();
        list.replaceChildren(...visible.map(entry => {
            const item = el('div', { className: 'logsave_item interactable', tabIndex: 0 },
                el('b', { textContent: entry.title }),
                el('small', { textContent: [entry.category || NO_CATEGORY, new Date(entry.savedAt).toLocaleDateString()].join(' · ') }),
                el('span', { textContent: snippet(entry.messages.at(-1).mes, 80) }),
            );
            item.classList.toggle('selected', entry.id === selectedId);
            item.addEventListener('click', () => select(entry.id));
            return item;
        }));
        if (!visible.length) {
            list.append(el('div', { className: 'logsave_empty', textContent: entries.some(x => x.ownerKey === owner.key) ? '조건에 맞는 항목이 없습니다.' : EMPTY_TEXT }));
        }
    }

    function select(id) {
        selectedId = id;
        root.classList.toggle('reading', id !== null);
        renderList();
        renderDetail();
    }

    function renderDetail() {
        const entry = entries.find(x => x.id === selectedId);
        if (!entry) {
            detail.replaceChildren(el('div', { className: 'logsave_empty', textContent: '왼쪽에서 읽을 항목을 고르세요.' }));
            return;
        }

        const field = (key, tag, label) => {
            const input = el(tag, { className: 'text_pole', value: entry[key], placeholder: label, title: label });
            input.addEventListener('change', () => guard(async () => {
                const value = key === 'title' ? input.value.trim() || '제목 없음' : input.value.trim();
                input.value = value;
                entries = await updateEntry(entry.id, { [key]: value });
                refreshFilters();
                renderList();
            }));
            return input;
        };

        const messages = entry.messages.map(message => {
            const text = el('div', { className: 'mes_text' });
            // 실리태번의 메시지 렌더러를 쓰므로 마크다운과 정규식 스크립트, HTML 정화가 똑같이 적용된다.
            text.innerHTML = context.messageFormatting(message.extra?.display_text ?? message.mes, message.name, false, Boolean(message.is_user), -1);
            return el('div', { className: 'logsave_message' }, el('b', { textContent: message.name }), text);
        });

        const back = iconButton('fa-arrow-left', '목록', () => select(null));
        back.classList.add('logsave_back');
        const current = () => entries.find(x => x.id === entry.id) ?? entry;
        detail.replaceChildren(
            el('div', { className: 'logsave_actions' },
                back,
                iconButton('fa-copy', '복사', () => copyText(current().messages.map(x => x.mes).join('\n\n'))),
                iconButton('fa-file-arrow-down', '내보내기', () => downloadMarkdown([current()], current().title)),
                iconButton('fa-reply', '채팅에 넣기', () => restoreEntry(current())),
                iconButton('fa-trash-can', '삭제', async () => {
                    if (!await Popup.show.confirm('보관함에서 삭제', '되돌릴 수 없습니다. 삭제할까요?')) return;
                    entries = await removeEntry(entry.id);
                    refreshFilters();
                    select(null);
                }),
            ),
            field('title', 'input', '제목'),
            field('category', 'input', '분류'),
            field('memo', 'textarea', '메모'),
            ...messages,
        );
        detail.scrollTop = 0;
    }

    for (const control of [category, search]) {
        control.addEventListener('input', renderList);
    }

    root.append(
        heading,
        el('div', { className: 'logsave_filters' },
            iconButton('fa-users', '캐릭터 목록', () => openOwner(null)),
            category, search,
            iconButton('fa-file-export', '목록 전체 내보내기', () => {
                const visible = getVisible();
                if (!visible.length) throw new Error('내보낼 항목이 없습니다');
                downloadMarkdown(visible, `IF 보관함 - ${owner.name}`);
            }),
        ),
        el('div', { className: 'logsave_panes' }, list, detail),
    );
    openOwner(owner);

    await new Popup(root, POPUP_TYPE.TEXT, '', { okButton: '닫기', wide: true, large: true, leftAlign: true }).show();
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
            toastr.success(entry.title, '보관함에 저장했습니다');
            return entry.id;
        },
        returns: '저장한 항목의 ID',
        namedArgumentList: [
            ...labels(),
            named('count', '마지막에서부터 저장할 메시지 수', ARGUMENT_TYPE.NUMBER, '1'),
            named('keep', 'true면 채팅에도 남겨 둔다', ARGUMENT_TYPE.BOOLEAN, 'false'),
        ],
        helpString: '채팅의 마지막 메시지를 IF 보관함으로 옮깁니다.',
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'logsave-text',
        callback: async (args, value) => {
            const text = String(value ?? '').trim();
            if (!text) throw new Error('/logsave-text: 저장할 내용이 비어 있습니다');
            const message = { name: getContext().name2, is_user: false, is_system: false, mes: text, send_date: new Date().toISOString(), extra: {} };
            const entry = createEntry([message], args);
            await addEntry(entry);
            toastr.success(entry.title, '보관함에 저장했습니다');
            return entry.id;
        },
        returns: '저장한 항목의 ID',
        namedArgumentList: labels(),
        unnamedArgumentList: [SlashCommandArgument.fromProps({ description: '저장할 글', typeList: [ARGUMENT_TYPE.STRING], isRequired: true })],
        helpString: '글을 채팅에 넣지 않고 바로 IF 보관함에 저장합니다. 예: <code>/gen 현대 AU로 써 줘 | /logsave-text category="현대 AU" {{pipe}}</code>',
    }));

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'logsave-open',
        callback: async () => {
            await openArchive();
            return '';
        },
        helpString: 'IF 보관함을 엽니다.',
    }));
}

// ---------------------------------------------------------------- 시작

function addButtons() {
    // 템플릿에 넣으면 앞으로 그려질 모든 메시지에 버튼이 생긴다.
    $('#message_template .extraMesButtons, #chat .extraMesButtons').append(
        '<div class="mes_button logsave_button fa-solid fa-box-archive" title="IF 보관함에 저장"></div>',
    );
    $(document).on('click', '.logsave_button', function () {
        guard(() => openSaveDialog(Number($(this).closest('.mes').attr('mesid'))));
    });

    const item = el('div', { id: 'logsave_open', className: 'list-group-item flex-container flexGap5 interactable', tabIndex: 0 },
        el('div', { className: 'fa-solid fa-box-archive extensionsMenuExtensionButton' }),
        el('span', { textContent: 'IF 보관함' }),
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
        guard(() => moveOwner(`char:${oldAvatar}`, `char:${newAvatar}`)));
});
