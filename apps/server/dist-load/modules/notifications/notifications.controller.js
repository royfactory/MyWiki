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
import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query } from '@nestjs/common';
import { NotificationListQuery, NotificationListResponse, NotificationSettings, ReadNotificationsBody, ReadNotificationsResponse, } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import { iso } from '../../common/db/time.js';
import { DomainError } from '../../common/errors/domain-error.js';
import { DB } from '../../common/infra/tokens.js';
import { PermissionService, uuidArray } from '../../common/permission/permission.service.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { emailSetting } from '../../jobs/email.js';
import { Publisher } from '../../realtime/publisher/publisher.js';
import { UserRefs } from '../users/user-refs.js';
import { toNotificationDtos } from './notify.js';
const encodeCursor = (r) => Buffer.from(JSON.stringify([iso(r.updated_at), r.id])).toString('base64url');
function decodeCursor(c) {
    if (!c)
        return null;
    try {
        const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
        if (Array.isArray(v) &&
            typeof v[0] === 'string' &&
            typeof v[1] === 'string' &&
            !Number.isNaN(Date.parse(v[0])))
            return [v[0], v[1]];
    }
    catch {
        /* 아래 */
    }
    throw new DomainError('VALIDATION_FAILED', 'cursor가 올바르지 않습니다');
}
/** NOTI-01·03 알림함 (본인 데이터) */
let NotificationsController = class NotificationsController {
    db;
    perms;
    users;
    publisher;
    constructor(db, perms, users, publisher) {
        this.db = db;
        this.perms = perms;
        this.users = users;
        this.publisher = publisher;
    }
    async unread(a) {
        const { rows } = await this.db.execute(sql `SELECT count(*)::int AS n FROM notifications WHERE workspace_id = ${a.workspaceId} AND user_id = ${a.userId} AND read_at IS NULL`);
        return rows[0]?.n ?? 0;
    }
    async list(a, q) {
        const after = decodeCursor(q.cursor);
        const { rows } = await this.db.execute(sql `
      SELECT * FROM notifications WHERE workspace_id = ${a.workspaceId} AND user_id = ${a.userId}
        ${q.unread ? sql `AND read_at IS NULL` : sql ``}
        ${after ? sql `AND (updated_at, id) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql ``}
       ORDER BY updated_at DESC, id DESC LIMIT ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return respond(NotificationListResponse, {
            items: await toNotificationDtos(this.db, this.perms, this.users, a, page),
            nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)) : null,
            unreadCount: await this.unread(a),
        });
    }
    async unreadCount(a) {
        return { count: await this.unread(a) };
    }
    /** NOTI-01 읽음 (ids) · 모두 읽음 (all) → notification.read (본인의 다른 기기) */
    async read(a, body) {
        const ws = a.workspaceId;
        const { result, events } = await this.publisher.run(async (tx, ev) => {
            const { rows } = await tx.execute(sql `
        UPDATE notifications SET read_at = now()
         WHERE workspace_id = ${ws} AND user_id = ${a.userId} AND read_at IS NULL
           ${'ids' in body ? sql `AND id = ANY(${uuidArray(body.ids)})` : sql ``}
        RETURNING id`);
            const { rows: c } = await tx.execute(sql `SELECT count(*)::int AS n FROM notifications WHERE workspace_id = ${ws} AND user_id = ${a.userId} AND read_at IS NULL`);
            const unreadCount = c[0]?.n ?? 0;
            if (rows.length)
                ev.emit(ws, 'notification.read', { kind: 'users', userIds: [a.userId] }, {
                    ids: rows.map((r) => r.id),
                    ...('all' in body ? { all: true } : {}),
                    unreadCount,
                });
            return { updated: rows.length, unreadCount };
        });
        return respond(ReadNotificationsResponse, { ...result, seq: events[0]?.seq ?? null });
    }
    async getSettings(a) {
        const { rows } = await this.db.execute(sql `
      SELECT u.preferences, w.settings FROM users u, workspaces w WHERE u.id = ${a.userId} AND w.id = ${a.workspaceId}`);
        return { email: emailSetting(rows[0]?.preferences, rows[0]?.settings) };
    }
    async putSettings(a, body) {
        await this.db.execute(sql `
      UPDATE users SET preferences = jsonb_set(preferences, '{notifications}', COALESCE(preferences->'notifications', '{}'::jsonb) || ${JSON.stringify({ email: body.email })}::jsonb),
             updated_at = now()
       WHERE id = ${a.userId}`);
        return this.getSettings(a);
    }
};
__decorate([
    Perm('self'),
    Get('notifications'),
    __param(0, CurrentActor()),
    __param(1, Query(new ZodPipe(NotificationListQuery))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], NotificationsController.prototype, "list", null);
__decorate([
    Perm('self'),
    Get('notifications/unread-count'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], NotificationsController.prototype, "unreadCount", null);
__decorate([
    Perm('self'),
    Post('notifications/read'),
    HttpCode(200),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(ReadNotificationsBody))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], NotificationsController.prototype, "read", null);
__decorate([
    Perm('self'),
    Get('me/notification-settings'),
    __param(0, CurrentActor()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], NotificationsController.prototype, "getSettings", null);
__decorate([
    Perm('self'),
    Put('me/notification-settings'),
    __param(0, CurrentActor()),
    __param(1, Body(new ZodPipe(NotificationSettings))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], NotificationsController.prototype, "putSettings", null);
NotificationsController = __decorate([
    Controller(),
    __param(0, Inject(DB)),
    __param(1, Inject(PermissionService)),
    __param(2, Inject(UserRefs)),
    __param(3, Inject(Publisher)),
    __metadata("design:paramtypes", [Object, PermissionService,
        UserRefs,
        Publisher])
], NotificationsController);
export { NotificationsController };
//# sourceMappingURL=notifications.controller.js.map