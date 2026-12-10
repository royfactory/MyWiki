import { sql } from 'drizzle-orm';
// M4 DB 작업 (worker): 타입 변환(DB-02), 큰 CSV 가져오기(DB-08). 실행할 때의 권한으로 다시 확인한다
async function actorOf(db, ws, userId) {
    const { rows } = await db.execute(sql `
    SELECT m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ${ws} AND m.user_id = ${userId} AND m.deactivated_at IS NULL AND u.deactivated_at IS NULL`);
    return rows[0] ? { userId, sessionId: '', workspaceId: ws, workspaceRole: rows[0].role } : null;
}
export function convertPropertyHandler(deps) {
    return async (job) => {
        const ws = job.workspaceId;
        const p = job.payload;
        let result;
        try {
            result = await deps.dbs.runConvert(ws, p);
        }
        catch (err) {
            await deps.db.execute(sql `UPDATE db_properties SET converting = false WHERE id = ${p.propertyId}`);
            result = { error: err.message };
        }
        await deps.publisher.run(async (_tx, ev) => {
            ev.emit(ws, 'job.completed', { kind: 'users', userIds: [p.actorId] }, { jobId: job.id, kind: 'db.convert_property', result });
        });
    };
}
export function importCsvHandler(deps) {
    return async (job) => {
        const ws = job.workspaceId;
        const p = job.payload;
        const actor = await actorOf(deps.db, ws, p.actorId);
        if (!actor)
            return;
        let result;
        try {
            result =
                p.mode === 'new'
                    ? await deps.csv.importNew(actor, p.body, { inWorker: true })
                    : await deps.csv.append(actor, p.databaseId, p.body, { inWorker: true });
        }
        catch (err) {
            result = { error: err.message };
        }
        await deps.publisher.run(async (_tx, ev) => {
            ev.emit(ws, 'job.completed', { kind: 'users', userIds: [p.actorId] }, { jobId: job.id, kind: 'db.import_csv', result });
        });
    };
}
//# sourceMappingURL=database.js.map