/** 종료 중 상태. SIGTERM을 받으면 readyz가 503을 돌려준다 */
let draining = false;
export const lifecycle = {
    get draining() {
        return draining;
    },
    startDraining() {
        draining = true;
    },
    reset() {
        draining = false;
    },
};
//# sourceMappingURL=lifecycle.js.map