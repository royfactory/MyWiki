var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, SIGNER } from '../../common/infra/tokens.js';
import { uuidArray } from '../../common/permission/permission.service.js';
/** 아바타 URL 유효 시간: 다음 정시 + 1시간 (같은 시간대에는 같은 URL → 브라우저 캐시) */
export const avatarExp = (now = Date.now()) => Math.ceil(now / 3_600_000) * 3_600 + 3_600;
/** 사용자 표시 정보 (UserRef) · 아바타 서명 URL (AUTH-04) */
let UserRefs = class UserRefs {
    db;
    signer;
    constructor(db, signer) {
        this.db = db;
        this.signer = signer;
    }
    avatarUrl(u, size = 192) {
        if (!u.avatarKey)
            return null;
        const exp = avatarExp();
        const sig = this.signer.sign(['avatar', u.id, String(size), String(u.avatarVersion)], exp);
        return `${this.signer.apiBase()}/users/${u.id}/avatar?size=${size}&v=${u.avatarVersion}&exp=${exp}&sig=${sig}`;
    }
    /** 워크스페이스 멤버의 UserRef (workspaceId가 첫 인자) */
    async load(workspaceId, ids) {
        const uniq = [...new Set(ids.filter((x) => !!x))];
        const out = new Map();
        if (!uniq.length)
            return out;
        const { rows } = await this.db.execute(sql `
      SELECT u.id, u.name, u.avatar_key, u.avatar_version FROM users u
        JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${workspaceId}
       WHERE u.id = ANY(${uuidArray(uniq)})`);
        for (const r of rows)
            out.set(r.id, {
                id: r.id,
                name: r.name,
                avatarUrl: this.avatarUrl({
                    id: r.id,
                    avatarKey: r.avatar_key,
                    avatarVersion: r.avatar_version,
                }),
            });
        return out;
    }
    async one(workspaceId, id) {
        if (!id)
            return null;
        return (await this.load(workspaceId, [id])).get(id) ?? null;
    }
};
UserRefs = __decorate([
    Injectable(),
    __param(0, Inject(DB)),
    __param(1, Inject(SIGNER)),
    __metadata("design:paramtypes", [Object, Function])
], UserRefs);
export { UserRefs };
//# sourceMappingURL=user-refs.js.map