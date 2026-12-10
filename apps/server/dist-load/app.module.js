var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var AppModule_1;
import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { createDirectory, createPasswordAuth, createSearch, createStorage, } from './common/infra/providers.js';
import { CONFIG, CONNECTIONS, DB, DIRECTORY, LOGGER, PASSWORD_AUTH, PROCESSOR, SEARCH, SIGNER, STORAGE, VERSION, } from './common/infra/tokens.js';
import { AccessGuard } from './common/auth/access.guard.js';
import { PasswordLoginService } from './common/auth/password-login.service.js';
import { SessionService } from './common/auth/session.service.js';
import { TokenService } from './common/auth/token.service.js';
import { ErrorFilter } from './common/errors/error.filter.js';
import { PermissionService } from './common/permission/permission.service.js';
import { Publisher } from './realtime/publisher/publisher.js';
import { CollabCommandClient } from './collab/command-client.js';
import { HealthController } from './modules/health/health.controller.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { MeController } from './modules/me/me.controller.js';
import { TicketsController } from './modules/realtime/tickets.controller.js';
import { PagesController } from './modules/pages/pages.controller.js';
import { PagesService } from './modules/pages/pages.service.js';
import { TreeController } from './modules/tree/tree.controller.js';
import { TeamspacesController } from './modules/teamspaces/teamspaces.controller.js';
import { TeamspacesService } from './modules/teamspaces/teamspaces.service.js';
import { PersonalController } from './modules/me/personal.controller.js';
import { FilesController } from './modules/files/files.controller.js';
import { FilesService } from './modules/files/files.service.js';
import { AvatarController } from './modules/users/avatar.controller.js';
import { UsersController } from './modules/users/users.controller.js';
import { CommentsController } from './modules/comments/comments.controller.js';
import { CommentsService } from './modules/comments/comments.service.js';
import { NotificationsController } from './modules/notifications/notifications.controller.js';
import { LinksController } from './modules/links/links.controller.js';
import { AvatarService } from './modules/users/avatar.service.js';
import { UserRefs } from './modules/users/user-refs.js';
import { UrlSigner } from './common/security/url-signer.js';
import { createEditorProcessor } from './collab/document-processor.js';
import { GroupsController } from './modules/groups/groups.controller.js';
import { AccessController } from './modules/access/access.controller.js';
import { AccessService } from './modules/access/access.service.js';
import { SearchController } from './modules/search/search.controller.js';
import { VersionsController } from './modules/versions/versions.controller.js';
import { TrashController } from './modules/trash/trash.controller.js';
import { TemplatesController } from './modules/templates/templates.controller.js';
import { VerificationsController } from './modules/verifications/verifications.controller.js';
import { DatabasesController } from './modules/databases/databases.controller.js';
import { DatabasesService } from './modules/databases/databases.service.js';
import { CsvService } from './modules/databases/csv.service.js';
import { IoController } from './modules/io/io.controller.js';
import { IoService } from './modules/io/io.service.js';
import { OidcController } from './modules/auth/oidc.controller.js';
import { AdminMembersController } from './modules/admin/admin-members.controller.js';
import { AdminMembersService } from './modules/admin/admin-members.service.js';
import { AdminTeamspacesController } from './modules/admin/admin-teamspaces.controller.js';
import { AdminWorkspaceController } from './modules/admin/admin-workspace.controller.js';
import { AuditLogsController } from './modules/admin/audit-logs.controller.js';
let AppModule = AppModule_1 = class AppModule {
    static register(config, connections, version, logger) {
        return {
            module: AppModule_1,
            controllers: [
                HealthController,
                AuthController,
                MeController,
                TicketsController,
                PagesController,
                TreeController,
                TeamspacesController,
                PersonalController,
                FilesController,
                AvatarController,
                UsersController,
                CommentsController,
                NotificationsController,
                LinksController,
                GroupsController,
                AccessController,
                SearchController,
                VersionsController,
                TrashController,
                TemplatesController,
                VerificationsController,
                DatabasesController,
                IoController,
                OidcController,
                AdminMembersController,
                AdminTeamspacesController,
                AdminWorkspaceController,
                AuditLogsController,
            ],
            providers: [
                { provide: CONFIG, useValue: config },
                { provide: CONNECTIONS, useValue: connections },
                { provide: DB, useValue: connections.db },
                { provide: VERSION, useValue: version },
                { provide: LOGGER, useValue: logger },
                { provide: STORAGE, useValue: createStorage(config) },
                { provide: SEARCH, useValue: createSearch(config, connections.pool) },
                { provide: DIRECTORY, useValue: createDirectory(connections.pool) },
                { provide: PASSWORD_AUTH, useValue: createPasswordAuth(connections.pool) },
                {
                    provide: CollabCommandClient,
                    useValue: new CollabCommandClient({
                        baseUrl: config.LIBRO_COLLAB_INTERNAL_URL,
                        token: config.LIBRO_INTERNAL_TOKEN,
                    }),
                },
                { provide: SIGNER, useValue: new UrlSigner(config) },
                { provide: PROCESSOR, useValue: createEditorProcessor({ origins: config.allowedOrigins }) },
                UserRefs,
                AdminMembersService,
                PagesService,
                CommentsService,
                AccessService,
                DatabasesService,
                CsvService,
                IoService,
                TeamspacesService,
                FilesService,
                AvatarService,
                TokenService,
                SessionService,
                PasswordLoginService,
                PermissionService,
                Publisher,
                { provide: APP_GUARD, useClass: AccessGuard },
                { provide: APP_FILTER, useClass: ErrorFilter },
            ],
            exports: [
                CONFIG,
                CONNECTIONS,
                DB,
                VERSION,
                LOGGER,
                STORAGE,
                SEARCH,
                DIRECTORY,
                PermissionService,
                Publisher,
            ],
        };
    }
};
AppModule = AppModule_1 = __decorate([
    Global(),
    Module({})
], AppModule);
export { AppModule };
//# sourceMappingURL=app.module.js.map