import { TAG_COLORS } from '@libro/shared';
import { convertValue, textOfValue } from './values.js';
// DB-08 CSV (RFC 4180). 첫 줄 = 속성 이름. 내보내기는 UTF-8 BOM + CRLF
/** CSV 텍스트 → 행 배열 (따옴표 안 쉼표·줄바꿈·"" 처리, BOM 제거) */
export function parseCsv(text) {
    const s = text.replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c === '"') {
                if (s[i + 1] === '"') {
                    cell += '"';
                    i++;
                }
                else
                    quoted = false;
            }
            else
                cell += c;
            continue;
        }
        if (c === '"' && cell === '')
            quoted = true;
        else if (c === ',') {
            row.push(cell);
            cell = '';
        }
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && s[i + 1] === '\n')
                i++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        }
        else
            cell += c;
    }
    if (cell !== '' || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}
/** 엑셀 수식 주입 방지: =,+,-,@ 로 시작하면 앞에 ' (OWASP CSV injection) */
const safeCell = (v) => /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
export function formatCsv(rows) {
    const esc = (v) => {
        const x = safeCell(v);
        return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
    };
    return `\uFEFF${rows.map((r) => r.map(esc).join(',')).join('\r\n')}\r\n`;
}
/** 열 타입 추정: 숫자 → 날짜 → 체크박스 → URL → (반복 값이 적으면) 선택 → 텍스트 */
export function guessType(values) {
    const v = values.map((x) => x.trim()).filter(Boolean);
    if (!v.length)
        return 'text';
    if (v.every((x) => /^-?[\d,]+(\.\d+)?%?$/.test(x) || /^₩?-?[\d,]+$/.test(x)))
        return 'number';
    if (v.every((x) => /^\d{4}[-./]\d{1,2}[-./]\d{1,2}/.test(x)))
        return 'date';
    if (v.every((x) => /^(true|false|yes|no|예|아니오|o|x|✓)$/i.test(x)))
        return 'checkbox';
    if (v.every((x) => /^https?:\/\/\S+$/i.test(x)))
        return 'url';
    const distinct = new Set(v);
    if (distinct.size <= Math.max(2, Math.min(20, v.length / 3)) &&
        [...distinct].every((x) => x.length <= 50 && !x.includes(',')))
        return 'select';
    return 'text';
}
/** 선택·다중 선택 열에서 옵션 만들기 */
export function optionsFrom(values, multi) {
    const names = new Set();
    for (const x of values)
        for (const n of multi ? x.split(',') : [x]) {
            const t = n.trim();
            if (t)
                names.add(t.slice(0, 100));
        }
    return [...names].slice(0, 200).map((name, i) => ({
        id: `o${i.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        name,
        color: TAG_COLORS[i % TAG_COLORS.length],
    }));
}
/** CSV 글자 → 셀 값 (변환 규칙은 타입 변경과 같다) */
export function cellFromText(p, text) {
    if (!text.trim())
        return null;
    if (p.type === 'text')
        return text.slice(0, 10_000);
    if (p.type === 'number') {
        const n = Number(text.replace(/[,\s₩%]/g, ''));
        return Number.isFinite(n) ? n : null;
    }
    return convertValue({ type: 'text', config: {} }, p, text, {
        textOf: () => text,
    });
}
export { textOfValue };
//# sourceMappingURL=csv.js.map