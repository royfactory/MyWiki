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
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { UserSearchQuery, UserSearchResponse } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { CONNECTIONS, DB } from '../../common/infra/tokens.js';
import { rateLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { UserRefs } from './user-refs.js';
/** LIKE 특수 문자 이스케이프 */
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** LINK-01 · PERM-04 · WS-03 사용자 자동완성 (같은 워크스페이스 활성 멤버만) */
let UsersController = class UsersController {
    db;
    users;
    conn;
    constructor(db, users, conn) {
        this.db = db;
        this.users = users;
        this.conn = conn;
    }
    async search(a, q) {
        await rateLimit(this.conn.redis, 'user-search', a.userId, 120, 60);
        const pat = `%${likeEscape(q.q)}%`;
        const prefix = `${likeEscape(q.q)}%`;
        const { rows } = await this.db.execute(sql `
      SELECT u.id, u.name, u.email, u.department, u.title, u.avatar_key, u.avatar_version
        FROM users u JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = ${a.workspaceId}
       WHERE u.deactivated_at IS NULL AND m.deactivated_at IS NULL
         ${q.q ? sql `AND (u.name ILIKE ${pat} OR u.name_en ILIKE ${pat} OR u.email::text ILIKE ${pat})` : sql ``}
       ORDER BY (u.name ILIKE ${prefix} OR u.email::text ILIKE ${prefix}) DESC, u.name, u.id
       LIMIT ${q.limit}`);
        return respond(UserSearchResponse, {
            items: rows.map((u) => ({
                id: u.id,
                name: u.name,
                email: u.email,
                department: u.department,
                title: u.title,
                avatarUrl: this.users.avatarUrl({
                    id: u.id,
                    avatarKey: u.avatar_key,
                    avatarVersion: u.avatar_version,
                }),
            })),
        });
    }
};
__decorate([
    Perm('member'),
    Get(),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(UserSearchQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], UsersController.prototype, "search", null);
UsersController = __decorate([
    Controller('users'),
    __param(0, Inject(DB)),
    __param(1, Inject(UserRefs)),
    __param(2, Inject(CONNECTIONS)),
    __metadata("design:paramtypes", [Object, UserRefs, Object])
], UsersController);
export { UsersController };
//# sourceMappingURL=users.controller.js.map