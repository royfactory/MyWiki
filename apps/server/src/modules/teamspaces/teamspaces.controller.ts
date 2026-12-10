import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  AddTeamspaceMembersBody,
  CreateTeamspaceBody,
  SeqResponse,
  TeamspaceDto,
  TeamspaceListQuery,
  TeamspaceListResponse,
  TeamspaceMemberListResponse,
  TeamspaceMembersMutationResponse,
  TeamspaceMutationResponse,
  UpdateTeamspaceBody,
  UpdateTeamspaceMemberBody,
} from '@libro/shared';
import type { z } from 'zod';
import { CurrentActor, Perm } from '../../common/auth/decorators.js';
import type { Actor } from '../../common/auth/context.js';
import { respond } from '../../common/validation/respond.js';
import { ZodPipe } from '../../common/validation/zod.pipe.js';
import { TeamspacesService } from './teamspaces.service.js';

const TS = { teamspace: 'params.id' } as const;

/** WS-02 · WS-03 (04 §9.2) */
@Controller('teamspaces')
export class TeamspacesController {
  constructor(@Inject(TeamspacesService) private readonly ts: TeamspacesService) {}

  @Perm('member')
  @Get()
  async list(
    @CurrentActor() a: Actor,
    @Query(new ZodPipe(TeamspaceListQuery)) q: z.output<typeof TeamspaceListQuery>,
  ): Promise<TeamspaceListResponse> {
    return respond(TeamspaceListResponse, { items: await this.ts.list(a, q.archived) });
  }

  /** WS-02 설정 "모든 멤버"면 누구나, "관리자만"이면 관리자 (⁴) */
  @Perm('teamspace.create')
  @Post()
  async create(
    @CurrentActor() a: Actor,
    @Body(new ZodPipe(CreateTeamspaceBody)) body: z.output<typeof CreateTeamspaceBody>,
  ): Promise<TeamspaceMutationResponse> {
    return respond(TeamspaceMutationResponse, await this.ts.create(a, body));
  }

  /** 비공개 비멤버는 404 (관리자는 이름·소유자·멤버 수, ⁵) */
  @Perm('member')
  @Get(':id')
  async get(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TeamspaceDto> {
    return respond(TeamspaceDto, await this.ts.dto(a, id));
  }

  @Perm('teamspace.manage', TS)
  @Patch(':id')
  async update(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateTeamspaceBody)) body: UpdateTeamspaceBody,
  ): Promise<TeamspaceMutationResponse> {
    return respond(TeamspaceMutationResponse, await this.ts.update(a, id, body));
  }

  @Perm('teamspace.archive', TS)
  @Delete(':id')
  async remove(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<SeqResponse> {
    return respond(SeqResponse, await this.ts.remove(a, id));
  }

  @Perm('teamspace.archive', TS)
  @Post(':id/archive')
  @HttpCode(200)
  async archive(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TeamspaceMutationResponse> {
    return respond(TeamspaceMutationResponse, await this.ts.setArchived(a, id, true));
  }

  @Perm('teamspace.archive', TS)
  @Post(':id/unarchive')
  @HttpCode(200)
  async unarchive(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TeamspaceMutationResponse> {
    return respond(TeamspaceMutationResponse, await this.ts.setArchived(a, id, false));
  }

  /** WS-03 공개 팀스페이스만 (서비스) */
  @Perm('teamspace.join_open', TS)
  @Post(':id/join')
  @HttpCode(200)
  async join(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TeamspaceMutationResponse> {
    return respond(TeamspaceMutationResponse, await this.ts.join(a, id));
  }

  @Perm('member')
  @Post(':id/leave')
  @HttpCode(200)
  async leave(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TeamspaceMutationResponse> {
    return respond(TeamspaceMutationResponse, await this.ts.leave(a, id));
  }

  @Perm('member')
  @Get(':id/members')
  async members(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TeamspaceMemberListResponse> {
    return respond(TeamspaceMemberListResponse, { items: await this.ts.members(a, id) });
  }

  @Perm('teamspace.manage', TS)
  @Post(':id/members')
  @HttpCode(200)
  async addMembers(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AddTeamspaceMembersBody)) body: z.output<typeof AddTeamspaceMembersBody>,
  ): Promise<TeamspaceMembersMutationResponse> {
    return respond(TeamspaceMembersMutationResponse, await this.ts.addMembers(a, id, body));
  }

  @Perm('teamspace.manage', TS)
  @Patch(':id/members/:subjectId')
  async updateMember(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('subjectId', ParseUUIDPipe) subjectId: string,
    @Body(new ZodPipe(UpdateTeamspaceMemberBody)) body: UpdateTeamspaceMemberBody,
  ): Promise<TeamspaceMembersMutationResponse> {
    return respond(
      TeamspaceMembersMutationResponse,
      await this.ts.updateMember(a, id, subjectId, body.role),
    );
  }

  @Perm('teamspace.manage', TS)
  @Delete(':id/members/:subjectId')
  async removeMember(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('subjectId', ParseUUIDPipe) subjectId: string,
  ): Promise<TeamspaceMembersMutationResponse> {
    return respond(TeamspaceMembersMutationResponse, await this.ts.removeMember(a, id, subjectId));
  }
}
