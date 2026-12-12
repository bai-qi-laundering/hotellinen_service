/* 所有用到 Firebase 的頁面共用。資料一律以 Firebase 雲端為準，瀏覽器暫存只用來加快：
 * 1. 沒網路：畫面上方明確顯示「連不上 Firebase」，網路恢復後自動消失。
 * 2. Firebase 連線元件自己壞掉（INTERNAL ASSERTION FAILED）：這時整頁讀寫都會失敗，
 *    提示後自動重新整理，重新連上 Firebase 讀最新資料；也可以先按「稍後」自己決定。
 * 必須在其他程式之前載入，才能接到所有錯誤。 */
(function (root) {
    const BROKEN = /INTERNAL ASSERTION FAILED/;
    const RELOAD_SECONDS = 10;
    let brokenShown = false, timer = null;
    function text(value) {
        try {
            if (value instanceof Error) return `${value.message} ${value.stack || ''}`;
            if (value && typeof value === 'object') return String(value.message ?? value.reason ?? '');
            return String(value ?? '');
        } catch { return ''; }
    }
    const isBroken = value => BROKEN.test(text(value));
    function banner(id, color) {
        let el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            el.setAttribute('role', 'alert');
            el.style.cssText = `position:fixed;left:8px;right:8px;top:8px;z-index:2147483647;padding:12px 14px;border-radius:12px;` +
                `font:700 16px/1.5 system-ui,sans-serif;color:#fff;background:${color};box-shadow:0 6px 20px rgba(0,0,0,.25);`;
            (document.body || document.documentElement).appendChild(el);
        }
        return el;
    }
    function showBroken() {
        if (brokenShown) return;
        brokenShown = true;
        const show = () => {
            const el = banner('firebase-guard-broken', '#b91c1c');
            let left = RELOAD_SECONDS;
            const paint = () => {
                el.innerHTML = '';
                const msg = document.createElement('div');
                msg.textContent = `Firebase 連線元件異常，暫時讀寫不到雲端。${timer ? `${left} 秒後自動重新連線（重新整理）。` : '請按「重新連線」。'}`;
                const again = document.createElement('button');
                again.textContent = '重新連線';
                again.style.cssText = 'margin:8px 8px 0 0;padding:6px 14px;border-radius:8px;border:0;font-weight:900;color:#b91c1c;background:#fff;';
                again.onclick = () => location.reload();
                el.append(msg, again);
                if (timer) {
                    const later = document.createElement('button');
                    later.textContent = '稍後';
                    later.style.cssText = 'margin:8px 0 0;padding:6px 14px;border-radius:8px;border:1px solid #fff;font-weight:900;color:#fff;background:transparent;';
                    later.onclick = () => { clearInterval(timer); timer = null; paint(); };
                    el.append(later);
                }
            };
            timer = setInterval(() => {
                left -= 1;
                if (left <= 0) { clearInterval(timer); location.reload(); return; }
                paint();
            }, 1000);
            paint();
        };
        if (document.body) show(); else document.addEventListener('DOMContentLoaded', show, { once: true });
    }
    function check(...values) {
        // 財務頁會自己換新連線、不必重新整理，就不打斷。
        if (root.FirebaseGuardSelfHeal) return;
        if (!brokenShown && values.some(isBroken)) showBroken();
    }
    root.addEventListener('error', event => check(event.error, event.message));
    root.addEventListener('unhandledrejection', event => check(event.reason));
    // 多數頁面把錯誤接住後只寫進 console，這裡一併檢查。
    const originalError = console.error;
    console.error = function (...args) {
        check(...args);
        return originalError.apply(this, args);
    };

    function network() {
        const offline = navigator.onLine === false;
        const existing = document.getElementById('firebase-guard-offline');
        if (!offline) { if (existing) existing.remove(); return; }
        const el = banner('firebase-guard-offline', '#b45309');
        el.textContent = '目前沒有網路，連不上 Firebase：畫面上的資料可能不是最新，儲存也會失敗。網路恢復後這個提示會自動消失。';
    }
    root.addEventListener('online', network);
    root.addEventListener('offline', network);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', network, { once: true });
    else network();

    root.FirebaseGuard = { isBroken, check };
})(window);
