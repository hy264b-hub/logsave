/**
 * 상태창처럼 코드 블록에 담긴 HTML 문서를 화면으로 그린다.
 * 채팅에서는 다른 확장이 해 주는 일이지만, 그 확장들은 채팅 안의 메시지만 다룬다.
 *
 * 문서는 격리된 iframe에서 실행한다. allow-same-origin을 주지 않으므로 버튼 같은 동작은 되지만
 * 실리태번의 설정, 채팅, 로그인 정보에는 손댈 수 없다.
 */

const MAX_HEIGHT = 20000;
const HTML_DOCUMENT = /<!doctype html|<html[\s>]|<head>|<body[\s>]/i;

/** 문서 안에서 내용의 높이를 재어 알려 주는 코드 */
const REPORTER = `<script>(() => {
    let last = 0;
    const report = () => {
        const height = Math.ceil(Math.max(document.documentElement.offsetHeight, document.body?.scrollHeight ?? 0));
        if (height !== last) parent.postMessage({ logsaveHeight: last = height }, '*');
    };
    addEventListener('load', report);
    addEventListener('DOMContentLoaded', () => {
        const observer = new ResizeObserver(report);
        observer.observe(document.documentElement);
        observer.observe(document.body);
        report();
    });
})();</script>`;

/** 격리된 문서는 실리태번의 파일을 직접 읽을 수 없어, 내용을 통째로 넣어 준다. */
let jqueryTag = null;
function loadJquery() {
    jqueryTag ??= fetch('/lib/jquery-3.5.1.min.js')
        .then(response => response.ok ? response.text() : Promise.reject(new Error(`jQuery ${response.status}`)))
        .then(code => `<script src="data:text/javascript;charset=utf-8,${encodeURIComponent(code).replaceAll("'", '%27')}"></script>`)
        .catch(error => {
            console.warn('[Logsave]', error);
            jqueryTag = null;
            return '';
        });
    return jqueryTag;
}

async function toSource(html) {
    // iframe의 vh는 iframe 자신의 높이라서, 내용에 맞춰 늘리면 끝없이 커진다. 실제 화면 높이로 바꿔 둔다.
    const fixed = html.replace(/(\d*\.?\d+)[dsl]?vh\b/gi, (_, value) => `${Math.round(value * window.innerHeight / 100)}px`);
    // jQuery를 쓰는 상태창이 많다.
    const jquery = /\$\(|jQuery/.test(html) ? await loadJquery() : '';
    // head 안이나 문서 맨 앞에 넣는다. doctype보다 앞에 두어도 srcdoc 문서는 표준 모드로 해석된다.
    const head = '<style>html, body { background: transparent; overflow-x: hidden; }</style>' + jquery + REPORTER;
    return /<head[^>]*>/i.test(fixed) ? fixed.replace(/<head[^>]*>/i, tag => tag + head) : head + fixed;
}

/** `container` 안의 HTML 코드 블록을 화면으로 바꾼다. */
export function renderEmbeds(container) {
    for (const code of container.querySelectorAll('pre code')) {
        const html = code.textContent;
        if (!HTML_DOCUMENT.test(html)) continue;
        const frame = document.createElement('iframe');
        frame.className = 'logsave_embed';
        frame.title = '상태창';
        frame.setAttribute('sandbox', 'allow-scripts');
        code.closest('pre').replaceWith(frame);
        toSource(html).then(source => frame.srcdoc = source);
    }
}

window.addEventListener('message', (event) => {
    const height = Number(event.data?.logsaveHeight);
    if (!(height > 0)) return;
    for (const frame of document.querySelectorAll('.logsave_embed')) {
        if (frame.contentWindow === event.source) frame.style.height = `${Math.min(height, MAX_HEIGHT)}px`;
    }
});
