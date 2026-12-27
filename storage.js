/**
 * 아카이브 저장소. 로그는 저장한 달마다 `user/files/logsave-2026-12.json` 같은 파일에 나뉘어 들어간다.
 * 하나를 저장할 때 그 달의 파일만 다시 쓰므로, 로그가 쌓여도 느려지지 않는다.
 * 채팅 파일이나 settings.json과 분리되어 있어 프롬프트에 섞이지 않고, 채팅방을 지워도 남는다.
 */

/** 월별로 나누기 전에 쓰던 파일. 옮기지 않고 그대로 읽고 고친다. */
const LEGACY_FILE = 'logsave-archive.json';
const FIRST_YEAR = 2026;
const LAST_YEAR = 2045;
const ALL_FILES = [LEGACY_FILE];
for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) {
    for (let month = 1; month <= 12; month++) ALL_FILES.push(getMonthFile(year, month));
}

/** @type {Map<string, object[]>} 파일마다 마지막으로 읽거나 쓴 내용 */
const loaded = new Map();

/** 쓰기 작업을 한 줄로 세워, 동시에 저장해도 서로 덮어쓰지 않게 한다. */
let queue = Promise.resolve();

const getUrl = (file) => `/user/files/${file}`;

function getMonthFile(year, month) {
    return `logsave-${year}-${String(month).padStart(2, '0')}.json`;
}

/** 기기의 시계가 크게 틀려도 찾을 수 있는 파일에 넣는다. */
function getFileFor(time) {
    const date = new Date(time);
    const year = Math.min(LAST_YEAR, Math.max(FIRST_YEAR, date.getFullYear()));
    return getMonthFile(year, date.getMonth() + 1);
}

function post(url, body) {
    return fetch(url, { method: 'POST', headers: SillyTavern.getContext().getRequestHeaders(), body: JSON.stringify(body) });
}

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    return btoa(chunks.join(''));
}

/**
 * 파일이 없을 때(404)만 빈 파일로 본다. 그 밖의 실패는 예외로 알려서,
 * 읽지 못한 파일을 빈 내용으로 덮어쓰는 일을 막는다.
 */
async function readFile(file) {
    // no-cache: 바뀌지 않은 파일은 서버에 확인만 하고 다시 내려받지 않는다.
    const response = await fetch(getUrl(file), { cache: 'no-cache' });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error(`아카이브를 읽지 못했습니다 (${response.status}, ${file})`);

    const data = await response.json().catch(() => null);
    if (!Array.isArray(data?.entries)) throw new Error(`아카이브 파일이 손상되었습니다 (${file})`);
    return data.entries;
}

async function writeFile(file, entries) {
    const response = await post('/api/files/upload', { name: file, data: toBase64(JSON.stringify({ version: 1, entries })) });
    if (!response.ok) throw new Error(`아카이브에 저장하지 못했습니다 (${response.status})`);
}

/** 읽어 둔 모든 로그. 최근 것이 앞에 온다. */
const getAll = () => [...loaded.values()].flat().sort((a, b) => b.savedAt - a.savedAt);

export async function loadEntries() {
    // 진행 중인 저장이 끝난 뒤의 내용을 읽는다.
    await queue;
    const response = await post('/api/files/verify', { urls: ALL_FILES.map(getUrl) });
    if (!response.ok) throw new Error(`아카이브를 읽지 못했습니다 (${response.status})`);
    const exists = await response.json();
    const files = ALL_FILES.filter(file => exists[getUrl(file)]);

    const results = await Promise.allSettled(files.map(readFile));
    loaded.clear();
    results.forEach((result, i) => {
        if (result.status === 'fulfilled') return loaded.set(files[i], result.value);
        // 한 달 치가 잘못되어도 나머지는 볼 수 있게 한다.
        console.error('[Logsave]', result.reason);
        toastr.error(result.reason.message, '일부 로그를 불러오지 못했습니다');
    });
    return getAll();
}

/** 서버의 최신 내용을 읽어 `change`를 적용하고 다시 저장한다. */
function mutate(file, change) {
    const task = queue.then(async () => {
        const entries = change(await readFile(file));
        await writeFile(file, entries);
        loaded.set(file, entries);
        return getAll();
    });
    queue = task.catch(() => { });
    return task;
}

async function findFile(id) {
    const find = () => [...loaded].find(([, entries]) => entries.some(x => x.id === id))?.[0];
    const file = find() ?? (await loadEntries(), find());
    if (!file) throw new Error('로그를 찾지 못했습니다. 다른 기기에서 지웠을 수 있습니다');
    return file;
}

export const addEntry = (entry) => mutate(getFileFor(entry.savedAt), entries => [entry, ...entries]);

export const updateEntry = async (id, patch) =>
    mutate(await findFile(id), entries => entries.map(x => x.id === id ? { ...x, ...patch } : x));

export const removeEntry = async (id) =>
    mutate(await findFile(id), entries => entries.filter(x => x.id !== id));

export async function moveOwner(oldKey, newKey) {
    await loadEntries();
    const files = [...loaded].filter(([, entries]) => entries.some(x => x.ownerKey === oldKey)).map(([file]) => file);
    for (const file of files) {
        await mutate(file, entries => entries.map(x => x.ownerKey === oldKey ? { ...x, ownerKey: newKey } : x));
    }
}
