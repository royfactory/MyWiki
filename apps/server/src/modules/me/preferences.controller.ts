import { Body, Controller, Get, Inject, Patch } from '@nestjs/common';
import type { Database } from '@libro/db';
import { UpdateUserPreferencesBody, UserPreferences } from '@libro/shared';
import { sql } from 'drizzle-orm';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { DB } from '../../common/infra/tokens.js';
import { WriteLimit } from '../../common/rate-limit/rate-limit.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';

/** 사용자 UI 설정 (users.preferences.ui). 알림 설정(preferences.notifications)과 따로 둔다 */
@Controller('me/preferences')
export class PreferencesController {
  constructor(@Inject(DB) private readonly db: Database) {}

  private async load(userId: string): Promise<UserPreferences> {
    const { rows } = await this.db.execute<{ ui: unknown }>(
      sql`SELECT preferences->'ui' AS ui FROM users WHERE id = ${userId}`,
    );
    // 저장된 값 중 지금 스키마에 맞지 않는 키는 기본값으로 (설정이 바뀌어도 깨지지 않게)
    const raw = (rows[0]?.ui ?? {}) as Record<string, unknown>;
    const out = UserPreferences.parse({});
    for (const k of Object.keys(out) as Array<keyof UserPreferences>) {
      const one = UserPreferences.shape[k].safeParse(raw[k]);
      if (one.success) (out as Record<string, unknown>)[k] = one.data;
    }
    return out;
  }

  @Perm('self')
  @Get()
  async get(@CurrentActor() a: Actor): Promise<UserPreferences> {
    return respond(UserPreferences, await this.load(a.userId));
  }

  @Perm('self')
  @WriteLimit('preferences')
  @Patch()
  async update(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(UpdateUserPreferencesBody)) body: UpdateUserPreferencesBody,
  ): Promise<UserPreferences> {
    await this.db.execute(sql`
      UPDATE users SET preferences = jsonb_set(preferences, '{ui}', COALESCE(preferences->'ui', '{}'::jsonb) || ${JSON.stringify(body)}::jsonb),
             updated_at = now()
       WHERE id = ${a.userId}`);
    return respond(UserPreferences, await this.load(a.userId));
  }
}
