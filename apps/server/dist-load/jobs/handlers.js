import { duplicateHandler } from './duplicate.js';
import { convertPropertyHandler, importCsvHandler } from './database.js';
import { fileProcessHandler } from './files.js';
import { commentHandler, directHandler, mentionHandler } from './notify.js';
import { z } from 'zod';
import { exportHandler, importHandler } from './io.js';
// 작업 핸들러 (04 §8.6 이후 마일스톤에서 notify.fanout, import, export, thumbnail, reindex 추가)
const MailPayload = z.object({
    to: z.string(),
    subject: z.string().max(200),
    text: z.string().max(20_000),
});
export function createJobHandlers(deps) {
    return {
        /** FILE-01·02 형식 검사·EXIF 제거·썸네일 */
        'file.process': fileProcessHandler(deps),
        /** PAGE-05 큰 복제 */
        'page.duplicate': duplicateHandler(deps),
        /** LINK-01 문서 사람 멘션 알림 */
        'notify.mention': mentionHandler(deps),
        /** CMT-03 · NOTI-02 댓글·해결 알림 */
        'notify.comment': commentHandler(deps),
        /** PERM-04·05 · VRF-02 받는 사람이 정해진 알림 */
        'notify.direct': directHandler(deps),
        /** 텍스트 메일 한 통 (허용 도메인은 MailProvider가 검사) */
        'mail.send': async (job) => {
            await deps.mail.send(MailPayload.parse(job.payload));
        },
        /** DB-02 속성 타입 변환 */
        'db.convert_property': convertPropertyHandler(deps),
        /** DB-08 큰 CSV 가져오기 */
        'db.import_csv': importCsvHandler(deps),
        /** 연결 확인용 */
        noop: async () => { },
        /** IO-01~03 Markdown·Word·Confluence 가져오기 · IO-04·05 Markdown·PDF 내보내기 */
        ...(deps.io
            ? { 'io.import': importHandler(deps.io), 'io.export': exportHandler(deps.io) }
            : {}),
    };
}
//# sourceMappingURL=handlers.js.map