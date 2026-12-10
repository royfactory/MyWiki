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
import { Controller, Get, Inject, Res } from '@nestjs/common';
import { Public } from '../../common/auth/decorators.js';
import { liveness, readiness } from '../../common/infra/health.js';
import { CONNECTIONS, VERSION } from '../../common/infra/tokens.js';
/** GET {base}/api/v1/healthz · /readyz (04 §11.4, 권한 분류 public) */
let HealthController = class HealthController {
    conn;
    version;
    constructor(conn, version) {
        this.conn = conn;
        this.version = version;
    }
    healthz() {
        return liveness('api', this.version);
    }
    async readyz(reply) {
        const r = await readiness('api', this.version, this.conn);
        if (r.status !== 'ok')
            reply.status(503);
        return r;
    }
};
__decorate([
    Public(),
    Get('healthz'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Object)
], HealthController.prototype, "healthz", null);
__decorate([
    Public(),
    Get('readyz'),
    __param(0, Res({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], HealthController.prototype, "readyz", null);
HealthController = __decorate([
    Controller(),
    __param(0, Inject(CONNECTIONS)),
    __param(1, Inject(VERSION)),
    __metadata("design:paramtypes", [Object, String])
], HealthController);
export { HealthController };
//# sourceMappingURL=health.controller.js.map