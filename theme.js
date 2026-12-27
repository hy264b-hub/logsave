/** 캐릭터 그림과 대사로 화면의 분위기를 만든다. */

export const getImageUrl = (ownerKey) =>
    ownerKey?.startsWith('char:') ? `/characters/${encodeURIComponent(ownerKey.slice('char:'.length))}` : '';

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
