import { FILTER_OPERATORS, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../common/errors/domain-error.js';
// DB-05 보기 설정 → SQL (04 §8.7, 05 §4.7). 화이트리스트: 속성 ID는 이 DB의 속성만, 연산자는 타입별 허용표만,
// 값은 모두 파라미터 바인딩. 행 = pages r (kind=row), 값 = db_values 조인 j<n>
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
export function compileView(ctx, config, viewType, viewId) {
    const aliases = new Map();
    const joinParts = [];
    const prop = (id) => {
        const p = ctx.props.get(id.toLowerCase());
        if (!p)
            throw new DomainError('VALIDATION_FAILED', '보기 설정에 없는 속성이 있습니다');
        return p;
    };
    /** 이 속성 값의 db_values 별칭 (처음 쓰면 LEFT JOIN) */
    const alias = (p) => {
        let a = aliases.get(p.id);
        if (!a) {
            a = `j${aliases.size}`;
            aliases.set(p.id, a);
            joinParts.push(sql `LEFT JOIN db_values ${sql.raw(a)} ON ${sql.raw(a)}.row_id = r.id AND ${sql.raw(a)}.property_id = ${p.id}::uuid`);
        }
        return a;
    };
    const col = (p, c) => sql.raw(`${alias(p)}.${c}`);
    /** 정렬·비교용 스칼라 식 */
    const scalar = (p) => {
        switch (p.type) {
            case 'title':
                return sql `r.title`;
            case 'created_time':
                return sql `r.created_at`;
            case 'updated_time':
                return sql `r.updated_at`;
            case 'created_by':
                return sql `r.created_by::text`;
            case 'updated_by':
                return sql `r.updated_by::text`;
            case 'number':
                return col(p, 'v_num');
            case 'date':
                return col(p, 'v_date');
            case 'checkbox':
                return sql `COALESCE(${col(p, 'v_bool')}, false)`;
            case 'select':
            case 'status': {
                const order = (p.config.options ?? []).map((o) => o.id);
                return sql `array_position(${`{${order.map((x) => `"${x.replace(/"/g, '')}"`).join(',')}}`}::text[], ${col(p, 'v_ids')}[1])`;
            }
            case 'multi_select':
            case 'person':
                return sql `${col(p, 'v_text')}`;
            default:
                return sql `lower(${col(p, 'v_text')})`;
        }
    };
    const isDateType = (p) => p.type === 'date' || p.type === 'created_time' || p.type === 'updated_time';
    const dayOf = (p) => sql `(${scalar(p)} AT TIME ZONE ${ctx.timezone})::date`;
    const today = sql `(now() AT TIME ZONE ${ctx.timezone})::date`;
    const str = (c) => {
        if (typeof c.value !== 'string' && typeof c.value !== 'number')
            throw new DomainError('VALIDATION_FAILED', '필터 값이 필요합니다');
        return String(c.value);
    };
    const condition = (c) => {
        const p = prop(c.propertyId);
        if (!FILTER_OPERATORS[p.type].includes(c.operator))
            throw new DomainError('VALIDATION_FAILED', `'${p.name}'에 쓸 수 없는 조건입니다`);
        const op = c.operator;
        // 사람 (person 배열 / created_by·updated_by 단일)
        if (p.type === 'person' || p.type === 'created_by' || p.type === 'updated_by') {
            const single = p.type !== 'person';
            const has = (id) => single
                ? sql `${scalar(p)} = ${id}`
                : sql `COALESCE(${col(p, 'v_ids')} @> ARRAY[${id}]::text[], false)`;
            const empty = single
                ? sql `${scalar(p)} IS NULL`
                : sql `(${col(p, 'v_ids')} IS NULL OR cardinality(${col(p, 'v_ids')}) = 0)`;
            switch (op) {
                case 'contains':
                    return has(sql `${str(c).toLowerCase()}`);
                case 'not_contains':
                    return sql `NOT ${has(sql `${str(c).toLowerCase()}`)}`;
                case 'is_me':
                    return has(sql `${ctx.userId}`);
                case 'is_not_me':
                    return sql `NOT ${has(sql `${ctx.userId}`)}`;
                case 'is_empty':
                    return empty;
                default:
                    return sql `NOT ${empty}`;
            }
        }
        if (p.type === 'multi_select') {
            const has = sql `COALESCE(${col(p, 'v_ids')} @> ARRAY[${op === 'contains' || op === 'not_contains' ? str(c) : ''}]::text[], false)`;
            const empty = sql `(${col(p, 'v_ids')} IS NULL OR cardinality(${col(p, 'v_ids')}) = 0)`;
            if (op === 'contains')
                return has;
            if (op === 'not_contains')
                return sql `NOT ${has}`;
            return op === 'is_empty' ? empty : sql `NOT ${empty}`;
        }
        if (p.type === 'select' || p.type === 'status') {
            const id = sql `${col(p, 'v_ids')}[1]`;
            if (op === 'equals')
                return sql `${id} = ${str(c)}`;
            if (op === 'not_equals')
                return sql `${id} IS DISTINCT FROM ${str(c)}`;
            return op === 'is_empty' ? sql `${id} IS NULL` : sql `${id} IS NOT NULL`;
        }
        if (p.type === 'checkbox') {
            if (typeof c.value !== 'boolean')
                throw new DomainError('VALIDATION_FAILED', '체크박스 필터 값은 true/false');
            return sql `${scalar(p)} = ${c.value}`;
        }
        if (p.type === 'number') {
            const x = col(p, 'v_num');
            if (op === 'is_empty')
                return sql `${x} IS NULL`;
            if (op === 'is_not_empty')
                return sql `${x} IS NOT NULL`;
            if (typeof c.value !== 'number')
                throw new DomainError('VALIDATION_FAILED', '숫자 필터 값이 필요합니다');
            const v = c.value;
            const map = {
                equals: sql `=`,
                not_equals: sql `<>`,
                gt: sql `>`,
                gte: sql `>=`,
                lt: sql `<`,
                lte: sql `<=`,
            };
            if (op === 'not_equals')
                return sql `(${x} IS NULL OR ${x} <> ${v})`;
            return sql `${x} ${map[op]} ${v}`;
        }
        if (isDateType(p)) {
            const d = dayOf(p);
            if (op === 'is_empty')
                return sql `${scalar(p)} IS NULL`;
            if (op === 'is_not_empty')
                return sql `${scalar(p)} IS NOT NULL`;
            if (op === 'this_week')
                return sql `${d} >= date_trunc('week', ${today})::date AND ${d} < date_trunc('week', ${today})::date + 7`;
            if (op === 'past_week')
                return sql `${d} >= ${today} - 7 AND ${d} <= ${today}`;
            if (op === 'next_week')
                return sql `${d} >= ${today} AND ${d} <= ${today} + 7`;
            const v = str(c);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(v))
                throw new DomainError('VALIDATION_FAILED', '날짜 필터 값은 YYYY-MM-DD');
            const map = {
                equals: sql `=`,
                before: sql `<`,
                after: sql `>`,
                on_or_before: sql `<=`,
                on_or_after: sql `>=`,
            };
            return sql `${d} ${map[op]} ${v}::date`;
        }
        // 텍스트 (title·text·url)
        const x = p.type === 'title' ? sql `r.title` : col(p, 'v_text');
        const empty = sql `(${x} IS NULL OR ${x} = '')`;
        switch (op) {
            case 'is_empty':
                return empty;
            case 'is_not_empty':
                return sql `NOT ${empty}`;
            case 'equals':
                return sql `lower(${x}) = lower(${str(c)})`;
            case 'not_equals':
                return sql `(${x} IS NULL OR lower(${x}) <> lower(${str(c)}))`;
            case 'contains':
                return sql `${x} ILIKE ${`%${likeEscape(str(c))}%`}`;
            case 'not_contains':
                return sql `(${x} IS NULL OR ${x} NOT ILIKE ${`%${likeEscape(str(c))}%`})`;
            case 'starts_with':
                return sql `${x} ILIKE ${`${likeEscape(str(c))}%`}`;
            default:
                return sql `${x} ILIKE ${`%${likeEscape(str(c))}`}`;
        }
    };
    const join = (op, parts) => parts.length
        ? sql `(${sql.join(parts, op === 'and' ? sql ` AND ` : sql ` OR `)})`
        : op === 'and'
            ? sql `true`
            : sql `false`;
    let filter = sql `true`;
    if (config.filter && config.filter.conditions.length)
        filter = join(config.filter.op, config.filter.conditions.map((c) => 'conditions' in c ? join(c.op, c.conditions.map(condition)) : condition(c)));
    // 그룹 (보드: boardGroupProp, 표: groupBy)
    const gid = viewType === 'board' ? config.boardGroupProp : config.groupBy;
    let groupExpr = null;
    let groupProp = null;
    if (gid) {
        groupProp = prop(gid);
        const t = groupProp.type;
        if (t === 'select' || t === 'status' || t === 'person' || t === 'multi_select')
            groupExpr = sql `${col(groupProp, 'v_ids')}[1]`;
        else if (t === 'checkbox')
            groupExpr = sql `CASE WHEN ${scalar(groupProp)} THEN 'true' ELSE 'false' END`;
        else if (t === 'created_by' || t === 'updated_by')
            groupExpr = scalar(groupProp);
        else
            throw new DomainError('VALIDATION_FAILED', '이 속성으로는 묶을 수 없습니다');
    }
    // 정렬: 그룹 → 보기 정렬 → (보드는 보기별 수동 순서) → 행 순서
    const orders = [];
    if (groupProp && groupExpr) {
        if (groupProp.type === 'select' || groupProp.type === 'status')
            orders.push(sql `${scalar(groupProp)} ASC NULLS LAST`);
        else
            orders.push(sql `${groupExpr} ASC NULLS LAST`);
    }
    for (const s of config.sorts ?? [])
        orders.push(sql `${scalar(prop(s.propertyId))} ${s.dir === 'desc' ? sql `DESC` : sql `ASC`} NULLS LAST`);
    if (viewType === 'board' || groupProp) {
        joinParts.push(sql `LEFT JOIN db_view_row_orders o ON o.view_id = ${viewId}::uuid AND o.row_id = r.id`);
        orders.push(sql `o.sort_key COLLATE "C" ASC NULLS LAST`);
    }
    orders.push(sql `r.sort_key COLLATE "C" ASC`, sql `r.id ASC`);
    // 계산 행
    const calcs = [];
    for (const [pid, kind] of Object.entries(config.calcs ?? {})) {
        const p = ctx.props.get(pid.toLowerCase());
        if (!p)
            continue;
        calcs.push([p.id, calcExpr(p, kind, scalar, col)]);
    }
    return {
        joins: joinParts.length ? sql.join(joinParts, sql ` `) : sql ``,
        where: filter,
        orderBy: sql.join(orders, sql `, `),
        groupExpr,
        groupProp,
        calcs,
    };
}
function calcExpr(p, kind, scalar, col) {
    const notEmpty = p.type === 'title'
        ? sql `(r.title <> '')`
        : p.type === 'checkbox'
            ? sql `COALESCE(${col(p, 'v_bool')}, false)`
            : p.type === 'created_time' ||
                p.type === 'updated_time' ||
                p.type === 'created_by' ||
                p.type === 'updated_by'
                ? sql `(${scalar(p)} IS NOT NULL)`
                : p.type === 'number'
                    ? sql `(${col(p, 'v_num')} IS NOT NULL)`
                    : p.type === 'date'
                        ? sql `(${col(p, 'v_date')} IS NOT NULL)`
                        : p.type === 'select' ||
                            p.type === 'status' ||
                            p.type === 'multi_select' ||
                            p.type === 'person'
                            ? sql `(cardinality(${col(p, 'v_ids')}) > 0)`
                            : sql `(${col(p, 'v_text')} <> '')`;
    switch (kind) {
        case 'count':
            return sql `count(*)`;
        case 'empty':
            return sql `count(*) FILTER (WHERE NOT COALESCE(${notEmpty}, false))`;
        case 'not_empty':
            return sql `count(*) FILTER (WHERE COALESCE(${notEmpty}, false))`;
        default:
            if (p.type !== 'number')
                return sql `NULL::numeric`;
            return sql.raw(`${kind}(`).append(sql `${col(p, 'v_num')})`);
    }
}
//# sourceMappingURL=query-compiler.js.map