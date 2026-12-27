/**
 * 아카이브 저장소. 모든 항목은 서버의 `user/files/logsave-archive.json` 한 파일에 들어간다.
 * 채팅 파일이나 settings.json과 분리되어 있어 프롬프트에 섞이지 않고, 채팅방을 지워도 남는다.
 */

const FILE_NAME = 'logsave-archive.json';
const FILE_URL = `/user/files/${FILE_NAME}`;

const getContext = () => SillyTavern.getContext();

/** 쓰기 작업을 한 줄로 세워, 동시에 저장해도 서로 덮어쓰지 않게 한다. */
let queue = Promise.resolve();

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    return btoa(chunks.join(''));
}

/**
 * 파일이 없을 때(404)만 빈 아카이브로 본다. 그 밖의 실패는 예외로 알려서,
 * 읽지 못한 아카이브를 빈 내용으로 덮어쓰는 일을 막는다.
 */
export async function loadEntries() {
    const response = await fetch(`${FILE_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`아카이브를 읽지 못했습니다 (${response.status})`);

    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error('아카이브 파일을 해석하지 못했습니다');
    }
    if (!Array.isArray(data?.entries)) throw new Error('아카이브 파일 형식이 올바르지 않습니다');
    return data.entries;
}

async function writeEntries(entries) {
    const response = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getContext().getRequestHeaders(),
        body: JSON.stringify({
            name: FILE_NAME,
            data: toBase64(JSON.stringify({ version: 1, entries })),
        }),
    });
    if (!response.ok) throw new Error(`아카이브에 저장하지 못했습니다 (${response.status})`);
}

/** 서버의 최신 내용을 읽어 `change`를 적용하고 다시 저장한다. */
function mutate(change) {
    const task = queue.then(async () => {
        const entries = change(await loadEntries());
        await writeEntries(entries);
        return entries;
    });
    queue = task.catch(() => { });
    return task;
}

export const addEntry = (entry) => mutate(entries => [entry, ...entries]);

export const updateEntry = (id, patch) => mutate(entries => entries.map(x => x.id === id ? { ...x, ...patch } : x));

export const removeEntry = (id) => mutate(entries => entries.filter(x => x.id !== id));

export async function moveOwner(oldKey, newKey) {
    const entries = await loadEntries();
    if (!entries.some(x => x.ownerKey === oldKey)) return;
    await mutate(latest => latest.map(x => x.ownerKey === oldKey ? { ...x, ownerKey: newKey } : x));
}
