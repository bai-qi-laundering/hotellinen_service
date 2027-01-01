// 簽名板：畫法和布品登記同一套（白底、黑線、空白不能送出）。

export function setupWashPad(canvas) {
    const ctx = canvas.getContext('2d');
    let painting = false;
    const paint = () => {
        canvas.width = canvas.clientWidth || 300;
        canvas.height = canvas.clientHeight || 220;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#000';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        canvas.isModified = false;
    };
    const point = event => {
        const rect = canvas.getBoundingClientRect();
        const pointer = event.touches?.[0] || event;
        return {
            x: (pointer.clientX - rect.left - canvas.clientLeft) * canvas.width / (canvas.clientWidth || canvas.width),
            y: (pointer.clientY - rect.top - canvas.clientTop) * canvas.height / (canvas.clientHeight || canvas.height),
        };
    };
    const start = event => {
        event.preventDefault();
        painting = true;
        const p = point(event);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
    };
    const draw = event => {
        if (!painting) return;
        event.preventDefault();
        canvas.isModified = true;
        const p = point(event);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
    };
    const stop = () => { painting = false; ctx.beginPath(); };
    canvas.addEventListener('mousedown', start);
    canvas.addEventListener('touchstart', start, { passive: false });
    canvas.addEventListener('mousemove', draw);
    canvas.addEventListener('touchmove', draw, { passive: false });
    canvas.addEventListener('mouseup', stop);
    canvas.addEventListener('touchend', stop);
    canvas.addEventListener('mouseleave', stop);
    canvas.addEventListener('touchcancel', stop);
    paint();
    return {
        clear: paint,
        hasInk() {
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i] < 255 || data[i + 1] < 255 || data[i + 2] < 255) return true;
            }
            return false;
        },
        dataUrl: () => canvas.toDataURL('image/jpeg', 0.4),
    };
}

export function washSignaturePath(date, id, kind, stamp) {
    const safe = String(id || 'wash').replace(/[^\w.-]+/g, '_');
    return `wash_signatures/${date}/${safe}_${kind}_${stamp}.jpg`;
}
